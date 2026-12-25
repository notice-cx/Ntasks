/**
 * The templates bundled with this version of Ntasks. Each is one Markdown file
 * in skills/ntasks/templates/, which get_task_template gives an agent as it is
 * and GET /api/task-templates gives the web app read into a new task's fields.
 */
import { readTemplate, type TaskTemplate } from '@ntasks/domain';
import task from '../../../skills/ntasks/templates/task.md';
import bug from '../../../skills/ntasks/templates/bug.md';
import decision from '../../../skills/ntasks/templates/decision.md';
import humanAction from '../../../skills/ntasks/templates/human-action.md';
import goal from '../../../skills/ntasks/templates/goal.md';
import project from '../../../skills/ntasks/templates/project.md';

export const TASK_TEMPLATE_TOOL = 'get_task_template';

const templates = Object.freeze({ task, bug, decision, human_action: humanAction, goal, project });
type TemplateName = keyof typeof templates;
export const TEMPLATE_TYPES = Object.freeze(Object.keys(templates) as TemplateName[]);

/** The templates whose metadata gives a task type, which start a task. The others describe something else. */
const TASK_TEMPLATES: readonly TaskTemplate[] = Object.freeze(
  TEMPLATE_TYPES.map((name) => readTemplate(name, templates[name])).filter((template) => template !== null),
);

/**
 * The templates for a sender who reaches the Areas with these keys. One for
 * some Areas names those of them the sender reaches, and is left out when it
 * reaches none.
 */
export function templatesFor(keys: ReadonlySet<string>, templates = TASK_TEMPLATES): TaskTemplate[] {
  return templates
    .map((template) => ({ ...template, areas: template.areas?.filter((key) => keys.has(key)) ?? null }))
    .filter(({ areas }) => areas === null || areas.length > 0);
}

/** One template's Markdown, as its file holds it. */
export function taskTemplate(value: unknown): { type: TemplateName; markdown: string } | null {
  const type = TEMPLATE_TYPES.find((candidate) => candidate === value);
  return type === undefined ? null : { type, markdown: templates[type] };
}
