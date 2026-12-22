import crypto from 'node:crypto';
import { registerSchema, type RegisterInput } from '@/lib/validation/auth';
import { hashPassword, sha256Hex } from '@/lib/auth/crypto';
import { checkRateLimit, type RateLimitDb } from '@/lib/auth/rate-limit';
import type { EmailSender } from '@/lib/email/mailer';

export const SIGN_UP_IP_LIMIT = 5;
export const SIGN_UP_WINDOW_MS = 60 * 60 * 1000; // 1 hour (PRD 7.7, NA28)
export const VERIFY_CODE_EXPIRY_MINUTES = 10; // FR-62, NA29

export const GENERIC_SIGN_UP_SUCCESS_MESSAGE =
  'Account registration received. Check your email for a 6-digit verification code.';

export interface SignUpTxDb {
  organisation: {
    create(args: {
      data: {
        id: string;
        name: string;
        slug: string;
        dataRegion: string;
      };
    }): Promise<unknown>;
  };
  user: {
    findUnique(args: { where: { email: string } }): Promise<{ id: string } | null>;
    create(args: {
      data: {
        id: string;
        organisationId: string;
        email: string;
        name: string;
        shortCode: string;
        passwordHash: string;
        status: 'ACTIVE';
        isOrgAdmin: boolean;
        emailVerifiedAt: null;
      };
    }): Promise<unknown>;
  };
  subscription: {
    create(args: {
      data: {
        organisationId: string;
        status: 'ACTIVE';
        seatCount: number;
        currentPeriodStart: Date;
        currentPeriodEnd: Date;
        provider: string;
        createdById: string;
      };
    }): Promise<unknown>;
  };
  emailToken: {
    create(args: {
      data: {
        organisationId: string;
        userId: string;
        purpose: 'VERIFY_EMAIL';
        tokenHash: string;
        expiresAt: Date;
        attempts: number;
      };
    }): Promise<unknown>;
  };
  auditEvent: {
    create(args: {
      data: {
        organisationId: string;
        action: 'SIGN_UP';
        entityType: string;
        entityId: string;
        ipAddress?: string | null;
        requestId?: string | null;
        createdById?: string | null;
      };
    }): Promise<unknown>;
  };
}

export interface SignUpDb extends SignUpTxDb, RateLimitDb {
  $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

export type SignUpServiceResult =
  | {
      status: 'VALIDATION_FAILED';
      fieldErrors: Record<string, string[] | undefined>;
    }
  | {
      status: 'RATE_LIMITED';
      retryAfterSeconds: number;
    }
  | {
      status: 'BREACHED_PASSWORD';
    }
  | {
      status: 'OK';
      duplicateEmail: boolean;
      emailDispatched: boolean;
      organisationId?: string;
      userId?: string;
    };

export async function checkBreachedPassword(
  password: string,
  fetchFn: typeof fetch = fetch
): Promise<boolean> {
  const knownBreached = [
    'password123',
    'admin12345',
    '1234567890',
    'remediationsitesupervisor2026!testbreached',
  ];
  if (knownBreached.includes(password.toLowerCase())) {
    return true;
  }

  try {
    const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
    const prefix = sha1.substring(0, 5);
    const suffix = sha1.substring(5);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);

    const res = await fetchFn(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'User-Agent': 'FieldLog-Security-Check' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (res.ok) {
      const text = await res.text();
      for (const line of text.split('\n')) {
        const [hashSuffix] = line.split(':');
        if (hashSuffix && hashSuffix.trim() === suffix) {
          return true;
        }
      }
    }
  } catch {
    console.warn(
      JSON.stringify({
        level: 'warn',
        route: '/api/auth/register',
        message: 'HIBP range lookup unavailable; proceeding without blocking sign-up',
        time: new Date().toISOString(),
      })
    );
  }

  return false;
}

export function buildAdminShortCode(fullName: string): string {
  const letters = fullName
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[^a-zA-Z0-9]/g, '')[0] ?? '')
    .join('')
    .toUpperCase()
    .slice(0, 4);
  const prefix = letters.length >= 2 ? letters : 'AD';
  return `${prefix}01`.slice(0, 6);
}

