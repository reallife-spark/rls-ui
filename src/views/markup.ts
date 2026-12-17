// Hand-maintained. Do not regenerate from docs/prototype/index.html:
// scripts/extract-markup.py refuses to overwrite this file now that it carries the Office view.

export const headerMarkup = `  <!-- Top Minimal Status / Window Bar + Multi-Machine Cluster Telemetry Strip (38px) -->
  <header class="h-[38px] bg-gh-panel border-b border-gh-border px-2.5 flex items-center justify-between text-[11px] shrink-0 relative z-30">
    <!-- Left: Window Controls & Active Path -->
    <div class="flex items-center gap-2.5 shrink-0">
      <div class="flex items-center gap-1.5">
        <span class="w-2.5 h-2.5 rounded-full bg-[#ff5f56] inline-block"></span>
        <span class="w-2.5 h-2.5 rounded-full bg-[#ffbd2e] inline-block"></span>
        <span class="w-2.5 h-2.5 rounded-full bg-[#27c93f] inline-block"></span>
      </div>
      <span class="app-title font-semibold text-gh-text tracking-wide flex items-center gap-1.5">
        <svg class="w-3.5 h-3.5 text-gh-purple" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/>
          <line x1="10.5" y1="7.5" x2="6.5" y2="16.5"/><line x1="13.5" y1="7.5" x2="17.5" y2="16.5"/>
          <line x1="8" y1="19" x2="16" y2="19"/>
        </svg>
        Real-Life Spark UI
      </span>
      <span id="breadcrumb-path" class="text-gh-accent bg-gh-bg px-2 py-0.5 rounded border border-gh-border hidden md:inline">
        ~/home
      </span>
    </div>

    <!-- Center: live cluster telemetry + SSH monitor quick-launch -->
    <div class="flex items-center gap-1 min-w-0 flex-1 justify-center">
      <div id="cluster-strip" class="flex items-center gap-1.5 overflow-x-auto px-2 min-w-0">
        <!-- Populated dynamically via JS for raxxar, agx32, agx64, vmfarm -->
      </div>
      <div id="monitor-targets" class="flex items-center gap-1 shrink-0"></div>
      <button id="btn-add-monitor" type="button"
        class="w-6 h-6 rounded border border-gh-border bg-gh-bg text-gh-muted hover:text-gh-accent hover:border-gh-accent transition text-[13px] leading-none shrink-0"
        title="Add SSH monitor" aria-label="Add SSH monitor">+</button>
    </div>

    <!-- Right: Layout Reset -->
    <div class="flex items-center gap-3 text-gh-muted shrink-0">
      <span id="layout-ratio-indicator" class="hidden xl:inline text-[10px] font-mono text-gh-text/80">Files 18% | Center 50% | OpenCode 32%</span>
      <button id="reset-layout-btn" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-[#38bdf8] hover:text-gh-text transition-colors text-[10px]" title="Reset All Pane Splits (24% | 52% | 24%)">
        Reset Split
      </button>
    </div>

    <!-- Inline Expandable Cluster Node Detail Popover -->
    <div id="cluster-popover" class="hidden absolute top-[40px] left-1/2 -translate-x-1/2 w-[540px] max-w-[94vw] bg-gh-elevated border border-gh-border rounded-lg shadow-2xl p-3.5 z-50 text-[11px]">
      <!-- Populated dynamically when clicking a cluster node pill -->
    </div>

    <!-- SSH monitor quick-launch form -->
    <form id="monitor-form" class="hidden absolute top-[40px] right-2 z-50 w-[320px] max-w-[94vw] bg-gh-elevated border border-gh-border rounded-lg shadow-2xl p-3 space-y-2 text-[11px]">
      <div class="flex items-center justify-between">
        <span class="font-semibold text-gh-text">SSH monitor</span>
        <button type="button" id="btn-close-monitor-form" class="text-gh-muted hover:text-gh-text" aria-label="Close">✕</button>
      </div>
      <label class="block text-gh-muted">Host
        <input id="monitor-host" name="host" type="text" autocomplete="off" spellcheck="false" placeholder="empty = this machine"
          class="mt-0.5 w-full p-1.5 bg-gh-bg border border-gh-border rounded font-mono text-[10px] text-gh-text">
      </label>
      <div class="grid grid-cols-2 gap-2">
        <label class="block text-gh-muted">User
          <input id="monitor-user" name="user" type="text" autocomplete="off" spellcheck="false" placeholder="SSH config"
            class="mt-0.5 w-full p-1.5 bg-gh-bg border border-gh-border rounded font-mono text-[10px] text-gh-text">
        </label>
        <label class="block text-gh-muted">Port
          <input id="monitor-port" name="port" type="number" min="1" max="65535" placeholder="22"
            class="mt-0.5 w-full p-1.5 bg-gh-bg border border-gh-border rounded font-mono text-[10px] text-gh-text">
        </label>
      </div>
      <label class="block text-gh-muted">Label
        <input id="monitor-label" name="label" type="text" autocomplete="off" spellcheck="false" placeholder="defaults to host"
          class="mt-0.5 w-full p-1.5 bg-gh-bg border border-gh-border rounded font-mono text-[10px] text-gh-text">
      </label>
      <label class="block text-gh-muted">Monitor
        <select id="monitor-command" name="command"
          class="mt-0.5 w-full p-1.5 bg-gh-bg border border-gh-border rounded font-mono text-[10px] text-gh-text">
          <option value="auto">Auto (agx* → jtop)</option>
          <option value="htop">htop</option>
          <option value="jtop">jtop</option>
          <option value="top">top</option>
        </select>
      </label>
      <div id="monitor-form-error" class="hidden text-gh-coral text-[10px]"></div>
      <button type="submit" class="w-full px-2 py-1 rounded bg-gh-accent text-gh-bg font-semibold text-[11px]">Start monitor</button>
    </form>
  </header>`;

