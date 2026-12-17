# Formal verification contract (Lean 4)

This is the spine-carried contract for Lean 4 formal verification. It applies to all full and minimal vaults/repos. The decision record is `05_Knowledge/docs/adr/0017-lean-formal-verification-gate.md`.

## Purpose

Provide a repeatable, auditable gate for modelable high-value logic. This is not a prompt template and not a claim that a whole codebase is formally verified.

## Scope

Use Lean 4 for logic where formal specs add real value:

- state transitions and state machines
- data invariants and permission/access rules
- math, pricing, and algorithmic logic
- parsers/serializers and critical contracts

Do not force Lean onto UI glue, trivial getters, or unmodeled external I/O. If external behavior matters, model it as an explicit specification boundary.

## Required layout (when a unit uses Lean verification)

- Put Lean code in a dedicated directory: `lean/` by default (or `Proofs/` if declared).
- Keep `lean-toolchain` and `lakefile.lean` or `lakefile.toml` in that Lean directory.
- Keep proofs/specs separate from application code; avoid rewriting working code unless the change is required for a correct model.
- Document the check command in the unit's own docs.

## Rules

- No `sorry`.
- No undeclared axioms. If an axiom or unfinished proof is temporarily unavoidable, flag it explicitly as an open obligation in the check report/issue and treat the gate as not passing.
- Prefer small, high-value theorems over broad low-value specs.
- Make mismatches between code and spec visible; do not paper over them.

## Declaring a check

Units that opt into Lean verification declare a `lean` target in `05_Knowledge/docs/agents/verification.json`:

```json
"my-unit": {
  "fast": ["./scripts/check.sh"],
  "full": ["./scripts/check.sh"],
  "lean": {
    "cwd": "lean",
    "command": ["lake", "build"]
  }
}
```

- `cwd` is relative to the unit root and defaults to `lean`.
- `command` defaults to `["lake", "build"]`.
- `lake build` is the minimum gate. Add `lake env lean ...` targets when useful.

Units with no `lean` entry are skipped by the Lean service.

## Running and notification

```sh
bin/home lean-check <unit>      # run one declared Lean target
bin/home lean-check --all       # run every declared Lean target
bin/home lean-check-service install --calendar 06:00
```

The service writes:

- `var/lean-check/last.json` — structured result
- `var/lean-check/last.log` — command output

On failure it may file one non-blocking Gitea issue in `reallife-spark/home` when `HOME_LEAN_CHECK_FILE_ISSUE=1` and `gitea-issue` is available. Systemd status also reflects failure (`home-lean-check.service` / `home-lean-check.timer`).

## Agent guidance

When asked to add Lean verification:

1. Confirm `lean`/`lake` and an existing Lean project; if missing, report what is missing before editing.
2. Identify high-value pure/modelable logic and define the invariant/spec first.
3. Put Lean files in the declared Lean directory.
4. Run the declared Lean command and report errors, warnings, and code/spec mismatches.
5. Do not hide `sorry` or axioms; flag them as open obligations.
