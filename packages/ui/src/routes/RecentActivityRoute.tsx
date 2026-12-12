import { actorIdentity } from '@ntasks/domain';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChartNoAxesColumn, ChevronDown, GitCommitHorizontal, GitMerge, GitPullRequest, Split } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTasksApi } from '../api/context';
import type { AgentResult, DecidedWin, FinishedWin, ShippedWin, Win, WinsDay, WinsPage } from '../api/types';
import { BurndownChart } from '../components/BurndownChart';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Avatar } from '../components/ui/avatar';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../components/ui/menu';
import { GroupHeader, Row, RowAge, RowId, RowMeta, RowSpacer, RowTitle } from '../components/ui/row';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useNow } from '../hooks/useNow';
import { useCapabilities, useTaskAreas } from '../hooks/useTasks';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { markdownPlainText } from '../lib/markdown-preview';
import { usePageTitle } from '../lib/page-title';
import { areaFilter, setAreaFilter, usePaths } from '../lib/paths';
import { isAgentActor } from '../lib/symbols';
import { cn } from '../lib/utils';
import { dayIn, dayLabel, useTimeZone, weekdayDay } from '../lib/dates';
import { countsOf, firstShipped, pullRequestLabel, winsByDay, winsDayRule } from '../lib/wins';

/** The wins a day shows before Show more. */
const DAY_SHOWN = 8;
/** The tallest bar in the strip of days, in px. */
const BAR_MAX = 44;
/** The fewest wins the tallest bar stands for, so one win on a quiet week is a short bar, not a full one. */
const BAR_SCALE_LEAST = 4;
const ACTIVITY_LINK =
  'inline-flex min-h-10 items-center rounded-sm text-label font-medium text-accent-text no-underline hover:underline focus-visible:outline-2 focus-visible:outline-accent';

/** Activity history and throughput share the same Area filter, but read independently. */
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
      {hasRules ? (
        <div className="mx-auto flex w-full max-w-[1184px] justify-end px-4 pt-2 sm:px-6">
          <Link className={ACTIVITY_LINK} to={`${paths.rules}?view=activity`}>
            Rule activity
          </Link>
        </div>
      ) : null}
      <RecentActivity project={project} closedTasks={closedTasks} />
    </>
  );
}