export const overlayMarkup = `  <!-- Full-Viewport Pointer-Capture Drag Mask (Prevents iframes/canvases from stealing events) -->
  <div id="drag-shield-overlay" class="hidden fixed inset-0 z-[90] bg-transparent"></div>

  <!-- Live Floating Dimension HUD Badge while resizing -->
  <div id="resize-hud-badge" class="hidden fixed z-[100] pointer-events-none px-2.5 py-1 rounded-full bg-[#0f172a]/95 border border-[#38bdf8] text-[#38bdf8] font-mono text-[11px] font-semibold shadow-[0_4px_20px_rgba(56,189,248,0.35)] backdrop-blur-md whitespace-nowrap">
    Files 18% | Center 50% | OpenCode 32%
  </div>`;

export const fileExplorerMarkup = `    <!-- =====================================================================
         PANE 1: LEFT (Default 24% width, 100% height) — File Explorer
    ====================================================================== -->
    <aside class="h-full w-full bg-gh-bg flex flex-col min-w-0 overflow-hidden">
      <!-- Header -->
      <div class="pane-header">
        <div class="flex items-center gap-1.5 font-semibold text-gh-text tracking-wider text-[11px]">
          <svg class="w-3.5 h-3.5 text-gh-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>
          </svg>
          <span>FILES</span>
        </div>
        <div class="flex items-center gap-1">
          <button id="btn-home-root" class="px-1.5 py-0.5 text-[10px] rounded bg-gh-bg border border-gh-border hover:border-gh-accent text-gh-muted hover:text-gh-text transition" title="Return to ~/home">
            ~
          </button>
          <button id="btn-collapse-all" class="p-1 rounded hover:bg-gh-hover text-gh-muted hover:text-gh-text transition" title="Collapse Folders">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/>
            </svg>
          </button>
        </div>
      </div>

      <!-- Repo Quick Switcher Pill Bar -->
      <div class="px-2 py-1.5 border-b border-gh-border bg-gh-panel/40 flex items-center justify-between text-[10px] text-gh-muted shrink-0">
        <span>REPO:</span>
        <select id="repo-selector" class="bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-gh-text focus:outline-none focus:border-gh-accent w-[76%]">
          <option value="home">~/home (All Repos)</option>
          <option value="sparknet">sparknet</option>
          <option value="obsidian-vault">obsidian-vault</option>
          <option value="opencode-core">opencode-core</option>
        </select>
      </div>

      <!-- Drill-Down File Tree -->
      <div id="file-tree-container" class="flex-1 overflow-y-auto py-1.5 px-1 space-y-0.5">
        <!-- Populated dynamically via JS -->
      </div>

      <!-- Selected File Quick Inspector Drawer (Bottom of Left Pane) -->
      <div id="file-inspector" class="border-t border-gh-border bg-gh-panel/80 p-2 text-[11px] shrink-0 max-h-40 overflow-y-auto">
        <div class="flex items-center justify-between text-gh-muted mb-1">
          <span class="font-semibold text-[10px] uppercase tracking-wider">Node Inspector</span>
          <span id="inspector-badge" class="rls-badge text-[9px]">NONE</span>
        </div>
        <div id="inspector-content" class="text-gh-muted leading-relaxed">
          Click a file in the tree or a node in the graph to inspect links &amp; backlinks.
        </div>
      </div>
    </aside>`;

