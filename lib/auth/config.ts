import crypto from 'node:crypto';
import type { AuthConfig } from '@auth/core';
import Credentials from '@auth/core/providers/credentials';
import { prisma } from '@/lib/db/prisma';
import { createFieldLogAuthAdapter, type FieldLogAdapterUser } from '@/lib/auth/adapter';
import {
  extractClientIp,
  SESSION_MAX_AGE_SECONDS,
  SESSION_UPDATE_AGE_SECONDS,
  signInWithPassword,
  type AuthServiceDb,
} from '@/lib/auth/service';

function logAuthEvent(entry: {
  requestId: string;
  userId?: string;
  organisationId?: string;
  route: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}) {
  console.log(
    JSON.stringify({
      ...entry,
      time: new Date().toISOString(),
    })
  );
}

export function createFieldLogAuthConfig(db: AuthServiceDb = prisma): AuthConfig {
  const fieldLogAdapter = createFieldLogAuthAdapter(db);

  return {
    // Auth.js v5 assertConfig forbids strategy: "database" when Credentials is the only provider.
    // We satisfy assertConfig with strategy: "jwt" while overriding encode/decode so the cookie
    // holds only an opaque random session token backed by SHA-256 hashed PostgreSQL Session rows.
    session: {
      strategy: 'jwt' as const,
      maxAge: SESSION_MAX_AGE_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
    },
    pages: {
      signIn: '/sign-in',
    },
    cookies: {
      sessionToken: {
        name:
          process.env.NODE_ENV === 'production'
            ? '__Secure-authjs.session-token'
            : 'authjs.session-token',
        options: {
          httpOnly: true,
          sameSite: 'lax' as const,
          path: '/',
          secure: process.env.NODE_ENV === 'production',
        },
      },
    },
    providers: [
      Credentials({
        name: 'Email and Password',
        credentials: {
          email: { label: 'Email', type: 'email' },
          password: { label: 'Password', type: 'password' },
        },
        async authorize(credentials, request) {
          const requestId = crypto.randomUUID();
          const ipAddress = request ? extractClientIp(request.headers) : '127.0.0.1';

          const result = await signInWithPassword(db, {
            email: credentials?.email,
            password: credentials?.password,
            ipAddress,
            requestId,
          });

          if (!result.ok) {
            logAuthEvent({
              requestId,
              route: '/api/auth/callback/credentials',
              level: 'warn',
              message: 'Sign-in rejected',
            });
            return null;
          }

          logAuthEvent({
            requestId,
            userId: result.user.id,
            organisationId: result.user.organisationId,
            route: '/api/auth/callback/credentials',
            level: 'info',
            message: 'Sign-in succeeded',
          });

          return {
            ...result.user,
            rawSessionToken: result.sessionToken,
          };
        },
      }),
    ],
    callbacks: {
      async jwt({ token, user }) {
        const signedInUser = user as
          | {
              id?: string;
              organisationId?: string;
              isOrgAdmin?: boolean;
              name?: string | null;
              email?: string | null;
              rawSessionToken?: string;
            }
          | undefined;

        if (signedInUser?.rawSessionToken) {
          token.sessionToken = signedInUser.rawSessionToken;
          token.sub = signedInUser.id;
          token.organisationId = signedInUser.organisationId;
          token.isOrgAdmin = signedInUser.isOrgAdmin;
          token.name = signedInUser.name ?? '';
          token.email = signedInUser.email ?? '';
        }
        return token;
      },
      async session({ session, token }) {
        if (session.user && token) {
          Object.assign(session.user, {
            id: typeof token.sub === 'string' ? token.sub : '',
            organisationId:
              typeof token.organisationId === 'string' ? token.organisationId : '',
            isOrgAdmin: Boolean(token.isOrgAdmin),
            name: typeof token.name === 'string' ? token.name : '',
            email: typeof token.email === 'string' ? token.email : '',
          });
        }
        return session;
      },
    },
    jwt: {
      async encode({ token }: { token?: Record<string, unknown> }) {
        return typeof token?.sessionToken === 'string' ? token.sessionToken : '';
      },
      async decode({ token }: { token?: string }) {
        if (!token) return null;
        const result = await fieldLogAdapter.getSessionAndUser?.(token);
        if (!result) return null;

        const { session, user } = result;
        const dbUser = user as FieldLogAdapterUser;

        const refreshThreshold =
          session.expires.valueOf() -
          SESSION_MAX_AGE_SECONDS * 1000 +
          SESSION_UPDATE_AGE_SECONDS * 1000;
        if (refreshThreshold <= Date.now()) {
          await fieldLogAdapter.updateSession?.({
            sessionToken: token,
            expires: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000),
          });
        }

        return {
          sub: dbUser.id,
          name: dbUser.name ?? '',
          email: dbUser.email,
          organisationId: dbUser.organisationId,
          isOrgAdmin: dbUser.isOrgAdmin,
          sessionToken: token,
        };
      },
    },
    events: {
      async signOut(message) {
        if (!('token' in message)) return;
        const token = message.token as
          | { sub?: string; organisationId?: string; sessionToken?: string }
          | null
          | undefined;

        if (token?.sessionToken) {
          await fieldLogAdapter.deleteSession?.(token.sessionToken);
        }

        if (token?.sub && token?.organisationId) {
          const requestId = crypto.randomUUID();
          await db.auditEvent.create({
            data: {
              organisationId: token.organisationId,
              action: 'SIGN_OUT',
              entityType: 'User',
              entityId: token.sub,
              requestId,
              createdById: token.sub,
            },
          });
          logAuthEvent({
            requestId,
            userId: token.sub,
            organisationId: token.organisationId,
            route: '/api/auth/signout',
            level: 'info',
            message: 'Signed out',
          });
        }
      },
    },
  };
}
