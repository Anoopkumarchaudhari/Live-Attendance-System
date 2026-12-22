import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './client';

/**
 * GET a path and keep the result. A failed reload keeps the last good data on screen
 * next to the error, so losing signal for a moment doesn't blank the day.
 */
export function useApiData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api<T>(path);
      if (!alive.current) return;
      setData(result);
      setError(null);
    } catch (err) {
      if (alive.current) setError(err);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  return { data, error, loading, reload };
}
