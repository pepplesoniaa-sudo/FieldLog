import { z } from 'zod';
import { generateSessionToken, sha256Hex, verifyPassword } from './crypto';
import type { AuthAdapterDb } from './adapter';

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days (PRD 7.4, NA2)
export const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60; // 24 hours sliding window

export const GENERIC_SIGN_IN_ERROR = 'Email or password is incorrect';

export const signInCredentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().trim().min(1),
});

export interface ServiceUserRecord {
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

export interface AuthTxDb extends AuthAdapterDb {
  user: {
    findUnique(args: { where: { id?: string; email?: string } }): Promise<ServiceUserRecord | null>;
    update(args: {
      where: { id: string };
      data: { lastSignInAt?: Date; failedSignIns?: number };
    }): Promise<ServiceUserRecord>;
  };
  auditEvent: {
    create(args: {
      data: {
        organisationId: string;
        action: 'SIGN_IN' | 'SIGN_OUT';
        entityType: string;
        entityId: string;
        ipAddress?: string | null;
        requestId?: string | null;
        createdById?: string | null;
      };
    }): Promise<unknown>;
  };
}

export interface AuthServiceDb extends AuthTxDb {
  $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

export type SignInResult =
  | {
      ok: true;
      sessionToken: string;
      expires: Date;
      user: {
        id: string;
        organisationId: string;
        email: string;
        name: string;
        isOrgAdmin: boolean;
        emailVerified: Date | null;
      };
    }
  | {
      ok: false;
      message: string;
    };

/**
 * Extracts client IP from x-forwarded-for (first hop), falling back to 127.0.0.1 for local dev.
 */
export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return '127.0.0.1';
}

/**
 * FR-01 / US-01 password authentication:
 * Verifies active user password with argon2id, creates SHA-256 hashed Session row,
 * resets failedSignIns, updates lastSignInAt, and records a SIGN_IN AuditEvent in one transaction.
 */
export async function signInWithPassword(
  db: AuthServiceDb,
  params: {
    email: unknown;
    password: unknown;
    ipAddress?: string;
    requestId?: string;
  }
): Promise<SignInResult> {
  const parsed = signInCredentialsSchema.safeParse({
    email: params.email,
    password: params.password,
  });

  if (!parsed.success) {
    return { ok: false, message: GENERIC_SIGN_IN_ERROR };
  }

  const { email, password } = parsed.data;
  const user = await db.user.findUnique({ where: { email } });

  if (!user || user.deletedAt !== null || user.status !== 'ACTIVE' || !user.passwordHash) {
    return { ok: false, message: GENERIC_SIGN_IN_ERROR };
  }

  const passwordMatches = await verifyPassword(user.passwordHash, password);
  if (!passwordMatches) {
    return { ok: false, message: GENERIC_SIGN_IN_ERROR };
  }

  const rawSessionToken = generateSessionToken();
  const tokenHash = sha256Hex(rawSessionToken);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_MAX_AGE_SECONDS * 1000);

  await db.$transaction(async (tx: AuthTxDb) => {
    await tx.session.create({
      data: {
        organisationId: user.organisationId,
        sessionToken: tokenHash,
        userId: user.id,
        expires,
      },
    });

    await tx.user.update({
      where: { id: user.id },
      data: {
        lastSignInAt: now,
        failedSignIns: 0,
      },
    });

    await tx.auditEvent.create({
      data: {
        organisationId: user.organisationId,
        action: 'SIGN_IN',
        entityType: 'User',
        entityId: user.id,
        ipAddress: params.ipAddress ?? null,
        requestId: params.requestId ?? null,
        createdById: user.id,
      },
    });
  });

  return {
    ok: true,
    sessionToken: rawSessionToken,
    expires,
    user: {
      id: user.id,
      organisationId: user.organisationId,
      email: user.email,
      name: user.name,
      isOrgAdmin: user.isOrgAdmin,
      emailVerified: user.emailVerifiedAt,
    },
  };
}
