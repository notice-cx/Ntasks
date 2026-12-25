import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  GitCommitHorizontal,
  GitMerge,
  Globe,
  Layers,
  Split,
} from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTasksApi } from '../api/context';
import type {
  AgentResult,
  BurndownPage,
  DecidedWin,
  FinishedWin,
  NamesActors,
  ShippedWin,
  Win,
  WinsPage,
} from '../api/types';
import { BurndownChart } from '../components/BurndownChart';
import { DeliveryEvidence } from '../components/DeliveryEvidence';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Avatar } from '../components/ui/avatar';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../components/ui/menu';
import { GroupHeader, Row, RowAge, RowId, RowTitle } from '../components/ui/row';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatChip, type ChipPart } from '../components/ui/stat-chip';
import { StatusMark } from '../components/ui/symbols';
import { useNow } from '../hooks/useNow';
import { useCapabilities, useTaskAreas } from '../hooks/useTasks';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { markdownPlainText } from '../lib/markdown-preview';
import { usePageTitle } from '../lib/page-title';
import { areaFilter, setAreaFilter, usePaths } from '../lib/paths';
import { isNamedPerson } from '../lib/symbols';
import { actorLabel, stageLabel } from '../lib/task-model';
import { holdsTasks, isRecorded, openChange, taskWord, type RecordedDay } from '../lib/burndown';
import { calendarDay, dayIn, dayLabel, useTimeZone } from '../lib/dates';
import { cn } from '../lib/utils';
import { dayStats, firstShipped, mergedBy, winsByDay, type DayStat, type DayStatKind } from '../lib/wins';

/** The wins a day shows before Show more. */
const DAY_SHOWN = 8;
const ACTIVITY_LINK =
  'inline-flex min-h-10 items-center gap-2 rounded-sm text-label font-medium text-accent-text no-underline hover:underline focus-visible:outline-2 focus-visible:outline-accent';

