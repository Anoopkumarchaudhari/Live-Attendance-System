import { expect, it } from 'vitest';
import { phone } from './phone';

it('reaches the server with nobody signed in', async () => {
  phone.reply = () => ({ body: { ok: true } });
  const { sendResetCode, resetPassword } = await import('../src/api/passwordReset');

  await sendResetCode(' test@example.com ');
  await resetPassword('test@example.com', '123456', 'a-new-password');

  expect(phone.requests).toEqual([
    { path: '/auth/password/forgot', body: { email: 'test@example.com' } },
    { path: '/auth/password/reset', body: { email: 'test@example.com', code: '123456', newPassword: 'a-new-password' } },
  ]);
});
