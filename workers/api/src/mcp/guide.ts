/**
 * The task guide: the rules every agent the MCP endpoint reaches works by.
 * The server's instructions carry its start and a short writing checklist,
 * and get_task_guide returns the whole guide with a version, which changes
 * whenever the text does, so an agent knows when to read it again.
 *
 * NoticeOS's task tools served this text before Ntasks did, and agents that
 * work for NoticeOS's owner follow it; a change to it is a change to how they
 * work. Rules only one installation uses, such as how NoticeOS ranks cards or
 * keeps change classes, belong in that installation's own instructions.
 */
import { COMMENT_SUMMARY_MAX, NEXT_LABEL, type HeldTask } from '@ntasks/domain';
import { shortHash } from '../short-hash.ts';
import { TITLE_MOST } from './writing.ts';

export const COMMENT_WRITING =
  'Keep work definitions out of comments. Use reconcile_task action revise for changed scope. File work that needs its own task first and cite its ID. ' +
  `Start a detailed comment with a plain-text \`TL;DR: \` line. Write one sentence of at most ${COMMENT_SUMMARY_MAX} characters after the label. ` +
  'Lead with the outcome. Leave a blank line before the supporting details. A short comment can stand on its own.';

/** Who may comment, and what only the holder adds: a claim is for taking on the work, not for adding to it. */
export const WHO_COMMENTS =
  'Anyone who may write to a task can comment on it, held or not. Only its holder adds for and the work details (session, worktree, branch, pr, commit, next and touches).';

/** The writing rules an agent needs on connection, also used by the full guide. */
const TASK_WRITING: readonly string[] = Object.freeze([
  'Write for a product manager with engineering knowledge who has not seen the conversation. Use familiar words and lead with the outcome or the action you need from them.',
  '- Before drafting, call get_task_template with type: task for work or epics, bug for a failure, decision for a choice, human_action for steps that unblock work, goal for a measured outcome or project for a bounded effort. The template explains which fields to fill.',
  `- title: start with a verb, name the outcome or ask, and keep it within ${TITLE_MOST} characters. Leave commands, paths and commit hashes for the body.`,
  '- description: say what and why in the first sentence. Use short paragraphs, one action per numbered step and technical pointers last. Put runnable commands in fenced code blocks.',
  '- acceptance: put a checklist of observable results in the separate field for tasks. Name the approved reference, what must match and what would fail.',
  '- Project description: use ## Purpose, ## Scope and ## Execution in order. Give the reason and user outcome together, then boundaries and approach. Link references. File each deliverable and any separate verification as child tasks with dependencies and evidence.',
  '- For a task waiting on a person, put only their action or decision on their checklist. The agent verifies within the approved scope and records evidence such as the deployed commit and check results.',
  '- Use parent for required work, including findings the task needs, checks and decisions. A separate finding filed as a task takes discovered_from and the independent label. Use related for other connections and depends_on only for real blockers.',
  '- Before creating or editing task content, read it as a whole. For a clarification, update title, description and any criteria that change together. Keep a distinct outcome out of an existing task.',
]);

