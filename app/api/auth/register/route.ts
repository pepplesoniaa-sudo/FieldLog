import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { extractClientIp } from '@/lib/auth/service';
import { createSmtpEmailSender } from '@/lib/email/mailer';
import {
  GENERIC_SIGN_UP_SUCCESS_MESSAGE,
  registerOrganisation,
} from '@/lib/auth/signup';

/**
 * FR-61 & FR-62 Server Boundary: POST /api/auth/register
 * - Persistent RateLimitCounter (5 / hour / IP)
 * - Zod validation + HIBP k-anonymity breached-password check
 * - Single transaction: Organisation, admin User (argon2id), Subscription, EmailToken (SHA-256), AuditEvent
 * - Anti-enumeration: duplicate email returns identical 201 response with no second account or email
 * - Sends 6-digit verification code via Gmail SMTP (never returns or logs the plain-text code)
 */
export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID();
  const clientIp = extractClientIp(req.headers);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      {
        error: 'Bad Request',
        message: 'Malformed JSON payload.',
      },
      { status: 400, headers: { 'X-Request-Id': requestId } }
    );
  }

  try {
    const result = await registerOrganisation(prisma, createSmtpEmailSender(), {
      rawBody,
      ipAddress: clientIp,
      requestId,
    });

    if (result.status === 'RATE_LIMITED') {
      return NextResponse.json(
        {
          error: 'Too Many Requests',
          message: 'Registration rate limit exceeded. Maximum 5 signups per hour per IP.',
          retryAfter: result.retryAfterSeconds,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(result.retryAfterSeconds),
            'X-Request-Id': requestId,
          },
        }
      );
    }

    if (result.status === 'VALIDATION_FAILED') {
      return NextResponse.json(
        {
          status: 'VALIDATION_FAILED',
          error: 'Validation failed at server boundary',
          message: 'One or more fields failed server validation requirements.',
          fieldErrors: result.fieldErrors,
        },
        { status: 400, headers: { 'X-Request-Id': requestId } }
      );
    }

    if (result.status === 'BREACHED_PASSWORD') {
      return NextResponse.json(
        {
          status: 'BREACHED_PASSWORD_REJECTED',
          error: 'Security Warning',
          message:
            'This password has appeared in a known public data breach. Please choose a different, unique password.',
          fieldErrors: {
            password: ['Please choose a password that has not appeared in a known data breach.'],
          },
        },
        { status: 400, headers: { 'X-Request-Id': requestId } }
      );
    }

    console.log(
      JSON.stringify({
        requestId,
        userId: result.userId,
        organisationId: result.organisationId,
        route: '/api/auth/register',
        level: 'info',
        message: result.duplicateEmail
          ? 'Duplicate sign-up request suppressed without disclosure'
          : 'Organisation registration recorded',
        time: new Date().toISOString(),
      })
    );

    return NextResponse.json(
      {
        status: 'REGISTRATION_SUCCESS',
        message: GENERIC_SIGN_UP_SUCCESS_MESSAGE,
      },
      { status: 201, headers: { 'X-Request-Id': requestId } }
    );
  } catch (error: unknown) {
    console.error(
      JSON.stringify({
        requestId,
        route: '/api/auth/register',
        level: 'error',
        message: error instanceof Error ? error.name : 'Registration error',
        time: new Date().toISOString(),
      })
    );
    return NextResponse.json(
      {
        error: 'Internal Server Error',
        message: 'Unable to complete registration right now. Please try again later.',
      },
      { status: 500, headers: { 'X-Request-Id': requestId } }
    );
  }
}
