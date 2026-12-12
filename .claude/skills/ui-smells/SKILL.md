---
name: ui-smells
description: Review a mockup, screen, component or copy change in Ntasks. Use when designing, building or auditing the app or website, including before accepting a visual change. Check what each item helps someone do and compare the rendered result with the agreed design.
---

# UI smells

Adapted from [LLM UI Smells & How to Avoid Them](https://gist.github.com/birep/bb865b2799d3f86d55fde62d7911afbb) by birep.

Use the [design system](../../../docs/design.md) alongside this review. Check the
mockup when designing and the running interface when building. Apply later
owner corrections to both.

## What earns its place

For each element or sentence, name the job it does for the person here.
It should help them locate themselves, understand a state that can change,
take the next action or make a decision. Remove anything that does none of
these. Rewrite useful facts in the reader’s words. Move them to where the
person needs them.

| Inspect | What to change |
| --- | --- |
| Internal details | Put the question, its consequences and the evidence the person needs before the action. Keep implementation details in the source or an accessible disclosure. Distinguish missing evidence from a known failure. |
| Status and counts | Remove decorative badges and repeated totals. Use the same meaning and denominator across views. A waiting item and a confirmed result must be distinguishable without color. |
| Labels above headings | Drop labels that just repeat the heading. Keep the Area or Project when it distinguishes otherwise similar requests. |
| Motion, gradients and glows | Cut effects without a meaningful state change. Respect reduced motion. |
| Color and type | Use the existing tokens and components. Show the difference between a Goal, a Project and its tasks through grouping, size and spacing. |
| Cards and boxes | Never use a left border as an accent on a rounded rectangle. Check the actual corners, including inset shadows and pseudo-elements. Prefer spacing, type and dividers to nested boxes and identical cards for every row. |
| Icons | Use the app’s Lucide icons where they convey meaning. Remove decorative emoji and duplicate symbols. Give icon-only actions accessible names that identify their target. |
| Copy and controls | Cut slogans, repeated hints and competing primary actions. Name the outcome of the action. Make a disabled action’s reason available on touch and keyboard. |

Preserve consent, material disclosures, attribution, accessibility text and
required source links. Flag a conflict with an explicit product choice for
judgment before discarding that choice.

## Check the result

1. Recover the accepted design and later corrections. Compare each agreed
   component and interaction with the actual route. Check the standalone
   and embedded entry points when they share the change.
2. Review what a person encounters, including accessibility names, focus
   order, tooltips, errors and copy outside the main view. Try populated,
   empty, loading, failed and disabled states where applicable.
3. Use representative local data on desktop and phone. Start in dark mode.
   Include long labels, completed work, mixed legacy and planned work and
   the state after expanding or answering. Check relevant theme variants.
   Run `pnpm screenshots fit` after layout changes. It checks mechanical
   failures. Compare the rendered hierarchy and flow yourself.
4. File each distinct gap as a task before reporting it. Keep evidence with
   that task. Report a short table with the item, verdict (cut, move, rewrite
   or keep) and replacement. Lead with cuts. After the fix, inspect the
   result at both widths against the same reference.

Use [enforce-in-code](../enforce-in-code/SKILL.md) for recurring errors.
