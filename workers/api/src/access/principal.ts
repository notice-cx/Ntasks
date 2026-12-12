/**
 * Who sent a request, once the token verifier has checked it. The Worker
 * hands the API the sender in the API's own shape (authenticator.ts), which
 * src/auth.ts checks each Area against; the task engine never sees a
 * principal, only the `Actor` and retry principal made from it.
 */
import { TASK_LIMITS, actorIdentity, type Actor, type AreaId } from '@ntasks/domain';
import { SCOPES, type AreaAccess } from '../auth.ts';
import type { Workspace, WorkspaceRole } from '../workspaces.ts';

/** A workspace a person belongs to, and their role there. */
export interface Membership {
  readonly workspace: Workspace;
  readonly role: WorkspaceRole;
}

/** The Areas an agent was granted in one workspace. */
export type WorkspaceGrants = { readonly workspace: Workspace } & (
  { readonly areas: ReadonlyMap<AreaId, AreaAccess> } | { readonly areas: 'all'; readonly access: AreaAccess }
);

/** A person, signed in in their own browser or through a connected app.
 * Reaches every Area of each workspace they belong to; through an app,
 * only the app's workspace. */
export interface PersonPrincipal {
  readonly kind: 'person';
  /** Stable and opaque: the retry principal for idempotency keys. */
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  /** Whether they are a deployment admin, who may create workspaces: the setup page recorded them, or their GitHub id is in OWNER_GITHUB_IDS. Never through an app. */
  readonly admin: boolean;
  readonly memberships: readonly Membership[];
  /** The time zone they chose in Settings, an IANA name; absent leaves it to their browser. */
  readonly timeZone?: string;
  /** The connected app the person signed in to, when its token sent the
   * request; absent for their own browser session (`ownSession`). */
  readonly app?: ConnectedApp;
}

/** A connected app a person acts through: an OAuth client an owner of one workspace registered. */
export interface ConnectedApp {
  readonly clientId: string;
  /** The name its owner registered it with, as the person saw it when allowing it. */
  readonly name: string;
  /** The scopes its token carries; they bound what the person's role allows. */
  readonly scopes: readonly string[];
}

/** Whether this is a person in their own browser session, not through a connected app. Only that session manages access. */
export function ownSession(principal: Principal): principal is PersonPrincipal {
  return principal.kind === 'person' && principal.app === undefined;
}

/** An AI agent acting for the person who approved it, over OAuth. */
export interface AgentPrincipal {
  readonly kind: 'agent';
  readonly id: string;
  /** The person the agent acts for. */
  readonly userId: string;
  /** That person's name, which their own writes are recorded under (`personActor`). */
  readonly personName: string;
  readonly clientId: string;
  /** The active consent's identifier. The person can use it to review their grant. */
  readonly consentId: string;
  /** The deployment's configured origin. */
  readonly origin: string;
  /** The name the agent's client registered with, as the person saw it when approving. */
  readonly name: string;
  /** The Areas the person granted, by workspace, each lowered to what the
   * token's scopes allow; only in workspaces the person still belongs to. */
  readonly workspaces: readonly WorkspaceGrants[];
}

/** A service, such as a NoticeOS installation, with a named credential in one workspace. */
export interface ServicePrincipal {
  readonly kind: 'service';
  readonly id: string;
  readonly credentialId: string;
  readonly name: string;
  /** The workspace the credential belongs to, which every request it sends reaches. */
  readonly workspace: Workspace;
  readonly areas: ReadonlyMap<AreaId, AreaAccess>;
  /** Whether it may read the workspace's whole store for a backup, whatever its Areas (GET /api/backup). */
  readonly backup: boolean;
  /** Whether it may load rows into the workspace's store while it is empty (POST /api/restore). */
  readonly restore: boolean;
  /**
   * The agent the service says a request is for (authenticator.ts). It names
   * the actor; it grants nothing beyond the credential's own Areas.
   */
  readonly onBehalfOf?: string;
}

/** Anyone, reading the deployment's public workspace without signing in
 * (visitor.ts). It reads every Area there and changes nothing. */
export interface VisitorPrincipal {
  readonly kind: 'visitor';
  readonly id: 'visitor';
  readonly name: 'anyone';
  readonly workspace: Workspace;
}

export type Principal = PersonPrincipal | AgentPrincipal | ServicePrincipal | VisitorPrincipal;