export const centerHeaderMarkup = `      <!-- Unified Center Workspace Mode Header -->
      <div class="pane-header z-20">
        <!-- Primary Mode Switcher -->
        <div class="mode-switcher flex items-center gap-1 bg-gh-bg p-0.5 rounded border border-gh-border" role="tablist" aria-label="Center workspace mode">
          <button id="mode-btn-graph" data-workspace="graph" role="tab" class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-gh-accent text-gh-bg transition flex items-center gap-1 whitespace-nowrap">
             <span>◈ Graph</span>
          </button>
          <button id="mode-btn-studio" data-workspace="studio" role="tab" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-gh-muted hover:text-gh-text transition flex items-center gap-1 whitespace-nowrap">
             <span>✦ Studio</span>
          </button>
          <button id="mode-btn-vm" data-workspace="vm" role="tab" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-gh-muted hover:text-gh-text transition flex items-center gap-1 whitespace-nowrap">
             <span>▣ VM</span>
          </button>
          <button id="mode-btn-desktop" data-workspace="desktop" role="tab" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-gh-muted hover:text-gh-text transition flex items-center gap-1 whitespace-nowrap">
             <span>▤ Desktop</span>
          </button>
          <button id="mode-btn-gitea" data-workspace="gitea" data-admin-only role="tab" class="px-2 py-0.5 rounded text-[10px] font-semibold text-gh-muted hover:text-gh-text transition flex items-center gap-1 whitespace-nowrap">
             <span>⌗ Gitea</span>
          </button>
          <button id="mode-btn-local-ai" data-workspace="local-ai" data-admin-only role="tab" class="px-2 py-0.5 rounded text-[10px] font-semibold text-gh-muted hover:text-gh-text transition flex items-center gap-1 whitespace-nowrap">
             <span>✧ Local AI</span>
          </button>
        </div>

        <!-- Contextual Controls for Active Center Mode -->
        <div id="center-header-controls" class="flex items-center gap-1.5 min-w-0 overflow-x-auto">
          <!-- Graph Controls (Shown in Graph Mode) -->
          <div id="controls-graph" class="flex items-center gap-1.5">
            <span id="graph-stats" class="text-[10px] text-gh-muted hidden xl:inline mr-1">0 nodes · 0 edges</span>
            <button id="btn-terminal-toggle" class="px-2 py-0.5 rounded text-[10px] bg-gh-bg border border-gh-border text-gh-muted hover:text-gh-text transition flex items-center gap-1" title="Show or hide the terminal drawer" aria-pressed="false">
              <span class="control-label">Terminal</span><span id="terminal-state-dot" class="w-1.5 h-1.5 rounded-full bg-gh-muted inline-block"></span>
            </button>
            <span class="w-px h-4 bg-gh-border mx-0.5 shrink-0"></span>
            <span id="zoom-readout" class="text-[10px] text-gh-accent tabular-nums" title="Current graph zoom">100%</span>
            <div class="flex rounded border border-gh-border overflow-hidden bg-gh-bg">
              <button id="btn-zoom-out" class="px-1.5 py-0.5 text-[11px] text-gh-muted hover:text-gh-text transition" title="Zoom out">−</button>
              <button id="btn-zoom-in" class="px-1.5 py-0.5 text-[11px] text-gh-muted hover:text-gh-text transition" title="Zoom in">+</button>
            </div>
            <button id="btn-graph-style" class="px-2 py-0.5 rounded text-[10px] bg-gh-bg border border-gh-border text-gh-muted hover:text-gh-text transition" title="Graph styler settings">
              Style
            </button>
            <button id="btn-toggle-orphans" class="px-2 py-0.5 rounded text-[10px] bg-gh-bg border border-gh-border text-gh-muted hover:text-gh-text transition flex items-center gap-1" title="Toggle local neighborhood isolation" aria-pressed="false">
              <span class="control-label">Isolate</span><span id="isolate-state-dot" class="w-1.5 h-1.5 rounded-full bg-gh-muted inline-block"></span>
            </button>
            <div class="flex rounded border border-gh-border overflow-hidden bg-gh-bg">
              <button id="btn-mode-2d" class="px-2 py-0.5 text-[10px] font-semibold bg-gh-accent text-gh-bg transition">Starmap</button>
              <button id="btn-mode-3d" class="px-2 py-0.5 text-[10px] font-semibold text-gh-muted hover:text-gh-text transition">3D</button>
            </div>
            <button id="btn-recenter" class="p-1 rounded bg-gh-bg border border-gh-border text-gh-muted hover:text-gh-text transition" title="Reset Camera & Zoom">
              <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4"/>
              </svg>
            </button>
          </div>

          <!-- Studio Sub-Controls (Shown in Studio Mode) -->
          <div id="controls-studio" class="hidden flex items-center gap-1.5">
            <div class="flex rounded border border-gh-border overflow-hidden bg-gh-bg">
              <button id="studio-tab-context" data-studio-mode="context" class="px-2 py-0.5 text-[10px] font-semibold bg-gh-purple text-gh-bg transition">
                Context
              </button>
              <button id="studio-tab-editor" data-studio-mode="editor" class="px-2 py-0.5 text-[10px] font-semibold text-gh-muted hover:text-gh-text transition">
                Editor
              </button>
            </div>
            <div class="flex rounded border border-gh-border overflow-hidden bg-gh-bg">
              <button data-editor-pane="doc" class="px-1.5 py-0.5 text-[9px] font-semibold bg-gh-purple text-gh-bg">Doc</button>
              <button data-editor-pane="ui" class="px-1.5 py-0.5 text-[9px] font-semibold text-gh-muted hover:text-gh-text">Live UI</button>
            </div>
            <span class="text-[10px] text-gh-green bg-gh-green/10 border border-gh-green/30 px-1.5 py-0.5 rounded">● Live Sync</span>
          </div>

          <!-- VM Sub-Controls (Shown in VM Mode) -->
          <div id="controls-vm" class="hidden flex items-center gap-1.5">
            <span class="text-[10px] text-gh-green bg-gh-bg border border-gh-border px-1.5 py-0.5 rounded">noVNC sandbox</span>
          </div>

          <!-- Desktop Sub-Controls (Shown in Desktop Mode) -->
          <div id="controls-desktop" class="hidden flex items-center gap-1.5">
            <span class="text-[10px] text-gh-green bg-gh-bg border border-gh-border px-1.5 py-0.5 rounded">Collabora · arm64</span>
          </div>

          <!-- Gitea Sub-Controls (Shown in Gitea Mode) -->
          <div id="controls-gitea" class="hidden flex items-center gap-1.5">
            <span class="text-[10px] text-gh-green bg-gh-bg border border-gh-border px-1.5 py-0.5 rounded">Gitea · self-hosted</span>
          </div>

          <!-- Local AI Sub-Controls (Shown in Local AI Mode) -->
          <div id="controls-local-ai" class="hidden flex items-center gap-1.5">
            <span class="text-[10px] text-gh-purple bg-gh-purple/10 border border-gh-purple/30 px-1.5 py-0.5 rounded">Local AI · desktop adapter</span>
          </div>
        </div>
      </div>`;

