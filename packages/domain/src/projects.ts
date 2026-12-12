import {
  type AreaId,
  type ProjectProgress,
  type Task,
  type TaskEventKind,
  type TaskResolution,
  type TaskStatus,
  type TaskType,
} from './task.ts';
import type { Goal, GoalCriterion } from './goals.ts';
import { isTaskId } from './task-id.ts';

declare const projectIdBrand: unique symbol;

/** The task ID of a Project's backing epic. */
export type ProjectId = string & { readonly [projectIdBrand]: true };

export function isProjectId(value: unknown): value is ProjectId {
  return isTaskId(value);
}

export interface ProjectSummary {
  readonly id: ProjectId;
  readonly areaId: AreaId;
  readonly title: string;
  readonly status: TaskStatus;
  readonly progress: ProjectProgress;
  /** A short preview on Area and Goal pages. */
  readonly description?: string;
  readonly phases?: readonly Pick<ProjectChild, 'id' | 'title' | 'status' | 'resolution'>[];
}

export interface ProjectDetail extends ProjectSummary {
  readonly description: string;
  /** @deprecated Project outcome text from the old acceptance field. Use description for new briefs. */
  readonly acceptance?: string;
  readonly goal: (Pick<Goal, 'id' | 'title'> & { readonly criterion?: GoalCriterion }) | null;
}

/** The task's inherited plan, or its active root epic when neither link exists. */
export interface TaskPlanningContext {
  readonly project: Pick<ProjectSummary, 'id' | 'title'> | null;
  readonly goal: Pick<Goal, 'id' | 'title'> | null;
  readonly rootEpic?: Pick<Task, 'id' | 'title'>;
}

export interface ProjectActivity {
  readonly seq: number;
  readonly taskId: string;
  readonly title: string;
  readonly actor: string;
  readonly action: TaskEventKind;
  readonly resolution?: TaskResolution;
  readonly claimed?: boolean;
  readonly choice: { readonly option: string; readonly label: string; readonly by: string } | null;
  readonly at: string;
}

export interface ProjectChild {
  readonly id: string;
  readonly title: string;
  readonly type: TaskType;
  readonly status: TaskStatus;
  readonly ready: boolean;
  readonly awaitingHuman: boolean;
  readonly hasChildren: boolean;
  readonly resolution: TaskResolution | null;
  readonly assignee: string | null;
  readonly closedBy?: string;
  readonly closedAt?: string | null;
  /** A dependency on an unclosed task holds the work. */
  readonly blocked?: boolean;
  /** The work depends directly on an unanswered decision. */
  readonly needsDecision?: boolean;
  readonly progress: ProjectProgress | null;
}

export interface ProjectListQuery {
  readonly limit: number;
  readonly cursor?: string;
}

export interface ProjectQuery extends ProjectListQuery {
  readonly parent?: string;
  /** False filters closed leaves before paging while retaining the parent rows. Defaults to true. */
  readonly includeClosed?: boolean;
}

export interface ProjectsPage {
  readonly projects: readonly ProjectSummary[];
  readonly nextCursor: string | null;
}

export interface ProjectPage {
  /** Task feed position before reading the first page. */
  readonly lastSeq?: number;
  /** The Project header is present on the first page without a parent or cursor. */
  readonly project?: ProjectDetail;
  readonly children: readonly ProjectChild[];
  readonly nextCursor: string | null;
  /** Present on the first page without a parent or cursor. */
  readonly decisions?: readonly {
    readonly id: string;
    readonly title: string;
    readonly question?: string;
    readonly kind?: 'approval' | 'request';
    readonly blocks?: string;
  }[];
  readonly decisionCount?: number;
  readonly changes?: readonly ProjectActivity[];
}

export type NewProjectInput =
  | { readonly epicId: string }
  | {
      readonly title: string;
      readonly description?: string;
      /** @deprecated Accepted from older clients. Put the outcome in description. */
      readonly acceptance?: string;
    };
