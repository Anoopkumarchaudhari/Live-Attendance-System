import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { answers } from './answers';
import { api } from './client';
import { isRetryable } from './errors';
import { keepTrying } from './recover';

/**
 * Coming back to a screen reads it again when what it shows is older than this, so the
 * Dashboard knows about a check-in made on Live a moment ago (VIS-006) without a read on
 * every quick tab switch.
 */
const FRESH_MS = 30_000;

interface Answer<T> {
  path: string;
  data: T | null;
  error: unknown;
}

/**
 * GET a path and keep the result. A failed reload keeps the last good data on screen
 * next to the error, so losing signal for a moment doesn't blank the day.
 *
 * An answer belongs to the path it was asked for: another month never shows this month's
 * figures, however late an answer arrives.
 *
 * `keep`: open with the last answer kept on the phone (answers.ts), then bring it up to
 * date. For screens that only show things; never for Live, which decides from the day.
 *
 * After no signal or a server fault it asks again by itself while the screen is in view.
 */
export function useApiData<T>(path: string, { keep = false }: { keep?: boolean } = {}) {
  const blank = (): Answer<T> => ({
    path,
    data: keep ? ((answers.peek(path) as T | undefined) ?? null) : null,
    error: null,
  });
  const [answer, setAnswer] = useState<Answer<T>>(blank);
  const [asking, setAsking] = useState<string | null>(path);
  const shown = answer.path === path ? answer : blank();
  const alive = useRef(true);
  const wanted = useRef(path);
  wanted.current = path;
  /** When `loadedPath` was last read successfully. */
  const loadedAt = useRef(0);
  const loadedPath = useRef<string | null>(null);
  /** Only the newest read is shown: one that hung through an outage must not bring the error back. */
  const turn = useRef(0);

  const read = useCallback(async () => {
    const mine = ++turn.current;
    const current = () => alive.current && wanted.current === path && turn.current === mine;
    const person = answers.person();
    try {
      const data = await api<T>(path);
      if (keep) void answers.keep(path, data, person);
      if (!current()) return;
      setAnswer({ path, data, error: null });
      loadedAt.current = Date.now();
      loadedPath.current = path;
    } catch (error) {
      if (current()) setAnswer((last) => ({ path, data: last.path === path ? last.data : null, error }));
    } finally {
      if (current()) setAsking(null);
    }
  }, [path, keep]);
  const reload = useCallback(() => {
    setAsking(path);
    return read();
  }, [path, read]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!keep) return;
    void answers.read(path).then((data) => {
      if (data === undefined || !alive.current || wanted.current !== path) return;
      // Only to fill a gap: whatever the server has said since is newer.
      setAnswer((last) =>
        last.path === path && last.data !== null
          ? last
          : { path, data: data as T, error: last.path === path ? last.error : null },
      );
    });
  }, [path, keep]);

  // When the screen is first shown, when it comes back into view with stale data, and
  // at once when the path changes (another month).
  useFocusEffect(
    useCallback(() => {
      if (loadedPath.current !== path || Date.now() - loadedAt.current > FRESH_MS) void reload();
    }, [path, reload]),
  );

  // Without the spinner of `reload`: nobody asked for it.
  const failing = shown.error !== null && isRetryable(shown.error);
  useFocusEffect(useCallback(() => (failing ? keepTrying(read) : undefined), [failing, read]));

  // Just changed to another path: the effect above is about to ask, so it is loading now.
  const loading = asking === path || (shown.data === null && shown.error === null);
  return { data: shown.data, error: shown.error, loading, reload };
}
