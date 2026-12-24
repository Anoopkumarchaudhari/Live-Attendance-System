import { describe, expect, it } from 'vitest';
import { accepted, OFFICE, refreshed, signIn, user } from './fixtures';
import { phone } from './phone';

describe('a punch waiting on a phone that stops background apps', () => {
  it('is reminded of by the phone itself, and no longer once it is sent', async () => {
    signIn();
    const { keepQueueTask } = await import('../src/auto/registration');
    const { enqueue } = await import('../src/punch/outbox');
    const { sendSavedPunches } = await import('../src/auto/attempt');
    await enqueue(
      { direction: 'in', clientEventId: crypto.randomUUID(), punchedAt: new Date().toISOString(), coords: { ...OFFICE, accuracy: 10 } },
      user.id,
    );
    await keepQueueTask(true);
    const hours = [...phone.scheduled.values()].map((at) => Math.round((at.getTime() - Date.now()) / 3_600_000));
    expect(hours).toEqual([2, 12]);

    await sendSavedPunches();
    expect(phone.scheduled.size).toBe(2);

    phone.reply = (path) => (path === '/auth/refresh' ? refreshed : accepted);
    await sendSavedPunches();
    expect(phone.scheduled.size).toBe(0);
  });
});

describe('Run in background', () => {
  const ASK = 'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS';

  it("asks Android, then opens the maker's own page, whichever this version has", async () => {
    phone.noPage = (page) => page.startsWith('com.oplus');
    const { allowBackground } = await import('../src/ui/BackgroundRow');
    await allowBackground('app');
    expect(phone.opened).toEqual([ASK, 'com.coloros.safecenter.startupapp.StartupAppListActivity']);
  });

  it('ends on the app settings when none of them exists', async () => {
    phone.noPage = () => true;
    const { allowBackground } = await import('../src/ui/BackgroundRow');
    await allowBackground('app');
    expect(phone.opened).toEqual(['app settings']);
  });
});
