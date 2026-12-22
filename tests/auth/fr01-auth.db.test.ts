/**
 * FR-01 Database Integration Proof (Phase 1 Week 1: Custom Auth.js Adapter)
 * Run manually by Rox against PostgreSQL (never executed by the coding agent):
 *   npx vitest run tests/auth/fr01-auth.db.test.ts
 */
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { prisma } from '@/lib/db/prisma';
import { createFieldLogAuthAdapter } from '@/lib/auth/adapter';
import { hashPassword, sha256Hex } from '@/lib/auth/crypto';
import { signInWithPassword } from '@/lib/auth/service';

describe('FR-01 DB Integration: Auth.js SHA-256 database session adapter', () => {
  const orgId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const testEmail = `fr01-week1-${orgId.slice(0, 8)}@fieldlog.test`;
  const testPassword = 'FieldLogWeek1Auth2026!';

  beforeAll(async () => {
    const passwordHash = await hashPassword(testPassword);
    await prisma.organisation.create({
      data: {
        id: orgId,
        name: 'FR-01 Auth Proof Org',
        slug: `fr01-auth-${orgId.slice(0, 8)}`,
        dataRegion: 'uk',
      },
    });
    await prisma.user.create({
      data: {
        id: userId,
        organisationId: orgId,
        email: testEmail,
        name: 'Auth Proof Supervisor',
        shortCode: 'AP01',
        passwordHash,
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.session.deleteMany({ where: { organisationId: orgId } });
    await prisma.user.deleteMany({ where: { organisationId: orgId } });
    await prisma.organisation.deleteMany({ where: { id: orgId } });
    await prisma.$disconnect();
  });

  it('proves sign in, read session, revoke, and expire in PostgreSQL', async () => {
    const adapter = createFieldLogAuthAdapter(prisma);

    // 1. Sign in creates hashed session row + SIGN_IN audit event
    const signInResult = await signInWithPassword(prisma, {
      email: testEmail,
      password: testPassword,
      ipAddress: '127.0.0.1',
      requestId: 'week1-proof',
    });
    expect(signInResult.ok).toBe(true);
    if (!signInResult.ok) return;

    const rawRow = await prisma.session.findUnique({
      where: { sessionToken: signInResult.sessionToken },
    });
    expect(rawRow).toBeNull();

    const hashedRow = await prisma.session.findUnique({
      where: { sessionToken: sha256Hex(signInResult.sessionToken) },
    });
    expect(hashedRow).not.toBeNull();
    expect(hashedRow?.organisationId).toBe(orgId);

    // 2. Read session via adapter
    const readBack = await adapter.getSessionAndUser!(signInResult.sessionToken);
    expect(readBack?.user.id).toBe(userId);

    // 3. Revoke session via adapter
    await adapter.deleteSession!(signInResult.sessionToken);
    expect(await adapter.getSessionAndUser!(signInResult.sessionToken)).toBeNull();

    // 4. Expire session via adapter
    const expiredToken = `expired-${crypto.randomUUID()}`;
    await adapter.createSession!({
      sessionToken: expiredToken,
      userId,
      expires: new Date(Date.now() - 5000),
    });
    expect(await adapter.getSessionAndUser!(expiredToken)).toBeNull();
  });
});
