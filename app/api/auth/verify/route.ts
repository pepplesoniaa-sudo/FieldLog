import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { extractClientIp } from '@/lib/auth/service';
import { verifyEmailCode } from '@/lib/auth/verify';

/**
 * FR-62 / US-44: POST /api/auth/verify
 * Validates the 6-digit email verification code against SHA-256 hashed EmailToken rows.
 * Enforces 10-minute expiry, max 3 wrong attempts, single-use consumption, and writes EMAIL_VERIFIED audit event.
 */
export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID();
  const ipAddress = extractClientIp(req.headers);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid or expired verification code', message: 'Invalid or expired verification code' },
      { status: 400, headers: { 'X-Request-Id': requestId } }
    );
  }

  try {
    const result = await verifyEmailCode(prisma, {
      rawBody,
      ipAddress,
      requestId,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          status: 'VERIFICATION_FAILED',
          message: result.message,
          ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}),
        },
        { status: 400, headers: { 'X-Request-Id': requestId } }
      );
    }

    return NextResponse.json(
      {
        status: 'VERIFICATION_SUCCESS',
        message: result.message,
        emailVerifiedAt: result.emailVerifiedAt,
      },
      { status: 200, headers: { 'X-Request-Id': requestId } }
    );
  } catch (error: unknown) {
    console.error(
      JSON.stringify({
        requestId,
        route: '/api/auth/verify',
        level: 'error',
        message: error instanceof Error ? error.name : 'Verification error',
        time: new Date().toISOString(),
      })
    );
    return NextResponse.json(
      {
        error: 'Internal Server Error',
        message: 'Unable to verify email right now. Please try again later.',
      },
      { status: 500, headers: { 'X-Request-Id': requestId } }
    );
  }
}
