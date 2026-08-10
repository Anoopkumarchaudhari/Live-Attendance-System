import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../env.js';

/**
 * Outbound mail. In development with no SMTP_USER configured, messages are logged
 * instead of sent — a dev environment that silently swallows the OTP is worse than
 * one that prints it, and pointing local dev at a real SMTP account means real
 * emails to real addresses during testing.
 */

export interface Mailer {
  send(message: { to: string; subject: string; text: string; html?: string }): Promise<void>;
}

export function createMailer(env: Env, log: (msg: string) => void): Mailer {
  const configured = env.SMTP_USER.length > 0 && env.SMTP_PASSWORD.length > 0;

  if (!configured) {
    return {
      async send({ to, subject, text }) {
        log(`[mail:dev] to=${to} subject=${JSON.stringify(subject)}\n${text}`);
      },
    };
  }

  const transporter: Transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
  });

  return {
    async send({ to, subject, text, html }) {
      await transporter.sendMail({ from: env.SMTP_FROM, to, subject, text, html });
    },
  };
}

/**
 * The OTP body deliberately does not name the company or the action beyond the
 * purpose. Mail is often previewed on a lock screen.
 */
export function otpMessage(code: string, purpose: string, appName: string) {
  const label: Record<string, string> = {
    signup: 'complete your sign-up',
    login: 'sign in',
    password_change: 'change your password',
    email_change: 'change your email address',
  };
  const action = label[purpose] ?? 'continue';

  return {
    subject: `${code} is your ${appName} verification code`,
    text:
      `Your verification code is ${code}.\n\n` +
      `Enter it to ${action}. It expires in 10 minutes and can be used once.\n\n` +
      `If you did not request this, you can ignore this email — no change has been made.`,
  };
}

/**
 * "Somebody signed in to your console" — sent to the OWNER, not the delegate.
 *
 * The visibility half of delegate accounts: the owner does not have to relay a code
 * every morning, and in exchange every sign-in tells them it happened, when, and from
 * what. It names the account rather than asking a question, because there is nothing to
 * approve — if this is unexpected, the action is to turn the account off, and the mail
 * says so rather than leaving them to work it out.
 */
export function delegateSignInMessage(
  name: string,
  username: string,
  device: string,
  appName = 'LiveAttendance',
) {
  return {
    subject: `${name} signed in to your ${appName} console`,
    text:
      `${name} (${username}) just signed in to your ${appName} console.

` +
      `Device: ${device}

` +
      `This account can view the screens you granted it and cannot change anything. ` +
      `If you were not expecting this, open Permissions and turn the account off — ` +
      `that takes effect on their very next request.`,
  };
}

export function approvalRequestMessage(employeeName: string, companyName: string, appName: string) {
  return {
    subject: `${employeeName} has asked to join ${companyName}`,
    text:
      `${employeeName} has requested to join ${companyName} on ${appName}.\n\n` +
      `Open your dashboard to approve or reject the request. They cannot record ` +
      `attendance until you do.`,
  };
}