/** The checklist plus details for cases that need them. */
export const TASK_QUALITY: readonly string[] = Object.freeze([
  ...TASK_WRITING,
  '- For work, use ## Why for the impact and evidence, ## Fix for the intended behavior, and ## Where for relevant paths, commits or docs. A bug also has ## Steps to Reproduce with actual and expected results.',
  '- Use Markdown, define necessary internal terms on first use, and give numbers their units. Use readable link labels and name pull requests as owner/repo#123. Preserve evidence and links when rewriting task content.',
  '- Give each runnable command or snippet its own fenced block with a language tag. Omit prompts and output. Inline backticks are for identifiers, paths and settings.',
  '- Check a saved Project with get_bounded_project. An empty lint.missing confirms the three sections have content in order. Review the wording and scope separately. An absent check gives no result.',
  '- Before a batch, try the check on a known mismatch. Compare the intended IDs with unique results. Count saves, verified reads and matches separately. State what was sampled or unchecked. Inspect the rendered view for visual claims.',
  '- Prove implementation with tests or local measurements and close on that evidence. Record any unchecked production condition in the close reason and file a bug if it fails in production.',
  '- Progress comments, close reasons and pull requests state the behavior before and after, why it changed, what checks ran and what they showed, and what was skipped. Cite the repo, commits and tests. A pull request covers the scope of its task and uses its repository template when present.',
  '- For a human request, put the ask first. Say why it needs the person, where to act, what changes, and what happens after their answer. Name who acts in headings and describe pending actions as pending. Under ## What it changes, give each impact a bold label, a value with units where applicable, and who it affects.',
  '- The request version (`proposalVersion` in `get_task`) includes the task ID, type, title, description, acceptance and choices. It also includes any step text and commands and the pull request on a merge approval. Checking off a step leaves the version unchanged.',
  '- When rewriting a request, preserve the action, scope and existing options. Even a wording-only edit can change the version. Ntasks refuses an answer submitted for an older version. Show the owner the current request again before recording their answer.',
  '- A recorded choice stays tied to the version the owner saw. Once they choose, `update_task` refuses changes to the choices. File a new request if you need the owner to decide on a different action or scope.',
  '- For a decision, use the human label and pass the question and two to six options as choices. Key them a through f in order and mark exactly one recommended. Give each option a short label and its consequence. Put the reason for your recommendation in that option’s detail.',
  "- For approval, ask on the task that does the action: request_human_approval on it, or create_task's approval field when you file it. Never file another task for the same action. The approval is part of that task: list_tasks, the Area overview, counts and the web app show the one task, with the approval in its requests, and the approval keeps its own id for reconcile_task. Give the approval the action as title. Use ## Why this needs you, ## What the agent will do (with exact commands), ## What it changes, ## How we'll confirm and ## If you decline. For a merge, pass pr and leave auto-merge off. Approval turns it on and Ntasks posts the answer on the pull request.",
  '- Put small independent fixes in one pull request when they can safely ship together under the same approval. Ask once for the combined scope. Reuse the same title, description and pr on each task in the Area that needs that exact permission.',
  '- Keep one task labelled human when a person’s steps are the whole job. Put their steps in the description. Add you-do if the task also waits on approval so it stays with them. When they mark their work done, the agent can verify and record the result on that task. Ask the person for a specific result only when the agent needs it and only the person can access it.',
  "- When a person's steps unblock a separate deliverable, use the human_action template and call request_human_action on the task with that deliverable. Use ## What it changes and ## How we'll confirm in context. Each action goes in steps, with any runnable command in command. The final tick closes the request and removes it as a blocker. Check the result and record the evidence before continuing the linked work.",
  '- Production access, including reads, spending, external messages, destructive actions and material business or policy commitments require explicit owner approval for that action. Routine work within the authorized scope belongs to agents.',
]);

/** What the task tools and rules gained lately, oldest first, at most four. */
export const WHATS_CHANGED: readonly string[] = Object.freeze([
  `2026-12-21: A finding is no longer a task by default. Fix a small one in your current change, put a minor one on its Area's Small fixes list, and file a task only for the rest. Findings along the way says how.`,
  '2026-12-21: An approval or request to do steps that only one task in its Area waits on is part of that task. Lists and counts show the task, with the request in requests and partOf on the request; list_tasks with type gate lists the requests themselves.',
  '2026-12-25: get_task shows a version, and update_task takes it as expected_version. An edit made from an older copy of the task is then refused, changes nothing and names the current version.',
  '2026-12-27: close_task takes pushed: false for a commit that is only on your machine. The task shows as not pushed until GitHub or report_delivery with stage built says it is. Workflow step 5 says so.',
]);

/** The label, title and description of an Area's Small fixes list: one open
 * task whose unchecked acceptance lines are the fixes waiting. Agents find it
 * by the label, so every copy of the guide and docs names the same one. */
const SMALL_FIXES_LABEL = 'small-fixes';
const SMALL_FIXES_TITLE = 'Clear the small fixes list';
const SMALL_FIXES_DESCRIPTION =
  'Minor fixes agents found during other work in this Area. Each unchecked acceptance line is one fix; the next agent working in the Area clears them in one session.';

