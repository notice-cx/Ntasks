import { criteriaOf, PROVED_TYPES, type Verification } from '@ntasks/domain';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTasksApi } from '../../api/context';
import type { LiveTaskDetail, TaskArea, LiveTask } from '../../api/types';
import { Button } from '../../components/ui/button';
import { Checkbox, Field, Select } from '../../components/ui/field';
import { useServiceCredentials } from '../../hooks/useWorkspace';
import { actorLabel } from '../../lib/task-model';
import { usePaths } from '../../lib/paths';
import { LinkedText } from '../../components/ui/linked-text';

function SetChecks({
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

export function WorkSummary({ details, area }: { details: LiveTaskDetail; area: TaskArea }) {
  const paths = usePaths();
  const api = useTasksApi();
  const { continuation: info, task, verificationVersion: version } = details;
  const [editing, setEditing] = useState(false);
  const plan = info?.verification;
  const items = criteriaOf(task.acceptance);
  const canManage =
    api.requireChecks &&
    version !== undefined &&
    !area.disabled &&
    task.status !== 'closed' &&
    (plan ||
      ((PROVED_TYPES as readonly string[]).includes(task.issueType) &&
        !task.choices &&
        !task.labels.includes('human') &&
        items.some((item) => !item.ticked)));
  if (!info && !canManage) return null;
  const prior = info?.previous;
  const next = task.work?.next ?? prior?.work.next;
  const previous = prior?.work.pr ?? prior?.work.commit?.slice(0, 10) ?? prior?.work.branch;
  const prevention = info?.prevention;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-label text-ink-2 [overflow-wrap:anywhere]">
      {prior ? (
        <div>
          <h2 className="text-sm font-semibold text-ink">Handoff from {actorLabel(prior.holder, details.actors)}</h2>
          {previous ? (
            <p>
              Last recorded work · <LinkedText text={previous} />
            </p>
          ) : null}
          {prior.reported ? (
            <p>
              {actorLabel(prior.reported.by, details.actors)} reported · <code>{prior.reported.command}</code>{' '}
              {prior.reported.result}
              {prior.reported.commit ? ' on ' + prior.reported.commit.slice(0, 10) : ''}
            </p>
          ) : null}
          {next ? (
            <p>
              <span className="font-medium text-ink">Next</span> · {next}
            </p>
          ) : null}
        </div>
      ) : null}
      {info?.rules?.length || info?.decisions?.length ? (
        <details open={info?.rules?.some((r) => r.changed) || info?.decisions?.some((d) => d.changed)}>
          <summary className="cursor-pointer font-medium text-ink">Rules and decisions</summary>
          {info.rules?.map((rule) => (
            <p className="mt-2 whitespace-pre-line" key={rule.id}>
              {rule.changed ? <strong>Updated · </strong> : null}
              {rule.instruction}
            </p>
          ))}
          {info.decisions?.map((d) => (
            <p className="mt-2" key={d.id}>
              {d.changed ? <strong>Updated · </strong> : null}
              <Link to={paths.task(d.id)} className="text-accent-text">
                {d.title}
              </Link>{' '}
              · {d.answer}
              {d.relayed ? ' (relayed)' : ''}
            </p>
          ))}
        </details>
      ) : null}
      {plan ? (
        <section>
          <h2 className="text-sm font-semibold text-ink">
            Independent checks · {plan.results.filter((r) => r.result === 'passed' && r.commit === plan.commit).length}{' '}
            of {plan.required.length} passed
          </h2>
          {plan.commit && plan.commit !== prior?.work.commit ? (
            <p className="text-ink-3">
              Commit <code title={plan.commit}>{plan.commit.slice(0, 10)}</code>
            </p>
          ) : null}
          <ul className="mt-2 flex flex-col gap-2">
            {plan.required.map((number) => {
              const result = plan.results.find((r) => r.number === number);
              const status = !result
                ? 'Missing'
                : result.commit !== plan.commit
                  ? 'Outdated'
                  : result.result === 'passed'
                    ? 'Passed'
                    : 'Failed';
              return (
                <li key={number}>
                  <span className="font-medium text-ink">{status}</span> · {items[number - 1]?.text}
                  {result ? (
                    <p className="text-ink-3">
                      {actorLabel(result.by, details.actors)}
                      {result.commit !== plan.commit ? ' · ' + result.commit.slice(0, 10) : ''} ·{' '}
                      <LinkedText text={result.evidence} />
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {!plan.commit && info?.nextCheck ? <p className="mt-2">{info.nextCheck}</p> : null}
        </section>
      ) : null}
      {canManage && version !== undefined ? (
        editing ? (
          <SetChecks
            key={version}
            task={task}
            area={area}
            plan={plan}
            version={version}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Button size="sm" className="self-start" onClick={() => setEditing(true)}>
            {plan ? 'Change required checks' : 'Require independent checks'}
          </Button>
        )
      ) : null}
      {prevention ? (
        <details>
          <summary className="cursor-pointer font-medium text-ink">Prevent a repeat</summary>
          <p className="mt-2">{prevention.suggestion}</p>
          {prevention.examples.map((example) => (
            <div key={example} className="text-ink-3">
              {example}
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}
