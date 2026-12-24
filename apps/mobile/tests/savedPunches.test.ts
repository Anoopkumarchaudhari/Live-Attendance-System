import { describe, expect, it } from 'vitest';
import { accepted, OFFICE, refreshed, refusal, sentPunches, signIn, user } from './fixtures';
import { phone } from './phone';

const punch = (direction: 'in' | 'out', hoursAgo: number) => ({
  direction,
  clientEventId: crypto.randomUUID(),
  punchedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  coords: { ...OFFICE, accuracy: 10 },
});
const load = async () => ({
  ...(await import('../src/punch/outbox')),
  ...(await import('../src/auto/attempt')),
});
/** Automatic check-in is OFF in all of these: nothing turned it on. */
const server = (reply: () => { status?: number; body: unknown }) => (path: string) =>
  path === '/auth/refresh' ? refreshed : reply();

describe('punches saved with no signal', () => {
  it('are sent in order with the app closed and automatic check-in off', async () => {
    signIn();
    const app = await load();
    await app.enqueue(punch('out', 1), user.id);
    await app.enqueue(punch('in', 9), user.id);
    phone.reply = server(() => accepted);

    await app.sendSavedPunches();

    expect(sentPunches()).toEqual(['/attendance/check-in', '/attendance/check-out']);
    expect(app.outbox.getSnapshot().entries).toEqual([]);
  });

  it('stay on the phone while there is still no signal', async () => {
    signIn();
    const app = await load();
    await app.enqueue(punch('in', 1), user.id);
    await app.sendSavedPunches();
    expect(app.outbox.getSnapshot().entries).toHaveLength(1);
    expect(phone.notifications).toEqual([]);
  });

  it('say once when the server needs a late reason', async () => {
    signIn();
    const app = await load();
    await app.enqueue(punch('in', 1), user.id);
    phone.reply = server(() => refusal('LATE_REASON_REQUIRED'));
    await Promise.all([app.sendSavedPunches(), app.sendSavedPunches()]);
    await app.sendSavedPunches();
    expect(phone.notifications).toEqual(['Your check-in needs a reason']);
  });

  it('are sent without the reason once the server no longer refuses for it', async () => {
    signIn();
    const app = await load();
    await app.enqueue(punch('in', 1), user.id);
    phone.reply = server(() => refusal('LATE_REASON_REQUIRED'));
    await app.sendSavedPunches();
    expect(app.outbox.getSnapshot().entries).toHaveLength(1);
    phone.reply = server(() => accepted);
    await app.flush(user.id);
    expect(app.outbox.getSnapshot().entries).toEqual([]);
  });

  it('are never sent for the next person on a shared phone', async () => {
    signIn();
    const app = await load();
    await app.enqueue(punch('in', 1), 'somebody-else');
    phone.reply = server(() => accepted);
    await app.sendSavedPunches();
    expect(phone.requests).toEqual([]);
  });

  it('keep the sending task on only while something waits', async () => {
    const { keepQueueTask, QUEUE_TASK } = await import('../src/auto/registration');
    await keepQueueTask(true);
    expect(phone.tasks.has(QUEUE_TASK)).toBe(true);
    await Promise.all([keepQueueTask(true), keepQueueTask(false)]);
    expect(phone.tasks.has(QUEUE_TASK)).toBe(false);
  });
});

describe('a phone with no space left', () => {
  it('says the punch was not saved, and keeps what was there before', async () => {
    const app = await load();
    const first = punch('in', 9);
    await app.enqueue(first, user.id);
    phone.diskFull = true;
    await expect(app.enqueue(punch('out', 1), user.id)).rejects.toThrow('NOT saved');
    expect(app.outbox.getSnapshot().entries.map((e) => e.clientEventId)).toEqual([first.clientEventId]);
  });
});