/** Where something found during other work goes, so minor findings stop
 * becoming tasks of their own. */
const FINDINGS: readonly string[] = Object.freeze([
  'Something you find while working on a task, outside what that task asks for, takes the first of these paths that fits:',
  '1. Fix it in your current change when it takes under about 15 minutes, belongs in the same repository and needs no production access and no owner decision. File no task. Name the fix in the close reason, or in the progress comment for the push that holds it.',
  "2. Add it to its Area's Small fixes list when it would be priority 3 or 4, you cannot fix it now, and it needs no production access, owner decision or spending. File no task.",
  '3. File it as its own task in every other case: a bug that matters (priority 0 to 2), or anything that needs the owner, production access or spending. Use parent when the current task needs it, or discovered_from with the independent label when it can finish separately.',
  `The Small fixes list is one open task per Area, titled "${SMALL_FIXES_TITLE}", with the \`${SMALL_FIXES_LABEL}\` label and priority 3. Each unchecked line of its acceptance is one fix: what to change, the repository and path, and the task it was found in, such as \`- [ ] Fix the broken Pricing link in the footer (example/web, src/footer.tsx; found in web-a1b2)\`.`,
  `- Find it: list_tasks with area and labels: ["${SMALL_FIXES_LABEL}"]. Check it when you start work in an Area.`,
  `- Add a fix: read the list with get_task, then send update_task with acceptance holding every line it had and yours at the end, and expected_version, the version you read. If it is refused, read the list again and add your line to it. When the Area has no open list, create one with create_task: that title, label and priority, the description "${SMALL_FIXES_DESCRIPTION}", and your line as its acceptance. When an Area has two, move the newer one's lines to the older and close the newer with duplicate_of.`,
  '- Clear it: when the list has lines, finish your own task, then claim the list in the same session and fix its lines, one pull request per repository. A line that turns out larger, or needs the owner, becomes its own task. Close the list with close_task and a check for each line: the commit that fixed it, or the ID of the task it became. If you must stop with lines left, tick the ones you fixed with update_task checks and release the list with update_task assignee "". A finding after the list closes starts a new one.',
]);

/** Where everything about a task is kept, so the next person or agent finds it from the task. */
export const ON_THE_TASK =
  'Define work in the title and description, with acceptance criteria for tasks that need them. Comments, notes and handovers record progress, context, decisions, evidence and task links. Use next only as a resume point within that scope. Before handing off or closing, compare the original request, later changes and approved references with each task and its evidence. File missing outcomes first. When another tool asks for a note, give it the task link.';

/** The rule as the instructions carry it: short enough to end within
 * INSTRUCTIONS_BUDGET after ten held tasks. Workflow step 4 carries it whole. */
export const ON_THE_TASK_BRIEF =
  "Give each request a task ID before work or reporting, including new requests mid-session. Fix a small finding in your change or put it on the Area's Small fixes list (get_task_guide). Never define work in comments, notes, next or handovers. Link the tasks.";

/** Where a fact that several tasks of an epic need is kept, so each of them finds it. */
export const PIN_ON_THE_EPIC =
  "A fact the epic's other tasks need, such as a file they all change, a number one of them took or the order their pull requests merge in, goes on the epic as comment_on_task with pin: true; each of its tasks then shows it. When a pinned fact stops being true, pin the correction with unpin naming the old comment.";

/** How a session starts. */
export const TASK_START =
  "Ntasks: tasks that people and AI agents share. Start with list_workspaces; every other tool acts in a workspace from it, which you name only when you reach several. A tool that names a task needs no Area argument: the task id's prefix names it. idempotency_key and model are optional: an identical call sent again answers once while the tasks it wrote are unchanged, and model, the model you run as, is recorded beside your name. get_agent_stats counts work by model.";

