---
name: plan-poc-slice
description: Plan one small Mountain WindNinja proof-of-concept change with explicit evidence and cost limits
---

# Plan a POC slice

Use this skill for a multi-file, cross-layer, or ambiguous change in this
repository. Planning is read-only.

## 1. Ground the request

Read `AGENTS.md`, `docs/project-plan.md`, the matching scoped rules, and the
current code around the requested behavior. Treat phase reports as design
records, not current status.

State the requested result in one sentence. Separate requirements from
assumptions. Ask only about a decision that would materially change the design
or discard work.

## 2. Choose one coherent slice

The slice should prove one observable result and teach or validate one part of
the application stack. Prefer the shortest path to working behavior.

Identify:

- the owning layer and exact files;
- the happy path;
- assumptions that need a cheap guard;
- existing behavior that must remain unchanged;
- deferred work that is not required for this result;
- the evidence that will prove the slice works.

Do not add production-scale abstractions, exhaustive edge handling, or a new
service due to speculation about future needs or hypothetical risks. Focus on the concrete single slice at hand.

## 3. Choose verification by cost

Use the cheapest evidence that can fail for the right reason:

- documentation or configuration: targeted inspection and consistency search;
- backend logic: focused pytest, then Ruff or Mypy when relevant;
- frontend logic: ESLint and TypeScript build, plus intructions for a focused manual smoke test by the user, for user-visible behavior;
- network, terrain, Docker, or solver behavior: opt-in integration only when
  the boundary itself changed or the user requests it.

## 4. Delegate deliberately

Use a subagent only when separate context will improve the plan. Before each
launch, assess complexity, risk, and expected context size. Inspect the models
available in the current session and choose the cheapest capable model and
supported reasoning effort for the task at hand. Inheriting the parent model is valid only after
that assessment. State the reason for the choice in the subagent prompt.

Use stronger reasoning for ambiguous architecture, persistence, concurrency,
geospatial calculations, solver behavior, or a failed first pass. Do not pin
model IDs in this skill because the available catalog changes.

## 5. Write the plan

Write a short, file-specific plan in execution order. Include verification and
the expected status-document update when the milestone changes. Use plain
language and top-down organization.

Do not create a ticket, branch, or pull request. Do not change files while
planning.
