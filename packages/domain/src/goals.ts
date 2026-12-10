import type { AreaId } from './task.ts';

declare const goalIdBrand: unique symbol;
export type GoalId = string & { readonly [goalIdBrand]: true };

export function goalIdOf(value: unknown): GoalId | null {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value)
    ? (value as GoalId)
    : null;
}

export const GOAL_COMPARISONS = ['lt', 'lte', 'gt', 'gte'] as const;
export type GoalComparison = (typeof GOAL_COMPARISONS)[number];
export type GoalAttainment = 'unassessed' | 'missed' | 'met';

/** The result, population and threshold that count as success, defined together. */
export interface GoalCriterion {
  readonly measure: string;
  readonly population: string;
  readonly unit: string;
  readonly comparison: GoalComparison;
  readonly target: number;
}

export interface GoalObservation {
  readonly version: number;
  readonly criterionVersion: number;
  readonly value: number;
  readonly population: string;
  readonly unit: string;
  readonly source: string;
  readonly observedAt: string;
  readonly actor: string;
  readonly recordedAt: string;
}

export interface Goal {
  readonly id: GoalId;
  readonly areaId: AreaId;
  readonly title: string;
  readonly version: number;
  readonly criterionVersion: number;
  readonly criterion: GoalCriterion;
  readonly latestObservation: GoalObservation | null;
  readonly attainment: GoalAttainment;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type GoalHistoryEntry =
  | {
      readonly kind: 'criterion';
      readonly version: number;
      readonly criterionVersion: number;
      readonly actor: string;
      readonly recordedAt: string;
      readonly criterion: GoalCriterion;
    }
  | { readonly kind: 'observation'; readonly version: number; readonly observation: GoalObservation };

export interface CreateGoalInput {
  readonly title: string;
  readonly criterion: GoalCriterion;
}

export interface UpdateGoalInput {
  readonly version: number;
  readonly title?: string;
  readonly criterion?: GoalCriterion;
}

export interface ObserveGoalInput {
  readonly version: number;
  readonly criterionVersion: number;
  readonly value: number;
  readonly population: string;
  readonly unit: string;
  readonly source: string;
  readonly observedAt: string;
}

export interface GoalListPage {
  readonly goals: readonly Goal[];
  readonly next: GoalId | null;
}

export interface GoalHistoryPage {
  readonly history: readonly GoalHistoryEntry[];
  readonly next: number | null;
}

export interface GoalWriteResult {
  readonly goal: Goal;
  readonly replayed: boolean;
}

export function goalAttainment(criterion: GoalCriterion, observation: GoalObservation | null): GoalAttainment {
  if (observation === null) return 'unassessed';
  const { value } = observation;
  const { comparison, target } = criterion;
  const met =
    comparison === 'lt'
      ? value < target
      : comparison === 'lte'
        ? value <= target
        : comparison === 'gt'
          ? value > target
          : value >= target;
  return met ? 'met' : 'missed';
}