/** The order of task work, in the tools' own names: one call for each step. */
export const TASK_WORKFLOW: readonly string[] = Object.freeze([
  '1. A session starts with the open tasks you hold, listed in these instructions with each one’s next step: carry them on first. list_areas names each visible Area and its task prefix. Older clients use list_projects for the same Areas. If an expected Area is missing, share the workspace’s areaAccessUrl from list_workspaces when present. Name the Area you need and why. Only the person can allow it. Retry list_areas after approval.',
  `2. Choose: list_tasks with ready: true and no area lists work nothing blocks. Pick unassigned work from Next first when choosing new work. It carries the \`${NEXT_LABEL}\` label and comes first in that list. A place in Next can end (nextUntil); Ntasks then takes the task out of Next and changes nothing else. A plan that puts work first for a while sends update_task with next: queued, until, and source naming the plan and its revision. A change naming a source acts only on that source’s own places, so a plan’s new revision ends its old revision’s places by naming the old source. Read the task and its comments with get_task before claiming it, including any note left when it was queued. Keep watch on work in progress with list_tasks activity: ["quiet","stalled"]: a quiet task may be done and not closed, such as one whose pull request merged, and a stalled one lacks a recent update from its holder. Verify that the holder stopped before taking over (step 8).`,
  "3. Start: claim_task, or claim_task with pr alone for the task that pull request names. Pass for, branch and pr when a helper agent works under you, and touches, the files or other things your work changes; the answer's overlaps names other work in progress that changes the same, so agree with its holder which pull request merges first. create_task with claim: true files new work and claims it. On a task in an epic, get_task and claim_task show parent: the facts the epic's tasks pinned for each other, and what its closed tasks left, with each one's close reason and proof; read them before you build. When you start work in an Area, check its Small fixes list (Findings along the way). Read continuation on single-task reads, claims and updates. Apply relevant rules and linked decisions, recheck changes and continue from the last recorded work. A previous claim grants no permission. The claim returns assignment, the hold you work under: pass it as assignment on comment_on_task, update_task and close_task, and on claim_task when you resume after reconnecting. Once the task was freed or claimed again, even under your name, a write naming it is refused and a comment keeps only its words, so a late report never becomes a newer claim's evidence.",
  `4. Progress: comment_on_task with what changed, and next, commit or pr when they change; with tasks, one check is recorded on each. After each push to the task's branch, comment_on_task with what the pushed commit does, commit when you tested it, test when it reports a test run, and pr once the pull request is open: the task then shows active for the next hour. See Writing a comment for the summary format. When a task you hold shows pause with state requested, a person asks you to stop: stop at a safe point, then comment starting with pause.replyWith.paused, or with pause.replyWith.cannot_pause and the reason. The claim stays yours, and a reply never frees it or proves a process stopped. ${ON_THE_TASK} ${PIN_ON_THE_EPIC}`,
  '5. Finish: before closing work as done, handled elsewhere or no longer needed, check the evidence against each acceptance criterion. Report only what the evidence proves. Give the check, observed result and coverage for each claim. Keep unverified work open. A report or link is attributed to its author. For independent checks, record the full commit and pull request before the selected service checks each required item. Follow continuation.nextCheck. Give evidence for remaining items only. Investigate repeated failures under continuation.prevention before recommending a lasting fix. Use close_task with commit, pr or link and test when relevant. Push first: work on your machine alone can be lost. If you close before the push, add pushed: false, and the task shows as not pushed. A push GitHub reports moves it on; otherwise send report_delivery with stage built. After a rebase, name the task and its new commit there, since a commit message that names the task moves it only on the branch its work named. For unchecked acceptance, close one task at a time with checks in order, each giving criterion text and evidence. When update_task would reword, replace, remove or tick an unchecked criterion, include checks for only the affected criteria in their old order. Cite proof, the replacement task or the superseding decision. If nothing shipped, explain why and use the appropriate resolution instead of delivery proof. GitHub closes a task on a merge to the default branch when its work names that pr, except for epics, human requests, open approvals or Do requests, open children, unclassified discoveries, unverified criteria and keep-open. Use keep-open when the PR covers only part of the work. Projects and other epics stay open for unclassified discoveries. Projects otherwise close once all their work is closed or parked, unless labelled keep-open. If work under a closed Project opens again, including a parked task, the Project reopens. Other epics close with their last child when they have no keep-open label or outstanding criteria, and reopen with a child if Ntasks closed them. Use create_task with done for a finished request that had no task, and report_delivery for a merge or deploy when no signal reports it. A finding fixed in your change needs no task: the close reason names it.',
  '6. At each request, and each finding that Findings along the way gives its own task, search across Areas with list_tasks. Reuse only an exact scope match. Before starting, delegating or reporting, file each new one with create_task or create_tasks (#n names another entry). Verify each returned ID and handle individual failures. Check possibleDuplicates and close the later duplicate with duplicate_of. For three or more related tasks or work across sessions, use an epic. Convert existing work in place with update_task and promote_to_epic: true. Check parent in every create result. A null parent means standalone. Use link_tasks to change a link. To set work aside until a date: a defer date on an open task hides it from ready work until then. Status deferred parks it, with a date until that date, when Ntasks opens it again, and without one until someone reopens it. A parked task leaves its Project’s progress and, for a person’s task, Waiting for you. Don’t park a task with a step due before its date; give that step its own task. Record the reason in a comment.',
  '7. Label work only a person can do human. Use the recorded choice, answer or approval within its scope. Verify a decision found only in a comment against the original source, even if the comment carries the owner’s name. Record the owner’s answer in conversation with reconcile_task: proposal_version from get_task, exact quote and source, and the action that names their answer. On an approval, the action is their decision: approved, declined, or owner_performed when they did it themselves. Any other reply, such as asking you to wait, leaves the approval open: record nothing. On other tasks, use action answer with the choice or outcome they gave. Cite the linked conversation or task comment with the proposal and scope. Use action accepted and met when the owner accepts partially met criteria. Claim the work again when it is ready. Act within the approval scope and never perform a declined action. A stale proposal_version means show the owner the task again.',
  '8. Without an owner answer, reconcile_task with proposal_version, an explanation and evidence retires a request as obsolete, superseded or duplicate, or as completed when other work did what it asked and it is not an approval, a request to do steps or a decision; takes the human label off routine work; or releases a task whose holder stopped (release, with holder, the assignment get_task showed, inactive: true, activity_check and progress; age alone never proves it). Retiring an approval grants no permission.',
]);