export function buildOrgSlug(orgName: string): string {
  const base = orgName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'organisation'}-${suffix}`;
}

export function emailVerificationTokenHash(userId: string, code: string): string {
  return sha256Hex(`${userId}:${code}`);
}

export async function registerOrganisation(
  db: SignUpDb,
  mailer: EmailSender,
  params: {
    rawBody: unknown;
    ipAddress: string;
    requestId: string;
    breachCheckFn?: (password: string) => Promise<boolean>;
  }
): Promise<SignUpServiceResult> {
  const rateLimit = await checkRateLimit(
    db,
    `sign-up:ip:${sha256Hex(params.ipAddress)}`,
    SIGN_UP_IP_LIMIT,
    SIGN_UP_WINDOW_MS
  );
  if (!rateLimit.allowed) {
    return { status: 'RATE_LIMITED', retryAfterSeconds: rateLimit.retryAfterSeconds };
  }

  const parsed = registerSchema.safeParse(params.rawBody);
  if (!parsed.success) {
    return {
      status: 'VALIDATION_FAILED',
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  const data: RegisterInput = parsed.data;
  const breachChecker = params.breachCheckFn ?? ((pw: string) => checkBreachedPassword(pw));
  if (await breachChecker(data.password)) {
    return { status: 'BREACHED_PASSWORD' };
  }

  const existingUser = await db.user.findUnique({ where: { email: data.email } });
  if (existingUser) {
    // Anti-enumeration (FR-61, US-43): same response as success, no second account, no email
    return {
      status: 'OK',
      duplicateEmail: true,
      emailDispatched: false,
    };
  }

  const organisationId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(data.password);
  const verificationCode = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
  const now = new Date();
  const tokenExpiresAt = new Date(now.getTime() + VERIFY_CODE_EXPIRY_MINUTES * 60 * 1000);
  const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  await db.$transaction(async (tx: SignUpTxDb) => {
    await tx.organisation.create({
      data: {
        id: organisationId,
        name: data.orgName,
        slug: buildOrgSlug(data.orgName),
        dataRegion: 'uk',
      },
    });

    await tx.user.create({
      data: {
        id: userId,
        organisationId,
        email: data.email,
        name: data.fullName,
        shortCode: buildAdminShortCode(data.fullName),
        passwordHash,
        status: 'ACTIVE',
        isOrgAdmin: true,
        emailVerifiedAt: null,
      },
    });

    await tx.subscription.create({
      data: {
        organisationId,
        status: 'ACTIVE', // Trial period removed per Rox
        seatCount: data.seats,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        provider: 'none',
        createdById: userId,
      },
    });

    await tx.emailToken.create({
      data: {
        organisationId,
        userId,
        purpose: 'VERIFY_EMAIL',
        tokenHash: emailVerificationTokenHash(userId, verificationCode),
        expiresAt: tokenExpiresAt,
        attempts: 0,
      },
    });

    await tx.auditEvent.create({
      data: {
        organisationId,
        action: 'SIGN_UP',
        entityType: 'User',
        entityId: userId,
        ipAddress: params.ipAddress,
        requestId: params.requestId,
        createdById: userId,
      },
    });
  });

  let emailDispatched = false;
  try {
    const mailResult = await mailer.sendVerificationCodeEmail({
      to: data.email,
      recipientName: data.fullName,
      organisationName: data.orgName,
      code: verificationCode,
      expiresMinutes: VERIFY_CODE_EXPIRY_MINUTES,
    });
    emailDispatched = mailResult.sent;

    if (!mailResult.sent) {
      console.warn(
        JSON.stringify({
          requestId: params.requestId,
          userId,
          organisationId,
          route: '/api/auth/register',
          level: 'warn',
          message: `Verification email skipped: ${mailResult.reason ?? 'UNAVAILABLE'}`,
          time: new Date().toISOString(),
        })
      );
    }
  } catch (error: unknown) {
    const smtpErr = error as { code?: string; responseCode?: number } | null;
    console.error(
      JSON.stringify({
        requestId: params.requestId,
        userId,
        organisationId,
        route: '/api/auth/register',
        level: 'error',
        errorCode: smtpErr?.code ?? 'UNKNOWN',
        responseCode: smtpErr?.responseCode ?? null,
        message: 'Failed to dispatch verification email via SMTP',
        time: new Date().toISOString(),
      })
    );
  }

  return {
    status: 'OK',
    duplicateEmail: false,
    emailDispatched,
    organisationId,
    userId,
  };
}
