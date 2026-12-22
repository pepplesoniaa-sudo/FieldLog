import type { Adapter, AdapterSession, AdapterUser } from '@auth/core/adapters';
import { sha256Hex } from './crypto';

export interface DbUserRecord {
  id: string;
  organisationId: string;
  email: string;
  name: string;
  status: 'INVITED' | 'ACTIVE' | 'DEACTIVATED';
  isOrgAdmin: boolean;
  emailVerifiedAt: Date | null;
  deletedAt: Date | null;
}

export interface DbSessionRecord {
  sessionToken: string;
  userId: string;
  organisationId: string;
  expires: Date;
  revokedAt: Date | null;
}

export interface AuthAdapterDb {
  user: {
    findUnique(args: { where: { id?: string; email?: string } }): Promise<DbUserRecord | null>;
  };
  session: {
    create(args: {
      data: {
        organisationId: string;
        sessionToken: string;
        userId: string;
        expires: Date;
      };
    }): Promise<DbSessionRecord>;
    findUnique(args: {
      where: { sessionToken: string };
      include?: { user?: boolean };
    }): Promise<(DbSessionRecord & { user?: DbUserRecord }) | null>;
    update(args: {
      where: { sessionToken: string };
      data: { expires?: Date };
    }): Promise<DbSessionRecord>;
    deleteMany(args: { where: { sessionToken?: string; userId?: string } }): Promise<{ count: number }>;
  };
}

export type FieldLogAdapterUser = AdapterUser & {
  organisationId: string;
  isOrgAdmin: boolean;
};

function toAdapterUser(user: DbUserRecord): FieldLogAdapterUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerifiedAt,
    organisationId: user.organisationId,
    isOrgAdmin: user.isOrgAdmin,
  };
}

/**
 * Custom Auth.js database adapter (PRD 7.4, NA2):
 * - Hashes sessionToken with SHA-256 on every read and write.
 * - Populates organisationId from the user when creating Session rows.
 * - Rejects revoked, expired, deactivated, or soft-deleted records.
 */
export function createFieldLogAuthAdapter(db: AuthAdapterDb): Adapter {
  return {
    async getUser(id: string): Promise<AdapterUser | null> {
      const user = await db.user.findUnique({ where: { id } });
      if (!user || user.deletedAt) return null;
      return toAdapterUser(user);
    },

    async getUserByEmail(email: string): Promise<AdapterUser | null> {
      const normalized = email.trim().toLowerCase();
      const user = await db.user.findUnique({ where: { email: normalized } });
      if (!user || user.deletedAt) return null;
      return toAdapterUser(user);
    },

    async createSession(session: {
      sessionToken: string;
      userId: string;
      expires: Date;
    }): Promise<AdapterSession> {
      const user = await db.user.findUnique({ where: { id: session.userId } });
      if (!user || user.deletedAt || user.status !== 'ACTIVE') {
        throw new Error('Cannot create session for missing or inactive user');
      }

      const tokenHash = sha256Hex(session.sessionToken);
      await db.session.create({
        data: {
          organisationId: user.organisationId,
          sessionToken: tokenHash,
          userId: session.userId,
          expires: session.expires,
        },
      });

      return {
        sessionToken: session.sessionToken,
        userId: session.userId,
        expires: session.expires,
      };
    },

    async getSessionAndUser(
      sessionToken: string
    ): Promise<{ session: AdapterSession; user: AdapterUser } | null> {
      const tokenHash = sha256Hex(sessionToken);
      const record = await db.session.findUnique({
        where: { sessionToken: tokenHash },
        include: { user: true },
      });

      if (!record || !record.user) return null;

      if (record.revokedAt !== null) return null;
      if (record.user.deletedAt !== null || record.user.status !== 'ACTIVE') return null;

      if (record.expires.valueOf() <= Date.now()) {
        await db.session.deleteMany({ where: { sessionToken: tokenHash } });
        return null;
      }

      return {
        session: {
          sessionToken,
          userId: record.userId,
          expires: record.expires,
        },
        user: toAdapterUser(record.user),
      };
    },

    async updateSession(
      session: Partial<AdapterSession> & Pick<AdapterSession, 'sessionToken'>
    ): Promise<AdapterSession | null> {
      const tokenHash = sha256Hex(session.sessionToken);
      const existing = await db.session.findUnique({ where: { sessionToken: tokenHash } });
      if (!existing || existing.revokedAt !== null) return null;

      const updated = await db.session.update({
        where: { sessionToken: tokenHash },
        data: {
          ...(session.expires ? { expires: session.expires } : {}),
        },
      });

      return {
        sessionToken: session.sessionToken,
        userId: updated.userId,
        expires: updated.expires,
      };
    },

    async deleteSession(sessionToken: string): Promise<AdapterSession | null> {
      const tokenHash = sha256Hex(sessionToken);
      const existing = await db.session.findUnique({ where: { sessionToken: tokenHash } });
      await db.session.deleteMany({ where: { sessionToken: tokenHash } });

      if (!existing) return null;
      return {
        sessionToken,
        userId: existing.userId,
        expires: existing.expires,
      };
    },
  };
}
