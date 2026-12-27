// The task engine: TaskEngine (packages/domain/src/engine.ts) over any
// Database (database.ts); the task store runs it on its own SQLite storage.
import type { TaskEngine } from '@ntasks/domain';
import type { Database } from './database.ts';
import { Rules } from './rules.ts';
import { Goals } from './goals.ts';
import { MaintenanceReviews } from './maintenance.ts';
import { Reads } from './reads.ts';
import { ReviewTimes } from './review-times.ts';
import { randomKey, Writes } from './writes.ts';

export interface EngineOptions {
  readonly origin?: () => Promise<string | null>;
  /** The current time as UTC ISO 8601 text. Tests set it; the Worker leaves it out. */
  readonly now?: () => string;
  /** A new random task key. Tests set it to force an id collision. */
  readonly newKey?: () => string;
}

export interface StoreEngine extends TaskEngine {
  readonly openGitHubMerges: Writes['openGitHubMerges'];
  readonly openGitHubDeploys: Writes['openGitHubDeploys'];
  readonly pushHeads: Writes['pushHeads'];
  readonly nextParkReturn: Reads['nextParkReturn'];
  readonly dueParks: Reads['dueParks'];
  readonly nextNextEnd: Reads['nextNextEnd'];
  readonly dueNextEnds: Reads['dueNextEnds'];
}