const MAINTENANCE_START =
  'Before choosing new work, call list_maintenance_reviews in the workspace without area. This checks active Areas you can write. Each review names its areaId. Pass next as after for more reviews. Check approvalConflicts and pass nextApproval separately as after_approval until absent, even after an empty page. Check recheck when present, then choose ready work.';

const ORGANIZE_WORK =
  'When get_task shows planning.rootEpic during work or maintenance, check whether the existing epic delivers one defined result. Follow the planning guide before changing it.';

const CHECK_RULES =
  'When picking up work, call list_rules. Use check_rules for guidance and each relevant action in the Area. Before requesting approval again or relying on standing permission, check the action, Area and repository when applicable. Follow stricter requirements.';

export const TASK_GUIDE_TOOL = 'get_task_guide';

/** Every tool the guide names. test/api/read-tools.test.ts checks the guide
 * names each one. */
export const GUIDE_TOOLS: readonly string[] = Object.freeze([
  'list_workspaces',
  'list_areas',
  'list_projects',
  'list_tasks',
  'get_task',
  'get_task_template',
  'create_task',
  'create_tasks',
  'update_task',
  'claim_task',
  'comment_on_task',
  'close_task',
  'link_tasks',
  'move_tasks',
  'report_delivery',
  'request_human_approval',
  'request_human_action',
  'reconcile_task',
  'get_agent_stats',
  'list_bounded_projects',
  'get_bounded_project',
  'get_decision_impact',
  'get_goal',
  'get_area_overview',
  'list_maintenance_reviews',
  'resolve_maintenance_review',
  'list_rules',
  'get_rule',
  'check_rules',
  'review_rule',
]);

/** A sentence naming the tools the guide names that this endpoint does not
 * offer, or null when it offers them all. */
export function unofferedTools(offered: readonly string[]): string | null {
  const missing = GUIDE_TOOLS.filter((name) => !offered.includes(name));
  return missing.length === 0
    ? null
    : `This endpoint does not offer ${missing.join(', ')} yet, so the steps that use them do not apply here.`;
}

