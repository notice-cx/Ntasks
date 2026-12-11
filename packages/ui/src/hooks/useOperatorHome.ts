import type { HomeAsk, HomePage } from '@ntasks/domain';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { retryRead } from '../api/client';
import { useTasksApi } from '../api/context';
import { OPERATOR_HOME_KEY, useAnswerHides } from './useTasks';
import { useWorkspace } from './useWorkspace';

const NO_ASKS: readonly HomeAsk[] = [];

// Home is a workspace summary. Keep its visible refresh slower than the task feed.
export const HOME_POLL_MS = 3 * 60_000;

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
    refetchInterval: ({ state }) =>
      keepFresh && state.data !== null && (state.error === null || retryRead(0, state.error)) ? HOME_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
  return { ...read, supported: api.home !== undefined && read.data !== null };
}

/** A locally queued answer takes effect on both surfaces before a fresh read arrives. */
export function useVisibleHomeAsks(data: HomePage | null | undefined, fetchedAt: number | null): readonly HomeAsk[] {
  const hides = useAnswerHides();
  const asks = data?.asks ?? NO_ASKS;
  return useMemo(() => asks.filter((ask) => !hides(ask.taskId, fetchedAt)), [asks, fetchedAt, hides]);
}
