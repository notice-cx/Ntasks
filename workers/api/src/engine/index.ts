// The task engine: TaskEngine (packages/domain/src/engine.ts) over any
// Database (database.ts); the task store runs it on its own SQLite storage.
import { missingSections, type TaskEngine } from '@ntasks/domain';
import type { Database } from './database.ts';
import { Goals } from './goals.ts';
import { MaintenanceReviews } from './maintenance.ts';
import { Reads } from './reads.ts';
import { toTask } from './rows.ts';
import { randomKey, Writes } from './writes.ts';

export interface EngineOptions {
  /** The current time as UTC ISO 8601 text. Tests set it; the Worker leaves it out. */
  readonly now?: () => string;
  /** A new random task key. Tests set it to force an id collision. */
  readonly newKey?: () => string;
}

export function createEngine(db: Database, options: EngineOptions = {}): TaskEngine {
  const now = options.now ?? (() => new Date().toISOString());
  const goals = new Goals(db, now);
  const reads = new Reads(db, now);
  const maintenance = new MaintenanceReviews(db);
  const writes = new Writes(db, reads, { now, newKey: options.newKey ?? (() => randomKey()) }, maintenance);
  return {
    maintenanceInbox: (areaId, page) => maintenance.list(areaId, page),
    resolveMaintenance: (areaId, id, disposition, actor) => writes.resolveMaintenance(areaId, id, disposition, actor),
    listGoals: (areaId, page) => goals.list(areaId, page),
    goal: (areaId, goalId) => goals.get(areaId, goalId),
    goalHistory: (areaId, goalId, page) => goals.history(areaId, goalId, page),
    createGoal: (areaId, input, actor, retry) => goals.create(areaId, input, actor, retry),
    updateGoal: (areaId, goalId, input, actor, retry) => goals.update(areaId, goalId, input, actor, retry),
    observeGoal: (areaId, goalId, input, actor, retry) => goals.observe(areaId, goalId, input, actor, retry),
    listAreas: () => reads.listAreas(),
    home: (areaIds) => reads.home(goals, areaIds),
    areaOverview: (areaId, query) => reads.areaOverview(goals, areaId, query),
    goalPlacement: (areaId, taskId) => reads.goalPlacement(areaId, taskId),
    setGoalPlacement: (areaId, taskId, goalId, actor, retry) =>
      writes.setGoalPlacement(areaId, taskId, goalId, actor, retry),
    area: (areaId) => reads.area(areaId),
    listProjects: () => reads.listAreas(),
    createArea: (input) => writes.createArea(input),
    createProject: (input) => writes.createArea(input),
    updateArea: (areaId, change) => writes.updateArea(areaId, change),
    updateProject: (projectId, change) => writes.updateArea(projectId, change),
    areaIcon: (areaId, scheme) => reads.areaIcon(areaId, scheme),
    projectIcon: (projectId, scheme) => reads.areaIcon(projectId, scheme),
    listRepositories: () => reads.listRepositories(),
    setRepository: (name, mergesLive, actor) => writes.setRepository(name, mergesLive, actor),
    getTask: (projectId, taskId) => reads.getTask(projectId, taskId),
    getTasks: (projectId, taskIds) => reads.getTasks(projectId, taskIds),
    decisionImpact: (projectId, taskId, query) => reads.decisionImpact(projectId, taskId, query),
    formerIds: (taskIds) => reads.formerIds(taskIds),
    listWork: (projectIds, closedSince) => reads.listWork(projectIds, closedSince),
    listWins: (projectIds, from, to, closedSince) => reads.listWins(projectIds, from, to, closedSince),
    listBurndown: (projectIds, from) => reads.listBurndown(projectIds, from),
    listHeld: (assignee) => reads.listHeld(assignee),
    findTasks: (projectId, taskIds) => reads.findTasks(projectId, taskIds),
    listUnder: (projectId, taskIds, limit) => reads.listUnder(projectId, taskIds, limit),
    listBoard: (projectId, query) => reads.listBoard(projectId, query),
    listLabelled: (projectId, query) => reads.listLabelled(projectId, query),
    listExternalLinks: (taskIds) => reads.listExternalLinks(taskIds),
    listFields: (projectId) => reads.listFields(projectId),
    defineField: (projectId, input, actor, retry) => writes.defineField(projectId, input, actor, retry),
    retireField: (projectId, key, actor, retry) => writes.retireField(projectId, key, actor, retry),
    listEpics: (projectId) => reads.listEpics(projectId),
    projectProgress: (areaId, epicId) => reads.projectProgress(areaId, epicId),
    listBoundedProjects: (areaId, query) => reads.listBoundedProjects(areaId, query),
    boundedProject: (areaId, projectId, query) => reads.boundedProject(areaId, projectId, query),
    boundedProjectSummary: (areaId, projectId) => reads.boundedProjectSummary(areaId, projectId),
    createBoundedProject: (areaId, input, actor, retry) => writes.createBoundedProject(areaId, input, actor, retry),
    nextDeferralAfter: (time) => reads.nextDeferralAfter(time),
    listComments: (projectId, taskId) => reads.listComments(projectId, taskId),
    taskDetail: (areaId, taskId) => reads.taskDetail(areaId, taskId),
    parentContext: (projectId, taskId) => reads.parentContext(projectId, taskId),
    listHistory: (projectId, taskId, options) => reads.listHistory(projectId, taskId, options.limit, options.beforeSeq),
    latestChange: () => reads.latestChange(),
    listChanges: (query) => reads.listChanges(query.after, query.limit, query.projectId),
    async lint(projectId, taskIds) {
      const tasks = (await reads.taskRows(projectId, taskIds)).map(toTask);
      const missing = new Map<string, readonly string[]>();
      for (const task of tasks) {
        const sections = missingSections(task);
        if (sections.length > 0) missing.set(task.id, sections);
      }
      return missing;
    },
    recordedWrite: (projectId, retry) => writes.recordedWrite(projectId, retry),
    recordUnchanged: (projectId, taskId, expectedVersion, retry) =>
      writes.recordUnchanged(projectId, taskId, expectedVersion, retry),
    createTask: (projectId, input, actor, retry) => writes.createTask(projectId, input, actor, retry),
    writeTask: (projectId, taskId, write, actor, retry) => writes.writeTask(projectId, taskId, write, actor, retry),
    recordedMove: (retry) => writes.recordedMove(retry),
    moveTasks: (projectId, placements, actor, retry) => writes.moveTasks(projectId, placements, actor, retry),
    addComment: (projectId, taskId, text, actor, retry, pins, test) =>
      writes.addComment(projectId, taskId, text, actor, retry, pins, test),
    reportDelivery: (projectIds, signal, actor, options) => writes.reportDelivery(projectIds, signal, actor, options),
  };
}
