/**
 * The parts of a task the task guide asks each type to have, and which of
 * them a task lacks.
 *
 * Adapted from Beads (MIT License, Copyright (c) 2025 Beads Contributors;
 * see THIRD_PARTY_NOTICES.md): `RequiredSections` in internal/types/types.go
 * and `LintIssue` and `ValidateTemplate` in internal/validation/template.go,
 * as of Beads v1.3.1.
 */
import { markdownParts } from './markdown.ts';
import type { TaskType } from './task.ts';

/** The acceptance field, as lint names it when a type expects it and it is blank. */
export const ACCEPTANCE = 'acceptance';

/** By type: the description's headings the guide asks for, and the acceptance field. */
const REQUIRED: Readonly<Record<TaskType, readonly string[]>> = Object.freeze({
  bug: ['## Steps to Reproduce', ACCEPTANCE],
  task: [ACCEPTANCE],
  feature: [ACCEPTANCE],
  epic: [ACCEPTANCE],
  decision: [],
  chore: [],
  gate: [],
});

/** What a task's type expects: Markdown headings such as `## Steps to Reproduce`, and `acceptance`. */
export function requiredSections(type: TaskType): readonly string[] {
  return REQUIRED[type];
}

/**
 * What a task's type expects that it lacks, in the type's order. A heading
 * counts as present when its name appears anywhere in the description, in
 * any case; `acceptance` when the acceptance field is not blank.
 */
export function missingSections(task: {
  readonly type: TaskType;
  readonly description: string;
  readonly acceptance: string;
}): string[] {
  const description = task.description.toLowerCase();
  return REQUIRED[task.type].filter((part) =>
    part === ACCEPTANCE
      ? task.acceptance.trim() === ''
      : !description.includes(part.replace(/^#+\s*/u, '').toLowerCase()),
  );
}

const PROJECT_SECTIONS = ['## Purpose', '## Scope', '## Execution'] as const;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/u;
const INLINE_COMMENT = /<!--.*?-->/gu;

/** Only the ordered section structure can be checked from the brief. */
export function missingProjectSections(description: string): string[] {
  return missingBriefSections(description, PROJECT_SECTIONS);
}

export function missingBriefSections(description: string, headings: readonly string[]): string[] {
  const sections: string[] = [];
  let section: string | undefined;
  for (const source of markdownParts(description, { skipComments: true }).prose) {
    const heading = HEADING.exec(source);
    if (heading !== null) {
      const [, level, title = ''] = heading;
      if (level === '#') section = undefined;
      if (level === '##')
        section = title
          .replace(/[ \t]+#+[ \t]*$/u, '')
          .replace(INLINE_COMMENT, '')
          .trim()
          .toLowerCase();
      continue;
    }
    if (section !== undefined && /[\p{L}\p{N}]/u.test(source.replace(INLINE_COMMENT, ''))) {
      sections.push(section);
      section = undefined;
    }
  }

  let previous = -1;
  return headings.filter((heading) => {
    const position = sections.indexOf(heading.slice(3).toLowerCase(), previous + 1);
    if (position < 0) return true;
    previous = position;
    return false;
  });
}
