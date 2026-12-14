import { criteriaOf, PROVED_TYPES, type Verification } from '@ntasks/domain';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight, ListChecks } from 'lucide-react';
import { MenuItem } from '../../components/ui/menu';
import { useTasksApi } from '../../api/context';
import type { LiveTaskDetail, TaskArea, LiveTask } from '../../api/types';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, Select } from '../../components/ui/field';
import { useServiceCredentials } from '../../hooks/useWorkspace';
import { actorLabel } from '../../lib/task-model';
import { usePaths } from '../../lib/paths';
import { LinkedText } from '../../components/ui/linked-text';

export function SetChecks({
  task,
  area,
  plan,
  version,
  onCancel,
}: {
  task: LiveTask;
  area: TaskArea;
  plan: Verification | undefined;
  version: number;
  onCancel: () => void;
}) {
  const services = useServiceCredentials();
  const paths = usePaths();
  const api = useTasksApi();
  const client = useQueryClient();
  const [selected, setSelected] = useState<number[]>([...(plan?.required ?? [])]);
  const [id, setId] = useState(plan?.serviceId ?? '');
  const available =
    services.data?.filter(
      (s) => !s.revokedAt && s.grants.some((g) => g.areaId === area.areaId && g.access === 'write'),
    ) ?? [];
  const save = useMutation({
    mutationFn: () =>
      api.requireChecks!(task.id, { version, required: selected, ...(selected.length ? { serviceId: id } : {}) }),
    onSuccess: onCancel,
    onSettled: () => client.invalidateQueries({ queryKey: ['task', area.key, task.id] }),
  });
  const valid = selected.length === 0 ? !!plan : selected.length <= 20 && available.some((s) => s.id === id);
  return (
    <div className="flex flex-col gap-3 text-label text-ink-2">
      <p>
        Choose which items need a passing result from a service you trust. Connect the service to report checks for the
        current commit.
      </p>
      {services.isPending ? (
        <span role="status">Loading services…</span>
      ) : services.isError ? (
        <button type="button" className="self-start underline" onClick={() => void services.refetch()}>
          Retry loading services
        </button>
      ) : available.length ? (
        <Field label="Checking service" required={selected.length > 0}>
          <Select value={id} onChange={(event) => setId(event.target.value)}>
            <option value="">Choose a service</option>
            {available.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <p>
          Give a service write access to this Area in{' '}
          <Link to={paths.settingsTab('services')} className="text-accent-text">
            Settings → Services
          </Link>
          .
        </p>
      )}
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-2 font-medium">Items to check</legend>
        {criteriaOf(task.acceptance).map((c, i) =>
          c.ticked && !plan?.required.includes(i + 1) ? null : (
            <Checkbox
              key={i}
              label={c.text}
              disabled={save.isPending}
              checked={selected.includes(i + 1)}
              onChange={(on) => setSelected(on ? [...selected, i + 1] : selected.filter((n) => n !== i + 1))}
            />
          ),
        )}
      </fieldset>
      {selected.length > 20 ? <p>Choose up to 20 items.</p> : null}
      {plan ? (
        <p>
          {selected.length
            ? 'Saving starts a new set of checks. Earlier results stay in the task history.'
            : 'Removing all checks lets an agent finish with its own report.'}
        </p>
      ) : null}
      {save.error ? <p role="alert">{save.error.message}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={save.isPending || !valid} onClick={() => save.mutate()}>
          {plan && !selected.length ? 'Remove required checks' : 'Require checks'}
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Owners configure the checker from the task actions, separate from reading its results. */
export function CheckAction({
  details,
  area,
  onEdit,
}: {
  details: LiveTaskDetail;
  area: TaskArea;
  onEdit: () => void;
}) {
  const api = useTasksApi();
  const { task, continuation, verificationVersion } = details;
  const plan = continuation?.verification;
  if (!api.requireChecks || verificationVersion === undefined || area.disabled || task.status === 'closed') return null;
  if (
    !plan &&
    (!(PROVED_TYPES as readonly string[]).includes(task.issueType) ||
      task.choices ||
      task.labels.includes('human') ||
      !criteriaOf(task.acceptance).some((item) => !item.ticked))
  )
    return null;
  return (
    <MenuItem icon={<ListChecks aria-hidden />} onSelect={onEdit}>
      {plan ? 'Change required checks' : 'Require independent checks'}
    </MenuItem>
  );
}

export function WorkSummary({ details, stalled }: { details: LiveTaskDetail; stalled: boolean }) {
  const paths = usePaths();
  const { task, continuation: info } = details;
  const prior = info?.previous;
  const plan = info?.verification;
  const active = task.status !== 'closed' && !stalled;
  const next = active ? task.work?.next || prior?.work.next : undefined;
  const prevention = info?.prevention;
  const rules = info?.rules ?? [];
  const decisions = info?.decisions ?? [];
  const updates = [...rules, ...decisions].filter((item) => item.changed).length;
  const items = criteriaOf(task.acceptance);
  const checks =
    plan?.required.map((number) => {
      const result = plan.results.find((r) => r.number === number);
      const status = !result
        ? 'Missing'
        : result.commit !== plan.commit
          ? 'Outdated'
          : result.result === 'passed'
            ? 'Passed'
            : 'Failed';
      return { number, result, status, text: items[number - 1]?.text };
    }) ?? [];
  const passed = checks.filter((check) => check.status === 'Passed').length;
  const outstanding = checks.filter((check) => check.status !== 'Passed');
  const reason = outstanding.find((item) => item.status === 'Failed') ?? outstanding[0];
  const showPrior =
    prior &&
    (prior.reported ||
      prior.work.pr ||
      prior.work.branch ||
      (prior.work.commit && prior.work.commit !== plan?.commit) ||
      (prior.work.next && prior.work.next !== next));
  const hasDetails = !!(showPrior || plan || rules.length || decisions.length || prevention);
  if (!next && !hasDetails) return null;

  return (
    <section
      aria-label="Work summary"
      className="flex min-w-0 flex-col gap-2 text-label text-ink-2 [overflow-wrap:anywhere]"
    >
      {next || (active && reason?.text) ? (
        <div className="flex flex-col gap-1">
          <h2 className="m-0 inline-flex items-center gap-1.5 font-medium">
            <ArrowRight size={15} aria-hidden />
            {next ? 'Next step' : reason?.status === 'Failed' ? 'Failed check' : 'Needs checking'}
            {next && !task.work?.next && prior && (plan || !showPrior)
              ? ' from ' + actorLabel(prior.holder, details.actors)
              : null}
          </h2>
          <p className="m-0 text-body text-ink">
            <LinkedText text={next || reason?.text || ''} />
          </p>
        </div>
      ) : null}
      {hasDetails ? (
        <details className="group/work">
          <summary className="flex min-h-8 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-md text-label max-sm:min-h-11 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-2 font-medium text-ink">
              <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 group-open/work:rotate-90" />
              {plan
                ? `${passed} of ${checks.length} checks passed`
                : prior && showPrior
                  ? `Handoff from ${actorLabel(prior.holder, details.actors)}`
                  : rules.length || decisions.length
                    ? 'Rules and decisions'
                    : 'Prevent a repeat'}
            </span>
            {reason ? (
              <span>
                {!plan?.commit
                  ? 'Commit needed'
                  : ['Failed', 'Missing', 'Outdated']
                      .map((status) => {
                        const n = outstanding.filter((c) => c.status === status).length;
                        return n ? `${n} ${status.toLowerCase()}` : null;
                      })
                      .filter(Boolean)
                      .join(' · ')}
              </span>
            ) : null}
            {updates ? (
              <span>{updates === 1 ? '1 instruction changed' : `${updates} instructions changed`}</span>
            ) : null}
          </summary>
          <div className="mt-2 flex flex-col gap-4 rounded-lg bg-surface p-4">
            {plan ? (
              <div>
                <h2 className="font-semibold text-ink">Independent checks</h2>
                {plan.commit ? (
                  <span className="text-ink-3">
                    Commit <code title={plan.commit}>{plan.commit.slice(0, 10)}</code>
                  </span>
                ) : info?.nextCheck ? (
                  <p>{info.nextCheck}</p>
                ) : null}
                <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
                  {checks.map(({ number, status, result, text }) => (
                    <li key={number}>
                      <span className="font-medium text-ink">{status}</span> · {text}
                      {result ? (
                        <p className="m-0 text-ink-2">
                          {actorLabel(result.by, details.actors)}
                          {result.commit !== plan.commit ? ' · ' + result.commit.slice(0, 10) : ''} ·{' '}
                          <LinkedText text={result.evidence} />
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {prior && showPrior ? (
              <div>
                <h2 className="font-semibold text-ink">Handoff from {actorLabel(prior.holder, details.actors)}</h2>
                {prior.work.next && prior.work.next !== next ? <p>{prior.work.next}</p> : null}
                {prior.work.pr ? <LinkedText text={prior.work.pr} /> : null}
                {prior.work.commit && prior.work.commit !== plan?.commit ? (
                  <p>
                    Commit <code title={prior.work.commit}>{prior.work.commit.slice(0, 10)}</code>
                  </p>
                ) : null}
                {prior.work.branch ? <p>Branch {prior.work.branch}</p> : null}
                {prior.reported ? (
                  <p>
                    {actorLabel(prior.reported.by, details.actors)} reported · <code>{prior.reported.command}</code>{' '}
                    {prior.reported.result}
                    {prior.reported.commit ? ' on ' + prior.reported.commit.slice(0, 10) : ''}
                  </p>
                ) : null}
              </div>
            ) : null}
            {rules.length || decisions.length ? (
              <div>
                <h2 className="font-semibold text-ink">Rules and decisions</h2>
                {rules.map((rule) => (
                  <p className="mt-2 whitespace-pre-line" key={rule.id}>
                    {rule.changed ? <strong>Updated · </strong> : null}
                    {rule.instruction}
                  </p>
                ))}
                {decisions.map((d) => (
                  <p className="mt-2" key={d.id}>
                    {d.changed ? <strong>Updated · </strong> : null}
                    <Link to={paths.task(d.id)} className="text-accent-text">
                      {d.title}
                    </Link>{' '}
                    · {d.answer}
                    {d.relayed ? ' (relayed)' : ''}
                  </p>
                ))}
              </div>
            ) : null}
            {prevention ? (
              <div>
                <h2 className="font-semibold text-ink">Prevent a repeat</h2>
                <p>{prevention.suggestion}</p>
                {prevention.examples.map((example) => (
                  <div key={example}>{example}</div>
                ))}
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}
