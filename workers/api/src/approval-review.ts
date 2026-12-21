import type { Json, JsonObject, Task } from '@ntasks/domain';
import { NOTICEOS_METADATA as NOTICEOS } from './noticeos-fields.ts';

export function objectOrNull(value: Json | undefined): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null;
}

/** The actions that record an owner's answer, as the answer record names them. An approval is
 * recorded as approved when an agent relays it, and as answer when a person gives it or in a
 * record kept from before approved existed. */
export const OWNER_ANSWERS: readonly Json[] = ['answer', 'approved', 'declined', 'owner_performed'];

export function approvalReviewReason(task: Pick<Task, 'type' | 'status' | 'close' | 'metadata'>): string | undefined {
  if (task.type !== 'gate' || task.status !== 'closed' || task.close?.resolution !== 'wont-do') return;
  return retirementReviewReason(task.metadata[NOTICEOS.maintenance]);
}

/** The index selects candidate retirements. Check the whole history before offering a correction. */
export function retirementReviewReason(value: Json | undefined): string | undefined {
  const record = objectOrNull(value);
  if (record?.permission !== 'none' || (record.action !== 'obsolete' && record.action !== 'superseded')) return;
  const events = Array.isArray(record.events) ? record.events : [];
  const protectedHistory = [record, ...events.map(objectOrNull)].some(
    (entry) =>
      entry !== null &&
      (OWNER_ANSWERS.includes(entry.action ?? null) ||
        entry.outcome === 'declined' ||
        entry.approved === true ||
        entry.permission === 'approved-scope-only' ||
        objectOrNull(entry.disputed) !== null),
  );
  if (protectedHistory) return;
  return `Recorded as ${record.action} but closed as Won’t do. Check the original reply and linked work before correcting this request. No permission granted.`;
}