export const graphPaneMarkup = `        <!-- TOP 3/4 (75%): Obsidian-style 2D/3D Knowledge Graph -->
        <section id="pane-graph" class="w-full h-full flex flex-col relative overflow-hidden graph-grid-bg">
          <!-- Graph styler: global defaults or a per-repo override layer -->
          <div id="graph-style-panel" class="hidden absolute top-2 right-2 z-20 w-72 max-h-[92%] overflow-y-auto bg-gh-panel border border-gh-border rounded-md p-2 text-[10px] text-gh-text shadow-lg">
            <div class="flex items-center justify-between mb-2">
              <span class="font-semibold text-[11px]">Graph styler</span>
              <button id="btn-style-scope-reset" class="text-gh-muted hover:text-gh-coral" title="Clear this repo's overrides">Reset scope</button>
            </div>
            <label class="flex items-center justify-between gap-2 mb-2">
              <span class="text-gh-muted">Scope</span>
              <select id="graph-style-scope" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 flex-1 min-w-0">
                <option value="">Global defaults</option>
              </select>
            </label>
            <div id="graph-style-controls" class="space-y-1.5"></div>
          </div>

          <!-- Repository chips: same scope switch as the Files pane, reachable from the graph -->
          <div id="graph-repo-chips" class="hidden shrink-0 items-center gap-1 px-2 py-1 overflow-x-auto border-b border-gh-border bg-gh-panel/30"></div>

          <!-- Interactive HTML5 Canvas -->
          <div id="canvas-wrapper" class="flex-1 w-full h-full relative overflow-hidden">
            <canvas id="graph-canvas" class="block w-full h-full cursor-grab active:cursor-grabbing"></canvas>

            <!-- Floating Legend Overlay (Bottom Left of Graph) -->
            <div class="absolute bottom-2.5 left-2.5 bg-gh-panel/90 backdrop-blur border border-gh-border rounded-md px-2.5 py-1.5 text-[10px] pointer-events-none flex flex-wrap items-center gap-3 shadow-lg">
              <div class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-[#bc8cff]"></span><span>Markdown</span></div>
              <div class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-[#58a6ff]"></span><span>TypeScript</span></div>
              <div class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-[#3fb950]"></span><span>Go</span></div>
              <div class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-[#d29922]"></span><span>Python</span></div>
              <span class="text-gh-border">|</span>
              <div class="flex items-center gap-1 text-gh-accent"><span>→ Outgoing</span></div>
              <div class="flex items-center gap-1 text-gh-coral"><span>← Backlink</span></div>
            </div>

            <!-- Floating 3D Hint / Hover Card (Top Right of Graph) -->
            <div id="graph-hud" class="absolute top-2.5 right-2.5 bg-gh-panel/90 backdrop-blur border border-gh-border rounded-md px-2.5 py-1.5 text-[10px] text-gh-muted shadow-lg max-w-[230px]">
              <div id="hud-mode-hint">Drag nodes · Scroll zoom · Click to focus</div>
              <div id="hud-hover-info" class="hidden mt-1 pt-1 border-t border-gh-border text-gh-text"></div>
              <div id="graph-cluster-note" class="hidden mt-1 pt-1 border-t border-gh-border text-gh-text"></div>
            </div>
          </div>
        </section>`;

