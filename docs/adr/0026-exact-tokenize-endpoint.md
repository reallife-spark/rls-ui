# 0026 — Exact model-aware tokenizer endpoint

Status: accepted (2026-12-05)

## Context

The mobile and browser Studio context ledger can show per-file context sizes,
but a byte count is not a token count. Clients must not present an estimate as
exact, and the daemon is the only process that already owns repo/file access.
`reallife-spark/rls-ui#28` asked for a real tokenizer capability behind the
existing loopback daemon seam.

## Decision

Add `POST /api/tokenize` and advertise `tokenize` in `GET /health` only when a
usable backend is configured.

- The daemon validates and normalizes the request, caps text at 1 MiB, and
  invokes a Python helper with a strict argv (no shell).
- The helper wraps HuggingFace `tokenizers` and a model-specific
  `tokenizer.json`; it returns the exact BPE token count, never an estimate.
- Model ids are provider-qualified on the wire (`agx64/qwen3-coder-30b-262k`).
  The daemon strips the provider and resolves an explicit model map. Unmapped
  models return `{"ok":false,"error":"unsupported model: ..."}` with HTTP 400.
- The response is `{"ok":true,"tokens":N,"tokenizer":"<identity>","model":"<key>","bytes":N,"chars":N}`.
  `tokenizer` is the stable identity clients display for debugging.
- Missing helper, Python, config, or every tokenizer file keeps the capability
  absent, so clients fall back to "unavailable" (fail-closed).
- Deployment is `tools/tokenizer/deploy.sh`: it installs the venv and tokenizer
  file under `/opt/rls-ui/tokenizer` and writes the model map into
  `/etc/rls-ui/daemon.json`.

## Consequences

- The daemon gains a Python runtime dependency for tokenization only; the rest
  of the daemon remains Go.
- Each request loads the tokenizer file (about 7 MB for Qwen3-Coder). The
  client batches per visible file, so this is acceptable for the context leaf;
  a warm helper process is a future optimization if latency matters.
- Only configured model families get exact counts. Others stay unavailable by
  design; adding a family requires its verified tokenizer file.
- The endpoint is loopback-origin CORS like the rest of the daemon and is not
  exposed publicly.

## Verification

`server/tokenize_test.go` covers config gating, provider-qualified
normalization, exact success, unsupported models, the 1 MiB bound and helper
failure mapping. `npm run check` and `go test ./...` pass; the live daemon
returns `tokens:2` for `hello world` with tokenizer
`Qwen/Qwen3-Coder-30B-A3B-Instruct`.
