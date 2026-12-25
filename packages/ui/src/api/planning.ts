import type { AreaOverview, AreaOverviewQuery, Goal, GoalHistoryPage } from '@ntasks/domain';
import type { NamesActors } from './types';

export type GoalDetail = { readonly goal: Goal } & GoalHistoryPage & NamesActors;

type OverviewPage = Pick<AreaOverviewQuery, 'goalId' | 'cursor'>;

export interface PlanningCalls {
  areaOverview(area: string, page?: OverviewPage, signal?: AbortSignal): Promise<AreaOverview & NamesActors>;
  goalDetail(area: string, id: string, before?: number, signal?: AbortSignal): Promise<GoalDetail>;
}
