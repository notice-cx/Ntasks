import { ruleEnforcement, type ChangeRuleInput, type Rule } from '@ntasks/domain';
import { ChevronRight, CircleCheck, FileText, History, Pause } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, type RuleActivityEntry } from '../api/client';
import { useTasksApi } from '../api/context';
import type { NamesActors, TaskArea } from '../api/types';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { FieldError } from '../components/ui/field';
import { TopBar } from '../components/ui/shell';
import { useCanManageRules, useRule, useRuleActivity, useRules, useSaveRule } from '../hooks/useRules';
import { useCapabilitiesRead, useTask, useTaskAreas } from '../hooks/useTasks';
import { calendarDay, dayIn, useTimeZone } from '../lib/dates';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { actorLabel, inboxAsk } from '../lib/task-model';
import { cn } from '../lib/utils';
import { RuleComposer } from './rules/rule-composer';
import {
  EFFECT_LABELS,
  enforcementNote,
  EVENT_LABELS,
  ruleStatus,
  enforcementLabel,
  ruleTitle,
  RuleIcon,
  PermissionIcon,
  isRuleReport,
  type RuleReport,
} from './rules/rule-display';
import { MarkdownText } from './tasks/task-markdown';
import { TaskPrefixesProvider } from './tasks/task-prefixes';

const LINK =
  'inline-flex min-h-9 w-fit min-w-0 items-center gap-1.5 rounded-sm text-label font-medium text-accent-text no-underline hover:underline focus-visible:outline-2 focus-visible:outline-accent';
const PANEL = 'min-w-0 rounded-xl bg-surface inset-ring inset-ring-border';
const WORDS = 'whitespace-pre-wrap [overflow-wrap:anywhere]';

function areaNames(areas: readonly TaskArea[], ids: readonly string[]) {
  return ids.map((id) => areas.find((area) => area.areaId === id)?.name ?? id).join(', ');
}

