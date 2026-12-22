import { describe, expect, it } from 'vitest';
import {
  GENERIC_SIGN_UP_SUCCESS_MESSAGE,
  SIGN_UP_IP_LIMIT,
  registerOrganisation,
  type SignUpDb,
  type SignUpTxDb,
} from '@/lib/auth/signup';
import {
  GENERIC_VERIFY_ERROR,
  verifyEmailCode,
  type VerifyDb,
  type VerifyTokenRecord,
  type VerifyTxDb,
} from '@/lib/auth/verify';
import type { EmailSender, VerificationEmailPayload } from '@/lib/email/mailer';
import type { RateLimitCounterRecord } from '@/lib/auth/rate-limit';

interface MockOrgRow {
  id: string;
  name: string;
  slug: string;
  dataRegion: string;
}

interface MockUserRow {
  id: string;
  organisationId: string;
  email: string;
  name: string;
  shortCode: string;
  passwordHash: string;
  status: 'ACTIVE';
  isOrgAdmin: boolean;
  emailVerifiedAt: Date | null;
  deletedAt: Date | null;
}

interface MockSubRow {
  organisationId: string;
  status: 'ACTIVE';
  seatCount: number;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  provider: string;
  createdById: string;
}

interface MockAuditRow {
  organisationId: string;
  action: 'SIGN_UP' | 'EMAIL_VERIFIED';
  entityType: string;
  entityId: string;
  ipAddress?: string | null;
  requestId?: string | null;
  createdById?: string | null;
}

function createMockSignUpEnv() {
  const organisations: MockOrgRow[] = [];
  const users: MockUserRow[] = [];
  const subscriptions: MockSubRow[] = [];
  const emailTokens: VerifyTokenRecord[] = [];
  const auditEvents: MockAuditRow[] = [];
  const rateLimits = new Map<string, RateLimitCounterRecord>();
  const sentEmails: VerificationEmailPayload[] = [];

  const db: SignUpDb & VerifyDb = {
    rateLimitCounter: {
      async findUnique({ where }) {
        return rateLimits.get(where.key) ?? null;
      },
      async upsert({ where, create, update }) {
        const existing = rateLimits.get(where.key);
        const next: RateLimitCounterRecord = existing
          ? {
              key: where.key,
              count: update.count,
              windowEnds: update.windowEnds ?? existing.windowEnds,
            }
          : { ...create };
        rateLimits.set(where.key, next);
        return next;
      },
    },
    organisation: {
      async create({ data }) {
        organisations.push({ ...data });
        return data;
      },
    },
    user: {
      async findUnique({ where }: { where: { email: string } }) {
        return users.find((u) => u.email === where.email) ?? null;
      },
      async create({ data }) {
        const row: MockUserRow = { ...data, deletedAt: null };
        users.push(row);
        return row;
      },
      async update({ where, data }: { where: { id: string }; data: { emailVerifiedAt: Date } }) {
        const user = users.find((u) => u.id === where.id);
        if (!user) throw new Error('User not found');
        user.emailVerifiedAt = data.emailVerifiedAt;
        return user;
      },
    },
    subscription: {
      async create({ data }) {
        subscriptions.push({ ...data });
        return data;
      },
    },
    emailToken: {
      async create({ data }) {
        const row: VerifyTokenRecord = {
          id: `tok-${emailTokens.length + 1}`,
          ...data,
          usedAt: null,
          createdAt: new Date(),
        };
        emailTokens.push(row);
        return row;
      },
      async findFirst({ where }) {
        const matching = emailTokens.filter(
          (t) => t.userId === where.userId && t.purpose === where.purpose
        );
        return matching[matching.length - 1] ?? null;
      },
      async update({ where, data }) {
        const tok = emailTokens.find((t) => t.id === where.id);
        if (!tok) throw new Error('Token not found');
        if (typeof data.attempts === 'number') tok.attempts = data.attempts;
        if (data.usedAt) tok.usedAt = data.usedAt;
        return tok;
      },
    },
    auditEvent: {
      async create({ data }) {
        auditEvents.push({ ...data });
        return data;
      },
    },
    async $transaction<T>(fn: (tx: SignUpTxDb & VerifyTxDb) => Promise<T>): Promise<T> {
      return fn(db);
    },
  };

  const mailer: EmailSender = {
    async sendVerificationCodeEmail(payload) {
      sentEmails.push(payload);
      return { sent: true };
    },
  };

  return {
    db,
    mailer,
    organisations,
    users,
    subscriptions,
    emailTokens,
    auditEvents,
    sentEmails,
  };
}

const validPayload = {
  fullName: 'Sonia Pepple',
  orgName: 'FieldLog Remediation Ltd',
  email: 'Sonia.Admin@Example.com',
  password: 'StrongSitePassword2026!Safe',
  seats: 5,
  acceptTerms: true,
};

