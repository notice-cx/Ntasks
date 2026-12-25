/**
 * Task templates: Markdown files, one for each, whose text starts a new task.
 * The metadata between `---` lines at the top gives the task's `type`, its
 * `labels`, the values of its custom `fields`, and the `areas` the template is
 * for. The first heading is the title, the list under `## Acceptance` is the
 * acceptance, and the rest is the description. A comment, `<!-- -->`, is for
 * whoever fills the template in and is in none of them.
 */
import { isTaskType, type FieldValue, type TaskType } from './task.ts';

/** The words of a new task a template fills in. A prompt to replace stands in square brackets. */
export interface TemplateTask {
  readonly type: Exclude<TaskType, 'gate'>;
  readonly title: string;
  readonly labels: readonly string[];
  readonly description: string;
  readonly acceptance: string;
  /** Values of custom fields, by key. */
  readonly fields: Readonly<Record<string, FieldValue>>;
}

export interface TaskTemplate {
  /** Its file's name, with `_` for `-`. */
  readonly name: string;
  /** The keys of the Areas it is for, or null when it is for every Area. */
  readonly areas: readonly string[] | null;
  readonly task: TemplateTask;
}

/** A metadata value: true, false, a number, a list in square brackets, or text, which quotes keep as text. */
function valueOf(text: string): FieldValue {
  if (text === 'true' || text === 'false') return text === 'true';
  if (/^-?\d+(?:\.\d+)?$/u.test(text)) return Number(text);
  const list = /^\[(.*)\]$/u.exec(text)?.[1];
  if (list !== undefined)
    return list
      .split(',')
      .map((item) => String(/^(["']).*\1$/u.test(item.trim()) ? item.trim().slice(1, -1) : item.trim()))
      .filter((item) => item !== '');
  return /^(["']).*\1$/u.test(text) ? text.slice(1, -1) : text;
}

/** The metadata's lines as values by key: `key: value`, and under `fields:` the same, indented by two spaces. */
function metadataOf(name: string, lines: readonly string[]) {
  const metadata: Record<string, FieldValue> = {};
  const fields: Record<string, FieldValue> = {};
  let inFields = false;
  for (const line of lines.filter((each) => each.trim() !== '')) {
    const [, indent, key, text] = /^( {2})?([a-z][a-z0-9_-]*):(?: +(.+?))? *$/u.exec(line) ?? [];
    if (key === 'fields' && indent === undefined && text === undefined) inFields = true;
    else if (key !== undefined && text !== undefined && indent === undefined) {
      metadata[key] = valueOf(text);
      inFields = false;
    } else if (key !== undefined && text !== undefined && inFields) fields[key] = valueOf(text);
    else throw new Error(`The template ${name} has metadata that does not read as key: value: ${line}`);
  }
  return { metadata, fields };
}

/**
 * The template a Markdown file holds, or null when it has no metadata: such a
 * file describes something other than a task, like a Goal. Metadata it does not
 * know, or no title, is an error, so a mistake shows when the file is tested.
 */
export function readTemplate(name: string, markdown: string): TaskTemplate | null {
  const head = /^---\n([\s\S]*?)\n---\n/u.exec(markdown);
  if (head === null) return null;
  const { metadata, fields } = metadataOf(name, head[1]!.split('\n'));
  const { type, labels = [], areas = null, ...unknown } = metadata;
  const refuse = (what: string) => new Error(`The template ${name} ${what}.`);
  if (Object.keys(unknown).length > 0) throw refuse(`has unknown metadata: ${Object.keys(unknown).join(', ')}`);
  if (typeof type !== 'string' || !isTaskType(type) || type === 'gate') throw refuse('names no type a new task takes');
  if (!Array.isArray(labels) || !(areas === null || Array.isArray(areas)))
    throw refuse('gives its labels or areas as something other than a list in square brackets');
  // A value for a field only one Area defines would be refused in every other.
  if (Object.keys(fields).length > 0 && areas === null) throw refuse('fills in custom fields and names no areas');

  const body = markdown.slice(head[0].length).replace(/<!--[\s\S]*?-->/gu, '');
  const title = /^# (.+)$/mu.exec(body);
  if (title === null) throw refuse('has no title, a line starting with #');
  const [before = '', acceptance = ''] = body.slice(title.index + title[0].length).split(/^## Acceptance$/mu);
  // Another section can follow the acceptance.
  const next = acceptance.search(/^## /mu);
  const after = next === -1 ? '' : acceptance.slice(next);
  const tidy = (text: string) => text.replace(/\n{3,}/gu, '\n\n').trim();
  return Object.freeze({
    name,
    areas,
    task: Object.freeze({
      type,
      title: title[1]!.trim(),
      labels,
      description: tidy(`${before}\n\n${after}`),
      acceptance: tidy(next === -1 ? acceptance : acceptance.slice(0, next)),
      fields: Object.freeze(fields),
    }),
  });
}