export const terminalPaneMarkup = `        <!-- BOTTOM 1/4 (25%): Interactive User Command Terminal -->
        <section class="w-full h-full bg-gh-bg flex flex-col min-h-[85px] overflow-hidden">
          <!-- Terminal Header -->
          <div class="pane-header">
            <div class="flex items-center gap-2 text-[11px]">
              <span class="text-gh-green font-bold">❯_</span>
              <span class="font-semibold text-gh-text tracking-wider">TERMINAL</span>
              <span id="term-cwd-badge" class="text-[10px] text-gh-muted bg-gh-bg px-1.5 rounded border border-gh-border">~/home</span>
            </div>
            <div class="flex items-center gap-2 text-[10px] text-gh-muted">
              <span class="terminal-meta">bash · utf-8</span>
              <button id="btn-clear-term" class="hover:text-gh-text transition px-1 rounded hover:bg-gh-hover">Clear</button>
            </div>
          </div>

          <!-- Terminal Output & Prompt -->
          <div id="terminal-scroll" class="flex-1 overflow-y-auto p-2.5 font-mono text-[11px] leading-relaxed selectable-text space-y-1">
            <div class="text-gh-muted">RLS Shell v1.0.0 — Type <span class="text-gh-accent">help</span> for commands (<span class="text-gh-purple">studio</span>, <span class="text-gh-purple">vm</span>, <span class="text-gh-accent">graph 3d</span>, <span class="text-gh-accent">cd sparknet</span>).</div>
            <div id="terminal-history" class="space-y-1"></div>
            <!-- Active Input Line -->
            <div class="flex items-center gap-1.5 pt-0.5">
              <span id="terminal-prompt" class="text-gh-green font-semibold shrink-0">raxxar@rls:~/home$</span>
              <input
                id="terminal-input"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="try: studio, vm, graph 3d, cd sparknet, focus cluster_scheduler.go..."
                class="bg-transparent border-none outline-none text-gh-text flex-1 font-mono text-[11px] caret-gh-accent"
              />
            </div>
          </div>
        </section>`;

export const studioMarkup = `      <div class="flex-1 flex flex-col w-full h-full bg-gh-bg overflow-hidden">
        <!-- SUB-VIEW A: SESSION CONTEXT LEDGER (default, mobile parity) -->
        <div id="studio-context-container" class="flex-1 flex flex-col min-h-0">
          <div class="pane-header text-[10px]">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-gh-purple font-semibold">CONTEXT</span>
              <span id="studio-context-session" class="text-gh-text bg-gh-bg px-2 py-0.5 rounded border border-gh-border font-mono">no session</span>
              <span id="studio-context-notice" class="text-gh-muted truncate">Files this session put in front of the model.</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span id="studio-context-summary" class="text-[10px] text-gh-muted"></span>
              <button id="studio-context-refresh" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text text-[10px] hover:border-gh-accent">Refresh</button>
            </div>
          </div>
          <div id="studio-context-body" class="flex-1 overflow-y-auto p-2 text-[11px] text-gh-muted">Mounting context…</div>
        </div>

        <div id="studio-editor-container" class="hidden flex-1 flex-col min-h-0">
        <!-- SUB-VIEW B1: COLLABORATIVE DOCUMENT / REPORT EDITOR + LIVE PREVIEW -->
        <div id="studio-doc-container" class="flex-1 flex flex-col h-full overflow-hidden">
          <!-- Document Toolbar -->
          <div class="pane-header text-[10px]">
            <div class="flex items-center gap-2">
              <span class="text-gh-purple font-semibold">DOC:</span>
              <span id="studio-doc-filename" class="doc-filename-long text-gh-text font-mono bg-gh-bg px-2 py-0.5 rounded border border-gh-border">cluster-architecture-report.md</span>
              <select id="studio-repo-select" aria-label="Studio repository" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 text-[10px] text-gh-text max-w-[130px]"></select>
              <select id="studio-file-select" aria-label="Studio file" class="bg-gh-bg border border-gh-border rounded px-1 py-0.5 text-[10px] text-gh-text max-w-[190px]"></select>
              <span id="studio-doc-status" class="text-gh-muted">Synced with OpenCode</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button data-doc-edit="true" class="px-2 py-0.5 rounded bg-gh-purple/20 border border-gh-purple/50 text-gh-purple hover:bg-gh-purple hover:text-gh-bg font-semibold transition">
                ✦ Ask AI to Draft Section
              </button>
            </div>
          </div>

          <!-- AI Pending Diff Review Banner (Visible when OpenCode proposes changes) -->
          <div id="doc-diff-banner" class="hidden bg-[#1b2738] border-b border-gh-accent/50 px-3 py-2 flex items-center justify-between text-[11px] shrink-0">
            <div class="flex items-center gap-2">
              <span class="px-1.5 py-0.5 rounded bg-gh-accent text-gh-bg font-bold text-[10px]">AI DIFF READY</span>
              <span id="doc-diff-summary" class="text-gh-text">OpenCode inserted real-time NPU/GPU telemetry benchmarks.</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button data-accept-diff="true" class="px-2.5 py-0.5 rounded bg-gh-green text-gh-bg font-semibold hover:opacity-90 transition">
                ✓ Accept Patch
              </button>
              <button data-reject-diff="true" class="px-2.5 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-coral hover:bg-gh-hover transition">
                ✕ Revert
              </button>
            </div>
          </div>

          <!-- Split Markdown Source (Left) + Live Rendered Report (Right) -->
          <div id="studio-split-container" class="flex-1 flex w-full overflow-hidden">
            <!-- Raw Source Editor -->
            <div id="studio-pane-source" style="width: 50%;" class="flex flex-col h-full min-w-[140px] overflow-hidden bg-gh-bg">
              <div class="px-3 py-1 bg-gh-panel/50 border-b border-gh-border text-[10px] text-gh-muted flex justify-between">
                <span>MARKDOWN SOURCE</span>
                <span>UTF-8 · Auto-render</span>
              </div>
              <textarea id="studio-markdown-input" class="flex-1 w-full p-3 bg-transparent text-gh-text font-mono text-[11px] leading-relaxed resize-none outline-none selectable-text"></textarea>
            </div>

            <!-- Studio Sub-Pane Vertical Splitter -->
            <div id="splitter-studio-split" class="resizer-v" title="Drag to resize Doc / Preview split (Double-click to reset to 50% / 50%)"></div>

            <!-- Live Rendered Preview -->
            <div id="studio-pane-preview" style="width: 50%;" class="flex flex-col h-full min-w-[140px] overflow-hidden bg-[#0b0f15]">
              <div class="px-3 py-1 bg-gh-panel/50 border-b border-gh-border text-[10px] text-gh-muted flex justify-between">
                <span>LIVE RENDERED REPORT</span>
                <span class="text-gh-green">● Instant Preview</span>
              </div>
              <div id="studio-markdown-preview" class="flex-1 p-4 overflow-y-auto font-sans text-xs leading-relaxed text-gh-text space-y-3 selectable-text">
                <!-- Rendered HTML from Markdown -->
              </div>
            </div>
          </div>
        </div>

        <!-- SUB-VIEW B2: LIVE UI / DESIGN SANDBOX CANVAS -->
        <div id="studio-ui-container" class="hidden flex-1 flex flex-col h-full overflow-hidden">
          <!-- UI Canvas Toolbar -->
          <div class="pane-header text-[10px]">
            <div class="flex items-center gap-2">
              <span class="text-gh-accent font-semibold">COMPONENT:</span>
              <span class="text-gh-text bg-gh-bg px-2 py-0.5 rounded border border-gh-border">ClusterControlWidget.tsx</span>
              <span id="ui-patch-badge" class="text-gh-green">v1.4 · Hot-Reload Ready</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button data-ui-mutation="compact" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-gh-accent text-gh-text transition">
                Theme: Dark Ops
              </button>
              <button data-ui-mutation="cyber" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-gh-purple text-gh-purple transition">
                ✦ AI Neon Glass Patch
              </button>
              <button data-ui-mutation="alert" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border hover:border-gh-green text-gh-green transition">
                + AI Telemetry Card
              </button>
            </div>
          </div>

          <!-- Sandboxed Interactive Component Stage -->
          <div class="flex-1 p-4 overflow-y-auto graph-grid-bg flex items-center justify-center">
            <div id="live-ui-sandbox" class="w-full max-w-xl rounded-xl border border-gh-border bg-gh-panel/95 p-5 shadow-2xl transition-all duration-300 space-y-4">
              <!-- Live UI Preview content rendered by JS -->
            </div>
          </div>
        </div>
        </div>
      </div>`;

