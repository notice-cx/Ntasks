import {
  GOAL_COMPARISONS,
  TaskRefused,
  goalIdOf,
  type CreateGoalInput,
  type GoalCriterion,
  type GoalId,
  type GoalWriteResult,
  type ObserveGoalInput,
  type UpdateGoalInput,
} from '@ntasks/domain';
import { choiceArg, instantArg, integerArg, only, refuse, textArg, type Args } from './args.ts';
import { areaOf, type Reader } from './lookup.ts';
import { Refused } from './refused.ts';

export const goalArea = areaOf;

export function goalArg(value: unknown): GoalId {
  return goalIdOf(value) ?? refuse('invalid arguments: goal (a Goal ID)');
}

function numberArg(args: Args, name: string): number {
  const value = args[name];
  if (typeof value !== 'number' || !Number.isFinite(value)) refuse(`invalid arguments: ${name} (a number)`);
  return value;
}

function criterionArg(value: unknown): GoalCriterion {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    refuse('invalid arguments: criterion (the measure, population, unit, comparison and target)');
  const args = value as Args;
  only(args, ['measure', 'population', 'unit', 'comparison', 'target']);
  const comparison = choiceArg(args, 'comparison', GOAL_COMPARISONS);
  return {
    measure: textArg(args, 'measure', 128, true)!,
    population: textArg(args, 'population', 512, true)!,
    unit: textArg(args, 'unit', 64, true)!,
    comparison: comparison ?? refuse('invalid arguments: comparison (required)'),
    target: numberArg(args, 'target'),
  };
}

export const NEW_GOAL = ['title', 'criterion'] as const;
export const EDIT_GOAL = ['version', ...NEW_GOAL] as const;
export const OBSERVE_GOAL = [
  'version',
  'criterionVersion',
  'value',
  'population',
  'unit',
  'source',
  'observedAt',
] as const;

export function createGoalInput(args: Args): CreateGoalInput {
  return { title: textArg(args, 'title', 128, true)!, criterion: criterionArg(args.criterion) };
}

export function updateGoalInput(args: Args): UpdateGoalInput {
  const title = textArg(args, 'title', 128, false);
  const criterion = args.criterion === undefined ? undefined : criterionArg(args.criterion);
  if (title === undefined && criterion === undefined) refuse('invalid arguments: give a title or criterion to change');
  return { version: integerArg(args, 'version', 1, Number.MAX_SAFE_INTEGER, 0), title, criterion };
}

export function observeGoalInput(args: Args): ObserveGoalInput {
  return {
    version: integerArg(args, 'version', 1, Number.MAX_SAFE_INTEGER, 0),
    criterionVersion: integerArg(args, 'criterionVersion', 1, Number.MAX_SAFE_INTEGER, 0),
    value: numberArg(args, 'value'),
    population: textArg(args, 'population', 512, true)!,
    unit: textArg(args, 'unit', 64, true)!,
    source: textArg(args, 'source', 2048, true)!,
    observedAt: instantArg(args, 'observedAt') ?? refuse('invalid arguments: observedAt (required)'),
  };
}

export async function goalView(
  { engine }: Reader,
  area: Awaited<ReturnType<typeof goalArea>>,
  id: GoalId,
  page?: { limit: number; before?: number },
) {
  const goal = await engine.goal(area.id, id);
  if (goal === null) throw new Refused('not_found', 'refused: this Area has no Goal with that ID.');
  return page === undefined ? { goal } : { goal, ...(await engine.goalHistory(area.id, id, page)) };
}

export async function goalWrite(write: () => Promise<GoalWriteResult>): Promise<GoalWriteResult> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof TaskRefused)) throw error;
    switch (error.refusal) {
      case 'invalid':
        throw new Refused('invalid', `invalid arguments: ${error.message}`);
      case 'not_found':
        throw new Refused('not_found', `refused: ${error.message}`);
      case 'version_conflict':
        throw new Refused('state', `conflict: ${error.message}`);
      case 'retry_conflict':
        throw new Refused('retry_conflict', `conflict: ${error.message}`);
      default:
        throw error;
    }
  }
}
