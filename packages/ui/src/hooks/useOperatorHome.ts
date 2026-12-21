import type { HomeAsk, HomePage } from '@ntasks/domain';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { retryRead } from '../api/client';
import { useTasksApi } from '../api/context';
import { useNow } from './useNow';
import { OPERATOR_HOME_KEY, useAnswerHides } from './useTasks';
import { useWorkspace } from './useWorkspace';

const NO_ASKS: readonly HomeAsk[] = [];

// Home is a workspace summary. Keep its visible refresh slower than the task feed.
export const HOME_POLL_MS = 3 * 60_000;

// Goal revisions and measurements have their own history outside the task feed.
// React Query pauses these reads in hidden tabs.
export function planningRefresh({ state }: { state: { error: unknown } }) {
  return state.error === null || retryRead(0, state.error) ? HOME_POLL_MS : false;
}

/** The sidebar keeps the shared Home response current across routes. */
export function useOperatorHome({
  enabled = true,
  keepFresh = false,
}: { enabled?: boolean; keepFresh?: boolean } = {}) {
  const api = useTasksApi();
  const { workspace } = useWorkspace();
  const read = useQuery({
    queryKey: [...OPERATOR_HOME_KEY, workspace.workspaceId],
    queryFn: ({ signal }) => api.home?.(signal) ?? Promise.resolve(null),
    enabled: enabled && api.home !== undefined,
    retry: retryRead,
    staleTime: 10_000,
    refetchInterval: (query) => keepFresh && query.state.data !== null && planningRefresh(query),
    refetchIntervalInBackground: false,
  });
  return { ...read, supported: api.home !== undefined && read.data !== null };
}

/** A locally queued answer takes effect on both surfaces before a fresh read arrives. A request the person set
 * aside for later stays off both until its time, which can pass before the next read. */
export function useVisibleHomeAsks(data: HomePage | null | undefined, fetchedAt: number | null): readonly HomeAsk[] {
  const hides = useAnswerHides();
  const now = useNow();
  const asks = data?.asks ?? NO_ASKS;
  return useMemo(
    () => asks.filter((ask) => !hides(ask.taskId, fetchedAt) && !(Date.parse(ask.reviewLater ?? '') > now)),
    [asks, fetchedAt, hides, now],
  );
}
