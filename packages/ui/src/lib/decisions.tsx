import { createContext, useContext, type ReactNode } from 'react';

/**
 * How the task board offers the requests waiting for a person. `quick` puts
 * each request's answers on its row on a wide board. `review` shows each row
 * as its Area and question at every width, and a row opens the request, with
 * its evidence and choices, before any answer is offered. A phone and the
 * Waiting for you view already show rows that way in `quick`.
 */
export type DecisionsMode = 'quick' | 'review';

const Decisions = createContext<DecisionsMode>('quick');

export function DecisionsProvider({ mode, children }: { mode: DecisionsMode; children: ReactNode }) {
  return <Decisions.Provider value={mode}>{children}</Decisions.Provider>;
}

/** Whether the host asked for a board that opens each request before offering its answers. */
export function useReviewFirst(): boolean {
  return useContext(Decisions) === 'review';
}