describe('FR-61 & FR-62: Organisation sign-up, Gmail verification code, and single-use verification', () => {
  it('US-43 & US-44: registers Organisation, admin User, ACTIVE Subscription (trial removed), hashed EmailToken, and sends 6-digit code', async () => {
    const env = createMockSignUpEnv();

    const result = await registerOrganisation(env.db, env.mailer, {
      rawBody: validPayload,
      ipAddress: '203.0.113.10',
      requestId: 'req-signup-1',
      breachCheckFn: async () => false,
    });

    expect(result.status).toBe('OK');
    if (result.status !== 'OK') throw new Error('Expected OK');
    expect(result.duplicateEmail).toBe(false);
    expect(result.emailDispatched).toBe(true);

    expect(env.organisations).toHaveLength(1);
    expect(env.users).toHaveLength(1);
    expect(env.users[0]).toMatchObject({
      email: 'sonia.admin@example.com',
      isOrgAdmin: true,
      emailVerifiedAt: null,
    });
    expect(env.users[0].passwordHash.startsWith('$argon2id$')).toBe(true);

    expect(env.subscriptions).toHaveLength(1);
    expect(env.subscriptions[0].status).toBe('ACTIVE');
    expect(env.subscriptions[0].seatCount).toBe(5);

    expect(env.sentEmails).toHaveLength(1);
    const mailedCode = env.sentEmails[0].code;
    expect(mailedCode).toMatch(/^\d{6}$/);

    // Plain-text code is never stored in EmailToken.tokenHash
    expect(env.emailTokens).toHaveLength(1);
    expect(env.emailTokens[0].tokenHash).not.toBe(mailedCode);
    expect(env.emailTokens[0].tokenHash).toHaveLength(64);
    expect(env.auditEvents.some((a) => a.action === 'SIGN_UP')).toBe(true);

    // Verify with the 6-digit code
    const verifyOk = await verifyEmailCode(env.db, {
      rawBody: { email: 'sonia.admin@example.com', code: mailedCode },
      requestId: 'req-verify-1',
    });
    expect(verifyOk.ok).toBe(true);
    expect(env.users[0].emailVerifiedAt).not.toBeNull();
    expect(env.emailTokens[0].usedAt).not.toBeNull();
    expect(env.auditEvents.some((a) => a.action === 'EMAIL_VERIFIED')).toBe(true);
    expect(GENERIC_SIGN_UP_SUCCESS_MESSAGE).toContain('6-digit');
  });

  it('US-43: duplicate email returns identical OK result without creating a second account or emailing', async () => {
    const env = createMockSignUpEnv();

    await registerOrganisation(env.db, env.mailer, {
      rawBody: validPayload,
      ipAddress: '203.0.113.11',
      requestId: 'req-1',
      breachCheckFn: async () => false,
    });

    const dup = await registerOrganisation(env.db, env.mailer, {
      rawBody: validPayload,
      ipAddress: '203.0.113.12',
      requestId: 'req-2',
      breachCheckFn: async () => false,
    });

    expect(dup).toEqual({
      status: 'OK',
      duplicateEmail: true,
      emailDispatched: false,
    });
    expect(env.organisations).toHaveLength(1);
    expect(env.users).toHaveLength(1);
    expect(env.sentEmails).toHaveLength(1);
  });

  it('US-43: breached password is refused and no records are created', async () => {
    const env = createMockSignUpEnv();

    const res = await registerOrganisation(env.db, env.mailer, {
      rawBody: validPayload,
      ipAddress: '203.0.113.13',
      requestId: 'req-breach',
      breachCheckFn: async () => true,
    });

    expect(res).toEqual({ status: 'BREACHED_PASSWORD' });
    expect(env.organisations).toHaveLength(0);
    expect(env.users).toHaveLength(0);
  });

  it('FR-61: enforces 5 sign-ups per hour per IP via RateLimitCounter', async () => {
    const env = createMockSignUpEnv();

    for (let i = 0; i < SIGN_UP_IP_LIMIT; i += 1) {
      const r = await registerOrganisation(env.db, env.mailer, {
        rawBody: { ...validPayload, email: `admin${i}@example.com` },
        ipAddress: '203.0.113.99',
        requestId: `req-rl-${i}`,
        breachCheckFn: async () => false,
      });
      expect(r.status).toBe('OK');
    }

    const blocked = await registerOrganisation(env.db, env.mailer, {
      rawBody: { ...validPayload, email: 'admin-over@example.com' },
      ipAddress: '203.0.113.99',
      requestId: 'req-rl-over',
      breachCheckFn: async () => false,
    });
    expect(blocked.status).toBe('RATE_LIMITED');
  });

  it('US-44: wrong code counts attempts up to 3; expired or reused codes return generic error', async () => {
    const env = createMockSignUpEnv();

    await registerOrganisation(env.db, env.mailer, {
      rawBody: validPayload,
      ipAddress: '203.0.113.20',
      requestId: 'req-u44',
      breachCheckFn: async () => false,
    });

    const realCode = env.sentEmails[0].code;
    const wrongCode = realCode === '000000' ? '111111' : '000000';

    // 3 wrong attempts exhaust the token
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const fail = await verifyEmailCode(env.db, {
        rawBody: { email: 'sonia.admin@example.com', code: wrongCode },
      });
      expect(fail.ok).toBe(false);
      expect(fail.message).toBe(GENERIC_VERIFY_ERROR);
      expect(env.emailTokens[0].attempts).toBe(attempt);
    }

    // Even the correct code is now rejected after 3 wrong tries
    const exhausted = await verifyEmailCode(env.db, {
      rawBody: { email: 'sonia.admin@example.com', code: realCode },
    });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.message).toBe(GENERIC_VERIFY_ERROR);

    // Reset token to test expiry & reuse with generic message
    env.emailTokens[0].attempts = 0;
    const expired = await verifyEmailCode(env.db, {
      rawBody: { email: 'sonia.admin@example.com', code: realCode },
      now: new Date(env.emailTokens[0].expiresAt.getTime() + 1000),
    });
    expect(expired.ok).toBe(false);
    expect(expired.message).toBe(GENERIC_VERIFY_ERROR);

    // Valid verify then reuse fails with generic error
    const verified = await verifyEmailCode(env.db, {
      rawBody: { email: 'sonia.admin@example.com', code: realCode },
    });
    expect(verified.ok).toBe(true);

    const reused = await verifyEmailCode(env.db, {
      rawBody: { email: 'sonia.admin@example.com', code: realCode },
    });
    expect(reused.ok).toBe(false);
    expect(reused.message).toBe(GENERIC_VERIFY_ERROR);
  });
});