/** The open tasks chart, the totals and the activity by day share the Area filter, but read independently. */
export default function RecentActivityRoute() {
  const [params, setParams] = useSearchParams();
  const project = areaFilter(params) ?? undefined;
  const projects = useTaskAreas();
  const named = projects.data?.find((row) => row.key === project || row.areaId === project) ?? null;
  const paths = usePaths();
  const hasRules = useCapabilities().rules === true;
  const done = new URLSearchParams({ view: 'done' });
  setAreaFilter(done, named?.key ?? project ?? null);
  const closedTasks = named?.disabled === true ? null : `${paths.board}?${done}`;
  const title = 'Recent activity';
  usePageTitle(title, named?.name);

  function choose(key: string | null) {
    const next = new URLSearchParams(params);
    setAreaFilter(next, key);
    setParams(next, { replace: true });
  }

  return (
    <>
      <TopBar title={title}>
        <BarSpacer />
        <Menu>
          <MenuTrigger asChild>
            <Button data-wins-project={project ?? ''} className="min-w-0 max-w-[42%] justify-start">
              <span className="min-w-0 truncate">
                {named?.name ?? (project === undefined ? 'All Areas' : 'Selected Area')}
              </span>
              <ChevronDown aria-hidden />
            </Button>
          </MenuTrigger>
          <MenuContent label="Area" align="end">
            <MenuItem checked={project === undefined} onSelect={() => choose(null)}>
              All Areas
            </MenuItem>
            {(projects.data ?? []).length > 0 ? <MenuSeparator /> : null}
            {(projects.data ?? []).map((row) => (
              <MenuItem
                key={row.key}
                checked={row.key === project || row.areaId === project}
                onSelect={() => choose(row.key)}
              >
                {row.name}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </TopBar>
      <RecentActivity
        project={project}
        closedTasks={closedTasks}
        ruleActivity={hasRules ? `${paths.rules}?view=activity` : null}
        areaNames={new Map(projects.data?.map((area) => [area.areaId, area.name]))}
      />
    </>
  );
}

function RecentActivity({
  project,
  closedTasks,
  ruleActivity,
  areaNames,
}: {
  project: string | undefined;
  closedTasks: string | null;
  ruleActivity: string | null;
  areaNames: ReadonlyMap<string, string>;
}) {
  const api = useTasksApi();
  const now = useNow();
  const zone = useTimeZone();
  const wins = useInfiniteQuery({
    queryKey: ['tasks', { wins: project ?? null, zone }],
    queryFn: ({ pageParam, signal }) => api.wins({ project, before: pageParam ?? undefined, timeZone: zone }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last: WinsPage) => last.earlier,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const burndown = useBurndown(project);
  const pages = wins.data?.pages;
  const latest = pages?.[0];
  const mergeRecordsFrom = pages === undefined ? null : firstShipped(pages);
  const merged = latest === undefined ? null : mergedBy(latest.wins);

  return (
    <div className="mx-auto w-full max-w-[960px] min-w-0 px-4 pt-5 pb-6 sm:px-6 sm:pt-6">
      <OpenTasks burndown={burndown} />
      {latest === undefined || pages === undefined || merged === null ? (
        wins.isError ? (
          <ReadFailed
            title="Couldn't load recent activity"
            error={wins.error}
            retrying={wins.isFetching}
            onRetry={() => void wins.refetch()}
          />
        ) : (
          <PageSkeleton shape="list" />
        )
      ) : (
        <div data-wins-page="">
          <h2 className="m-0 mb-3 text-task-title text-ink">Last 7 days</h2>
          <dl className="m-0 mb-3 flex flex-wrap gap-x-6 gap-y-1 sm:gap-x-8" data-wins-summary="">
            <Total count={merged.pullRequests} label="Pull requests merged" />
            {merged.commits > 0 ? <Total count={merged.commits} label="Commits merged without a pull request" /> : null}
            <Total count={latest.totals.approved} label="Approvals given and steps done" />
            <Total count={latest.totals.decided} label="Decisions answered" />
            {latest.totals.finished > 0 ? (
              <Total count={latest.totals.finished} label="Projects and epics finished" />
            ) : null}
          </dl>
          {pages.map((page, index) => (
            <WinsFeed
              key={page.from}
              page={page}
              nowMs={now}
              first={index === 0}
              areaNames={areaNames}
              tasks={burndown.data}
            />
          ))}
          <div className="flex flex-wrap items-center gap-2 pt-2">
            {wins.hasNextPage ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                className="-ms-2"
                disabled={wins.isFetchingNextPage}
                onClick={() => void wins.fetchNextPage()}
                data-wins-earlier=""
              >
                {wins.isFetchingNextPage ? 'Loading…' : 'Show the 7 days before'}
                <ChevronDown aria-hidden />
              </Button>
            ) : (
              <span className="text-meta text-ink-3">The feed reaches back 8 weeks.</span>
            )}
            {wins.isFetchNextPageError ? (
              <span className="text-meta text-ink" role="status">
                Couldn't load the days before.
              </span>
            ) : null}
          </div>
          {mergeRecordsFrom !== null || (!latest.shippedBefore && latest.totals.shipped === 0) ? (
            <p className="m-0 mt-1 text-meta text-ink-3" data-wins-note="">
              {mergeRecordsFrom !== null
                ? `Merges recorded since ${calendarDay(mergeRecordsFrom, now, zone)}.`
                : 'No merges recorded.'}
            </p>
          ) : null}
        </div>
      )}
      {closedTasks !== null || ruleActivity !== null ? (
        <div className="flex flex-wrap gap-x-5 pt-1 max-sm:flex-col">
          {closedTasks !== null ? (
            <Link className={ACTIVITY_LINK} to={closedTasks}>
              Browse recent task closures <ArrowRight size={14} aria-hidden />
            </Link>
          ) : null}
          {ruleActivity !== null ? (
            <Link className={ACTIVITY_LINK} to={ruleActivity}>
              Rule activity <ArrowRight size={14} aria-hidden />
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The open tasks chart's days for the Area, or every Area; the chart and each day's line read the same answer. */
function useBurndown(project: string | undefined) {
  const api = useTasksApi();
  const zone = useTimeZone();
  return useQuery({
    queryKey: ['tasks', { burndown: project ?? null, zone }],
    queryFn: ({ signal }) => api.burndown({ project, timeZone: zone }, signal),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/** The open tasks of the last eight weeks, first on the page: the count now, its change, and the chart. */
function OpenTasks({ burndown }: { burndown: ReturnType<typeof useBurndown> }) {
  const now = useNow();
  const zone = useTimeZone();
  const titleId = useId();
  const days = burndown.data?.days ?? [];
  const today = days.at(-1);
  const change = openChange(days);
  const compare = change === null ? null : calendarDay(change.since, now, zone);
  return (
    <section aria-labelledby={titleId} className="mb-6 min-w-0 border-b border-border pb-5" data-burndown-section="">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id={titleId} className="m-0 text-task-title text-ink">
          Open tasks
        </h2>
        <span className="text-meta text-ink-3">Last 8 weeks</span>
      </div>
      <p className="m-0 mb-3 flex flex-wrap gap-x-2 text-label text-ink" data-burndown-summary="">
        {today && isRecorded(today) && holdsTasks(days) ? (
          <>
            <span className="font-medium nums">
              {formatInt(today.open)} open {taskWord(today.open)}
            </span>
            {change !== null ? (
              <span className="text-ink-2">
                {change.change === 0
                  ? `Same as on ${compare}`
                  : `${formatInt(Math.abs(change.change))} ${change.change < 0 ? 'fewer' : 'more'} than on ${compare}`}
              </span>
            ) : null}
          </>
        ) : days.length > 0 && holdsTasks(days) ? (
          <span className="text-meta text-ink-2">Current count unavailable</span>
        ) : null}
      </p>
      {burndown.data !== undefined ? (
        <BurndownChart page={burndown.data} nowMs={now} zone={zone} titleId={titleId} />
      ) : burndown.isError ? (
        <ReadFailed
          title="Couldn't load the open tasks"
          error={burndown.error}
          retrying={burndown.isFetching}
          onRetry={() => void burndown.refetch()}
        />
      ) : (
        <PageSkeleton shape="list" />
      )}
    </section>
  );
}

function Total({ count, label }: { count: number; label: string }) {
  return (
    <div className="flex min-w-0 flex-col-reverse gap-0.5 pb-2">
      <dt className="text-label text-ink-2">{label}</dt>
      <dd className="nums m-0 text-task-title text-ink">{formatInt(count)}</dd>
    </div>
  );
}

/** One read's wins under their days, newest first; a day with many shows eight, then Show more. */
function WinsFeed({
  page,
  nowMs,
  first,
  areaNames,
  tasks,
}: {
  page: WinsPage;
  nowMs: number;
  first: boolean;
  areaNames: ReadonlyMap<string, string>;
  /** The open tasks chart's days, when read: each day's line counts its tasks from them. */
  tasks: BurndownPage | undefined;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The server cut these days in the zone it names; an older server names none and cut them in UTC.
  const zone = page.timeZone ?? 'UTC';
  const days = winsByDay([...page.wins, ...(page.results ?? [])], zone);
  // Only days cut at the same midnights count the same tasks.
  const tasksOn = new Map<string, RecordedDay>(
    tasks !== undefined && tasks.timeZone === zone
      ? tasks.days.flatMap((day) => (isRecorded(day) ? [[day.day, day] as const] : []))
      : [],
  );
  const today = dayIn(nowMs, zone);
  if (days.length === 0) {
    if (first)
      return <EmptyState icon={<ChartNoAxesColumn />} title="No recent outcomes or agent results" className="py-12" />;
    return (
      <div className="flex h-9 items-center border-b border-border text-meta text-ink-3">
        No activity from {dayLabel(page.days[0]?.day ?? '')} to {dayLabel(page.days.at(-1)?.day ?? '')}
      </div>
    );
  }
  return (
    <>
      {days.map(({ day, wins }) => {
        const shown = open.has(day) ? wins : wins.slice(0, DAY_SHOWN);
        const more = wins.length - shown.length;
        const stats = dayStats(
          wins.filter((row) => row.kind !== 'result'),
          tasksOn.get(day),
          day === today,
        );
        return (
          <section key={day} aria-label={dayLabel(day)} data-wins-group={day}>
            <GroupHeader
              label={dayLabel(day)}
              className={cn(
                'mt-1 bg-transparent px-0 font-medium text-ink-2 max-sm:px-0',
                stats.length > 0 && 'border-b-0 max-sm:h-9',
              )}
            />
            {stats.length > 0 ? (
              <ul
                aria-label="Summary"
                className="m-0 flex list-none flex-wrap gap-1.5 border-b border-border p-0 pb-3"
                data-wins-day-summary=""
              >
                {stats.map((stat) => (
                  <li key={stat.kind} className="flex">
                    <DayChip stat={stat} />
                  </li>
                ))}
              </ul>
            ) : null}
            {shown.map((win) =>
              win.kind === 'result' ? (
                <AgentResultRow key={`result ${win.id}`} result={win} actors={page.actors} nowMs={nowMs} />
              ) : (
                <WinRow
                  key={`${win.kind} ${idOf(win)}`}
                  win={win}
                  actors={page.actors}
                  nowMs={nowMs}
                  areaName={areaNames.get(win.projectId)}
                />
              ),
            )}
            {more > 0 ? (
              <div className="flex h-9 items-center border-b border-border ps-[46px] pe-5 max-sm:ps-10">
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => setOpen((before) => new Set(before).add(day))}
                  data-wins-more={day}
                >
                  Show {formatInt(more)} more
                </Button>
              </div>
            ) : null}
          </section>
        );
      })}
    </>
  );
}

/** Each chip's symbol: a task's mark in its bar's colour on the open tasks chart, or the icon its rows wear. */
const DAY_CHIP_ICONS: Readonly<Record<DayStatKind, ReactNode>> = {
  done: <StatusMark status="done" size={14} label={null} />,
  open: <StatusMark status="open" size={14} label={null} />,
  pullRequests: <GitMerge size={14} className="text-ink-3" />,
  commits: <GitCommitHorizontal size={14} className="text-ink-3" />,
  decided: <Split size={14} className="text-ink-3" />,
  finished: <Layers size={14} className="text-ink-3" />,
};

/** A day's count as a chip: how many are live after a globe in green, as the rows say Live; how many were created the same day after the chart's hollow mark. */
function DayChip({ stat }: { stat: DayStat }) {
  const part: ChipPart | null =
    stat.part === null
      ? null
      : stat.kind === 'done'
        ? { ...stat.part, icon: <span className="block size-2 rounded-[2px] border border-ink-3" /> }
        : { ...stat.part, icon: <Globe size={12} />, className: 'text-done' };
  return (
    <StatChip
      icon={DAY_CHIP_ICONS[stat.kind]}
      count={stat.count}
      label={stat.label}
      part={part}
      words={stat.words}
      kind={stat.kind}
    />
  );
}

const idOf = (win: Win) => (win.kind === 'shipped' ? (win.tasks[0]?.id ?? win.at) : win.id);

function WinRow({
  win,
  actors,
  nowMs,
  areaName,
}: { win: Win; nowMs: number; areaName: string | undefined } & NamesActors) {
  if (win.kind === 'shipped') return <ShippedRow win={win} nowMs={nowMs} areaName={areaName} />;
  if (win.kind === 'decided') return <DecidedRow win={win} actors={actors} nowMs={nowMs} />;
  return <FinishedRow win={win} nowMs={nowMs} />;
}

/** A completed agent result with the evidence available on its source task. */
function AgentResultRow({ result, actors, nowMs }: { result: AgentResult; nowMs: number } & NamesActors) {
  const actor = actorLabel(result.by, actors);
  return (
    <Row data-wins-row="result" className="h-auto items-start px-0 py-3 max-sm:px-0">
      <Avatar name={actor} model={result.model} agent={!isNamedPerson(result.by, actors)} decorative />
      <RowId>{result.id}</RowId>
      <div className="min-w-0 flex-1">
        <RowTitle className="block">
          <TaskLink id={result.id} title={result.title} />
        </RowTitle>
        {result.summary ? (
          <p className="m-0 mt-0.5 text-meta wrap-anywhere text-ink-2">{markdownPlainText(result.summary)}</p>
        ) : null}
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-meta text-ink-3">
          <span className="wrap-anywhere">{actor}</span>
          {result.link ? (
            <a href={result.link} target="_blank" rel="noreferrer" className="text-accent-text hover:underline">
              View evidence
            </a>
          ) : null}
          {result.check ? (
            <details className="min-w-0 wrap-anywhere">
              <summary className="cursor-pointer text-ink-2 hover:text-ink">Check passed</summary>
              <code>{result.check}</code>
            </details>
          ) : null}
        </div>
      </div>
      <RowAge>{formatAge(ageMs(nowMs, result.at))}</RowAge>
    </Row>
  );
}

function ActivityRow({
  kind,
  id,
  title,
  to,
  icon,
  at,
  nowMs,
  children,
}: {
  kind: Win['kind'];
  id: string | undefined;
  title: string;
  to: string | undefined;
  icon: ReactNode;
  at: string;
  nowMs: number;
  children: ReactNode;
}) {
  return (
    <Row data-wins-row={kind} className="h-auto min-w-0 items-start px-0 py-3 max-sm:px-0 sm:items-center">
      <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center sm:mt-0">{icon}</span>
      {id ? <RowId>{id}</RowId> : null}
      <div className="grid min-w-0 flex-1 gap-1">
        <RowTitle to={to} className="whitespace-normal wrap-anywhere">
          {title}
        </RowTitle>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-meta text-ink-2">{children}</div>
      </div>
      <RowAge className="hidden sm:block">
        <time dateTime={at}>{formatAge(ageMs(nowMs, at))}</time>
      </RowAge>
      {to !== undefined ? <ChevronRight size={14} className="mt-0.5 shrink-0 text-ink-3 sm:mt-0" aria-hidden /> : null}
    </Row>
  );
}

function TaskLink({ id, title }: { id: string; title: string }) {
  const paths = usePaths();
  return (
    <Link to={paths.task(id)} className="text-ink no-underline outline-none focus-visible:underline">
      {title}
    </Link>
  );
}

function ShippedRow({ win, nowMs, areaName }: { win: ShippedWin; nowMs: number; areaName: string | undefined }) {
  const paths = usePaths();
  const [task] = win.tasks;
  const others = win.tasks.length - 1;
  const live = win.stage === 'live';
  const Icon = live ? Globe : GitMerge;
  return (
    <ActivityRow
      kind="shipped"
      id={task?.id}
      title={task?.title ?? 'Recorded change'}
      to={task ? paths.task(task.id) : undefined}
      icon={<Icon aria-hidden size={15} className={live ? 'text-done' : 'text-ink-3'} />}
      at={win.at}
      nowMs={nowMs}
    >
      <span className={live ? 'text-done' : undefined}>{stageLabel(win.stage)}</span>
      <DeliveryEvidence pullRequest={win.pullRequest} commit={win.commit} source={areaName} />
      {others > 0 ? <span>and {formatInt(others)} more</span> : null}
    </ActivityRow>
  );
}

function DecidedRow({ win, actors, nowMs }: { win: DecidedWin; nowMs: number } & NamesActors) {
  const paths = usePaths();
  return (
    <ActivityRow
      kind="decided"
      id={win.id}
      title={win.title}
      to={paths.task(win.id)}
      icon={<Split aria-hidden size={15} className="text-ink-3" />}
      at={win.at}
      nowMs={nowMs}
    >
      <span className="wrap-anywhere">Chose {win.label}</span>
      <span className="wrap-anywhere text-ink-3">{actorLabel(win.by, actors)}</span>
    </ActivityRow>
  );
}

/** A registered Project opens its overview. Other completions open the epic's task. */
function FinishedRow({ win, nowMs }: { win: FinishedWin; nowMs: number }) {
  const paths = usePaths();
  const area = win.projectAreaKey;
  const label = area === undefined ? 'Epic finished' : 'Project finished';
  const to = area === undefined ? paths.task(win.id) : paths.boundedProject(area, win.id);
  const children = win.done === 1 ? 'direct child' : 'direct children';
  return (
    <ActivityRow
      kind="finished"
      id={win.id}
      title={win.title}
      to={to}
      icon={<StatusMark status="done" size={17} label={null} />}
      at={win.at}
      nowMs={nowMs}
    >
      <span>
        {label} · {formatInt(win.done)} {children} done
      </span>
    </ActivityRow>
  );
}