export interface TaskGuide {
  readonly version: string;
  readonly guide: string;
}

function guideBody(offered: readonly string[]): string {
  const unoffered = unofferedTools(offered);
  return [
    ...(unoffered === null ? [] : ['## This endpoint', '', unoffered, '']),
    '## Start',
    '',
    TASK_START,
    '',
    '## Writing a task',
    '',
    ...TASK_QUALITY,
    '',
    '## Writing a comment',
    '',
    COMMENT_WRITING,
    'The web app shows that sentence first. Keep evidence, links and hand-over details below it.',
    WHO_COMMENTS,
    '',
    '```text',
    'TL;DR: The reset link works again and is ready for review.',
    '',
    'The link now uses the current sign-in address. Both reset-link tests passed locally.',
    '```',
    '',
    '## Workflow',
    '',
    ...TASK_WORKFLOW,
    ...(offered.includes('check_rules')
      ? [
          '',
          '## Workspace Rules',
          '',
          CHECK_RULES,
          '- Use list_rules to find rules and get_rule to read the current draft, effective version and history. The workspace owner records standing instructions in Rules. Use the catalog instruction verbatim for an allow rule that dismisses stale reviews, with an explicit repository. A one-time approval, comment, relayed answer or task closure does not activate a rule.',
          '- Call get_rule before claiming its linked review task. Claim only when it returns canReview: true. Verify that the action and Areas reflect the owner’s instruction and that the tool performing the action can check the conditions. If scope needs a choice, use a linked decision for the owner to answer directly in Ntasks. File missing integration setup separately.',
          '- Call review_rule for the exact draft version you reviewed. Write ## Why (risk), ## Purpose (outcome), ## Scope (targets and exclusions) and ## Execution (ordered steps and stop conditions) in order. Give evidence and a self-contained adaptation for each Area covering the trigger, toolchain, target, checks and steps. Include only details visible in that Area. A successful review activates the rule and closes its review task together.',
          '- Follow enforcement from check_rules. Ntasks applies duplicate task rules. Apply custom guidance only when its conditions match. The tool performing an external action checks the effective rule and verifies the exact target and every condition from live evidence before acting with its own permissions. Record completion when the tool confirms the specific result.',
          '- A connected service can report a confirmed or blocked result through POST /api/rules/:id/report. Include the effective rule version, Area, exact target and evidence or reason. Verify an uncertain result in the external system before retrying.',
          '- Follow the approval instructions in check_rules. For a review dismissal the owner must perform, put the pull request link in the request text. The pr field authorizes a merge.',
          '- If an active Rule requires approval to retire a duplicate, the retirement refusal gives the exact reason. Use it with request_human_approval on the duplicate task and wait for the owner to approve directly. Retry with the same original task.',
        ]
      : []),
    '',
    '## Plan work and check decision impact',
    '',
    ...(offered.includes('create_bounded_project')
      ? [
          ORGANIZE_WORK,
          '- Review each relevant root once per session. Read its brief, children, evidence and latest decisions. Call get_area_overview without goal and follow the top-level nextCursor to find existing Goals. Use goal: "loose" only to page through work without a Goal, including Projects. It omits Goals.',
          '- Within your authority, pass an existing root epic with a clear finish as epic to create_bounded_project. Keep its phases and history. Leave ongoing groups and independent tasks in place. Do not move work based on title alone.',
          '- Reuse a matching Goal. Use create_goal only for an agreed measure, population and numeric target that still apply. Leave the Goal unset if those are missing. Use set_goal_placement only when the whole root pursues that outcome. Verify the links with get_task and record the evidence on the work.',
          '- Group related tradeoffs into one decision with a recommendation and the affected work. A missing classification alone needs no human request.',
        ]
      : []),
    '- Call list_bounded_projects for an Area to find its Projects. Use get_bounded_project for a Project’s progress, Goal, pending decisions, recent changes and direct work. Read a phase or child task’s own work with parent. Reuse the returned nextCursor as cursor with the same parent.',
    '- For a batch review, use get_task with tasks and detail: "summary" to see status, due dates and proof. Read individual tasks for the brief and discussion. For all closed direct children use list_tasks with parent and status: ["closed"].',
    '- Use get_decision_impact to preview whether work directly blocked by a pending decision can proceed. After an answer is recorded, pass answered: true to check current readiness, including after a relay that leaves the decision open. Continue with next as after.',
    '',
    '## Findings along the way',
    '',
    ...FINDINGS,
    '',
    '## When a task grows',
    '',
    "- An audit that promises fixes owns those fixes. Make the small ones in the audit's own change and name them in its close reason. Give each larger fix its own task with parent set to the audit ID, and read progress from the children. A list of IDs in a comment cannot establish scope.",
    '- Resolve discovery warnings before completion. Read get_task on the source, compare its acceptance to the findings and use move_tasks with tasks and parent for work it owns. For example, an unrelated export bug found during a checkout audit can stay open with discovered_from and the independent label. Use update_task with add_labels to mark an existing finding.',
    '- Check unclassifiedDiscoveries on the first list_maintenance_reviews page for closed work with multiple loose findings. If required work remains, reopen the source before attaching it. Preserve independent findings. Ask a person only when scope requires their judgment.',
    '',
    '## When a decision changes direction',
    '',
    '- Before rewriting or closing work, compare the brief with later decisions and verify any answer in a comment at its source. For changed agent work, use reconcile_task action revise with proposal_version, quote, source, the updated description and full acceptance including the new unchecked outcome. Send checks for any unchecked criteria removed or replaced, in their original order. Review affected tasks and epics in the same session. A revision grants no permission.',
    '- For each approvalConflicts item, read get_task, its history, the original reply and linked work. If reviewReason still applies, correct supported records now with reconcile_task, the current proposal_version, explanation and evidence. Use obsolete for a spent or withdrawn request, superseded for a replacement, or declined with the exact quote and source for a real refusal. Verify the saved record. Never reopen the request or repeat the action. If proof is missing, leave it closed and create or reuse a linked investigation. Continue with other records.',
    '- Update or continue work that still fits. Postpone work that should wait and retire superseded work. Cite the decision on each task you change.',
    ...(offered.includes('check_rules')
      ? [
          '- Check the rule and its exact scope before deciding that a request is obsolete. Retire the obsolete request with reconcile_task and cite the rule version.',
        ]
      : []),
    '- Ask the owner only to set direction, accept a material tradeoff, grant permission or do a step only they can take. For a decision, give one focused question, your recommendation, the evidence and the work waiting on the answer. Continue independent work within your authority.',
    ...(offered.includes('list_maintenance_reviews')
      ? [
          MAINTENANCE_START,
          '- Use get_task for the answered task and the tasks it links to. For a Goal, use get_goal with history: true to compare criteria, and get_area_overview with area and goal to find the work pursuing it. Read more of that work with roots.nextCursor as cursor and the same goal. Use the evidence to decide whether the work still fits.',
          '- Use resolve_maintenance_review with routine when the existing plan still applies, or reviewed after recording changes and evidence on work you already hold. For other changes, resolve with follow_up before editing. Ntasks files one unassigned task. Use claim_task on the returned task before doing the review. If another agent holds it, coordinate with that agent. Re-read the answer or criterion before applying changes, and close the follow-up with the evidence.',
          '- A recheck can suggest one task that has had no activity for more than 30 days. Read it against the current code, design, architecture and latest decisions. Check for recent activity and another holder before acting. If it still applies, comment with specific evidence. Correct the brief if it drifted. Retire or close it with proof when appropriate. Ask a person only about material uncertainty that remains. Age just selects what to inspect.',
        ]
      : ['- If the review needs another session, create or reuse one unassigned follow-up linked to the decision.']),
    '',
    '## What changed',
    '',
    ...WHATS_CHANGED.map((entry) => `- ${entry}`),
  ].join('\n');
}

