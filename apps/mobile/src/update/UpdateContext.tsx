import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { AppVersionResponse } from '@liveattendance/shared';
import { publicApi, session } from '../api/client';
import { BUILD, PLATFORM } from './build';
import { InstallError, installRelease } from './install';

/**
 * "Update now": apps/mobile/DEVELOPMENT.md, phase 2.
 *
 *   none      up to date, or nothing published
 *   optional  a newer build exists. Today shows a card with Update now / Later. It is
 *             never shown in the middle of a punch.
 *   required  this build is older than the API accepts. The whole app is replaced by
 *             the update screen, which still links to the website, so nobody loses a
 *             day's attendance to a failed download.
 */
type Release = NonNullable<AppVersionResponse['latest']>;

export type UpdateState =
  | { kind: 'none' }
  | { kind: 'optional'; release: Release }
  | { kind: 'required'; release: Release | null };

export type InstallState =
  | { kind: 'idle' }
  | { kind: 'downloading'; fraction: number }
  | { kind: 'failed'; message: string };

interface UpdateApi {
  state: UpdateState;
  install: InstallState;
  /** `force` from Profile's "Check for updates"; otherwise at most every CHECK_EVERY_MS. */
  check(force?: boolean): Promise<UpdateState>;
  startInstall(): Promise<void>;
  /** "Later": the optional card stays hidden for SNOOZE_MS for this build. */
  later(): Promise<void>;
}

const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;
const SNOOZE_MS = 24 * 60 * 60 * 1000;
const SNOOZE_KEY = 'vision.updateLater';

const Ctx = createContext<UpdateApi | null>(null);

function decide(answer: AppVersionResponse, minimumOverride: number, snoozed: { code: number; until: number } | null): UpdateState {
  // A phone that can't name its own build (a development client) is never forced.
  if (BUILD === 0) return { kind: 'none' };
  const minimum = Math.max(answer.minimumVersionCode, minimumOverride);
  if (BUILD < minimum) return { kind: 'required', release: answer.latest };
  const latest = answer.latest;
  if (latest && latest.versionCode > BUILD) {
    const hidden = snoozed && snoozed.code === latest.versionCode && Date.now() < snoozed.until;
    return hidden ? { kind: 'none' } : { kind: 'optional', release: latest };
  }
  return { kind: 'none' };
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<UpdateState>({ kind: 'none' });
  const [install, setInstall] = useState<InstallState>({ kind: 'idle' });
  const lastCheck = useRef(0);
  const lastAnswer = useRef<AppVersionResponse | null>(null);
  /** The highest minimum any response has carried, so a version check can't lower it. */
  const minimumHeard = useRef(0);

  const readSnooze = async () => {
    const raw = await SecureStore.getItemAsync(SNOOZE_KEY).catch(() => null);
    const [code, until] = (raw ?? '').split(':').map(Number);
    return code && until ? { code, until } : null;
  };

  const check = useCallback(async (force = false): Promise<UpdateState> => {
    if (!force && lastAnswer.current && Date.now() - lastCheck.current < CHECK_EVERY_MS) {
      const next = decide(lastAnswer.current, minimumHeard.current, await readSnooze());
      setState(next);
      return next;
    }
    try {
      const answer = AppVersionResponse.parse(await publicApi<unknown>(`/app/version?platform=${PLATFORM}`));
      lastAnswer.current = answer;
      lastCheck.current = Date.now();
      // An asked-for check ignores "Later": the person wants to know, so it must not say
      // "up to date" about a build they only postponed.
      const next = decide(answer, minimumHeard.current, force ? null : await readSnooze());
      setState(next);
      return next;
    } catch {
      // No signal: say nothing now and ask again next time. An update prompt is never
      // worth an error message.
      return state;
    }
  }, [state]);

  // At launch, and every time the app comes back to the screen.
  useEffect(() => {
    void check();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void check();
    });
    return () => sub.remove();
    // Once: later checks go through the listener, and `check` reads refs for the rest.
  }, []);

  // The minimum carried by every API response.
  useEffect(() => {
    session.onMinimumVersion((minimum) => {
      if (minimum <= minimumHeard.current) return;
      minimumHeard.current = minimum;
      if (BUILD !== 0 && BUILD < minimum) void check(true);
    });
    return () => session.onMinimumVersion(null);
  }, [check]);

  const startInstall = useCallback(async () => {
    let target = state.kind === 'none' ? null : state.release;
    if (!target) {
      // Required, but the check that says what to install hasn't answered yet.
      const fresh = await check(true);
      target = fresh.kind === 'none' ? null : fresh.release;
    }
    if (!target) {
      setInstall({ kind: 'failed', message: 'Could not find the update. Check your internet connection and try again.' });
      return;
    }
    setInstall({ kind: 'downloading', fraction: 0 });
    try {
      await installRelease(target, (fraction) => setInstall({ kind: 'downloading', fraction }));
      setInstall({ kind: 'idle' });
    } catch (err) {
      setInstall({
        kind: 'failed',
        message: err instanceof InstallError ? err.message : 'The update could not be installed. Try again.',
      });
    }
  }, [state, check]);

  const later = useCallback(async () => {
    if (state.kind !== 'optional') return;
    await SecureStore.setItemAsync(SNOOZE_KEY, `${state.release.versionCode}:${Date.now() + SNOOZE_MS}`).catch(() => undefined);
    setState({ kind: 'none' });
  }, [state]);

  const value = useMemo(() => ({ state, install, check, startInstall, later }), [state, install, check, startInstall, later]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUpdate(): UpdateApi {
  const value = useContext(Ctx);
  if (!value) throw new Error('useUpdate outside UpdateProvider');
  return value;
}