export function createEngine(db: Database, options: EngineOptions = {}): StoreEngine {
  const now = options.now ?? (() => new Date().toISOString());
  const goals = new Goals(db, now);
  const reads = new Reads(db, now);
  const maintenance = new MaintenanceReviews(db, reads);
  const writes = new Writes(db, reads, { now, newKey: options.newKey ?? (() => randomKey()) }, maintenance);
  const rules = new Rules(db, reads, writes, now, options.origin);
  const reviewTimes = new ReviewTimes(db, now);
  return {
    reviewTimes: (person, taskIds) => reviewTimes.reviewTimes(person, taskIds),
    setReviewTime: (...args) => reviewTimes.setReviewTime(...args),
    recordedReviewTime: (retry) => reviewTimes.recordedReviewTime(retry),
    ruleActivity: (scope, limit) => rules.activity(scope, limit),
    listRules: (scope) => rules.list(scope),
    rule: (scope, id) => rules.get(scope, id),
    ruleReviewTask: (taskId) => rules.reviewTask(taskId),
    createRule: (...args) => rules.create(...args),
    changeRule: (...args) => rules.change(...args),
    reviewRule: (...args) => rules.review(...args),
    checkRules: (...args) => rules.check(...args),
    reportRule: (...args) => rules.report(...args),
    maintenanceInbox: (area, page) => maintenance.list(area, page),
    resolveMaintenance: (areaId, id, disposition, actor) => writes.resolveMaintenance(areaId, id, disposition, actor),
    listGoals: (areaId, page) => goals.list(areaId, page),
    goal: (areaId, goalId) => goals.get(areaId, goalId),
    goalHistory: (areaId, goalId, page) => goals.history(areaId, goalId, page),
    createGoal: (areaId, input, actor, retry) => goals.create(areaId, input, actor, retry),
    updateGoal: (areaId, goalId, input, actor, retry) => goals.update(areaId, goalId, input, actor, retry),
    observeGoal: (areaId, goalId, input, actor, retry) => goals.observe(areaId, goalId, input, actor, retry),
    openGitHubMerges: (...args) => writes.openGitHubMerges(...args),
    openGitHubDeploys: (...args) => writes.openGitHubDeploys(...args),
    pushHeads: (commits) => writes.pushHeads(commits),
    nextParkReturn: () => reads.nextParkReturn(),
    dueParks: (time, limit) => reads.dueParks(time, limit),
    nextNextEnd: () => reads.nextNextEnd(),
    dueNextEnds: (time, limit) => reads.dueNextEnds(time, limit),
    listAreas: () => reads.listAreas(),
    home: (areaIds, reader) => reads.home(goals, areaIds, reader ?? null),
    areaOverview: (areaId, query) => reads.areaOverview(goals, areaId, query),
    goalPlacement: (areaId, taskId) => reads.goalPlacement(areaId, taskId),
    setGoalPlacement: (areaId, taskId, goalId, actor, retry) =>
      writes.setGoalPlacement(areaId, taskId, goalId, actor, retry),
    area: (areaId) => reads.area(areaId),
    createArea: (input) => writes.createArea(input),
    updateArea: (areaId, change) => writes.updateArea(areaId, change),
    areaIcon: (areaId, scheme) => reads.areaIcon(areaId, scheme),
    listRepositories: (areaId) => reads.listRepositories(areaId),
    setRepository: (name, mergesLive, actor) => writes.setRepository(name, mergesLive, actor),
    getTask: (areaId, taskId) => reads.getTask(areaId, taskId),
    getTasks: (areaId, taskIds) => reads.getTasks(areaId, taskIds),
    decisionImpact: (areaId, taskId, query) => reads.decisionImpact(areaId, taskId, query),
    formerIds: (taskIds) => reads.formerIds(taskIds),
    listWork: (areaIds, closedSince) => reads.listWork(areaIds, closedSince),
    listWins: (areaIds, from, to, closedSince, resultDays) =>
      reads.listWins(areaIds, from, to, closedSince, resultDays),
    listBurndown: (areaIds, from) => reads.listBurndown(areaIds, from),
    listHeld: (assignee) => reads.listHeld(assignee),
    findTasks: (areaId, taskIds) => reads.findTasks(areaId, taskIds),
    listUnder: (areaId, taskIds, limit) => reads.listUnder(areaId, taskIds, limit),
    openDescendantIds: (areaId, taskId, limit) => reads.openDescendantIds(areaId, taskId, limit),
    unclassifiedDiscoveryIds: (areaId, taskId, limit) => reads.unclassifiedDiscoveryIds(areaId, taskId, limit),
    listBoard: (areaId, query) => reads.listBoard(areaId, query),
    readyTaskPage: (scope, query) => reads.readyTaskPage(scope, query),
    searchTasks: (scope, query) => reads.searchTasks(scope, query),
    listLabelled: (areaId, query) => reads.listLabelled(areaId, query),
    listExternalLinks: (taskIds, kind) => reads.listExternalLinks(taskIds, kind),
    listFields: (areaId) => reads.listFields(areaId),
    defineField: (areaId, input, actor, retry) => writes.defineField(areaId, input, actor, retry),
    retireField: (areaId, key, actor, retry) => writes.retireField(areaId, key, actor, retry),
    listEpics: (areaId) => reads.listEpics(areaId),
    projectProgress: (areaId, epicId) => reads.projectProgress(areaId, epicId),
    listBoundedProjects: (areaId, query) => reads.listBoundedProjects(areaId, query),
    boundedProject: (areaId, projectId, query) => reads.boundedProject(areaId, projectId, query),
    boundedProjectSummary: (areaId, projectId) => reads.boundedProjectSummary(areaId, projectId),
    createBoundedProject: (areaId, input, actor, retry) => writes.createBoundedProject(areaId, input, actor, retry),
    nextDeferralAfter: (time) => reads.nextDeferralAfter(time),
    listComments: (areaId, taskId) => reads.listComments(areaId, taskId),
    taskDetail: (areaId, taskId) => reads.taskDetail(areaId, taskId),
    closedChildren: (areaId, taskId, after) => reads.closedChildren(areaId, taskId, after),
    parentContext: (areaId, taskId) => reads.parentContext(areaId, taskId),
    listHistory: (areaId, taskId, options) => reads.listHistory(areaId, taskId, options.limit, options.beforeSeq),
    latestChange: () => reads.latestChange(),
    listChanges: (query) => reads.listChanges(query.after, query.limit, query.areaId),
    lint: (areaId, taskIds) => reads.lint(areaId, taskIds),
    recordedWrite: (areaId, retry) => writes.recordedWrite(areaId, retry),
    recordUnchanged: (areaId, taskId, expectedVersion, retry) =>
      writes.recordUnchanged(areaId, taskId, expectedVersion, retry),
    createTask: (areaId, input, actor, retry) => writes.createTask(areaId, input, actor, retry),
    writeTask: (areaId, taskId, write, actor, retry) => writes.writeTask(areaId, taskId, write, actor, retry),
    recordedMove: (retry) => writes.recordedMove(retry),
    moveTasks: (areaId, placements, actor, retry) => writes.moveTasks(areaId, placements, actor, retry),
    addComment: (areaId, taskId, text, actor, retry, pins, test) =>
      writes.addComment(areaId, taskId, text, actor, retry, pins, test),
    reportDelivery: (areaIds, signal, actor, options) => writes.reportDelivery(areaIds, signal, actor, options),
  };
}
