import { verifyCodeSchema } from '@/lib/validation/auth';
import { emailVerificationTokenHash } from '@/lib/auth/signup';

export const MAX_VERIFY_ATTEMPTS = 3;
export const GENERIC_VERIFY_ERROR = 'Invalid or expired verification code';

export interface VerifyTokenRecord {
  id: string;
  organisationId: string;
  userId: string;
  purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD' | 'INVITE';
  tokenHash: string;
  expiresAt: Date;
  attempts: number;
  usedAt: Date | null;
  createdAt: Date;
}

export interface VerifyUserRecord {
  id: string;
  organisationId: string;
  email: string;
  emailVerifiedAt: Date | null;
  deletedAt: Date | null;
}

export interface VerifyTxDb {
  user: {
    findUnique(args: { where: { email: string } }): Promise<VerifyUserRecord | null>;
    update(args: {
      where: { id: string };
      data: { emailVerifiedAt: Date };
    }): Promise<unknown>;
  };
  emailToken: {
    findFirst(args: {
      where: {
        userId: string;
        purpose: 'VERIFY_EMAIL';
      };
      orderBy: { createdAt: 'desc' };
    }): Promise<VerifyTokenRecord | null>;
    update(args: {
      where: { id: string };
      data: { attempts?: number; usedAt?: Date };
    }): Promise<unknown>;
  };
  auditEvent: {
    create(args: {
      data: {
        organisationId: string;
        action: 'EMAIL_VERIFIED';
        entityType: string;
        entityId: string;
        ipAddress?: string | null;
        requestId?: string | null;
        createdById?: string | null;
      };
    }): Promise<unknown>;
  };
}

export interface VerifyDb extends VerifyTxDb {
  $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
}

export type VerifyEmailResult =
  | {
      ok: false;
      status: 400;
      message: string;
      fieldErrors?: Record<string, string[] | undefined>;
    }
  | {
      ok: true;
      status: 200;
      message: string;
      emailVerifiedAt: string;
    };

/**
 * FR-62 / US-44: Verifies a 6-digit email verification code against EmailToken in PostgreSQL.
 * Enforces 10-minute expiry, 3-attempt limit, single-use usedAt, and writes EMAIL_VERIFIED audit event.
 */
export async function verifyEmailCode(
  db: VerifyDb,
  params: {
    rawBody: unknown;
    ipAddress?: string;
    requestId?: string;
    now?: Date;
  }
): Promise<VerifyEmailResult> {
  const parsed = verifyCodeSchema.safeParse(params.rawBody);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      message: GENERIC_VERIFY_ERROR,
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  const now = params.now ?? new Date();
  const { email, code } = parsed.data;
  const user = await db.user.findUnique({ where: { email } });

  if (!user || user.deletedAt !== null) {
    return { ok: false, status: 400, message: GENERIC_VERIFY_ERROR };
  }

  const token = await db.emailToken.findFirst({
    where: {
      userId: user.id,
      purpose: 'VERIFY_EMAIL',
    },
    orderBy: { createdAt: 'desc' },
  });

  if (
    !token ||
    token.usedAt !== null ||
    token.expiresAt.getTime() <= now.getTime() ||
    token.attempts >= MAX_VERIFY_ATTEMPTS
  ) {
    return { ok: false, status: 400, message: GENERIC_VERIFY_ERROR };
  }

  const expectedHash = emailVerificationTokenHash(user.id, code);
  if (token.tokenHash !== expectedHash) {
    await db.emailToken.update({
      where: { id: token.id },
      data: { attempts: token.attempts + 1 },
    });
    return { ok: false, status: 400, message: GENERIC_VERIFY_ERROR };
  }

  await db.$transaction(async (tx: VerifyTxDb) => {
    await tx.emailToken.update({
      where: { id: token.id },
      data: {
        attempts: token.attempts + 1,
        usedAt: now,
      },
    });

    await tx.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: now },
    });

    await tx.auditEvent.create({
      data: {
        organisationId: user.organisationId,
        action: 'EMAIL_VERIFIED',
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
    status: 200,
    message: 'Email verified successfully. You can now sign in.',
    emailVerifiedAt: now.toISOString(),
  };
}
