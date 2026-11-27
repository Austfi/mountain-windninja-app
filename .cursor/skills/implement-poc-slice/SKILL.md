---
name: implement-poc-slice
description: Implement an approved Mountain WindNinja POC plan with focused checks, one conditional review, and a direct commit
---

# Implement a POC slice

Use this skill after the user approves a plan. Finish the agreed slice on the
current branch.

## 1. Confirm scope and repository state

Read the approved plan, `AGENTS.md`, and rules matching the files in scope.
State the one observable result the change must deliver.

Inspect the working tree before editing. Preserve unrelated user changes. If a
planned file already has overlapping edits whose intent is unclear, ask before
changing it.

Never create a ticket, branch, or pull request. Work on the current branch.

## 2. Implement the shortest working path

- Keep every changed file tied to the one result.
- Follow existing layer ownership and stable pipeline contracts.
- Prefer direct code over speculative wrappers, generic frameworks, fallback
  paths, or configuration that no current caller needs.
- Add cheap validation where a violated assumption would otherwise corrupt
  state, waste a solver run, or produce misleading output.
- Extend nearby tests for meaningful observable behavior. Do not add coverage
  for wiring or low-probability combinations that do not affect the POC.

## 3. Verify at coherent points

Run focused checks after the code reaches a coherent state. Avoid repeating an
expensive check when a later run would provide the same evidence.

At minimum, run the checks relevant to the changed layer:

- backend: focused `pytest`, `ruff check`, and `mypy` as applicable;
- frontend: `npm run lint` and `npm run build`;
- for user-visible behavior: provide instructions to guide the user a focused local smoke-test through `./launch` when
  practical;
- terrain, network, Docker, and solver: opt-in integrations only when those
  boundaries changed or the user asked for them.

Report skipped checks and the reason.

## 4. Reduce and reread

Inspect the full diff and every touched file.

- Remove unrelated edits, unsupported fallbacks, one-use indirection, repeated
  logic, and tests that restate lower-layer coverage.
- Apply `.cursor/rules/readability.mdc` to names, control flow, declaration
  order, comments, documentation, and the final handoff.
- Update `docs/project-plan.md` only when current status, known gaps, or
  milestone evidence changed.

## 5. Decide whether independent review is worth its cost

Run the `poc-reviewer` once when the change crosses persistence, async job
lifecycle, geospatial transforms, solver execution, infrastructure, or several
application layers. Use an inline final diff check for localized changes and
documentation.

Before launching the reviewer, inspect available models. Choose the cheapest
capable model and supported reasoning effort based on complexity, risk, and
context size. Do not blindly inherit the parent model. State the selection
reason in the task prompt. Use stronger reasoning only when the change has
ambiguous architecture or costly failure modes.

Address valid findings and rerun only affected checks. Do not start an
automatic re-review loop. If a finding needs a product decision or expands the
approved scope, report it instead.

## 6. Commit and hand off

Stage only files that belong to the approved result. Commit the logical change
directly to the current branch with a plain summary. Do not push or deploy
unless the user explicitly requested that external action.

Report:

1. what landed;
2. the commit hash;
3. checks and smoke tests run;
4. review performed or why it was skipped;
5. known limitations or the next milestone.
