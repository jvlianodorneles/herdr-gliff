# Gliff

Launch, configure, and focus [Gliff](https://github.com/omacom/gliff) remote Hyprland desktop windows from inside Herdr, combining Herdr machines, Gliff's recent hosts, and `~/.ssh/config` into one keyboard-driven launcher and window switcher.

![Gliff](preview.png)

## What you see

- **Header (`32 px` row):** Monitor icon tinted with `accent`, `Gliff` title, a live green pill when Gliff windows are running (`<n> running`), `Last session` button, `Options` toggle button, and `Esc` close pill when opened as a dialog overlay.
- **Environment warning (conditional):** A bordered banner using `blocked` border color when running outside Linux or when `gliff` is missing from `PATH`.
- **Active space quick card (conditional):** Shown when the focused Herdr space runs on a remote machine, with `Active space`, machine name/target, and a primary `Open` or `Focus` button (`solid` / `solid_foreground`).
- **Search and launch bar:** Full-width `Input` (`Filter machines or type user@host…`) beside an `Open` button (`solid`).
- **Options panel (collapsible):** `Display` (`Focused`, `Headless`, `Output` + output name input), `Video` (`Auto`, `GPU`, `CPU`), `Options` (`Clipboard: On/Off`, `Isolated: On/Off`, and `Local pointer: On/Off` when `gliff --help` supports `--show-local-pointer` and display is `Headless`), `Release key` (`shift+escape`, `double-escape`, `ctrl+alt+q`, `none`), `Server bin` input (`gliff-server`), and a `Reset` action scoped to the selected host or global defaults.
- **Running Gliff windows (conditional):** Rows with an `ansi2` status dot, window title, workspace pill (`ws <name>`), `Focus`, and `Close` buttons on Hyprland.
- **Machines list:** Scrollable list (`max_h(300)` in overlay, `flex_1()` when opened as a tab) deduplicated across active space, Herdr machines, `~/.config/gliff/config.toml`, and `~/.ssh/config`. Each row shows status dot, label, SSH target/subtitle, source badge (`Space`, `Herdr`, `Recent`, `SSH`, `Live`), `New` button when already running, and `Focus`/`Open` label.
- **Footer:** Status/error line on the left (`Enter to open · ↑↓ select · Esc close`) and detected `gliff --version` on the right.

## How it behaves

- **Two modes (`Launcher` vs `Session tab`):**
  - **Launcher overlay (`mod.open:gliff`):** Lists all machines and running windows as described above. When opening a Herdr-registered machine (e.g., `omarchy-hp`), it also creates or reuses a `Gliff` space under that machine in the Herdr sidebar with a dedicated `Gliff` session tab (`props: { host, machine, label }`), cleaning up any unused initial shell tab when creating a brand-new space.
  - **Machine session tab (`props.host` set):** Renders a full-size (`size_full()`, `surface`) session dashboard for that single machine with `Running`/`Not running` status badge, primary `Focus Gliff window` / `Open Gliff window` button, `New window` and `Close window` buttons, `All machines` button to reopen the launcher, active windows for that host, and per-host options expanded by default. Does not auto-launch `gliff` on tab mount/restore; only launches on explicit click or `Enter`.
- **Keyboard navigation:** In launcher mode, typing filters the machines list in real time, `Up`/`Down` moves selection, `Enter` opens/focuses, and `Esc` closes the overlay. In session tab mode, `Enter` focuses or opens that machine's Gliff window.
- **Non-blocking launch:** Launches `gliff` detached via `setsid -f` through `sh -c` with positional arguments (`$@`) and stdio redirected, so Herdr's UI never blocks waiting for the window to exit and both Lua Hyprland and classic Hyprland work identically.
- **Hyprland window control:** Focuses and closes running `gliff` windows using `hyprctl dispatch` with Lua Hyprland syntax (`hl.dsp.focus`, `hl.dsp.window.close`) first and classic Hyprland (`focuswindow`, `closewindow`) fallback.
- **Isolated vs shared config:** By default `gliff` shares `~/.config/gliff/config.toml` (which auto-reopens machines in `open = [...]`). Toggling `Isolated: On` sets `XDG_CONFIG_HOME=~/.cache/herdr-gliff/isolated/<slug>` so the new window opens only the chosen host.
- **Per-host preferences:** Options are persisted in `localStorage` per target host (falling back to global defaults).
- **Terminal links (`link.js`):** Ctrl-clicking `gliff://user@host?headless=1&video=cpu...` links inside terminals opens or focuses the matching Gliff window when `gliff` is listed in a personal layout's `link_handlers`.
- **Polling:** Refreshes running windows every 3 seconds via `cx.timer.every(3000, ...)` and pauses while `window()?.visible === false`.

## Built from

- **Files:** `mods/gliff/mod.json`, `mods/gliff/main.js`, `mods/gliff/gliff.js`, `mods/gliff/core.js`, `mods/gliff/link.js`, `mods/gliff/icons/monitor.svg`, and optional `keys.json` (`ctrl-shift-g` -> `mod.open:gliff`).
- **Herdr APIs:** `exec`, `home`, `readTextFile`, `checking`, `spaces`, `machines`, `panes`, `run`, `theme`, `window`, `props`, `closeOverlay`, `notify`, `nextCommand`, `localStorage`, and `gpui-kit` / `gpui-base` (`View`, `div`, `svg`, `v_flex`, `h_flex`, `InputState`, `Input`).
- **External programs:** `gliff`, `gliff-server` (remote), `hc machine ls --json` (3s timeout), `hyprctl` (`version`, `clients -j`, `dispatch` for focus/close), `pgrep` (fallback), `mkdir`, and `sh` (`Include` glob expansion and `setsid -f` detached launch).
- **Files read outside the mod folder:** `~/.config/gliff/config.toml` and `~/.ssh/config` (plus `Include` targets).

## Watch out

- `herdr-app` mods cannot embed foreign GTK4/Wayland/dmabuf surfaces inside a terminal pane, so Gliff always opens in its own native Hyprland/Wayland window (`class: gliff`).
- `hc machine ls --json` uses `exec("hc", ..., { timeout: 3000 })` rather than `hc(...)` so an unstarted `herdr-core` fails fast instead of blocking for 15 seconds.
- `init()` guards all `exec`/timer/focus side effects with `if (checking()) return;` so `herdr-app check` runs cleanly with zero warnings.
- `gliff 0.4.3` does not support `--show-local-pointer`; the mod inspects `gliff --help` once at startup and hides/omits unsupported flags.
- Terminal `gliff://` link handling requires a personal layout (created with `layout.clone`) with `"gliff"` in root `link_handlers`.

## Done when

- `node --test test/core.test.mjs` passes all unit tests.
- `herdr-app check ~/.config/herdr-app/mods/gliff` exits `0` with no errors or check warnings.
- Opening `mod.open { "name": "gliff" }` renders cleanly using the active theme, opens/focuses/closes `gliff` windows without freezing Herdr, and creates or focuses a `Gliff` session tab under the target Herdr machine in the sidebar.
