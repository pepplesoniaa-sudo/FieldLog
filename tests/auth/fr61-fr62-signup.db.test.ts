/**
 * FR-61 & FR-62 PostgreSQL Integration Test
 * Run manually by Rox against PostgreSQL (never executed by the coding agent):
 *   npx vitest run tests/auth/fr61-fr62-signup.db.test.ts
 */
import { describe, expect, it, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { prisma } from '@/lib/db/prisma';
import { registerOrganisation } from '@/lib/auth/signup';
import { verifyEmailCode } from '@/lib/auth/verify';
import type { EmailSender } from '@/lib/email/mailer';
import { sha256Hex } from '@/lib/auth/crypto';

describe('FR-61 & FR-62 DB Integration: Sign-up, EmailToken, and Verify', () => {
  const testRunId = crypto.randomUUID().slice(0, 8);
  const testEmail = `fr61-db-${testRunId}@fieldlog.test`;
  const testIp = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  let createdOrgId: string | undefined;

  afterAll(async () => {
    if (createdOrgId) {
      await prisma.auditEvent.deleteMany({ where: { organisationId: createdOrgId } });
      await prisma.emailToken.deleteMany({ where: { organisationId: createdOrgId } });
      await prisma.subscription.deleteMany({ where: { organisationId: createdOrgId } });
      await prisma.user.deleteMany({ where: { organisationId: createdOrgId } });
      await prisma.organisation.deleteMany({ where: { id: createdOrgId } });
    }
    await prisma.rateLimitCounter.deleteMany({
      where: { key: `sign-up:ip:${sha256Hex(testIp)}` },
    });
    await prisma.$disconnect();
  });

  it('persists Organisation, User, Subscription, EmailToken, and verifies code in PostgreSQL', async () => {
    let capturedCode = '';
    const fakeMailer: EmailSender = {
      async sendVerificationCodeEmail(payload) {
        capturedCode = payload.code;
        return { sent: true };
      },
    };

    const reg = await registerOrganisation(prisma, fakeMailer, {
      rawBody: {
        fullName: 'Rox Integration',
        orgName: `FieldLog Integration ${testRunId}`,
        email: testEmail,
        password: 'IntegrationPassword2026!Safe',
        seats: 3,
        acceptTerms: true,
      },
      ipAddress: testIp,
      requestId: `db-req-${testRunId}`,
      breachCheckFn: async () => false,
    });

    expect(reg.status).toBe('OK');
    if (reg.status !== 'OK') return;
    createdOrgId = reg.organisationId;
    expect(capturedCode).toMatch(/^\d{6}$/);

    const verifyRes = await verifyEmailCode(prisma, {
      rawBody: { email: testEmail, code: capturedCode },
      ipAddress: testIp,
      requestId: `db-verify-${testRunId}`,
    });
    expect(verifyRes.ok).toBe(true);

    const updatedUser = await prisma.user.findUnique({ where: { email: testEmail } });
    expect(updatedUser?.emailVerifiedAt).not.toBeNull();
  });
});
