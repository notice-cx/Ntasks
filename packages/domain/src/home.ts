import type { DecisionImpactPage } from './engine.ts';
import type { Goal } from './goals.ts';
import type { ProjectId } from './projects.ts';
import type { AreaId, DeliveryStage, ProjectProgress, TaskResolution, TaskStatus } from './task.ts';

export interface HomeAsk {
  readonly taskId: string;
  readonly areaKey: string;
  readonly areaName: string;
  readonly title: string;
  readonly kind: 'approve' | 'answer' | 'choose' | 'do' | 'done';
  /** An approval can enable auto-merge while a separate check still holds the task. */
  readonly pullRequest?: string;
  readonly otherBlocker?: Pick<HomeTask, 'id' | 'title' | 'assignee'>;
  readonly canDecide: boolean;
  readonly question: string;
  readonly filedBy?: string;
  readonly context: string | null;
  readonly recommendation: { readonly key: string; readonly label: string; readonly detail: string | null } | null;
  readonly impact: DecisionImpactPage['tasks'];
  readonly createdAt: string;
  readonly project: { readonly id: ProjectId; readonly title: string } | null;
  /** Until when the reader set it aside for later (review-later.ts); null when it is in their list now. A server
   * from before review later sends none. */
  readonly reviewLater?: string | null;
}

export interface HomeTask {
  readonly id: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly assignee: string | null;
}

type HomePhase = Pick<HomeTask, 'id' | 'title' | 'status'> & { readonly progress: ProjectProgress };

export interface HomeProject extends Omit<HomePhase, 'id'> {
  readonly id: ProjectId;
  readonly phases: readonly HomePhase[];
}

export interface HomeArea {
  readonly id: AreaId;
  readonly key: string;
  readonly name: string;
  readonly prefix: string;
  readonly iconUrl: string | null;
  readonly darkIconUrl: string | null;
  readonly goal: Goal | null;
  readonly project: HomeProject | null;
  readonly standalone: HomeTask | null;
}

export interface HomeOutcome {
  readonly seq: number;
  readonly taskId: string;
  readonly areaKey: string;
  readonly areaName: string;
  readonly title: string;
  readonly actor: string;
  readonly model: string | null;
  readonly at: string;
  readonly kind: 'closed' | 'updated' | 'commented';
  /** The reason for closing without marking the task done. */
  readonly resolution?: TaskResolution;
  readonly deliveryStage?: DeliveryStage;
  readonly summary: string | null;
  readonly proof: { readonly url: string; readonly label: string } | null;
}

export interface HomePage {
  readonly asks: readonly HomeAsk[];
  readonly moreAsks: boolean;
  /** Whether any Area included in this summary contains a task. */
  readonly hasTasks?: boolean;
  readonly areas: readonly HomeArea[];
  readonly outcomes: readonly HomeOutcome[];
  readonly canDecide: boolean;
  readonly canManageAreas: boolean;
}

/** The engine returns scoped data; HTTP supplies icon URLs and permissions. */
export interface HomeRead extends Omit<HomePage, 'canDecide' | 'canManageAreas' | 'areas' | 'asks'> {
  readonly asks: readonly Omit<HomeAsk, 'canDecide' | 'reviewLater'>[];
  readonly areas: readonly Omit<HomeArea, 'iconUrl' | 'darkIconUrl'>[];
}
