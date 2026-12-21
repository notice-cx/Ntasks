---
type: bug
---

<!-- Set parent for a bug the original task must fix. Fix a small separate
bug in the current change, or put a minor one (priority 3 or 4) on its Area's
Small fixes list, as Findings along the way in get_task_guide says. File any
other separate bug with discovered_from and the independent label. -->

<!-- Replace bracketed prompts and omit optional sections the bug does not need. Use the frontmatter as task fields, the first heading as title, the body as description and the Acceptance checklist as the separate acceptance field. -->

# Fix [the behavior that fails]

[What fails, who it affects and what should happen instead.]

## Why

[The impact and evidence of the failure.]

## Steps to Reproduce

1. [One action, including the relevant starting conditions.]
2. [One action that shows the failure.]

**Actual:** [What happens.]

**Expected:** [What should happen.]

## Fix

[The intended behavior; include a proposed cause only when supported.]

## Where

[Relevant code, logs or documentation, using exact identifiers here.]

## Acceptance

- [ ] [The reproduction now produces the expected result, with a test or other local proof.]