/**
 * Whether an answer from this principal counts as a person's own decision.
 * Only a person's does: in their browser session, or through a connected app
 * they granted `tasks:decide`. An agent or a service may still pass on an
 * answer a person gave it, but the API layer records that as relayed, never
 * as the person's direct decision.
 */
export function mayDecide(principal: Principal): boolean {
  return principal.kind === 'person' && (principal.app === undefined || principal.app.scopes.includes(SCOPES.decide));
}

/** A name that starts like one of the prefixes actorOf adds. */
const PREFIXED = /^(?:agent|service|person|visitor):/u;

/**
 * Whether a person with this name is recorded as `person:<name>`: when the
 * name starts like one of the prefixes actorOf adds, or when the display rule
 * would show the bare name, or the name cut to an actor's length, as an
 * agent or a service, as it does `Claude`.
 */
function needsPersonPrefix(name: string): boolean {
  const reads = (actor: string) => actorIdentity(actor).kind !== 'person';
  return PREFIXED.test(name) || reads(name) || reads(name.slice(0, TASK_LIMITS.actor));
}

/**
 * The engine's actor for a write by this principal, with the model an agent
 * names. The task store records it as the filer, assignee, closer or author.
 * An agent picks its own name when it registers, and could pick the owner's,
 * so an agent's actor is `agent:<name>` and a service's `service:<name>`, or
 * `service:<name>/<agent>` when it acts for an agent it names. A visitor's is
 * `visitor:anyone`, though a visitor writes nothing. An owner's
 * actor is their name, or `person:<name>` when their name itself starts with
 * one of these prefixes or reads as an agent's, such as `Claude`. So an actor
 * that starts with `agent:` is always an agent, one that starts with
 * `service:` always a service, and a person is always shown as one. The engine
 * takes at most TASK_LIMITS.actor characters; the authenticator refuses an
 * agent name that would make a service's actor longer, and a longer agent or
 * owner name is cut.
 */
export function actorOf(principal: Principal, model?: string): Actor {
  const base = principal.kind === 'person' ? personActor(principal.name) : `${principal.kind}:${principal.name}`;
  const full =
    principal.kind === 'service' && principal.onBehalfOf !== undefined ? `${base}/${principal.onBehalfOf}` : base;
  const name = full.slice(0, TASK_LIMITS.actor);
  return model === undefined ? { name } : { name, model };
}

/** The actor a person with this name is recorded under. */
export function personActor(name: string): string {
  return (needsPersonPrefix(name) ? `person:${name}` : name).slice(0, TASK_LIMITS.actor);
}

/** A name as the task store records it: 1 to 255 characters, `fallback` for none. */
export function displayName(name: string | null, fallback: string): string {
  const trimmed = name?.trim() ?? '';
  return trimmed.length === 0 ? fallback : trimmed.slice(0, 255);
}

/**
 * The name a new person is recorded under, so that no two people share an
 * actor: GitHub's display name; when `held` says a person here already has
 * its actor, the name with their GitHub login, as `Alex (alex-gh)`; and when
 * even that is held, with their GitHub id, which no other account has. The
 * name is cut so the part in brackets always fits in the actor. A person
 * keeps the name they were created with, so their history stays under one
 * actor.
 */
export function uniquePersonName(
  name: string,
  account: { readonly id: string; readonly login: string },
  held: (actor: string) => boolean,
): string {
  const shown = displayName(name, 'owner');
  const cut = (suffix: string, room: number) => `${shown.slice(0, room - suffix.length).trimEnd()}${suffix}`;
  // Whether the name takes the prefix depends on where it is cut, so the cut name decides.
  const fitted = (suffix: string) => {
    const whole = cut(suffix, TASK_LIMITS.actor);
    return needsPersonPrefix(whole) ? cut(suffix, TASK_LIMITS.actor - 'person:'.length) : whole;
  };
  const named = [` (${account.login})`, ` (GitHub ${account.id})`].map(fitted);
  return [name, ...named].find((candidate) => !held(personActor(displayName(candidate, 'owner')))) ?? named.at(-1)!;
}

/**
 * The actor of the person this sender is, or acts for: a person's own, and
 * for an agent the person who approved it. A comment under this actor holds
 * that person's own words. A service acts for no person.
 */
export function personOf(principal: Principal): string | undefined {
  if (principal.kind === 'person') return personActor(principal.name);
  if (principal.kind === 'agent') return personActor(principal.personName);
  return undefined;
}