export const officeMarkup = `      <div id="view-office-workspace" class="flex-1 flex flex-col w-full h-full min-h-0 bg-[#090c10] overflow-hidden">
        <div class="pane-header text-[10px]">
          <div class="flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-gh-green"></span>
            <span class="font-semibold text-gh-text">agx64 :: Collabora CODE (arm64)</span>
            <span id="office-status" class="text-gh-muted">Office not configured — set URLs in Settings</span>
          </div>
          <div class="flex items-center gap-1.5">
            <input id="office-new-name" type="text" placeholder="new-report.docx" aria-label="New document name"
              class="w-[150px] bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[10px] text-gh-text placeholder-gh-muted" />
            <button id="office-new" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text text-[10px] hover:border-gh-green disabled:opacity-40" title="Create a blank document through the office bridge">+ New</button>
            <button id="office-browse" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text text-[10px] hover:border-gh-accent" title="Show the document library and templates">Library</button>
            <select id="office-doc-selector" class="px-2 py-0.5 rounded bg-gh-bg border border-gh-border text-gh-text text-[10px] max-w-[220px]"></select>
            <button id="office-open-tab" class="px-2 py-0.5 rounded bg-gh-accent text-gh-bg font-semibold hover:opacity-90 transition">Open in tab</button>
          </div>
        </div>
        <div id="office-screen-area" class="flex-1 relative overflow-hidden p-2">
          <div id="office-editor-frame" class="w-full h-full rounded border border-gh-border flex items-center justify-center text-[11px] text-gh-muted">
            Collabora editor — configure office URLs in Settings
          </div>
          <div id="collabora-landing" class="hidden absolute inset-2 overflow-y-auto rounded border border-gh-border bg-gh-bg/95 p-4">
            <div class="flex items-center justify-between mb-2">
              <h2 class="text-sm font-semibold text-gh-text">Create / open document</h2>
              <span class="text-[10px] text-gh-muted">Documents open in this window · review AI drafts before saving</span>
            </div>
            <div id="collabora-landing-body" class="space-y-4 text-[11px] text-gh-muted"></div>
          </div>
        </div>
      </div>`;