/** The whole guide as Markdown, with the first 12 hexadecimal characters of
 * its SHA-256 as its version. */
export async function taskGuide(offered: readonly string[]): Promise<TaskGuide> {
  const body = guideBody(offered);
  const version = await shortHash(body, 12);
  return Object.freeze({
    version,
    guide: `# Working with Ntasks tasks\n\nGuide version ${version}; list_workspaces returns the current one as guideVersion.\n\n${body}\n`,
  });
}

/**
 * How many characters of a server's instructions an agent is sure to read:
 * Claude Code shows about this many and cuts the rest. Keep the writing
 * checklist, template instructions and held tasks within it.
 */
export const INSTRUCTIONS_BUDGET = 4096;

/** A task the connecting sender holds, and the workspace it is in. */
export interface HeldEntry extends HeldTask {
  readonly workspaceId: string;
}

/** Text cut to `most` characters, ending with an ellipsis when cut. */
function cut(text: string, most: number): string {
  return text.length <= most ? text : `${text.slice(0, most - 1)}…`;
}

/** One held task on one line: its id, title, helper, branch, next step and last activity. */
function heldLine(task: HeldEntry, several: boolean): string {
  return [
    `- ${task.id} ${cut(task.title, 80)}`,
    ...(several ? [`workspace ${task.workspaceId}`] : []),
    ...(task.assigneeFor === null ? [] : [`for ${task.assigneeFor}`]),
    ...(task.work.branch === undefined ? [] : [`branch ${cut(task.work.branch, 60)}`]),
    ...(task.work.next === undefined ? [] : [`next: ${cut(task.work.next, 100)}`]),
    ...(task.pauseRequested ? ['pause requested: read get_task and reply'] : []),
    ...(task.lastActivityAt === null
      ? []
      : [`last activity ${task.lastActivityAt.slice(0, 16).replace('T', ' ')} UTC`]),
  ].join(' · ');
}

