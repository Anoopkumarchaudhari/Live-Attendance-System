import { publicApi } from './client';

/**
 * Forgot password. publicApi, not api: the person is usually signed OUT, and api() would
 * stop at "Sign in to continue." without asking the server.
 */
export function sendResetCode(email: string): Promise<unknown> {
  return publicApi('/auth/password/forgot', { method: 'POST', body: { email: email.trim() } });
}

export function resetPassword(email: string, code: string, newPassword: string): Promise<unknown> {
  return publicApi('/auth/password/reset', {
    method: 'POST',
    body: { email: email.trim(), code: code.trim(), newPassword },
  });
}