function RecentActivity({ project, closedTasks }: { project: string | undefined; closedTasks: string | null }) {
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

  return (
    <div className="mx-auto w-full max-w-[1184px] min-w-0 pb-6">
      <WorkTrends project={project} outcomes={wins.data?.pages[0]} />
      {wins.data === undefined ? (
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
          {wins.data.pages.map((page, index) => (
            <WinsFeed key={page.from} page={page} nowMs={now} first={index === 0} />
          ))}
          <div className="flex min-h-12 flex-wrap items-center gap-3 px-4 sm:px-6">
            {wins.hasNextPage ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={wins.isFetchingNextPage}
                onClick={() => void wins.fetchNextPage()}
                data-wins-earlier=""
              >
                {wins.isFetchingNextPage ? 'Loading…' : 'Show the 7 days before'}
              </Button>
            ) : (
              <span className="text-meta text-ink-3">The feed reaches back 8 weeks.</span>
            )}
            {wins.isFetchNextPageError ? (
              <span className="text-meta text-ink" role="status">
                Couldn't load the days before.
              </span>
            ) : null}
            {closedTasks !== null ? (
              <Link className={`ms-auto ${ACTIVITY_LINK}`} to={closedTasks}>
                Browse recent task closures
              </Link>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function WorkTrends({ project, outcomes }: { project: string | undefined; outcomes: WinsPage | undefined }) {
  const api = useTasksApi();
  const now = useNow();
  const zone = useTimeZone();
  const burndown = useQuery({
    queryKey: ['tasks', { burndown: project ?? null, zone }],
    queryFn: ({ signal }) => api.burndown({ project, timeZone: zone }, signal),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const shippedFrom = outcomes ? firstShipped([outcomes]) : null;
  return (
    <div className="grid min-w-0 gap-4 px-3 py-4 sm:px-6 sm:py-6 min-[1250px]:grid-cols-2" data-productivity="">
      {outcomes && (
        <section
          aria-labelledby="weekly-activity-heading"
          className="min-w-0 rounded-xl border border-border bg-surface"
        >
          <header className="flex flex-wrap items-baseline justify-between gap-2 px-3.5 pt-3.5 sm:px-5 sm:pt-4.5">
            <h2 id="weekly-activity-heading" className="m-0 text-base font-semibold text-ink">
              Recorded outcomes
            </h2>
            <span className="text-meta text-ink-3">Last 7 days</span>
          </header>
          <dl
            className="grid grid-cols-2 gap-2 px-3.5 pt-3.5 sm:grid-cols-4 sm:px-5 min-[1250px]:grid-cols-2"
            data-wins-summary=""
          >
            <Total count={outcomes.totals.shipped} label="Changes shipped" tone="shipped" />
            <Total count={outcomes.totals.decided} label="Decisions answered" tone="decided" />
            <Total count={outcomes.totals.finished} label="Projects and epics finished" tone="finished" />
            <Total count={outcomes.totals.approved} label="Approvals" />
          </dl>
          <DayStrip days={outcomes.days} today={dayIn(now, zone)} />
          <div className="flex flex-wrap items-center justify-between gap-x-3 px-3.5 pb-2 sm:px-5">
            {shippedFrom !== null || (!outcomes.shippedBefore && outcomes.totals.shipped === 0) ? (
              <p className="m-0 text-meta text-ink-3" data-wins-note="">
                {shippedFrom !== null
                  ? `Merges are recorded from ${dayLabel(shippedFrom)}.`
                  : 'No merges recorded yet.'}
              </p>
            ) : null}
          </div>
        </section>
      )}
      <div className="min-w-0 rounded-xl border border-border bg-surface" data-burndown-section="">
        {burndown.data !== undefined ? (
          <BurndownChart page={burndown.data} nowMs={now} zone={zone} />
        ) : burndown.isError ? (
          <ReadFailed
            title="Couldn't load the open tasks"
            error={burndown.error}
            retrying={burndown.isFetching}
            onRetry={() => void burndown.refetch()}
          />
        ) : (
          <div className="px-6 py-4 max-sm:px-3.5" role="status">
            <span className="sr-only">Loading…</span>
            <div aria-hidden className="skeleton h-[313px] rounded-md" />
          </div>
        )}
      </div>
    </div>
  );
}

function Total({ count, label, tone }: { count: number; label: string; tone?: 'shipped' | 'decided' | 'finished' }) {
  return (
    <div className="flex min-w-0 flex-col-reverse justify-end gap-1 py-1.5">
      <dt className="flex items-start gap-1.5 text-meta text-ink-2">
        {tone ? (
          <span
            aria-hidden
            className={cn(
              'mt-[0.2em] size-2.25 shrink-0',
              tone === 'shipped' && 'rounded-xs bg-done',
              tone === 'decided' && 'rounded-xs bg-ink-2',
              tone === 'finished' && 'rounded-full inset-ring-2 inset-ring-done',
            )}
          />
        ) : null}
        <span className="min-w-0">{label}</span>
      </dt>
      <dd className="nums m-0 text-xl leading-tight font-semibold text-ink">{formatInt(count)}</dd>
    </div>
  );
}

/**
 * The seven days as a strip: each day's wins as one bar, shipped in green
 * under decided in Text 2, and a green ring for each epic finished. A day
 * with none says Nothing. Today's day is ringed in Accent.
 */
function DayStrip({ days, today }: { days: readonly WinsDay[]; today: string }) {
  const most = Math.max(BAR_SCALE_LEAST, ...days.map((day) => day.shipped + day.decided));
  const height = (count: number) => (count === 0 ? 0 : Math.max(2, Math.round((count / most) * BAR_MAX)));
  return (
    <ol
      className="m-0 grid list-none grid-cols-7 gap-2 px-5 pt-4.5 pb-3 max-sm:gap-1 max-sm:px-3.5"
      aria-label="Recorded outcomes by day"
      data-wins-strip=""
    >
      {days.map((day) => {
        const total = day.shipped + day.decided + day.finished;
        return (
          <li
            key={day.day}
            className={cn(
              'flex min-w-0 flex-col gap-1.5 px-1 pt-2 pb-2.5',
              day.day === today && 'rounded-md bg-accent-soft',
            )}
            aria-current={day.day === today ? 'date' : undefined}
            aria-label={`${dayLabel(day.day)}: ${total === 0 ? 'nothing' : winsDayRule(day)}`}
            data-wins-day={day.day}
          >
            <span className="flex flex-col gap-0.5 text-xs text-ink-3 max-sm:items-center">
              <b className="text-label font-semibold text-ink max-sm:hidden">{weekdayDay(day.day).split(' ')[0]}</b>
              {/* A phone has room for the date alone; the cell's name says the day in full. */}
              <b className="hidden text-xs font-semibold text-ink max-sm:block">{Number(day.day.slice(8))}</b>
              <span className="nums min-h-4 max-sm:hidden">{total > 0 ? formatInt(total) : ''}</span>
            </span>
            <span aria-hidden className="flex h-16 flex-col justify-end gap-0.75 max-sm:items-center">
              {total === 0 ? (
                <span className="text-meta text-ink-3">—</span>
              ) : (
                <>
                  {day.finished > 0 ? (
                    <span className="flex flex-wrap gap-0.75">
                      {Array.from({ length: Math.min(day.finished, 8) }, (_, i) => (
                        <span key={i} className="size-2.25 rounded-full inset-ring-2 inset-ring-done" />
                      ))}
                    </span>
                  ) : null}
                  <span className="flex w-full flex-col overflow-hidden rounded-[3px] max-sm:w-3">
                    {day.decided > 0 ? (
                      <span className="block bg-ink-2" style={{ height: height(day.decided) }} />
                    ) : null}
                    {day.shipped > 0 ? (
                      <span
                        className={cn('block bg-done', day.decided > 0 && 'mt-px')}
                        style={{ height: height(day.shipped) }}
                      />
                    ) : null}
                  </span>
                </>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** One read's wins under their days, newest first; a day with many shows eight, then Show more. */
function WinsFeed({ page, nowMs, first }: { page: WinsPage; nowMs: number; first: boolean }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The server cut these days in the zone it names; an older server names none and cut them in UTC.
  const days = winsByDay([...page.wins, ...(page.results ?? [])], page.timeZone ?? 'UTC');
  if (days.length === 0) {
    if (first)
      return <EmptyState icon={<ChartNoAxesColumn />} title="No recent outcomes or agent results" className="py-12" />;
    return (
      <div className="flex h-9 items-center border-b border-border px-6 text-meta text-ink-3 max-sm:px-4">
        No activity from {dayLabel(page.days[0]?.day ?? '')} to {dayLabel(page.days.at(-1)?.day ?? '')}
      </div>
    );
  }
  return (
    <>
      {days.map(({ day, wins }) => {
        const shown = open.has(day) ? wins : wins.slice(0, DAY_SHOWN);
        const more = wins.length - shown.length;
        const counts = winsDayRule(countsOf(wins.filter((row) => row.kind !== 'result')));
        return (
          <section key={day} aria-label={dayLabel(day)} data-wins-group={day}>
            <GroupHeader
              label={dayLabel(day)}
              count={wins.length}
              end={<span className="text-meta font-normal text-ink-3 max-sm:hidden">{counts}</span>}
            />
            {shown.map((win) =>
              win.kind === 'result' ? (
                <AgentResultRow key={`result ${win.id}`} result={win} nowMs={nowMs} />
              ) : (
                <WinRow key={`${win.kind} ${idOf(win)}`} win={win} nowMs={nowMs} />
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

const idOf = (win: Win) => (win.kind === 'shipped' ? (win.tasks[0]?.id ?? win.at) : win.id);

function WinRow({ win, nowMs }: { win: Win; nowMs: number }) {
  if (win.kind === 'shipped') return <ShippedRow win={win} nowMs={nowMs} />;
  if (win.kind === 'decided') return <DecidedRow win={win} nowMs={nowMs} />;
  return <FinishedRow win={win} nowMs={nowMs} />;
}

/** A completed agent result with the evidence available on its source task. */
function AgentResultRow({ result, nowMs }: { result: AgentResult; nowMs: number }) {
  const actor = actorIdentity(result.by).name;
  return (
    <Row data-wins-row="result" className="h-auto items-start py-2.5">
      <Avatar name={result.by} model={result.model} agent decorative />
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

/** A row's facts on a second line, on a phone only, where the row has no room for them. */
function PhoneLine({ children }: { children: ReactNode }) {
  return (
    <span className="hidden min-w-0 basis-full truncate ps-[25px] text-meta text-ink-3 max-sm:block" data-wins-phone="">
      {children}
    </span>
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

/**
 * A change that merged or went live: its first task, how many more it closed,
 * its pull request, or its commit when it has none, and its stage.
 */
function ShippedRow({ win, nowMs }: { win: ShippedWin; nowMs: number }) {
  const [task] = win.tasks;
  const others = win.tasks.length - 1;
  const stage = win.stage === 'live' ? 'Live' : 'Merged';
  return (
    <Row tint="done" data-wins-row="shipped" className="max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:py-2.5">
      <GitMerge aria-label="Shipped" size={15} className="shrink-0 text-ink-3" />
      <RowId>{task?.id ?? ''}</RowId>
      <RowTitle className="max-sm:flex-1">{task ? <TaskLink id={task.id} title={task.title} /> : null}</RowTitle>
      {others > 0 ? <RowMeta>and {formatInt(others)} more</RowMeta> : null}
      <RowSpacer className="max-sm:hidden" />
      {win.pullRequest !== null ? (
        <RowMeta>
          <GitPullRequest aria-hidden />
          <a
            href={win.pullRequest}
            target="_blank"
            rel="noreferrer"
            className="text-accent-text no-underline hover:underline"
          >
            {pullRequestLabel(win.pullRequest)}
          </a>
        </RowMeta>
      ) : win.commit !== null ? (
        <RowMeta>
          <GitCommitHorizontal aria-hidden />
          <span className="nums">{win.commit.slice(0, 7)}</span>
        </RowMeta>
      ) : null}
      <RowMeta className="w-12">{stage}</RowMeta>
      <RowAge>{formatAge(ageMs(nowMs, win.at))}</RowAge>
      <PhoneLine>
        {win.pullRequest !== null ? (
          <a className="text-accent-text hover:underline" href={win.pullRequest} target="_blank" rel="noreferrer">
            {pullRequestLabel(win.pullRequest)}
          </a>
        ) : (
          win.commit?.slice(0, 7)
        )}
        {win.pullRequest || win.commit ? ' · ' : ''}
        {others > 0 ? `and ${formatInt(others)} more · ` : ''}
        {stage}
      </PhoneLine>
    </Row>
  );
}

/** A person's answer: the task, the option they chose and who chose it. */
function DecidedRow({ win, nowMs }: { win: DecidedWin; nowMs: number }) {
  return (
    <Row tint="done" data-wins-row="decided" className="max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:py-2.5">
      <Split aria-label="Decided" size={15} className="shrink-0 text-ink-3" />
      <RowId>{win.id}</RowId>
      <RowTitle className="max-sm:flex-1">
        <TaskLink id={win.id} title={win.title} />
      </RowTitle>
      <RowSpacer className="max-sm:hidden" />
      <RowMeta className="min-w-0 shrink-[4]">
        Chose <span className="truncate text-ink-2">{win.label}</span>
      </RowMeta>
      <Avatar name={win.by} agent={isAgentActor(win.by)} />
      <RowAge>{formatAge(ageMs(nowMs, win.at))}</RowAge>
      <PhoneLine>Chose {win.label}</PhoneLine>
    </Row>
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
    <Row
      tint="done"
      data-wins-row="finished"
      className="h-12 max-sm:h-auto max-sm:flex-wrap max-sm:gap-y-0.5 max-sm:py-2.5"
    >
      <StatusMark status="done" size={20} label={null} className="-mx-0.5" />
      <RowId>{win.id}</RowId>
      <RowTitle to={to} className="font-semibold max-sm:flex-1">
        {win.title}
      </RowTitle>
      <RowSpacer className="max-sm:hidden" />
      <RowMeta>
        {label} · <span className="nums">{formatInt(win.done)}</span> {children} done
      </RowMeta>
      <RowAge>{formatAge(ageMs(nowMs, win.at))}</RowAge>
      <PhoneLine>
        {label} · {formatInt(win.done)} {children} done
      </PhoneLine>
    </Row>
  );
}
