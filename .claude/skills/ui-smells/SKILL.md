---
name: ui-smells
description: Review a mockup, screen, component or copy change in Ntasks. Use when designing, building or auditing the app or website, including before accepting a visual change. Check for instructions before context, repeated information, unclear filters and excessive framing. Compare the rendered result with the agreed design.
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
| Status and counts | Keep counts and denominators consistent across views and attached to labels when tabs scroll. Distinguish visitors from signed-in users, pending work from confirmed results, and missing data from zero. Show whether an improvement met the goal. |
| Status cues | Limit a product’s health summary to relevant services. Keep setup choices available in the catalog. Remove redundant ticks, dots and badges when text already states the status. Check that color alone never carries the meaning. |
| Repeated information | Remove a legend that repeats the title of a single series, a caption that narrates a chart and repeated dates within a selected period. Keep units, comparison periods, exceptions and labels needed to distinguish series. |
| Scope of controls | Change the filter or period. Group the control with exactly the results that change. Keep unrelated content outside. Verify a shared selection still reads as one group when stacked. |
| Labels above headings | Drop labels that just repeat the heading. Keep the Area or Project when it distinguishes otherwise similar requests. |
| Motion, gradients and glows | Cut effects without a meaningful state change. Respect reduced motion. |
| Color and type | Use the existing tokens and components. Show the difference between a Goal, a Project and its tasks through grouping, size and spacing. |
| Cards and boxes | Remove frames around ordinary sections. Use headings, space and dividers. A boundary can show which results share a selection. Remove redundant frames inside it. Preserve interactive choices, dialogs and items people can move. |
| Corners | Use the shared radius for each component type. Check actual corners, including inset shadows and pseudo-elements. Never use a left border as an accent on a rounded rectangle. |
| Width and alignment | Start with the shared page layout. Keep a row’s action near its label. Limit short lists and forms to a readable width. Pair related sections when there is room and stack them in reading order when space shrinks. Give dense tables and charts room. |
| Icons | Use the app’s Lucide icons where they convey meaning. Remove decorative emoji and duplicate symbols. Give icon-only actions accessible names that identify their target. |
| Copy and controls | Cut slogans, repeated hints and competing primary actions. Name the outcome of the action. Make a disabled action’s reason available on touch and keyboard. |

Preserve consent, material disclosures, attribution, accessibility text and
required source links. Flag a conflict with an explicit product choice for
judgment before discarding that choice.

## Instruction before context

Read the first screen as someone arriving from a shared link. Can they tell
whose work this is, what happened and what a choice would change? An order
like “Run two products with AI agents” assumes the visitor owns two products.
“In this demo, you play the founder of two fictional products” establishes
the setting. Explain what people use each product for before describing
what went wrong. If the choice depends on a layout, show the current layout.
A picture of a mountain alone cannot show where a hiker finds a trail map.

For a blocked action or empty view, state what is missing and why it matters
before suggesting a remedy. In a confirmation, describe what will change.
Keep buttons such as **Start tour** and **Save** direct. Keep steps in a
procedure direct once the goal is clear. If the surrounding view already
answers the question, cut the extra explanation.

## Check the result

1. Recover the accepted design and later corrections. Compare each agreed
   component and interaction with the actual route. Check the standalone
   and embedded entry points when they share the change.
2. Review what a person encounters, including accessibility names, focus
   order, tooltips, errors and copy outside the main view. Try populated,
   empty, loading, failed and disabled states where applicable.
3. Use representative local data on desktop and phone. Start in dark mode.
   Check the widest layout and the point where columns stack. Include long
   labels, enlarged text, completed work, mixed legacy and planned work and
   the state after expanding, filtering or answering. Check relevant theme
   variants.
   Run `pnpm screenshots fit` after layout changes. It checks mechanical
   failures. Compare the rendered hierarchy and flow yourself.
4. File each distinct gap as a task before reporting it. Keep evidence with
   that task. Report a short table with the item, verdict (cut, move, rewrite
   or keep) and replacement. Lead with cuts. After the fix, inspect the
   result at both widths against the same reference.

Use [enforce-in-code](../enforce-in-code/SKILL.md) for recurring errors.
