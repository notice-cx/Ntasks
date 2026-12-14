import { useEffect, useState } from 'react';
import { useTasksApi } from '../api/context';

/** The time, refreshed every half minute, so ages on screen move on their own. */
export function useNow(intervalMs = 30_000): number {
  const fixed = useTasksApi().sampleNow;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, fixed]);
  return fixed ?? now;
}
