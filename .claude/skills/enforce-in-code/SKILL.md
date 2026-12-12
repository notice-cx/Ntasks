---
name: enforce-in-code
description: Choose a lasting fix when an architecture review or recurring mistake exposes a rule callers have to remember. Use when deciding whether shared code, a type, a storage constraint, an existing check, or written guidance should carry the rule, and when adding, reviewing or pruning tests.
---

# Enforce it in code

When the same mistake can recur, ask what would prevent the next caller from
making it. A one-off mistake usually needs only the fix and local verification.

## Choose where the rule belongs

- Put a decision with the code that owns the behavior. The task engine decides
  readiness. New HTTP and MCP callers should consume its answer. Reimplementing
  the calculation in a client creates another answer to maintain.
- Use a type for values callers can mix up, or a database constraint for a
  stored invariant that also has to hold during an import. Use a narrowly scoped
  lint check when misuse has a recognizable source pattern. Its message should
  point to the supported operation.
- Reserve written guidance for judgment and tradeoffs. When code takes over
  a rule, shorten the old instruction. Remove duplicate implementations as
  callers move to the shared one.

When a check catches misuse, its message should point to the supported
operation. Verify it once against the original failure and a legitimate
example. For a visual rule, inspect the rendered result with
[UI smells](../ui-smells/SKILL.md). Keep judgment about the hierarchy and
the person’s next action in that review.

## Decide which tests belong in the recurring suite

Keep a recurring test when you can name a plausible change that would break
something people rely on and the remaining checks would miss it. If a shared
implementation or a type already prevents that mistake, verify the edit once
locally and record the result on the task.

Apply the same rule to tests you touch. Delete a test that just repeats a
literal or reads back its own fixture. If two tests cover the same failure,
keep the cheaper one and move over any distinct assertion. A fixed string can
be worth testing when another system relies on it, such as a public API field
name. Count browser startup and fixture setup every time agents, pre-push
hooks and CI run the test.

For a remaining risk, extend the smallest existing check that can expose it.
For example, exercise automatic epic closure in the task engine. Every client
can display the resulting status. For a change to stored relationships, use a
database with existing tasks to check that each keeps its parent.
The existing [migration fixture](../../../workers/api/test/node/migrations.ts)
starts with stored rows.

Use browser or smoke coverage when the failure depends on interaction between
components. Weigh the likelihood and consequence of a regression against the
cost of running and maintaining its check. Keep a case for a credible risk
such as loss of stored work. Skip speculative combinations with little
practical impact. When a check makes harmless cleanup expensive or accumulates
exceptions, narrow it or remove it.

This approach draws on [Lauren Tan’s talk on enforcing engineering decisions in code](https://ai.engineer/talks/O_zcc6Xl12g-all-code-is-slop-except-mine).
