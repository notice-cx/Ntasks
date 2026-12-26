import { Bot, Eye, Pencil, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { AgentReach, ConnectedAgent, TaskArea } from '../../api/types';
import { AreaIcon } from '../../components/AreaIcon';
import { PageSkeleton, ReadFailed } from '../../components/surface';
import { Avatar } from '../../components/ui/avatar';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { FieldError } from '../../components/ui/field';
import { RowTitle } from '../../components/ui/row';
import { SettingsGroup, SettingsSection } from '../../components/ui/settings';
import { WorkspaceIcon } from '../../components/ui/symbols';
import { useNow } from '../../hooks/useNow';
import { useTaskAreas } from '../../hooks/useTasks';
import { useAgents, useRevokeAgent, useWorkspace, type EndedAgent } from '../../hooks/useWorkspace';
import { calendarTime, useTimeZone } from '../../lib/dates';
import { CONNECT_AGENT } from '../../lib/guides';
import { cn } from '../../lib/utils';

const ACCESS: Readonly<Record<AgentReach['access'], { words: string; Icon: LucideIcon }>> = {
  write: { words: 'Read and change', Icon: Pencil },
  read: { words: 'Read', Icon: Eye },
};

/** A fact with its 14 px symbol before it. */
const FACT = 'inline-flex min-w-0 items-center gap-1.25';

/**
 * Settings's Agents tab: the agents the person allowed, in every workspace,
 * each with what it may do, where, and when it was allowed. End access ends
 * one of them, after a step that says what that does.
 */
export function AgentsSection() {
  const list = useRef<HTMLDivElement>(null);
  return (
    <SettingsSection title="Agents" description="Agents you allowed to work on tasks, across all your workspaces.">
      {/* Takes the focus a row held when the row goes, so the keyboard stays in the list. */}
      <div ref={list} tabIndex={-1} className="outline-none">
        <AgentList takeFocus={() => list.current?.focus()} />
      </div>
    </SettingsSection>
  );
}

function AgentList({ takeFocus }: { takeFocus: () => void }) {
  const list = useAgents();
  const olderError = useId();
  const catalog = useTaskAreas();
  /** The agent whose end got no answer, until the list is read again and shows whether it is there. */
  const [unsure, setUnsure] = useState<string | null>(null);
  useEffect(() => setUnsure(null), [list.dataUpdatedAt]);
  if (list.isError && !list.isFetchNextPageError)
    return (
      <ReadFailed
        title={
          unsure === null ? "Couldn't load your agents" : `No answer from Ntasks. ${unsure} may still have access.`
        }
        error={list.error}
        retrying={list.isFetching}
        onRetry={() => void list.refetch()}
      />
    );
  // Without the Areas' names a row counts them, so a catalog that failed still leaves every agent to end.
  if (list.isPending || catalog.isPending) return <PageSkeleton shape="list" />;
  const agents = list.data.pages.flatMap((page) => page.agents);
  const last = list.data.pages.at(-1);
  if (agents.length === 0)
    return (
      <EmptyState
        icon={<Bot />}
        title="No agents allowed"
        action={
          <Button asChild>
            <a href={CONNECT_AGENT} target="_blank" rel="noreferrer">
              Connect an agent
            </a>
          </Button>
        }
      />
    );
  return (
    <>
      <SettingsGroup>
        <ul className="m-0 list-none p-0 [&>li+li]:border-t [&>li+li]:border-border" aria-label="Agents">
          {agents.map((agent) => (
            <AgentRow
              key={agent.clientId}
              agent={agent}
              areas={catalog.data ?? []}
              onOutcome={(outcome, name) => {
                if (outcome === 'working') return;
                if (outcome === 'ended') toast.success(`Ended access for ${name}`);
                else if (outcome === 'gone') toast(`${name} is no longer in your list`);
                else setUnsure(name);
                takeFocus();
              }}
            />
          ))}
        </ul>
      </SettingsGroup>
      {list.hasNextPage ? (
        <div className="mt-3">
          {list.isFetchNextPageError ? <FieldError id={olderError}>Couldn’t load older agents.</FieldError> : null}
          <Button
            aria-describedby={list.isFetchNextPageError ? olderError : undefined}
            disabled={list.isFetching}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Loading…' : 'Show older agents'}
          </Button>
        </div>
      ) : last?.more ? (
        <p className="mt-3 text-sm text-ink-2">Update Ntasks to see older agents.</p>
      ) : null}
    </>
  );
}

/** One agent: its name, when it was allowed, and what it may do on a line for each workspace. */
function AgentRow({
  agent,
  areas,
  onOutcome,
}: {
  agent: ConnectedAgent;
  areas: readonly TaskArea[];
  onOutcome: (outcome: EndedAgent, name: string) => void;
}) {
  const now = useNow();
  const zone = useTimeZone();
  const factsId = useId();
  const [confirming, setConfirming] = useState(false);
  const endButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) endButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const name = agent.name ?? 'Unnamed agent';
  return (
    <li className="flex flex-col gap-1.5 py-2.5 ps-4 pe-2 text-sm" data-agent-row={agent.clientId}>
      <div className="flex min-h-6.5 flex-wrap items-center gap-x-2.5 gap-y-1">
        <Avatar name={name} agent size={20} decorative />
        <RowTitle className="flex-1" title={name}>
          {name}
        </RowTitle>
        {/* Agents of one name differ by these facts, so the button is described by them. */}
        <span
          id={factsId}
          className="nums text-meta text-ink-3 max-sm:order-last max-sm:basis-full max-sm:ps-7.5"
          data-agent-allowed=""
        >
          Allowed {calendarTime(agent.approvedAt, now, zone)}
        </span>
        {/* Keeps its place while the step under it is open, so the date does not move. */}
        <Button
          ref={endButton}
          size="sm"
          variant="ghost"
          style={confirming ? { visibility: 'hidden' } : undefined}
          aria-label={`End access for ${name}`}
          aria-describedby={factsId}
          onClick={() => setConfirming(true)}
        >
          End access
        </Button>
      </div>
      <Reach reach={agent.reach} areas={areas} />
      {confirming ? (
        <ConfirmEnd
          clientId={agent.clientId}
          name={name}
          onCancel={() => setConfirming(false)}
          onOutcome={(outcome) => onOutcome(outcome, name)}
        />
      ) : null}
    </li>
  );
}

