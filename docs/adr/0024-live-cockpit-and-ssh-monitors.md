# ADR 0024: Live cockpit default, symmetric panes and SSH monitors

- Status: Accepted
- Date: 2026-12-01
- Invariants: ADR 0004 (telemetry is shell chrome), ADR 0006 (`TelemetryProvider` seam), ADR 0014 (config truth, no hardcoded daemon address in `src/`), ADR 0016 (real PTY), ADR 0017 (live telemetry), ADR 0020 (glasses profile)

## Context

The cockpit was still mock-first even though the loopback daemon already served files, graph, PTY, OpenCode, office and telemetry. The user asked for the cockpit to display the `rls-ui` repo, for symmetric side panes with the center in the middle, for less crowded header spacing, and for a `+` in the telemetry strip that accepts SSH information and immediately starts `htop` on `raxxar`, `jtop` on `agx32`/`agx64`, and `htop` on `vmfarm`.

Two layout defects surfaced while wiring this: the view roots duplicated the split-container IDs and kept legacy inline `18%`/`32%`/`75%` sizes, so the inner file and OpenCode panes rendered at a fraction of their wrapper width; and the glasses profile enlarged every button to 44 px inside the fixed 38 px/32 px headers, causing horizontal and vertical overflow on wide displays.

## Decision

- **Symmetric panes.** `config/workspaces.json` uses `24% | 52% | 24%` with limits `[[0.16,0.34],[0.32,0.68],[0.16,0.34]]` for all four workspaces. `README.md`, `AGENTS.md`, `docs/spec.md` and the header/HUD labels follow the config.
- **Live by default.** `config/daemon.json` points at `http://127.0.0.1:8787`, sets `enabled: true`, lists the four daemon repos and sets `activeRepo: "rls-ui"`. The probe still falls back to mock data when the daemon is absent; the headless smoke seeds `daemon.enabled=false` so its base assertions stay hermetic.
- **Non-root shell.** `server/pty.go` now reads the existing `pty.user` key, resolves the account and drops the PTY child through `SysProcAttr.Credential`, replacing `HOME`/`USER`/`LOGNAME`. `/etc/rls-ui/daemon.json` sets `pty.user: "raxxar"`; the daemon itself may stay root for its listeners. A non-root daemon may only keep its own uid and fails loudly otherwise.
- **SSH monitor launcher.** A `+` pinned to the right edge of the telemetry strip opens a host/user/port/label/monitor form. `config/monitor.json` defines the four default targets and a host-pattern rule (`agx*` → `jtop`, otherwise `htop`). The monitor allowlist is `htop`, `jtop`, `top`; host and user are regex-validated and the command is assembled by `src/data/monitor.ts`, never taken from free text. Starting a target opens the cockpit terminal drawer and writes either `htop` (local) or `ssh -t [-p N] [user@]host '<monitor>; exec bash -l'` into the singleton PTY. The telemetry detail popover also exposes a **Monitor** button for the four known nodes.
- **Target persistence.** Added targets are full `MonitorTarget` entries in `rls-ui:config`; `Save to repo` writes `config/monitor.json`. Duplicate host/user/port/command entries reuse the existing target instead of creating another pill.
- **Remote telemetry.** `tools/telemetry-agent/rls-telemetry-agent.py` is a read-only Python stdlib sampler on port 8790 for `agx32`, `agx64` and `vmfarm`, deployed with a `DynamicUser` systemd unit. It returns the `telemetrySample` shape (`cpu`, `gpu`, `mem`, `temp`, `cores`, `processes`, `throttled`); Jetson GPU load comes from `/sys/devices/gpu.0/load`, x86 hosts report 0. The unit passes `--allow 192.168.178.126`, so only the cockpit host can read it. The daemon config adds `agentUrl` for each remote node; `raxxar` is explicitly `local: true`, and a node lacking both is rejected at config load.
- **Header geometry.** The inner view roots no longer carry duplicate IDs or legacy inline sizes; they fill the split wrapper (`h-full w-full`). Center-header controls use a `#pane-center` container query to hide stats/zoom/labels before they overflow. The glasses profile keeps its larger content type but pins header buttons to 24 px so the 38 px strip and 32 px pane headers stay intact.

## Consequences

- The base smoke seeds the offline override and asserts `24/52/24`; the daemon/PTY/office smoke modes still opt into live data explicitly.
- A monitor replaces the current terminal session because the PTY provider is a singleton. Multiple monitor tabs would require a per-tab provider, which is deferred.
- The three telemetry agents are additional hosts to operate; their README documents install, verify and rollback. Port 8790 is read-only and should be restricted to the cockpit host by the host firewall.
- `jtop` is full-screen and requires a real TTY; the PTY provides one. `vmfarm` has no GPU counter, so its GPU pill reads 0 rather than inventing a value.
- The daemon's local thermal path was corrected from `/proc/sys/class/...` to `/sys/class/...`, so `raxxar` now reports a real temperature.