/** The most held tasks the instructions list one by one. */
const HELD_LINES = 10;

/**
 * The tasks the connecting sender holds, most recently active first, one
 * line each, in at most `room` characters: at most ten, and after them one
 * line with how many more there are and the call that lists them. Empty when
 * it holds none.
 */
function heldSection(held: readonly HeldEntry[], several: boolean, room: number): string[] {
  if (held.length === 0) return [];
  const ordered = [...held].sort(
    (a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '') || a.priority - b.priority,
  );
  const more = (count: number) =>
    `${count} more: list_tasks with assignee "me"${several ? ' in each workspace' : ''} lists every task you hold.`;
  const lines = ['Open tasks you hold, most recently active first; carry each on from its next step:'];
  let used = lines[0]!.length;
  for (const [index, task] of ordered.entries()) {
    const line = heldLine(task, several);
    const after = ordered.length - index - 1;
    const reserve = after === 0 ? 0 : more(after).length + 1;
    if (index >= HELD_LINES || used + 1 + line.length + reserve > room) {
      lines.push(more(ordered.length - index));
      return lines;
    }
    lines.push(line);
    used += 1 + line.length;
  }
  return lines;
}

/**
 * Every session's instructions: which of the guide's tools this endpoint
 * lacks, the guide's start, the tasks the sender holds when it connects,
 * the writing checklist, and where everything about a task is kept.
 */
export function taskInstructions(offered: readonly string[], held: readonly HeldEntry[] = [], several = false): string {
  const unoffered = unofferedTools(offered);
  // First, so an agent learns what is missing before any step that names it.
  const start = [
    ...(unoffered === null ? [] : [unoffered]),
    TASK_START,
    ...(offered.includes('list_maintenance_reviews') ? [MAINTENANCE_START] : []),
    ...(offered.includes('create_bounded_project') ? [ORGANIZE_WORK] : []),
    ...(offered.includes('check_rules') ? [CHECK_RULES] : []),
    `Read ${TASK_GUIDE_TOOL} before task work for the full workflow and writing guide. Read it again when list_workspaces returns a new guideVersion.`,
  ];
  // Keep held tasks ahead of the writing checklist while reserving room for both.
  const end = ['', ON_THE_TASK_BRIEF, '', 'Writing a task', ...TASK_WRITING];
  const room = INSTRUCTIONS_BUDGET - start.join('\n').length - end.join('\n').length - 2;
  return [...start, ...heldSection(held, several, room), ...end].join('\n');
}
