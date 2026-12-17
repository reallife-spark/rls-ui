# Gemini conversation — source for Real-Life Spark UI

- Source: https://share.gemini.google/teMP6URAzUHt
- Canonical share ID: https://gemini.google.com/share/82b9df0ba87e
- Conversation date: 2026-11-22
- Extracted: 2026-11-22 from the rendered share page; browser chrome and cookie banner removed.
- Role: source material and ideas only. The runnable base is `../index.html`, downloaded as
  `/home/raxxar/Downloads/opencode_graph_ide_prototype.html`.

---

You said
If i wanted to make a ui that had this kind of sizing. where the far right is my opencode instance and second largest window that is always visible while the far left has the small menu file structure with drill drop down format of the current repo opened, default is home. in the center which should be about half the size of the whole screen. inside that by default should be a 3d or 2d obsidian like representation of the links and backlinks and relationships between the files. the bottom forth of this large center window should be the terminal interface for user commands
To build a desktop or web UI matching your sketch
and layout requirements, use a
3-column CSS Grid / Flexbox layout
paired with a
nested vertical split
in the center column.
9a8a1965-7517-4a74-aba3-a4a9c1ebcf20
1. Recommended Tech Stack
App Shell:
Tauri
(Rust + Webview, lightweight and fast for local file system/terminal access) or
Electron
.
Frontend Framework:
React
or
Svelte
with
Tailwind CSS
for rapid grid/pane sizing.
Resizable Panes:
react-resizable-panels
(or
Split.js
) so you can drag borders while keeping your default proportions locked in.
2D/3D Graph Visualization:
react-force-graph
(
ForceGraph2D
and
ForceGraph3D
built on Three.js/D3) for Obsidian-style node links, backlinks, and interactive physics.
Terminal & OpenCode Integration:
xterm.js
connected to
node-pty
(or Rust
portable-pty
in Tauri) to spawn real shell sessions—one for your bottom command terminal and one running your
opencode
TUI/CLI instance on the right.
2. Layout & Sizing Architecture
Based on your grid sketch
(rotated 90° clockwise:
Files / Root
on the left,
3D/2D + Terminal
in the center, and
AI Window / opencode
on the right), set up your viewport (
100vw
by
100vh
) using these exact proportions:
9a8a1965-7517-4a74-aba3-a4a9c1ebcf20
Pane
Position
Width / Height
Role & Behavior
File Explorer
Far Left
18%
width,
100%
height
Collapsible drill-down tree of the active repo (defaults to
~
/ Home).
Center Workspace
Center
50%
width,
100%
height
Vertical flex column splitting the graph view and terminal.
↳
Knowledge Graph
Center (Top)
100%
of center width,
75%
height
Default 2D/3D node-link graph of file imports, links, and backlinks
.
9a8a1965-7517-4a74-aba3-a4a9c1ebcf20
↳
Command Terminal
Center (Bottom)
100%
of center width,
25%
height
Bottom quarter (
1/4
) of the center pane for user shell commands
.
9a8a1965-7517-4a74-aba3-a4a9c1ebcf20
OpenCode Instance
Far Right
32%
width,
100%
height
Always-visible AI window (
opencode
CLI/web UI)
, second-largest pane.
9a8a1965-7517-4a74-aba3-a4a9c1ebcf20
3. Skeleton Implementation (HTML/CSS Grid)
Here is the core structural layout you can drop into a React/HTML app to establish the exact sizing before wiring up
xterm.js
and
react-force-graph
:
HTML
<
div
class
=
"app-shell"
>
<!-- Far Left: File Tree (18%) -->
<
aside
class
=
"pane-files"
>
<
div
class
=
"pane-header"
>
FILES / ROOT (~)
</
div
>
<
div
class
=
"file-tree"
>
<!-- Recursive drill-down folder/file tree goes here -->
</
div
>
</
aside
>
<!-- Center: Graph + Terminal (50%) -->
<
main
class
=
"pane-center"
>
<!-- Top 3/4 (75%): 2D/3D Graph -->
<
section
class
=
"pane-graph"
>
<
div
class
=
"pane-header"
>
<
span
>
GRAPH VIEW
</
span
>
<
button
id
=
"toggle-3d"
>
2D / 3D
</
button
>
</
div
>
<
div
id
=
"graph-canvas"
>
</
div
>
</
section
>
<!-- Bottom 1/4 (25%): User Terminal -->
<
section
class
=
"pane-terminal"
>
<
div
class
=
"pane-header"
>
TERMINAL
</
div
>
<
div
id
=
"user-terminal-xterm"
>
</
div
>
</
section
>
</
main
>
<!-- Far Right: OpenCode AI Window (32%) -->
<
aside
class
=
"pane-opencode"
>
<
div
class
=
"pane-header"
>
OPENCODE
</
div
>
<
div
id
=
"opencode-pty-container"
>
</
div
>
</
aside
>
</
div
>
CSS
* {
box-sizing
: border-box;
margin
:
0
;
padding
:
0
;
}
.app-shell
{
display
: grid;
/* 18% Left | 50% Center | 32% Right (Second largest) */
grid-template-
columns
:
18
fr
50
fr
32
fr;
width
:
100vw
;
height
:
100vh
;
background-color
:
#0d1117
;
color
:
#c9d1d9
;
overflow
: hidden;
font-family
: monospace;
}
.pane-files
{
border-right
:
1px
solid
#30363d
;
display
: flex;
flex-direction
: column;
overflow-y
: auto;
}
.pane-center
{
display
: flex;
flex-direction
: column;
height
:
100vh
;
border-right
:
1px
solid
#30363d
;
}
/* Top 3/4 of Center */
.pane-graph
{
flex
:
3
;
/* 75% */
position
: relative;
display
: flex;
flex-direction
: column;
border-bottom
:
1px
solid
#30363d
;
}
/* Bottom 1/4 of Center */
.pane-terminal
{
flex
:
1
;
/* 25% */
display
: flex;
flex-direction
: column;
min-height
:
150px
;
}
/* Far Right: Always-visible OpenCode */
.pane-opencode
{
display
: flex;
flex-direction
: column;
height
:
100vh
;
}
.pane-header
{
padding
:
6px
12px
;
font-size
:
12px
;
font-weight
: bold;
background
:
#161b22
;
border-bottom
:
1px
solid
#30363d
;
display
: flex;
justify-content
: space-between;
align-items
: center;
}
4. Wiring the Data Between Panes
Repo & Home Default:
Have your backend (Tauri/Node) read
$HOME
on launch (
os.homedir()
). When you
cd
into a repo in the bottom terminal or click a folder in the left tree, emit a
repo-changed
event to re-index the directory.
Building the Graph Data:
Parse the active repo for relationships—either Markdown
[[wikilinks]]
/ relative links, or AST code imports (
import ... from
,
#include
,
require
) using
Tree-sitter
. Convert files into
nodes
(
{ id: 'src/index.ts', group: 'ts' }
) and imports/links into
links
(
{ source: 'src/index.ts', target: 'src/utils.ts' }
) for
ForceGraph2D
/
ForceGraph3D
.
Synchronizing OpenCode:
Spawn
opencode
inside the right-hand
xterm.js
PTY session using the same working directory (
cwd
) as your active repo so it immediately has context on the files displayed in your graph.
Would you like me to generate an interactive web prototype of this exact UI layout so you can test the proportions and 2D/3D graph interactions in your browser, or help set up the Tauri/Electron project boilerplate?
You said
Yes
Yes
I will now build an interactive desktop-style developer IDE and Obsidian-inspired 2D/3D knowledge graph UI prototype matching your 3-column layout and proportions.
What's Included in the Prototype
Exact 3-Column Proportions & Resizable Splitters:
Starts at
18%
left file explorer,
50%
center workspace (
75%
graph /
25%
terminal),
and
32%
always-visible right-hand OpenCode window,
with draggable vertical and horizontal splitters plus a
Reset Split
button in the top bar.
Drill-Down File Explorer (
~/home
Default):
Browse nested folders across
obsidian-vault
,
opencode-core
,
and
neural-graph-api
.
Double-click any repo folder (or use the dropdown) to scope the workspace to that repository.
Interactive 2D / 3D Obsidian-Style Graph:
Toggle between
2D
force-directed physics and
3D
perspective orbit mode,
drag nodes,
zoom,
isolate a selected node's neighborhood,
and inspect directional outgoing links (
→
) and incoming backlinks (
←
).
Synchronized Terminal & OpenCode Instance:
Run commands like
ls
,
cd opencode-core
,
graph 3d
,
or
focus main.go
in the bottom terminal,
or send prompts directly in the right-hand OpenCode pane.
OpenCode Graph IDE Prototype
Code
Preview
You said
I would also need: 1. a way to watch the gpu and cpu usage of several machines at the same time to m…
I would also need: 1. a way to watch the gpu and cpu usage of several machines at the same time to monitor the cluster 2. mode in which we switch the center window into one whole window where the ai can work with the user to complete documents, reports, designs, and should be able to function as a display for a virtual machine running the needed program or ui interface. the idea is to have the changes the ai makes render and be visible for review as soon as possable in this window
To support multi-machine cluster monitoring and a full-height collaborative AI canvas/VM display without breaking your core 3-column layout, extend the shell with a
collapsible cluster telemetry strip
and a
mode-switching center stage
.
1. Multi-Machine CPU & GPU Cluster Telemetry
Keep cluster metrics visible without stealing screen real estate from your graph or OpenCode pane by placing a
compact, high-density telemetry strip
at the top of the UI (or as a collapsible drawer in the left sidebar) fed by lightweight node exporters.
Backend Telemetry Pipeline:
Run a lightweight Go/Rust agent or standard exporters on each node—such as
NVIDIA DCGM Exporter
(for NVIDIA GPUs),
tegrastats
(for Jetson nodes),
all-smi
, or
Netdata
—pushing JSON snapshots over WebSockets or NATS every 1–2 seconds.
Track four core metrics per node:
CPU %
,
RAM %
,
GPU/NPU Compute %
, and
VRAM usage + Thermal state
.
UI Placement:
Render each machine as a compact pill/sparkline card in a
36px top status bar
(e.g.,
node-01 [CPU 34% | GPU 88% 18/24GB]
,
agx-01 [CPU 21% | GPU 64% 41/64GB]
,
vmfarm [CPU 52% | RAM 28/64GB]
).
Clicking any node card expands an inline overlay showing per-core loads, active inference processes, and temperature throttles without closing your center workspace.
2. Full-Height Center "Studio / VM" Mode
Add a mode switcher to the center header (
[ Graph + Terminal ]
vs.
[ Studio / VM Canvas ]
) that collapses the bottom terminal (
flex: 0
) and expands the center pane to
100%
height (
50%
total screen width) while keeping the
File Explorer (
18%
)
on the left and
OpenCode (
32%
)
on the right.
Inside this unified center pane, route between two sub-views depending on what the AI is building:
Sub-Mode
Best For
Rendering & Real-Time Sync Architecture
Live Document & Design Canvas
Markdown reports, pitch decks, HTML/CSS UI prototypes, diagrams, PDFs
Watch the local repo via file-system events (
inotify
/
fsnotify
). Whenever OpenCode writes a file diff, hot-reload an embedded renderer (Milkdown/TipTap for rich docs, sandboxed
<iframe>
with HMR for UI designs, or PDF.js) in
<50ms
with inline diff highlights so you can review or annotate directly.
Live Virtual Machine Display
Desktop apps, GUI testing, headless browser automation, full OS workflows
Expose your KVM/QEMU or container desktop via
noVNC
(WebSockets over RFB) or
WebRTC
(Selkies/GStreamer) inside an HTML5
<canvas>
. Give OpenCode a VNC/MCP server tool (such as
vnc_mcp
or QuickDesk MCP) so the AI can send mouse/keyboard actions while you watch the framebuffer update live and take over input at any moment.
3. Updated State & Layout Flow
+-----------------------------------------------------------------------------------+
| CLUSTER BAR: [node-01: CPU 34% GPU 88%] [agx-01: CPU 21% GPU 64%] [vmfarm: 52%]   |
+----------------+-------------------------------------------------+----------------+
| FILES (18%)    | CENTER WORKSPACE (50% Width)                    | OPENCODE (32%) |
|                | Mode: [ Graph/Term ] | [ Doc/Design ] | [ VM ]  |                |
| ~/repos        |                                                 | Always-visible |
|  ├─ docs/      |  • Graph Mode: 75% 2D/3D Graph + 25% Terminal   | AI agent with  |
|  ├─ ui/        |  • Doc/Design: 100% Live-reloading Canvas       | file + VNC/MCP |
|  └─ vms/       |  • VM Display: 100% Interactive noVNC/WebRTC    | control        |
+----------------+-------------------------------------------------+----------------+
Would you like me to update the interactive prototype to include the
multi-node CPU/GPU cluster monitor bar
and the
full-height Center Studio/VM mode switcher
so you can test switching between the Graph, Live Document/UI Preview, and simulated VM stream?
You said
Yes
Yes
I will update
index.html
to include the live 4-node cluster telemetry strip (
raxxar
,
agx32
,
agx64
,
vmfarm
) with expandable per-node inspection,
as well as the full-height Center Studio (Live Document/Report & Live UI Design Canvas) and interactive VM Display (noVNC/KVM) modes wired directly to the OpenCode pane.
Summary of Updates
Top 4-Node Cluster Telemetry Strip (
raxxar
,
agx32
,
agx64
,
vmfarm
)
:
Displays live CPU %,
GPU/NPU %,
and mini sparklines in the 38px header bar,
with an inline expandable node detail popover showing VRAM/unified memory,
thermal state,
and running processes.
Full-Height Center Studio Mode (
Studio (Docs/UI)
)
:
Collapses the bottom terminal so the center workspace expands to 100% height (
50%
total width),
providing a real-time split Markdown Document/Report editor with OpenCode AI diff review controls (
Accept Patch
/
Revert
) alongside a hot-reloading Live UI Component Canvas.
Full-Height Center VM Display (
VM Display
)
:
Renders an interactive simulated
noVNC
/ KVM desktop stream for
vmfarm
where OpenCode can execute visible GUI sequences while you monitor or take over input.
OpenCode Graph IDE Prototype
Code
Preview
You said
The preview isnt showing anything
The preview isnt showing anything
I will fix the missing closing
</style>
and
<body>
tags in
index.html
and remove the duplicate function definition so the preview renders properly.
What Was Fixed
Restored the missing
.graph-grid-bg
rule,
</style>
,
</head>
,
and
<body ...>
opening tag that had been accidentally truncated in the previous edit,
which caused the browser to treat the entire body markup as unclosed CSS.
Consolidated the duplicate
generateSmartOpenCodeReply
function definition so all Studio,
VM,
and Graph responses work cleanly.
OpenCode Graph IDE Prototype
Code
Preview
You said
This looks good. i still need the windows to be resizable so that i can resize them.
This looks good. i still need the windows to be resizable so that i can resize them.
I will make every vertical and horizontal splitter handle fully draggable in
index.html
,
including the left/right column splitters,
the Graph/Terminal horizontal splitter,
and the Studio Markdown/UI split divider—with real-time percentage readout badges and smooth pointer capture so dragging never drops even over iframes or canvases.
I will now update
index.html
to add full pointer-capture (
pointerdown
,
pointermove
,
pointerup
,
and
setPointerCapture
) resizable splitters across all main panes and Studio sub-panes,
complete with a drag overlay mask,
a live floating dimension HUD badge,
cyan active highlights,
and double-click/top-bar reset support.
What Was Added
Pointer-Capture Dragging & Drag Shield (
#drag-shield-overlay
)
:
All four splitters (
#splitter-left
,
#splitter-right
,
#splitter-center-h
,
and
#splitter-studio-split
) use
pointerdown
,
pointermove
,
pointerup
,
and
setPointerCapture
alongside a full-screen transparent drag overlay so rapid mouse or touch drags never lose focus over the
<canvas>
or text areas.
All 4 Resizable Splits
:
Left Vertical Splitter
:
Resizes File Explorer (
10%
–
35%
,
default
18%
) while dynamically adjusting the Center Workspace.
Right Vertical Splitter
:
Resizes OpenCode (
18%
–
55%
,
default
32%
) while enforcing at least
25%
width for the Center Workspace.
Center Horizontal Splitter
:
Resizes the Graph (
30%
–
88%
,
default
75%
) and Terminal (
12%
–
70%
,
default
25%
) panes with smooth
requestAnimationFrame
canvas resizing.
Studio Sub-Pane Splitter
:
Resizes the Markdown Source (
25%
–
75%
,
default
50%
) and Live Rendered Report (
25%
–
75%
,
default
50%
) panes inside
Studio (Docs/UI)
mode.
Live Dimension HUD Badge & Quick Resets
:
Displays a floating cyan (
#38bdf8
) pill showing exact live percentages while dragging,
highlights the active splitter bar,
and supports
double-clicking
any splitter to reset that split or clicking
Reset Split
in the top bar to restore all defaults (
18% | 50% | 32%
,
75% / 25%
,
50% / 50%
).
OpenCode Graph IDE Prototype
Code
Preview
You said
This looks great. can i share it to my ai and develop it further
This looks great. can i share it to my ai and develop it further
Yes—because the prototype is a self-contained single-file HTML/CSS/JS application, you can save it straight into a Git repository and hand it directly to OpenCode (or any local coding agent) to turn into a production desktop or web app.
1. Exporting the Prototype to Your Repo
Open the generated prototype preview and save/download the source as
index.html
inside a new project directory (for example,
~/projects/spark-cockpit/index.html
).
Create an
AGENTS.md
file in the root of that repo so OpenCode immediately understands the architectural boundaries and layout invariants whenever you start a session:
Markdown
# AGENTS.md — Spark Cockpit UI
## Architecture & Layout Invariants
-
Preserve the 3-column shell (
`18%`
File Explorer |
`50%`
Center Workspace |
`32%`
OpenCode Pane) and pointer-capture draggable splitters from
`index.html`
.
-
Keep the top 38px cluster telemetry bar (
`raxxar`
,
`agx32`
,
`agx64`
,
`vmfarm`
) and the 3-mode Center Workspace switcher (
`Graph + Terminal`
,
`Studio (Docs/UI)`
,
`VM Display`
).
-
Engineering boundary: Use a lightweight Go daemon or Tauri v2 backend for filesystem indexing, PTY spawning, NATS/WebSocket telemetry, and OpenCode API proxying; keep frontend rendering fast and self-hosted with zero external SaaS dependencies.
## Wiring Roadmap (Replace Mock Data with Live Backends)
1.
**OpenCode Pane (Right 32%)**
: Connect directly to the local OpenCode server (
`opencode serve --port 4096`
) via its REST API (
`POST /session/:id/message`
) and Server-Sent Events stream (
`GET /event`
), or embed a real PTY terminal via
`xterm.js`
.
2.
**Bottom Terminal (Center 25%)**
: Replace the simulated command parser with
`xterm.js`
attached to a real backend PTY (
`portable-pty`
in Tauri or Go
`creack/pty`
over WebSocket).
3.
**File Explorer & 2D/3D Graph**
: Index the active repository via backend filesystem watchers (
`fsnotify`
) and parse Markdown
`[[wikilinks]]`
+ Tree-sitter code imports into
`{ nodes, links }`
.
4.
**Cluster Telemetry Strip**
: Stream real-time CPU, RAM, GPU/NPU, and thermal metrics over WebSockets from node agents (
`tegrastats`
, DCGM/NVML,
`/proc/stat`
).
5.
**Studio & VM Display**
: Bind Studio Markdown/UI panes to
`fsnotify`
hot-reload events and embed a live
`noVNC`
HTML5 canvas pointed at the
`vmfarm`
WebSocket proxy.
2. How to Connect the Right-Hand Pane to Your Real OpenCode Instance
OpenCode runs as a client-server runtime (
opencode serve
/
opencode web
, defaulting to port
4096
). Your AI can wire the right-hand pane in two ways:
Option A — Native API + SSE Client (Recommended):
Have your frontend connect to
[http://127.0.0.1:4096/event](http://127.0.0.1:4096/event)
via
EventSource
to stream
message.part.updated
,
permission.asked
, and file diff events in real time, and post prompts to
POST /session/:sessionID/message
. When OpenCode emits a file edit event, your Center
Studio
pane can automatically hot-reload that file's diff for immediate review.
Option B — Embedded TUI via PTY:
Spawn the
opencode
CLI directly inside an
xterm.js
container backed by a local PTY (
tauri-plugin-pty
or a Go WebSocket PTY bridge) initialized with the active directory selected in your left file tree.
3. First Prompt to Give Your AI
Once
index.html
and
AGENTS.md
are in the folder, launch
opencode
in that directory and run:
"Read
AGENTS.md
and
index.html
. Refactor this single-file prototype into a modular TypeScript + Vite frontend (preserving the exact dark theme, resizable splitters, 2D/3D graph, Studio diff/preview mode, VM view, and 4-node telemetry strip) and scaffold a Go backend service that serves real directory trees, watches file changes via
fsnotify
, and proxies a real PTY shell for the bottom terminal."