export const openCodeMarkup = `    <aside class="h-full w-full bg-gh-bg flex flex-col min-w-0 overflow-hidden">
      <!-- OpenCode Header -->
      <div class="pane-header">
        <div class="flex items-center gap-2">
          <span class="relative flex h-2 w-2">
            <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-gh-green opacity-75"></span>
            <span class="relative inline-flex rounded-full h-2 w-2 bg-gh-green"></span>
          </span>
          <span class="font-bold text-gh-text tracking-wider text-[11px]">OPENCODE</span>
        </div>
        <div class="flex items-center gap-1.5 text-[10px] text-gh-muted">
          <span id="opencode-model-tag" class="bg-gh-bg px-1.5 py-0.5 rounded border border-gh-border">daemon offline</span>
        </div>
      </div>

      <!-- Chat / Desktop tabs -->
      <div id="opencode-tabs" class="flex items-center gap-1 px-2 py-1 border-b border-gh-border bg-gh-panel/60 shrink-0">
        <button id="opencode-tab-chat" type="button" data-opencode-tab="chat"
          class="px-2 py-0.5 rounded text-[10px] border border-gh-border text-gh-muted hover:text-gh-text">
          Chat
          <span id="opencode-permission-badge" class="hidden ml-1 px-1 rounded-full bg-gh-coral text-gh-bg text-[9px] font-bold">0</span>
        </button>
        <button id="opencode-tab-desktop" type="button" data-opencode-tab="desktop"
          class="px-2 py-0.5 rounded text-[10px] border border-gh-border text-gh-muted hover:text-gh-text disabled:opacity-40 disabled:cursor-not-allowed">
          Desktop
        </button>
        <button id="opencode-header-mic" type="button"
          class="ml-1 px-2 py-0.5 rounded text-[10px] border border-gh-border text-gh-muted hover:text-gh-text"
          title="Voice input in Chat">Mic</button>
        <span id="opencode-desktop-status" class="ml-auto text-[9px] text-gh-muted"></span>
      </div>

      <!-- Session / model / agent / variant pickers (mobile parity) -->
      <div id="opencode-picker-bar" class="flex items-center gap-1 px-2 py-1 border-b border-gh-border bg-gh-bg shrink-0 text-[10px] overflow-x-auto">
        <button id="opencode-sessions-btn" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-panel text-gh-muted hover:text-gh-text whitespace-nowrap" title="Session library">Sessions</button>
        <button id="opencode-model-btn" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-panel text-gh-muted hover:text-gh-text whitespace-nowrap" title="Change model">Model</button>
        <button id="opencode-agent-btn" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-panel text-gh-muted hover:text-gh-text whitespace-nowrap" title="Change agent">Agent</button>
        <button id="opencode-variant-btn" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-panel text-gh-muted hover:text-gh-text whitespace-nowrap" title="Reasoning variant">Auto</button>
        <button id="opencode-session-new" type="button" class="px-1.5 py-0.5 rounded border border-gh-border bg-gh-panel text-gh-muted hover:text-gh-text whitespace-nowrap" title="New session">+ New</button>
        <span id="opencode-picker-status" class="ml-auto text-[9px] text-gh-muted truncate hidden xl:inline"></span>
      </div>
      <div id="opencode-picker" class="hidden max-h-52 overflow-y-auto border-b border-gh-border bg-gh-panel/95 px-2 py-1 text-[10px]"></div>
      <div id="opencode-question-host" class="px-2 pt-1 empty:hidden"></div>

      <div id="opencode-chat-panel" class="flex flex-col flex-1 min-h-0">

      <!-- Context Sync Banner -->
      <div class="bg-gh-elevated/80 border-b border-gh-border px-3 py-1.5 flex items-center justify-between text-[10px] shrink-0">
        <div class="flex items-center gap-1.5 truncate">
          <span class="text-gh-muted">CWD:</span>
          <span id="opencode-cwd" class="text-gh-accent font-medium truncate">~/home</span>
        </div>
        <div class="flex items-center gap-1.5 truncate max-w-[48%]">
          <span class="text-gh-muted">FOCUS:</span>
          <span id="opencode-focus-file" class="text-gh-purple font-medium truncate">none</span>
        </div>
      </div>

      <!-- OpenCode TUI / Agent Stream -->
      <div id="opencode-stream" class="flex-1 overflow-y-auto p-3 space-y-3 text-[11px] leading-relaxed selectable-text">
        <!-- Welcome Banner -->
        <div class="border border-gh-border rounded-md bg-gh-panel/60 p-2.5">
          <div class="flex items-center justify-between mb-1">
            <span class="text-gh-purple font-bold">◈ opencode v0.9.4</span>
            <span class="text-[10px] text-gh-muted">session #8f2a</span>
          </div>
          <p class="text-gh-muted text-[11px]">
            Synced with live file tree, cluster telemetry, and center canvas. Trigger instant document patches, UI updates, or VM GUI actions below:
          </p>
          <div class="mt-2 flex flex-wrap gap-1.5">
            <button data-quick-prompt="Edit Active Doc: add cluster telemetry benchmark section" class="px-2 py-0.5 rounded bg-gh-bg hover:bg-gh-hover border border-gh-border text-[10px] text-gh-accent transition">
              ✦ Edit Active Doc
            </button>
            <button data-quick-prompt="Apply UI Patch: upgrade widget to neon glass theme" class="px-2 py-0.5 rounded bg-gh-bg hover:bg-gh-hover border border-gh-border text-[10px] text-gh-purple transition">
              ✦ Apply UI Patch
            </button>
            <button data-quick-prompt="Open the shared office document in Collabora" class="px-2 py-0.5 rounded bg-gh-bg hover:bg-gh-hover border border-gh-border text-[10px] text-gh-green transition">
              ▣ Open Office Doc
            </button>
          </div>
        </div>

        <!-- F09: assistant actions for the shared office repository -->
        <div id="opencode-office-actions" class="border border-gh-border rounded-md bg-gh-panel/60 p-2.5 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-bold text-gh-green">OFFICE · shared documents</span>
            <span id="opencode-office-status" class="text-[9px] text-gh-muted">bridge offline</span>
          </div>
          <div class="flex gap-1.5">
            <input id="opencode-office-name" type="text" value="report.docx" aria-label="Office document name"
              class="w-[42%] min-w-0 bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[10px] text-gh-text placeholder-gh-muted" />
            <input id="opencode-office-text" type="text" value="Assistant report section" aria-label="Office section text"
              class="flex-1 min-w-0 bg-gh-bg border border-gh-border rounded px-1.5 py-0.5 text-[10px] text-gh-text placeholder-gh-muted" />
          </div>
          <div class="flex gap-1.5">
            <button data-office-action="create" type="button"
              class="px-2 py-0.5 rounded bg-gh-bg hover:bg-gh-hover border border-gh-border text-[10px] text-gh-accent transition">✦ Draft report</button>
            <button data-office-action="append" type="button"
              class="px-2 py-0.5 rounded bg-gh-bg hover:bg-gh-hover border border-gh-border text-[10px] text-gh-purple transition">✦ Append section</button>
          </div>
        </div>

        <!-- F10: attribution ledger + assistant mode (read-only) -->
        <div id="opencode-activity" class="border border-gh-border rounded-md bg-gh-panel/60 p-2.5 space-y-1.5">
          <div class="flex items-center justify-between">
            <span class="text-[10px] font-bold text-gh-accent">ACTIVITY · attribution ledger</span>
            <span id="opencode-mode" class="text-[9px] text-gh-muted" data-mode="api">API mode</span>
          </div>
          <div id="opencode-activity-list" class="space-y-1 text-[10px] text-gh-muted">
            <div id="opencode-activity-empty">No recorded edits yet</div>
          </div>
        </div>

        <!-- Dynamic Messages Container -->
        <div id="opencode-messages" class="space-y-3"></div>
      </div>

      <!-- OpenCode Prompt Input Box -->
      <div class="p-2.5 border-t border-gh-border bg-gh-panel/70 shrink-0">
        <form id="opencode-form" class="flex flex-col gap-1.5 bg-gh-bg border border-gh-border focus-within:border-gh-purple rounded-md p-2 transition">
          <div id="opencode-attach-list" class="flex flex-wrap gap-1 empty:hidden"></div>
          <textarea
            id="opencode-input"
            rows="2"
            placeholder="Ask OpenCode about the active repo or focused graph node... (Enter to send)"
            class="w-full bg-transparent border-none outline-none resize-none text-[11px] text-gh-text placeholder-gh-muted font-mono"
          ></textarea>
          <div class="flex items-center justify-between gap-1.5 pt-1 border-t border-gh-border/60 text-[10px] text-gh-muted">
            <div class="flex items-center gap-1.5">
              <button type="button" id="opencode-voice-toggle" data-voice-toggle class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-gh-text hover:border-gh-purple">Mic</button>
              <button type="button" id="opencode-voice-mute" data-voice-mute class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-gh-muted hover:border-gh-purple">Mute</button>
              <button type="button" id="opencode-attach" class="px-2 py-1 rounded border border-gh-border bg-gh-bg text-gh-muted hover:border-gh-purple" title="Attach an image or file">Attach</button>
              <input id="opencode-file-input" type="file" multiple class="hidden" />
              <span id="opencode-attach-status" class="text-[9px] text-gh-muted"></span>
              <span id="opencode-voice-status" data-voice-status class="text-gh-muted">voice unavailable</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="rls-badge bg-gh-panel text-gh-green">BUILD MODE</span>
              <span>@graph-aware</span>
            </div>
            <button type="submit" class="px-2.5 py-1 rounded bg-gh-purple text-gh-bg font-semibold hover:opacity-90 transition flex items-center gap-1">
              <span>Run</span>
              <span>↵</span>
            </button>
          </div>
        </form>
      </div>
      </div>

      <!-- Dedicated OpenCode web UI (same-origin daemon proxy) -->
      <div id="opencode-desktop-panel" class="hidden flex-col flex-1 min-h-0 relative">
        <div id="opencode-desktop-banner" class="hidden shrink-0 border-b border-gh-coral/40 bg-gh-coral/10 px-3 py-1.5 text-[10px] text-gh-coral"></div>
        <div class="relative flex-1 min-h-0">
          <iframe id="opencode-desktop-frame" title="OpenCode Desktop"
            class="absolute inset-0 h-full w-full border-0 bg-gh-bg" loading="lazy"></iframe>
        </div>
      </div>
    </aside>`;
