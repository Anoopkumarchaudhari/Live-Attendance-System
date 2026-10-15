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
  /** The address the account signs in with — what the owner sees on Permissions. */
  email: string,
  device: string,
  appName = 'LiveAttendance',
) {
  return {
    subject: `${name} signed in to your ${appName} console`,
    text:
      `${name} (${email}) just signed in to your ${appName} console.

` +
      `Device: ${device}

` +
      `This account can open only the screens you granted it, and change things only ` +
      `on the ones you gave it change access to — each change is recorded under its ` +
      `name. If you were not expecting this, open Permissions and turn the account ` +
      `off — that takes effect on their very next request.`,
  };
}

/**
 * "Your sign-in email was changed" — sent to the OLD address, after the fact.
 *
 * The change itself is proved by the password and by a code at the NEW address; neither
 * of those tells the person who owns the old mailbox that anything happened. If the
 * change was theirs this is a receipt. If it was not, it is the only notice they will
 * ever get, and it arrives at the one address the attacker does not control.
 *
 * The new address is named in full: the reader is the account holder, and "changed to
 * something" is no help to somebody deciding whether they did it.
 */
export function emailChangedMessage(newEmail: string, appName = 'LiveAttendance') {
  return {
    subject: `Your ${appName} sign-in email was changed`,
    text:
      `The email address you sign in to ${appName} with was changed to ${newEmail}.\n\n` +
      `From now on, sign-in codes are sent there and not to this address.\n\n` +
      `If you made this change, there is nothing to do. If you did not, somebody else ` +
      `has your password: contact support straight away.`,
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
