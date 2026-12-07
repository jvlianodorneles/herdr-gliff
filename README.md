# herdr-gliff

A [Herdr](https://github.com/herdrdev/herdr-app) mod to launch, configure, and manage [Gliff](https://github.com/omacom/gliff) remote Hyprland desktop windows directly from your Herdr workspace.

## Features

- **Unified machine list:** Combines your Herdr machines (`hc machine ls`), Gliff's recent hosts (`~/.config/gliff/config.toml`), and `~/.ssh/config` (including `Include` files), plus quick-launch for the active Herdr space's remote machine.
- **Per-machine session tab in Herdr:** When launching a Herdr-registered machine (such as `omarchy-hp`), the mod creates or reuses a `Gliff` space & session tab under that machine in Herdr's sidebar to track and control its native window (or embed the desktop directly inside the tab when `native_surface` + `gliff-embed` are available).
- **Optional experimental embedded mode:** When running on a `herdr-app` build with `native_surface` (`"native_views": true` in `settings.json`) and a `gliff-embed` binary on `PATH` or `~/.local/bin/gliff-embed`, session tabs automatically connect inside the Herdr tab via `gliff-embed` (`gliff-sw` + bidirectional Wayland clipboard + mouse/keyboard/resize), with a one-click switch back to external native Gliff windows. On standard `herdr-app 0.1.20`, it falls back transparently to native external Gliff windows.
- **Native window management (Hyprland):** Lists running `gliff` windows with workspace tags, lets you **Focus** an existing window, **Close** it, or launch a **New** one.
- **Isolated or shared sessions:** Launch with your normal `~/.config/gliff/config.toml` or toggle **Isolated** (`XDG_CONFIG_HOME` per host) so opening one host doesn't auto-reopen all previous Gliff tabs.
- **Per-host launch options:** Remembers display mode (`Focused`, `Headless`, `Output`), video pipeline (`Auto`, `GPU`, `CPU`), clipboard sharing, release hotkey, and `--server-bin` per host.
- **Command Palette & `gliff://` link handler:** Adds `Gliff: Open remote desktop` to the palette and handles `gliff://user@host?headless=1&video=cpu` links clicked in terminals.

## Requirements

- Linux running **Hyprland** (falls back to `setsid -f` + `pgrep` if `hyprctl` is unavailable)
- `gliff` installed locally (`omarchy pkg add gliff`) and `gliff-server` on remote machines
- `herdr-app` (`0.1.20` or compatible)

## Installation

Copy `mods/gliff` into your Herdr app config directory:

```sh
mkdir -p ~/.config/herdr-app/mods
cp -r mods/gliff ~/.config/herdr-app/mods/gliff
```

Verify the mod loads cleanly:

```sh
herdr-app check ~/.config/herdr-app/mods/gliff
```

### Optional: Global keyboard shortcut

Add the shortcut from `keys.json` into `~/.config/herdr-app/keys.json`:

```json
{
  "global": {
    "ctrl-shift-g": "mod.open:gliff"
  }
}
```

### Optional: Terminal `gliff://` links

Terminal link handlers only run in personal layouts. Clone the default layout first (`herdr-app do layout.clone --name main --as my-layout`) and add `"gliff"` to `link_handlers` at the root of `~/.config/herdr-app/layouts/my-layout.json`:

```json
{
  "link_handlers": ["gliff"]
}
```

Example terminal URLs:

- `gliff://user@host`
- `gliff://user@host?headless=1&video=cpu&isolated=1`
- `gliff://devbox?output=DP-1&clipboard=0&release_hotkey=double-escape`

## Development & Tests

```sh
node --test test/core.test.mjs
herdr-app check ./mods/gliff
```