/**
 * What an agent may do, a line for each workspace: its access, the workspace
 * when the person has several, and the Areas. The open workspace's Areas are
 * named; another's are counted, since only their ids are known here.
 */
function Reach({ reach, areas }: { reach: readonly AgentReach[]; areas: readonly TaskArea[] }) {
  const { workspace: open, workspaces } = useWorkspace();
  if (reach.length === 0) return <p className="m-0 ps-7.5 text-meta text-ink-3">No Areas</p>;
  return (
    <ul className="m-0 grid list-none grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 p-0 ps-7.5 pe-2 text-meta text-ink-2 max-sm:flex max-sm:flex-col max-sm:gap-y-2">
      {reach.map(({ workspaceId, access, areaIds }) => {
        const { words, Icon } = ACCESS[access];
        const workspace = workspaces.find((row) => row.workspaceId === workspaceId);
        // Workspaces restored from one backup share Area ids, and each names its Areas itself.
        const named = workspaceId === open.workspaceId ? areas.filter((area) => areaIds?.includes(area.areaId)) : [];
        const unnamed = (areaIds?.length ?? 0) - named.length;
        return (
          // On a phone the facts follow each other and wrap, so no name is cut to fit a column.
          <li
            key={`${workspaceId} ${access}`}
            className="col-span-2 grid grid-cols-subgrid items-start max-sm:flex max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-1"
          >
            <span className={FACT}>
              <Icon aria-hidden size={14} className="shrink-0 text-ink-3" />
              {words}
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 max-sm:contents">
              {workspaces.length > 1 || workspace === undefined ? (
                <span className={cn(FACT, 'text-ink')}>
                  {workspace ? <WorkspaceIcon workspaceId={workspaceId} name={workspace.name} size={14} /> : null}
                  <span className="truncate">{workspace?.name ?? 'Another workspace'}</span>
                </span>
              ) : null}
              {areaIds === null ? <span>All Areas</span> : null}
              {named.map((area) => (
                <span key={area.areaId} className={FACT}>
                  <AreaIcon area={area} size={14} />
                  <span className="truncate">{area.name}</span>
                </span>
              ))}
              {unnamed > 0 ? (
                <span>
                  {unnamed} {named.length > 0 ? 'other ' : ''}Area{unnamed === 1 ? '' : 's'}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The step before an agent ends: what ending does, and the button that does it. An agent that still works says so here, with the button to try again. */
function ConfirmEnd({
  clientId,
  name,
  onCancel,
  onOutcome,
}: {
  clientId: string;
  name: string;
  onCancel: () => void;
  onOutcome: (outcome: EndedAgent) => void;
}) {
  const end = useRevokeAgent();
  const effectId = useId();
  const errorId = useId();

  function confirm() {
    if (end.isPending) return;
    // The row goes with the agent, so what follows runs from the promise and not from the row's own callbacks.
    end.mutateAsync(clientId).then(onOutcome, () => undefined);
  }

  return (
    <div
      role="group"
      aria-label={`End access for ${name}`}
      aria-describedby={effectId}
      className="flex flex-col gap-2 ps-7.5 pt-1"
      data-confirm-end=""
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || end.isPending) return;
        event.preventDefault();
        onCancel();
      }}
    >
      <p id={effectId} className="m-0 text-label text-ink">
        Its next call is refused. To use it again, sign in from the agent and allow it.
      </p>
      <div role="alert">
        {end.data === 'working' ? (
          <FieldError id={errorId}>Couldn't end access. It still works. Try again.</FieldError>
        ) : null}
      </div>
      {/* Only marked as disabled while it ends: a button that is disabled drops the keyboard's focus. */}
      <span className="flex items-center gap-1.5 self-end">
        <Button
          autoFocus
          size="sm"
          variant="ghost"
          aria-disabled={end.isPending}
          onClick={() => {
            if (!end.isPending) onCancel();
          }}
        >
          Cancel
        </Button>
        <Button size="sm" aria-disabled={end.isPending} data-confirm-end-access="" onClick={confirm}>
          {end.isPending ? 'Ending…' : 'End access'}
        </Button>
      </span>
    </div>
  );
}
