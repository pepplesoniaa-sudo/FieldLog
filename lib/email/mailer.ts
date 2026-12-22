import nodemailer from 'nodemailer';

export interface VerificationEmailPayload {
  to: string;
  recipientName: string;
  organisationName: string;
  code: string;
  expiresMinutes: number;
}

export interface EmailSendResult {
  sent: boolean;
  reason?: string;
}

export interface EmailSender {
  sendVerificationCodeEmail(payload: VerificationEmailPayload): Promise<EmailSendResult>;
}

/**
 * Gmail SMTP mailer (AGENTS.md Stack: NA14 testing SMTP in app region).
 * Never logs verification codes, passwords, or email addresses.
 */
export function createSmtpEmailSender(): EmailSender {
  return {
    async sendVerificationCodeEmail(payload: VerificationEmailPayload): Promise<EmailSendResult> {
      const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
      const portRaw = process.env.SMTP_PORT?.trim() || '465';
      const port = Number.parseInt(portRaw, 10) || 465;
      const user = process.env.SMTP_USER?.trim();
      // Google App Passwords are often copied in 4-char space-separated groups; strip whitespace
      const pass = process.env.SMTP_PASS?.replace(/\s+/g, '');
      const from = process.env.SMTP_FROM?.trim() || user;

      if (!user || !pass || !from) {
        return { sent: false, reason: 'SMTP_NOT_CONFIGURED' };
      }

      const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: {
          user,
          pass,
        },
      });

      const subject = 'Your FieldLog verification code';
      const text = [
        `Hello ${payload.recipientName},`,
        '',
        `Use this 6-digit code to verify your email address for ${payload.organisationName} on FieldLog:`,
        '',
        `    ${payload.code}`,
        '',
        `This code expires in ${payload.expiresMinutes} minutes and can only be used once.`,
        'If you did not request this, you can safely ignore this email.',
      ].join('\n');

      const html = `
        <div style="font-family: system-ui, -apple-system, sans-serif; color: #1a1c1e; max-width: 480px; margin: 0 auto; padding: 24px;">
          <h2 style="color: #1b5ead; margin: 0 0 12px 0;">Verify your FieldLog email</h2>
          <p style="margin: 0 0 16px 0; line-height: 1.5;">
            Hello ${escapeHtml(payload.recipientName)}, enter the 6-digit code below to verify your email for
            <strong>${escapeHtml(payload.organisationName)}</strong>:
          </p>
          <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #ecf0ff; color: #001b3d; border-radius: 8px; text-align: center; margin-bottom: 16px;">
            ${escapeHtml(payload.code)}
          </div>
          <p style="font-size: 13px; color: #42474e; margin: 0;">
            This code expires in ${payload.expiresMinutes} minutes and allows up to 3 attempts.
          </p>
        </div>
      `;

      await transporter.sendMail({
        from,
        to: payload.to,
        subject,
        text,
        html,
      });

      return { sent: true };
    },
  };
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
