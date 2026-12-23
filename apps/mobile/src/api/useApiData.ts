import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { api } from './client';

/**
 * Coming back to a screen reads it again when what it shows is older than this, so the
 * Dashboard knows about a check-in made on Live a moment ago (VIS-006) without a read on
 * every quick tab switch.
 */
const FRESH_MS = 30_000;

/**
 * GET a path and keep the result. A failed reload keeps the last good data on screen
 * next to the error, so losing signal for a moment doesn't blank the day.
 */
export function useApiData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  /** When `loadedPath` was last read successfully. */
  const loadedAt = useRef(0);
  const loadedPath = useRef<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<T>(path);
      if (!alive.current) return;
      setData(result);
      setError(null);
      loadedAt.current = Date.now();
      loadedPath.current = path;
    } catch (err) {
      if (alive.current) setError(err);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // When the screen is first shown, when it comes back into view with stale data, and
  // at once when the path changes (another month).
  useFocusEffect(
    useCallback(() => {
      if (loadedPath.current !== path || Date.now() - loadedAt.current > FRESH_MS) void reload();
    }, [path, reload]),
  );

  return { data, error, loading, reload };
}