function RulesFrame({
  title,
  back = false,
  wide = false,
  children,
}: {
  title: string;
  back?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const paths = usePaths();
  return (
    <div
      className={cn(
        'mx-auto min-w-0 px-4 pt-4 pb-8 sm:px-7 sm:pt-8 xl:px-10',
        wide ? 'max-w-[1184px]' : 'max-w-[960px]',
      )}
    >
      <TopBar
        className={cn('mb-5 h-auto min-h-9 border-b-0 p-0 max-sm:h-auto max-sm:ps-0 max-sm:pe-0', !back && 'sm:mb-7')}
        title={
          back ? (
            <Link to={paths.rules} className={LINK}>
              Rules <ChevronRight size={14} aria-hidden />
            </Link>
          ) : (
            <h1 className="m-0 text-[28px]/tight font-semibold tracking-[-0.035em] text-ink sm:text-[36px]/tight">
              {title}
            </h1>
          )
        }
      />
      {children}
    </div>
  );
}

export default function RulesRoute() {
  const { ruleId } = useParams<{ ruleId: string }>();
  const [params] = useSearchParams();
  const capabilities = useCapabilitiesRead();
  const api = useTasksApi();
  const supported = capabilities.data?.rules === true && api.rules !== undefined && api.rule !== undefined;
  if (!supported) return <RulesUnavailable loading={capabilities.isPending} />;

  if (ruleId !== undefined) return <RuleDetail key={ruleId} id={ruleId} />;
  if (params.get('view') === 'activity' && api.ruleActivity !== undefined) return <RuleActivity />;
  return <RuleList focusComposer={params.get('write') === '1'} areaKey={params.get('area')} />;
}

function RulesUnavailable({ loading }: { loading: boolean }) {
  usePageTitle('Rules');
  return (
    <RulesFrame title="Rules">
      {loading ? <PageSkeleton shape="list" /> : <EmptyState title="Rules are unavailable in this workspace" />}
    </RulesFrame>
  );
}

function RuleActivity() {
  const read = useRuleActivity();
  usePageTitle('Rule activity');
  return (
    <RulesFrame title="Rule activity" back>
      <h1 className="mt-0 mb-5 text-task-title">Rule activity</h1>
      {read.data !== undefined ? (
        <RuleHistory events={read.data} all />
      ) : read.isError ? (
        <ReadFailed
          title="Couldn't load rule activity"
          error={read.error}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      ) : (
        <PageSkeleton shape="list" />
      )}
    </RulesFrame>
  );
}

function RuleList({ focusComposer, areaKey }: { focusComposer: boolean; areaKey: string | null }) {
  const paths = usePaths();
  const navigate = useNavigate();
  const read = useRules();
  const catalog = useTaskAreas();
  const save = useSaveRule();
  const api = useTasksApi();
  const canManage = useCanManageRules() && api.createRule !== undefined;
  const activity = useRuleActivity(read.data?.some((rule) => ruleEnforcement(rule.action) === 'external') ?? false);
  const areas = catalog.data ?? [];
  const rules = read.data?.filter((rule) => rule.status !== 'removed') ?? [];
  const versions = new Map(rules.map((rule) => [rule.id, rule.version]));
  const reports = new Map<string, { event: RuleReport } & NamesActors>();
  for (const { ruleId, event, actors } of activity.data ?? []) {
    if (!reports.has(ruleId) && versions.get(ruleId) === event.version && isRuleReport(event)) {
      reports.set(ruleId, { event, actors });
    }
  }
  usePageTitle('Rules');

  if (read.data === undefined) {
    return (
      <RulesFrame title="Rules">
        {read.isError ? (
          <ReadFailed
            title="Couldn't load rules"
            error={read.error}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
        ) : (
          <PageSkeleton shape="list" />
        )}
      </RulesFrame>
    );
  }
  return (
    <RulesFrame title="Rules">
      {canManage ? (
        catalog.data === undefined ? (
          catalog.isError ? (
            <ReadFailed
              title="Couldn't load Areas"
              error={catalog.error}
              retrying={catalog.isFetching}
              onRetry={() => void catalog.refetch()}
            />
          ) : (
            <PageSkeleton shape="page" />
          )
        ) : (
          <RuleComposer
            areas={areas.filter((area) => area.disabled !== true)}
            areaKey={areaKey}
            focus={focusComposer}
            busy={save.isPending}
            error={save.error}
            onSubmit={(draft) => save.mutate({ draft }, { onSuccess: (rule) => void navigate(paths.rule(rule.id)) })}
          />
        )
      ) : null}
      <section className={cn('min-w-0', canManage && 'mt-8')} aria-labelledby="shared-rules">
        <header className="mb-3 flex min-w-0 flex-wrap items-baseline justify-between gap-2">
          <h2 id="shared-rules" className="m-0 text-heading text-ink">
            Shared rules
          </h2>
        </header>
        {rules.length === 0 ? (
          <p className="m-0 border-y border-border px-3 py-4 text-label text-ink-2">No shared rules yet.</p>
        ) : (
          <ul className="m-0 list-none border-t border-border p-0">
            {rules.map((rule) => (
              <li key={rule.id} className="border-b border-border">
                <Link
                  to={paths.rule(rule.id)}
                  className="grid min-h-16 min-w-0 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-3 text-ink no-underline hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:grid-cols-[1rem_minmax(0,1fr)_minmax(8rem,auto)_auto]"
                >
                  <RuleIcon action={rule.action} />
                  <span className="grid min-w-0 gap-1">
                    <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">
                      {rule.action === 'guidance' ? rule.instruction : ruleTitle(rule.action)}
                    </span>
                    <span className="text-meta text-ink-3 [overflow-wrap:anywhere]">
                      {rule.areaIds.length > 2 ? `${rule.areaIds.length} Areas` : areaNames(areas, rule.areaIds)}
                      {rule.repository ? ` · ${rule.repository}` : null}
                      {' · '}
                      {ruleStatus(rule)} · {enforcementLabel(rule.action)}
                    </span>
                    {rule.action !== 'guidance' ? (
                      <span className="line-clamp-2 text-meta text-ink-2 wrap-anywhere">{rule.instruction}</span>
                    ) : null}
                    {ruleEnforcement(rule.action) === 'external' ? (
                      <RuleReportLine
                        report={reports.get(rule.id)?.event}
                        actors={reports.get(rule.id)?.actors}
                        areas={areas}
                        empty={
                          api.ruleActivity === undefined || activity.isError
                            ? 'Tool reports unavailable here.'
                            : activity.data === undefined
                              ? 'Loading tool reports…'
                              : 'No report in recent rule activity.'
                        }
                      />
                    ) : null}
                  </span>
                  <span className="flex items-center gap-1.5 text-label text-ink-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:pt-1.5">
                    <PermissionIcon effect={rule.effect} />
                    {EFFECT_LABELS[rule.effect]}
                  </span>
                  <ChevronRight
                    className="text-ink-3 max-sm:col-start-3 max-sm:row-span-2 max-sm:row-start-1"
                    aria-hidden
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      {api.ruleActivity === undefined ? null : (
        <div className="mt-5 border-t border-border pt-3">
          <Link to={`${paths.rules}?view=activity`} className={LINK}>
            See rule activity <ChevronRight size={14} aria-hidden />
          </Link>
        </div>
      )}
    </RulesFrame>
  );
}

function RuleDetail({ id }: { id: string }) {
  const read = useRule(id);
  const areas = useTaskAreas().data ?? [];
  const rule = read.data;
  const title = rule ? ruleTitle(rule.action) : id;
  usePageTitle(title, 'Rules');
  return (
    <RulesFrame title={title} back wide>
      {rule ? (
        <RuleDetails rule={rule} areas={areas} />
      ) : read.isError ? (
        read.error instanceof ApiError && read.error.status === 404 ? (
          <EmptyState title="Rule not found" />
        ) : (
          <ReadFailed
            title="Couldn't load this rule"
            error={read.error}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
        )
      ) : (
        <PageSkeleton shape="page" />
      )}
    </RulesFrame>
  );
}

function RuleDetails({ rule, areas }: { rule: Rule & NamesActors; areas: readonly TaskArea[] }) {
  const paths = usePaths();
  const api = useTasksApi();
  const canManage = useCanManageRules() && api.changeRule !== undefined && rule.status !== 'removed';
  const [mode, setMode] = useState<'edit' | 'remove' | null>(null);
  const [editVersion, setEditVersion] = useState(rule.version);
  const save = useSaveRule();
  const taskArea = areas.find((area) => area.areaId === rule.areaIds[0]);
  const task = useTask(rule.taskId, rule.status === 'draft' ? (taskArea?.key ?? null) : null, false, 15_000);
  const waiting = task.data && inboxAsk(task.data.task) !== null;
  const latestReport = rule.history.find(
    (event): event is RuleReport => event.version === rule.version && isRuleReport(event),
  );
  const StateIcon = rule.status === 'active' ? CircleCheck : rule.status === 'paused' ? Pause : FileText;
  const prefixes = new Set(areas.map((area) => area.prefix));

  function change(input: ChangeRuleInput) {
    save.mutate({ id: rule.id, change: input }, { onSuccess: () => setMode(null) });
  }

  return (
    <>
      <header className="mb-6 flex min-w-0 flex-wrap items-end justify-between gap-x-5 gap-y-2">
        <div className="min-w-0">
          <p className="m-0 mb-1 text-meta text-ink-3">
            {rule.id} · Version {rule.version}
          </p>
          <h1 className="m-0 text-[28px]/tight font-semibold tracking-[-0.035em] [overflow-wrap:anywhere] text-ink sm:text-[36px]/tight">
            {ruleTitle(rule.action)}
          </h1>
        </div>
        <span className="inline-flex items-center gap-1.5 text-label text-ink-2">
          <StateIcon
            size={15}
            aria-hidden
            className={
              rule.status === 'active' && ruleEnforcement(rule.action) === 'ntasks' ? 'text-done' : 'text-ink-3'
            }
          />
          {ruleStatus(rule)} · {enforcementLabel(rule.action)}
        </span>
      </header>
      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,16.5rem)] lg:gap-8">
        <article className={cn(PANEL, 'grid min-w-0 gap-4 p-4 sm:p-6')} aria-label="Rule definition">
          <div>
            <h2 className="m-0 mb-2 text-label font-medium text-ink-3">Your instruction</h2>
            <p className={cn(WORDS, 'm-0 text-base font-medium text-ink')}>{rule.instruction}</p>
          </div>
          <dl className="m-0 grid min-w-0 gap-x-4 gap-y-1.5 border-y border-border py-3 text-label sm:grid-cols-[7rem_minmax(0,1fr)]">
            <dt className="text-ink-3">Permission</dt>
            <dd className="m-0 flex items-center gap-1.5 text-ink">
              <PermissionIcon effect={rule.effect} />
              {EFFECT_LABELS[rule.effect]}
            </dd>
            <dt className="text-ink-3">Areas</dt>
            <dd className="m-0 text-ink [overflow-wrap:anywhere]">{areaNames(areas, rule.areaIds)}</dd>
            {rule.repository ? (
              <>
                <dt className="text-ink-3">GitHub repository</dt>
                <dd className="m-0 text-ink [overflow-wrap:anywhere]">{rule.repository}</dd>
              </>
            ) : null}
          </dl>
          {rule.status === 'active' || rule.status === 'draft' ? (
            <p className="m-0 text-label text-ink-2">
              {rule.status === 'active'
                ? enforcementNote(rule.action)
                : 'An agent will check this rule for each Area before it takes effect.'}
            </p>
          ) : null}
          {ruleEnforcement(rule.action) === 'external' ? (
            <RuleReportLine
              report={latestReport}
              actors={rule.actors}
              areas={areas}
              empty="No report for this version in rule history."
            />
          ) : null}
          {rule.summary ? (
            <section aria-label="Reviewed rule" className="min-w-0 border-t border-border pt-4">
              <TaskPrefixesProvider value={prefixes}>
                <MarkdownText source={rule.summary} />
              </TaskPrefixesProvider>
            </section>
          ) : null}
          {rule.adaptations.length > 0 ? (
            <section aria-label="Area details" className="grid min-w-0 gap-3 border-t border-border pt-4">
              <h2 className="m-0 text-sm font-semibold text-ink">Area details</h2>
              {rule.adaptations.map(({ areaId, details }) => (
                <div key={areaId} className="min-w-0">
                  <h3 className="m-0 mb-1 text-label font-semibold text-ink">{areaNames(areas, [areaId])}</h3>
                  <TaskPrefixesProvider value={prefixes}>
                    <MarkdownText source={details} />
                  </TaskPrefixesProvider>
                </div>
              ))}
            </section>
          ) : null}
          {rule.previous ? (
            <details className="min-w-0 border-t border-border pt-4">
              <summary className="w-fit cursor-pointer text-label font-medium text-ink-2">
                Version {rule.previous.version} · {rule.previous.applies ? 'Still applies' : 'Inactive'}
              </summary>
              <p className="mt-3 text-label text-ink-2 [overflow-wrap:anywhere]">
                {areaNames(areas, rule.previous.areaIds)}
              </p>
              <p className={cn(WORDS, 'mt-3 mb-4 text-label text-ink-2')}>{rule.previous.instruction}</p>
              <TaskPrefixesProvider value={prefixes}>
                <MarkdownText source={rule.previous.summary} />
              </TaskPrefixesProvider>
            </details>
          ) : null}
          {canManage && mode === 'edit' ? (
            <RuleComposer
              initial={rule}
              areas={areas}
              focus
              busy={save.isPending}
              error={save.error}
              onCancel={() => {
                save.reset();
                setMode(null);
              }}
              onSubmit={(draft) => change({ version: editVersion, operation: 'edit', draft })}
            />
          ) : null}
          {canManage && mode === 'remove' ? (
            <div className="grid gap-2 border-t border-border pt-4">
              <h2 className="m-0 text-sm font-semibold text-ink">Remove this rule?</h2>
              <p className="m-0 text-label text-ink-2">Removal takes effect immediately. The rule stays in activity.</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() => {
                    save.reset();
                    setMode(null);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={save.isPending}
                  onClick={() => change({ version: editVersion, operation: 'remove' })}
                >
                  Remove rule
                </Button>
              </div>
            </div>
          ) : null}
          {canManage && mode === null ? (
            <div className="flex min-w-0 flex-wrap gap-2 border-t border-border pt-4">
              <Button
                type="button"
                disabled={save.isPending}
                onClick={() => {
                  save.reset();
                  setEditVersion(rule.version);
                  setMode('edit');
                }}
              >
                Edit rule
              </Button>
              {rule.status === 'active' || rule.status === 'paused' ? (
                <Button
                  type="button"
                  disabled={save.isPending}
                  onClick={() =>
                    change({ version: rule.version, operation: rule.status === 'paused' ? 'resume' : 'pause' })
                  }
                >
                  {rule.status === 'paused' ? 'Send for review again' : 'Pause rule'}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                className="ms-auto"
                disabled={save.isPending}
                onClick={() => {
                  save.reset();
                  setEditVersion(rule.version);
                  setMode('remove');
                }}
              >
                Remove
              </Button>
            </div>
          ) : null}
          {save.error && mode !== 'edit' ? (
            <div role="alert">
              <FieldError id={`${rule.id}-error`}>{save.error.message}</FieldError>
            </div>
          ) : null}
        </article>
        <div className="grid min-w-0 gap-5">
          <section aria-label="Agent review" className="min-w-0">
            <h2 className="m-0 text-sm font-semibold text-ink">Agent review</h2>
            <Link to={paths.task(rule.taskId)} className={LINK}>
              Review task · {rule.taskId} <ChevronRight size={14} aria-hidden />
            </Link>
            {waiting ? (
              <Link
                to={`${paths.focus}?task=${encodeURIComponent(rule.taskId)}`}
                state={{ returnTo: paths.rule(rule.id) }}
                className={LINK}
              >
                Waiting for you <ChevronRight size={14} aria-hidden />
              </Link>
            ) : null}
            {rule.reviewer ? (
              <p className="m-0 mt-1 text-label text-ink-2">Reviewed by {actorLabel(rule.reviewer, rule.actors)}</p>
            ) : null}
            {rule.evidence ? (
              <div className="mt-2">
                <TaskPrefixesProvider value={prefixes}>
                  <MarkdownText source={rule.evidence} className="text-label" />
                </TaskPrefixesProvider>
              </div>
            ) : null}
          </section>
          <section aria-label="Rule history" className="min-w-0 border-t border-border pt-4">
            <h2 className="m-0 mb-2 text-sm font-semibold text-ink">Rule history</h2>
            <RuleHistory events={rule.history.map((event) => ({ ruleId: rule.id, event, actors: rule.actors }))} />
          </section>
        </div>
      </div>
    </>
  );
}

function RuleReportLine({
  report,
  actors,
  areas,
  empty,
}: {
  report: RuleReport | undefined;
  areas: readonly TaskArea[];
  empty: string;
} & NamesActors) {
  const zone = useTimeZone();
  const now = useTasksApi().sampleNow ?? Date.now();
  return (
    <span className="text-meta text-ink-2 wrap-anywhere" data-rule-report="">
      {report === undefined ? (
        empty
      ) : (
        <>
          Latest report · {areaNames(areas, [report.areaId])} · {actorLabel(report.actor, actors)}{' '}
          {report.kind === 'blocked' ? 'blocked' : 'confirmed'} an action ·{' '}
          <time dateTime={report.at}>{calendarDay(dayIn(Date.parse(report.at), zone), now, zone)}</time>
        </>
      )}
    </span>
  );
}

function RuleHistory({ events, all = false }: { events: readonly RuleActivityEntry[]; all?: boolean }) {
  const paths = usePaths();
  const areas = useTaskAreas();
  const zone = useTimeZone();
  const prefixes = new Set(areas.data?.map((area) => area.prefix));
  const now = useTasksApi().sampleNow ?? Date.now();
  if (events.length === 0) return <p className="m-0 text-label text-ink-2">No rule activity yet.</p>;
  return (
    <ol className="m-0 min-w-0 list-none p-0">
      {events.map(({ ruleId, event, actors }, index) => {
        const date = Date.parse(event.at);
        return (
          <li
            key={`${ruleId}-${event.at}-${index}`}
            className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] gap-2 border-b border-border py-3"
          >
            <History size={14} className="mt-0.5 text-ink-3" aria-hidden />
            <div className="grid min-w-0 gap-1 text-label">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                {all ? (
                  <Link className="text-accent-text no-underline hover:underline" to={paths.rule(ruleId)}>
                    {ruleId}
                  </Link>
                ) : null}
                <span className="font-medium text-ink">{EVENT_LABELS[event.kind]}</span>
                <span className="text-meta text-ink-3">Version {event.version}</span>
                {event.areaId && (
                  <span className="text-meta text-ink-3">{areaNames(areas.data ?? [], [event.areaId])}</span>
                )}
              </div>
              <p className={cn(WORDS, 'm-0 text-ink-2')}>{event.detail}</p>
              {event.definition && (
                <details className="min-w-0">
                  <summary className="w-fit cursor-pointer text-accent-text">View approved rule</summary>
                  <p className={cn(WORDS, 'my-2 text-ink-2')}>
                    {EFFECT_LABELS[event.definition.effect]} · {areaNames(areas.data ?? [], event.definition.areaIds)}
                    {event.definition.repository && ` · ${event.definition.repository}`}
                  </p>
                  <p className={cn(WORDS, 'my-2 text-ink')}>{event.definition.instruction}</p>
                  <TaskPrefixesProvider value={prefixes}>
                    <MarkdownText source={event.definition.summary} className="text-label" />
                  </TaskPrefixesProvider>
                </details>
              )}
              <p className="m-0 text-meta text-ink-3 [overflow-wrap:anywhere]">
                {actorLabel(event.actor, actors)}
                {Number.isNaN(date) ? null : (
                  <>
                    {' '}
                    · <time dateTime={event.at}>{calendarDay(dayIn(date, zone), now, zone)}</time>
                  </>
                )}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
