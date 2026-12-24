import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { NativeLoginResponse, type SessionUser } from '@liveattendance/shared';
import { publicApi, refreshSession, session } from '../api/client';
import { endsSession, isOffline } from '../api/errors';
import { keepTrying } from '../api/recover';
import { turnAutoOff } from '../auto/setup';
import { storage } from './storage';

/**
 * Who is signed in on this phone, and the four things that change it.
 *
 *   loading      reading secure storage and restoring the session at launch
 *   signedOut    no session: the sign-in screen
 *   unreachable  a stored session, no signal, and no remembered account to show
 *   signedIn     `offline` when the account came from storage because the server
 *                couldn't be reached. The app still opens, and the next request tries
 *                again.
 */
export type SessionState =
  | { kind: 'loading' }
  | { kind: 'signedOut' }
  | { kind: 'unreachable' }
  | { kind: 'signedIn'; user: SessionUser; offline: boolean };

interface SessionApi {
  state: SessionState;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Re-reads the account, e.g. "Check again" on the pending screen. */
  reload(): Promise<void>;
}

const Ctx = createContext<SessionApi | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ kind: 'loading' });

  /** Goes up at sign-in and sign-out: a restore begun before then has nothing to say. */
  const turn = useRef(0);

  /**
   * Restores the session from storage. Used at launch and by "Try again".
   *
   * A remembered account opens the app AT ONCE, and the server is asked behind it: waiting
   * for the answer first made every launch as slow as the signal. Nothing is trusted that
   * was not before: each request still needs the session, and one the server has ended
   * goes to sign-in as soon as it says so.
   */
  const restore = useCallback(async () => {
    const mine = turn.current;
    const [refreshToken, deviceToken, cached] = await Promise.all([
      storage.getRefreshToken(),
      storage.getDeviceToken(),
      storage.getUser(),
    ]);
    if (mine !== turn.current) return;
    session.setDeviceToken(deviceToken);
    if (!refreshToken) {
      setState({ kind: 'signedOut' });
      return;
    }
    // Not over an open app: a retry must not hide "Offline" before the server has answered.
    if (cached) setState((now) => (now.kind === 'signedIn' ? now : { kind: 'signedIn', user: cached, offline: false }));
    try {
      const result = await refreshSession('me');
      if (!result.me) throw new Error('refresh answered without the account');
      if (mine !== turn.current) return;
      await storage.setUser(result.me.user);
      setState({ kind: 'signedIn', user: result.me.user, offline: false });
    } catch (err) {
      if (mine !== turn.current) return;
      if (endsSession(err)) {
        // Ended by the server (VIS-015): automatic check-in stops too, as on Sign out.
        void turnAutoOff().catch(() => undefined);
        setState({ kind: 'signedOut' });
      } else if (cached) {
        // No signal, or the server is having a bad moment: open with the account we
        // remember rather than throwing the person out.
        setState({ kind: 'signedIn', user: cached, offline: isOffline(err) });
      } else {
        setState({ kind: 'unreachable' });
      }
    }
  }, []);

  useEffect(() => {
    // A refresh anywhere in the app that proves the session is over lands here.
    session.onEnded(() => {
      void turnAutoOff().catch(() => undefined);
      setState({ kind: 'signedOut' });
    });
    void restore();
    return () => session.onEnded(null);
  }, [restore]);

  // Opened without the server: ask again until it answers, and "Offline" goes by itself.
  const cutOff = state.kind === 'unreachable' || (state.kind === 'signedIn' && state.offline);
  useEffect(() => (cutOff ? keepTrying(restore) : undefined), [cutOff, restore]);

  const signIn = useCallback(async (email: string, password: string) => {
    const raw = await publicApi<unknown>('/auth/login/employee', {
      method: 'POST',
      body: { email: email.trim(), password },
    });
    const result = NativeLoginResponse.parse(raw);
    turn.current += 1;
    session.change();
    session.setAccessToken(result.accessToken);
    session.setDeviceToken(result.deviceToken);
    await Promise.all([
      storage.setRefreshToken(result.refreshToken),
      storage.setDeviceToken(result.deviceToken),
      storage.setUser(result.user),
    ]);
    setState({ kind: 'signedIn', user: result.user, offline: false });
  }, []);

  const signOut = useCallback(async () => {
    turn.current += 1;
    session.change();
    const refreshToken = await storage.getRefreshToken();
    // Revoked on the server when it can be reached. Never blocks signing out: a person
    // who taps Sign out is signed out on this phone either way.
    if (refreshToken) {
      await publicApi('/auth/logout', { method: 'POST', body: { refreshToken } }).catch(
        () => undefined,
      );
    }
    // Automatic check-in is this person's choice on this phone: it stops with them, so the
    // next person to sign in starts with it off (and the background stops waking).
    await turnAutoOff().catch(() => undefined);
    session.change();
    await storage.clearSession();
    setState({ kind: 'signedOut' });
  }, []);

  const reload = useCallback(async () => {
    const result = await refreshSession('me');
    if (result.me) {
      await storage.setUser(result.me.user);
      setState({ kind: 'signedIn', user: result.me.user, offline: false });
    }
  }, []);

  const value = useMemo<SessionApi>(
    () => ({
      state,
      signIn,
      signOut,
      reload: async () => {
        // "Try again" from the unreachable screen goes through a full restore.
        if (state.kind === 'unreachable') {
          setState({ kind: 'loading' });
          await restore();
          return;
        }
        await reload();
      },
    }),
    [state, signIn, signOut, reload, restore],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}

/** The signed-in account. Only for screens behind the signed-in guard. */
export function useUser(): SessionUser {
  const { state } = useSession();
  if (state.kind !== 'signedIn') throw new Error('useUser while not signed in');
  return state.user;
}
