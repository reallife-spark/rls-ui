# ADR 0001: Adopt an Obsidian-style serialized workspace tree

- Status: Accepted
- Date: 2026-11-22

## Context

The frozen prototype hard-coded four panes and four bespoke splitters in one HTML file. Layout changes meant editing pointer-handler code in several places, and there was no way to describe a layout as data. We studied Obsidian because its workspace model is a good example of a user-rearrangable interface: a serialized tree of splits, tab groups and leaves, with per-view state.

## Decision

Describe every workspace as a `split → tabs → leaf` tree in `config/workspaces.json`. `SplitNode` carries `direction`, `ratio[]` and per-child `limits`; `LeafNode` names a registered view and may be `shared`; `TabsNode` groups leaves. Default column ratios are 18/50/32. A command palette and ribbon are deferred.

## Consequences

- Layout is inspectable, diffable and editable without touching rendering code; the shell becomes a tree interpreter.
- Adding a workspace or moving a pane is a config change plus a commit, not a JS rewrite.
- Tabs are represented in the schema but phase 1 mounts the first child; full tab switching is follow-up work.
- View state lives on leaves (`state`), giving each view a place to persist per-instance options.
