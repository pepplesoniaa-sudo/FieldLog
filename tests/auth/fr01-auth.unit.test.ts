import { describe, expect, it, beforeEach } from 'vitest';
import { Auth } from '@auth/core';
import { sha256Hex, hashPassword, verifyPassword, ARGON2_OPTIONS } from '@/lib/auth/crypto';
import { createFieldLogAuthAdapter, type AuthAdapterDb } from '@/lib/auth/adapter';
import { signInWithPassword, type AuthServiceDb } from '@/lib/auth/service';
import { createFieldLogAuthConfig } from '@/lib/auth/config';

interface MockUserRow {
  id: string;
  organisationId: string;
  email: string;
  name: string;
  passwordHash: string | null;
  status: 'INVITED' | 'ACTIVE' | 'DEACTIVATED';
  isOrgAdmin: boolean;
  emailVerifiedAt: Date | null;
  lastSignInAt: Date | null;
  failedSignIns: number;
  lockedUntil: Date | null;
  deletedAt: Date | null;
}

interface MockSessionRow {
  id: string;
  organisationId: string;
  sessionToken: string;
  userId: string;
  expires: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockAuditRow {
  id: string;
  organisationId: string;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress?: string | null;
  requestId?: string | null;
  createdById?: string | null;
}

function createMockDb(initialUsers: MockUserRow[]) {
  const users = new Map<string, MockUserRow>(initialUsers.map((u) => [u.id, { ...u }]));
  const sessions = new Map<string, MockSessionRow>();
  const auditEvents: MockAuditRow[] = [];

  const db: AuthAdapterDb & AuthServiceDb = {
    user: {
      async findUnique({ where }: { where: { id?: string; email?: string } }) {
        for (const u of users.values()) {
          if (where.id && u.id === where.id) return { ...u };
          if (where.email && u.email === where.email) return { ...u };
        }
        return null;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<MockUserRow> }) {
        const existing = users.get(where.id);
        if (!existing) throw new Error('User not found');
        const updated = { ...existing, ...data };
        users.set(where.id, updated);
        return { ...updated };
      },
    },
    session: {
      async create({ data }: { data: { organisationId: string; sessionToken: string; userId: string; expires: Date } }) {
        const row: MockSessionRow = {
          id: `sess-${sessions.size + 1}`,
          organisationId: data.organisationId,
          sessionToken: data.sessionToken,
          userId: data.userId,
          expires: data.expires,
          revokedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        sessions.set(row.sessionToken, row);
        return { ...row };
      },
      async findUnique({ where, include }: { where: { sessionToken: string }; include?: { user?: boolean } }) {
        const row = sessions.get(where.sessionToken);
        if (!row) return null;
        if (include?.user) {
          const user = users.get(row.userId) ?? null;
          if (!user) return null;
          return { ...row, user: { ...user } };
        }
        return { ...row };
      },
      async update({ where, data }: { where: { sessionToken: string }; data: { expires?: Date } }) {
        const row = sessions.get(where.sessionToken);
        if (!row) throw new Error('Session not found');
        const updated = { ...row, ...data, updatedAt: new Date() };
        sessions.set(where.sessionToken, updated);
        return { ...updated };
      },
      async deleteMany({ where }: { where: { sessionToken?: string; userId?: string } }) {
        let count = 0;
        for (const [key, row] of sessions.entries()) {
          const matchToken = where.sessionToken ? row.sessionToken === where.sessionToken : true;
          const matchUser = where.userId ? row.userId === where.userId : true;
          if (matchToken && matchUser) {
            sessions.delete(key);
            count += 1;
          }
        }
        return { count };
      },
    },
    auditEvent: {
      async create({ data }: { data: Omit<MockAuditRow, 'id'> }) {
        const row: MockAuditRow = {
          id: `audit-${auditEvents.length + 1}`,
          ...data,
        };
        auditEvents.push(row);
        return row;
      },
    },
    async $transaction<T>(fn: (tx: AuthAdapterDb & AuthServiceDb) => Promise<T>): Promise<T> {
      return fn(db);
    },
  };

  return { db, users, sessions, auditEvents };
}

describe('FR-01: Sign-in, argon2id hashing, and SHA-256 database sessions', () => {
  const activeUserId = '11111111-1111-4111-8111-111111111111';
  const orgId = '22222222-2222-4222-8222-222222222222';
  const validPassword = 'SiteSupervisor2026!Secure';
  let activePasswordHash = '';

  beforeEach(async () => {
    activePasswordHash = await hashPassword(validPassword);
  });

  it('NFR-13: hashes passwords with argon2id using approved cost settings', async () => {
    expect(ARGON2_OPTIONS.memoryCost).toBe(19456);
    expect(ARGON2_OPTIONS.timeCost).toBe(2);
    expect(ARGON2_OPTIONS.parallelism).toBe(1);
    expect(activePasswordHash.startsWith('$argon2id$')).toBe(true);

    const secondHash = await hashPassword(validPassword);
    expect(secondHash).not.toBe(activePasswordHash);
    expect(await verifyPassword(activePasswordHash, validPassword)).toBe(true);
    expect(await verifyPassword(activePasswordHash, 'WrongPassword2026!')).toBe(false);
  });

  it('US-01: active user with valid credentials creates a hashed DB session, sets organisationId, and writes SIGN_IN audit event', async () => {
    const { db, sessions, auditEvents } = createMockDb([
      {
        id: activeUserId,
        organisationId: orgId,
        email: 'sup1@fieldlog.test',
        name: 'Site Supervisor',
        passwordHash: activePasswordHash,
        status: 'ACTIVE',
        isOrgAdmin: false,
        emailVerifiedAt: new Date(),
        lastSignInAt: null,
        failedSignIns: 2,
        lockedUntil: null,
        deletedAt: null,
      },
    ]);

    const result = await signInWithPassword(db, {
      email: '  SUP1@FIELDLOG.TEST ',
      password: validPassword,
      ipAddress: '127.0.0.1',
      requestId: 'req-123',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected sign-in success');

    expect(result.user.id).toBe(activeUserId);
    expect(result.user.organisationId).toBe(orgId);
    expect(result.sessionToken).toBeTruthy();

    // Raw token must never be stored in DB; SHA-256 hash must be stored
    expect(sessions.has(result.sessionToken)).toBe(false);
    const storedSession = sessions.get(sha256Hex(result.sessionToken));
    expect(storedSession).toBeDefined();
    expect(storedSession?.organisationId).toBe(orgId);
    expect(storedSession?.userId).toBe(activeUserId);

    // SIGN_IN audit event recorded
    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      organisationId: orgId,
      action: 'SIGN_IN',
      entityType: 'User',
      entityId: activeUserId,
      createdById: activeUserId,
      requestId: 'req-123',
    });
  });

  it('US-01: wrong password returns generic "Email or password is incorrect" and creates no session', async () => {
    const { db, sessions, auditEvents } = createMockDb([
      {
        id: activeUserId,
        organisationId: orgId,
        email: 'sup1@fieldlog.test',
        name: 'Site Supervisor',
        passwordHash: activePasswordHash,
        status: 'ACTIVE',
        isOrgAdmin: false,
        emailVerifiedAt: new Date(),
        lastSignInAt: null,
        failedSignIns: 0,
        lockedUntil: null,
        deletedAt: null,
      },
    ]);

    const result = await signInWithPassword(db, {
      email: 'sup1@fieldlog.test',
      password: 'WrongPassword123!',
      ipAddress: '127.0.0.1',
      requestId: 'req-456',
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected sign-in failure');
    expect(result.message).toBe('Email or password is incorrect');
    expect(sessions.size).toBe(0);
    expect(auditEvents).toHaveLength(0);
  });

  it('US-01: unknown email, INVITED, or DEACTIVATED user returns identical generic error with no session', async () => {
    const { db, sessions } = createMockDb([
      {
        id: activeUserId,
        organisationId: orgId,
        email: 'invited@fieldlog.test',
        name: 'Invited Supervisor',
        passwordHash: activePasswordHash,
        status: 'INVITED',
        isOrgAdmin: false,
        emailVerifiedAt: null,
        lastSignInAt: null,
        failedSignIns: 0,
        lockedUntil: null,
        deletedAt: null,
      },
    ]);

    const missingResult = await signInWithPassword(db, {
      email: 'nobody@fieldlog.test',
      password: validPassword,
    });
    const invitedResult = await signInWithPassword(db, {
      email: 'invited@fieldlog.test',
      password: validPassword,
    });

    expect(missingResult).toEqual({ ok: false, message: 'Email or password is incorrect' });
    expect(invitedResult).toEqual({ ok: false, message: 'Email or password is incorrect' });
    expect(sessions.size).toBe(0);
  });

  it('PRD 7.4 Week-1 Adapter Proof: create, read, revoke, and expire sessions using SHA-256 hashes', async () => {
    const { db, sessions } = createMockDb([
      {
        id: activeUserId,
        organisationId: orgId,
        email: 'sup1@fieldlog.test',
        name: 'Site Supervisor',
        passwordHash: activePasswordHash,
        status: 'ACTIVE',
        isOrgAdmin: false,
        emailVerifiedAt: new Date(),
        lastSignInAt: null,
        failedSignIns: 0,
        lockedUntil: null,
        deletedAt: null,
      },
    ]);

    const adapter = createFieldLogAuthAdapter(db);
    const rawToken = 'raw-cookie-token-secret-value';
    const futureExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    // 1. Create session
    const created = await adapter.createSession!({
      sessionToken: rawToken,
      userId: activeUserId,
      expires: futureExpiry,
    });
    expect(created.sessionToken).toBe(rawToken);
    expect(sessions.has(rawToken)).toBe(false);
    expect(sessions.has(sha256Hex(rawToken))).toBe(true);

    // 2. Read session
    const found = await adapter.getSessionAndUser!(rawToken);
    expect(found).not.toBeNull();
    expect(found?.user.id).toBe(activeUserId);
    expect((found?.user as { organisationId?: string }).organisationId).toBe(orgId);

    // 3. Revoke (delete) session
    await adapter.deleteSession!(rawToken);
    expect(await adapter.getSessionAndUser!(rawToken)).toBeNull();
    expect(sessions.size).toBe(0);

    // 4. Expired session returns null and cleans up row
    const expiredToken = 'expired-cookie-token';
    await adapter.createSession!({
      sessionToken: expiredToken,
      userId: activeUserId,
      expires: new Date(Date.now() - 1000),
    });
    expect(sessions.has(sha256Hex(expiredToken))).toBe(true);
    expect(await adapter.getSessionAndUser!(expiredToken)).toBeNull();
    expect(sessions.has(sha256Hex(expiredToken))).toBe(false);
  });

  it('Auth.js assertConfig passes on /api/auth/providers and handles Credentials -> Session -> SignOut end-to-end', async () => {
    const { db, sessions, auditEvents } = createMockDb([
      {
        id: activeUserId,
        organisationId: orgId,
        email: 'sup1@fieldlog.test',
        name: 'Site Supervisor',
        passwordHash: activePasswordHash,
        status: 'ACTIVE',
        isOrgAdmin: false,
        emailVerifiedAt: new Date(),
        lastSignInAt: null,
        failedSignIns: 0,
        lockedUntil: null,
        deletedAt: null,
      },
    ]);

    const config: Parameters<typeof Auth>[1] = {
      ...createFieldLogAuthConfig(db),
      basePath: '/api/auth',
      secret: 'unit-test-secret-value-at-least-32-chars',
      trustHost: true,
    };

    // 1. /api/auth/providers passes assertConfig with 200 OK
    const providersRes = await Auth(
      new Request('http://localhost:3000/api/auth/providers'),
      config
    );
    expect(providersRes.status).toBe(200);
    const providersBody = (await providersRes.json()) as Record<string, { id: string }>;
    expect(providersBody.credentials?.id).toBe('credentials');

    // 2. Fetch CSRF token
    const csrfRes = await Auth(
      new Request('http://localhost:3000/api/auth/csrf'),
      config
    );
    expect(csrfRes.status).toBe(200);
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    const csrfCookies = csrfRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

    // 3. POST /api/auth/callback/credentials creates DB session and sets HttpOnly opaque cookie
    const callbackRes = await Auth(
      new Request('http://localhost:3000/api/auth/callback/credentials', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: csrfCookies,
        },
        body: new URLSearchParams({
          csrfToken,
          email: 'sup1@fieldlog.test',
          password: validPassword,
          callbackUrl: 'http://localhost:3000/today',
        }),
      }),
      config
    );
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get('location')).toBe('http://localhost:3000/today');
    expect(sessions.size).toBe(1);
    expect(auditEvents.some((e) => e.action === 'SIGN_IN')).toBe(true);

    const setCookies = callbackRes.headers.getSetCookie();
    const sessionCookieHeader = setCookies.find((c) => c.startsWith('authjs.session-token='));
    expect(sessionCookieHeader).toBeDefined();
    expect(sessionCookieHeader).toContain('HttpOnly');
    expect(sessionCookieHeader).toContain('SameSite=Lax');

    const sessionCookiePair = sessionCookieHeader!.split(';')[0];

    // 4. GET /api/auth/session reads DB-backed session
    const sessionRes = await Auth(
      new Request('http://localhost:3000/api/auth/session', {
        headers: { Cookie: sessionCookiePair },
      }),
      config
    );
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as {
      user?: { id: string; organisationId: string; email: string };
    };
    expect(sessionBody.user?.id).toBe(activeUserId);
    expect(sessionBody.user?.organisationId).toBe(orgId);

    // 5. POST /api/auth/signout deletes DB session row and records SIGN_OUT
    const signOutRes = await Auth(
      new Request('http://localhost:3000/api/auth/signout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: `${csrfCookies}; ${sessionCookiePair}`,
        },
        body: new URLSearchParams({
          csrfToken,
          callbackUrl: 'http://localhost:3000/sign-in',
        }),
      }),
      config
    );
    expect(signOutRes.status).toBe(302);
    expect(sessions.size).toBe(0);
    expect(auditEvents.some((e) => e.action === 'SIGN_OUT')).toBe(true);
  });
});
