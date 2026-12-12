import type { Goal, GoalId } from './goals.ts';
import type { ProjectActivity, ProjectSummary } from './projects.ts';
import type { AreaId, TaskResolution, TaskStatus, TaskType } from './task.ts';

export interface AreaRoot {
  readonly id: string;
  readonly title: string;
  readonly type: TaskType;
  readonly status: TaskStatus;
  readonly resolution: TaskResolution | null;
  readonly project: ProjectSummary | null;
}

export interface AreaRootsPage {
  readonly items: readonly AreaRoot[];
  readonly nextCursor: string | null;
  readonly moreProjects?: boolean;
}

export interface GoalGroup {
  readonly goal: Goal;
  readonly roots: AreaRootsPage;
}

export interface AreaOverview {
  readonly areaId: AreaId;
  readonly changes?: readonly ProjectActivity[];
  readonly goals: readonly GoalGroup[];
  readonly nextCursor: GoalId | null;
  readonly loose: AreaRootsPage | null;
  readonly lastSeq: number;
  readonly updatedAt: string | null;
}

export interface AreaOverviewQuery {
  readonly limit: number;
  readonly cursor?: string;
  readonly goalId?: GoalId | 'loose';
}

export interface GoalPlacement {
  readonly taskId: string;
  readonly goalId: GoalId | null;
  readonly version: number;
  readonly replayed: boolean;
}
