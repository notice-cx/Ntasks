import type { AreaOverview, AreaOverviewQuery, Goal, GoalHistoryPage } from '@ntasks/domain';

export type GoalDetail = { readonly goal: Goal } & GoalHistoryPage;

type OverviewPage = Pick<AreaOverviewQuery, 'goalId' | 'cursor'>;

export interface PlanningCalls {
  areaOverview(area: string, page?: OverviewPage, signal?: AbortSignal): Promise<AreaOverview>;
  goalDetail(area: string, id: string, before?: number, signal?: AbortSignal): Promise<GoalDetail>;
}
