import { criteriaOf, PROVED_TYPES, TEST_RESULTS, TASK_LIMITS, type Task, type Verification } from '@ntasks/domain';
import { choiceArg, criteriaMetArg, integerArg, only, textArg, type Args } from '../args.ts';
import { actorOf, mayReachArea, SCOPES } from '../auth.ts';
import { revision, verificationOf, VERIFICATION } from '../engine/verification.ts';
import { pullRequestUrl } from '../delivery.ts';
import { areaOfTask, taskOf } from '../lookup.ts';
import { Refused } from '../refused.ts';
import { changing, type WriteContext } from '../task-writes.ts';
import { invalidRequest, json, queryOf } from './respond.ts';
import { IDEMPOTENCY_HEADER, jsonObjectOf } from './writes.ts';

function configure(task: Task, body: Args): Verification | null {
  only(body, ['version', 'serviceId', 'required']);
  if (
    !verificationOf(task) &&
    (!(PROVED_TYPES as readonly string[]).includes(task.type) || task.choices || task.labels.includes('human'))
  )
    invalidRequest('Choose an ordinary delivery task.');
  const required = criteriaMetArg(body, 'required');
  if (!required.length) {
    if (!verificationOf(task) || body.serviceId !== undefined) invalidRequest('Select the items to check.');
    return null;
  }
  const serviceId = textArg(body, 'serviceId', 36, true)!;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(serviceId)) invalidRequest('Select a service credential.');
  const criteria = criteriaOf(task.acceptance);
  if (required.length > 20 || required.some((n) => criteria[n - 1]?.ticked !== false))
    invalidRequest('Choose up to 20 unchecked items.');
  return {
    id: crypto.randomUUID(),
    definition: crypto.randomUUID(),
    serviceId,
    required,
    commit: revision(task.work.commit),
    pr: pullRequestUrl(task.work.pr),
    results: [],
  };
}

function report(task: Task, body: Args, context: WriteContext): Verification {
  only(body, ['version', 'plan', 'number', 'commit', 'result', 'evidence']);
  const plan = verificationOf(task);
  const { principal } = context;
  if (!plan || principal.kind !== 'service' || principal.id !== 'service:' + plan.serviceId)
    throw new Refused('forbidden', 'Only the selected service can report this check.');
  if (!plan.commit || body.commit !== plan.commit || body.plan !== plan.id)
    throw new Refused('state', 'The check or its commit changed. Read the task and check the current work.');
  const number = integerArg(body, 'number', 1, TASK_LIMITS.acceptance, 0);
  if (!plan.required.includes(number)) invalidRequest('Choose a required item.');
  const result = choiceArg(body, 'result', TEST_RESULTS) ?? invalidRequest('Send passed or failed.');
  const evidence = textArg(body, 'evidence', 512, true)!.trim();
  const entry = { number, commit: plan.commit, by: principal.name, result, evidence, at: context.now() };
  return { ...plan, results: [...plan.results.filter((r) => r.number !== number), entry] };
}

/** The task version is the concurrency guard. A delayed result cannot overwrite a later check. */
export async function verificationRoute(context: WriteContext, url: URL, request: Request, id: string, setup: boolean) {
  const { principal } = context;
  if (setup && (principal.kind !== 'person' || !principal.scopes.includes(SCOPES.manage)))
    throw new Refused('forbidden', 'Only an owner can require checks.');
  queryOf(url, []);
  if (request.headers.has(IDEMPOTENCY_HEADER)) invalidRequest('Use the task version for checks.');
  const body = await jsonObjectOf(request);
  const area = await areaOfTask(context, id);
  if (!mayReachArea(principal, area.id, 'write'))
    throw new Refused('forbidden', 'This check requires write access to the Area.');
  const task = await taskOf(context, area, id);
  const actor = actorOf(principal, undefined);
  const { task: updated } = await changing(context, area, task, actor, undefined, async (current) => {
    if (current.version !== body.version || current.status === 'closed' || area.disabledAt !== null)
      throw new Refused('state', 'Read the current open task before recording checks.');
    const plan = setup ? configure(current, body) : report(current, body, context);
    const comment = setup
      ? plan
        ? 'Required independent checks for items ' + plan.required.join(', ') + '.'
        : 'Removed the requirement for independent checks.'
      : 'Independent check for item ' +
        String(body.number) +
        ' ' +
        String(body.result) +
        ' on ' +
        String(body.commit) +
        '.';
    return { expectedVersion: current.version, metadata: { [VERIFICATION]: plan }, comment };
  });
  return json({ version: updated.version });
}
