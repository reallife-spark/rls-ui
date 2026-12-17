# 0033 — Chat retrieval: CAG prefix plus RAG evidence, fused or dual

Date: 2026-12-16
Status: Accepted
Relates to: ADR 0008 (workplace context, mobile side), `server/contextsearch.go`,
`server/localai.go`, `src/data/local-ai.ts`, `src/data/retrieval-client.ts`,
`src/ui/settings-panel.ts`, Home `05_Knowledge/docs/agents/rag-cag-protocol.md`

## Context

Local AI chat sent only `[{role: user, content: text}]`: the `workplaceContext`
setting was decorative, the model saw no workspace files, and there was no way
to search the vault from a chat answer. The daemon also must not grow a
PostgreSQL driver: Home owns the index (`home_index`, pgvector) and already
exposes it as MCP tools over stdio.

## Decision

**Two independent layers, chosen per turn by the client, melded server-side.**

- **CAG**: a bounded, byte-stable prefix (`/api/context/prefix`) built from the
  active repo's files per mode (`spine|session|docs|profile`). Same text per
  repo+mode, so provider prefix caching works. It rides in the system message.
- **RAG**: per-turn evidence (`/api/context/search`, plus the model's
  `search_knowledge_base`/`search_repo` tools in agentic/hybrid modes). Hits
  are injected in the user payload, wrapped in `<retrieved_evidence>`, never
  in the static prefix. Citations are `[RAG:<path>:<line>]`; cache claims are
  `[CAG:<file>]`.
- **Fusion**: `fused` (one pass over both layers), `evidence` (one pass,
  citations mandatory — same protocol text, stricter expectation), or `dual`
  (pass A cache-only, pass B search-only, pass C merge; drafts stream as a
  `drafts` frame and render collapsed). Dual refuses below a 1536-token budget
  or with a layer off, degrading to fused with a `fusion-degraded` notice.
- **Transport**: the daemon is a stdlib-only JSON-RPC client of Home's loopback
  bridge (`bin/home-index-mcp --http 8791`, systemd `home-index-mcp.service`).
  The bridge connects as `home_ro`, a SELECT-only role with
  `default_transaction_read_only`. No driver, no credentials in the daemon.
- **Degradation**: bridge down → bounded literal repo scan (`repo-fallback`),
  reported in the response; chat never fails because retrieval did.
- **Defaults are inert**: rag/cag default off, and off/off sends no system
  prompt at all — byte-identical to the pre-retrieval behaviour.

Settings live in Settings → Local AI → Retrieval (RAG mode, CAG mode, fusion,
scope `context|repos|home`, sources `repo|home|device`, hits, budget) and are
mirrored in the Local AI view's Context tab. Scope widens the daemon payload's
scope list; sources gate which tools the model may call. The daemon validates
and normalises every option; unknown values fall back per field.

## Consequences

- Chat answers can cite the vault and the repo spine; the previously dead
  `workplaceContext` toggle is superseded by the CAG mode (kept for config
  compatibility, no longer consulted server-side).
- The daemon gains one loopback dependency (the bridge). If it is down, RAG
  prefetch degrades to the repo scan and agentic search reports the error to
  the model, which can still answer from cache.
- `modernc.org/sqlite` remains the only heavy module; no vendoring was needed
  because retrieval never enters the daemon process.
