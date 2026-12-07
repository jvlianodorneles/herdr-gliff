// Gliff launcher and instance manager mod for Herdr.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  checking,
  closeOverlay,
  machines,
  nextCommand,
  notify,
  panes,
  props,
  run,
  spaces,
  theme,
  window,
} from "herdr";
import {
  DEFAULT_OPTIONS,
  buildGliffEmbedArgs,
  findGliffSessionTarget,
  normalizeOptions,
  slugifyHost,
  validateHost,
  validateSurfaceName,
} from "./core.js";
import {
  clearHostOptions,
  closeGliffWindow,
  detectEnvironment,
  focusGliffWindow,
  killPidNow,
  launchGliff,
  launchGliffEmbed,
  listRunningInstances,
  loadAllHostOptions,
  loadGlobalOptions,
  loadMachineCatalog,
  readEmbedPid,
  readEmbedSocketPath,
  readEmbedStatus,
  resolveHerdrAppHome,
  saveGlobalOptions,
  saveHostOptions,
  stopGliffEmbed,
} from "./gliff.js";

const ICON_MONITOR = "mods/gliff/icons/monitor.svg";
const RELEASE_HOTKEYS = ["shift+escape", "double-escape", "ctrl+alt+q", "none"];

export default class GliffMod extends View {
  init(_props, cx) {
    this.env = {
      platform: window()?.platform ?? "linux",
      installed: true,
      version: null,
      caps: {
        headless: true,
        output: true,
        video: true,
        noClipboard: true,
        releaseHotkey: true,
        serverBin: true,
        showLocalPointer: false,
      },
      hasHyprctl: false,
      embedBin: null,
    };
    const p = props() ?? {};
    this.sessionHost = validateHost(p.host);
    this.sessionMachine = typeof p.machine === "string" && p.machine ? p.machine : null;
    this.sessionLabel = (typeof p.label === "string" && p.label) || this.sessionMachine || this.sessionHost;

    this.nativeSurface = null;
    this.embedSupported = false;
    this.embedModeOverride = p.embed === false ? "external" : p.embed === true ? "embedded" : null;
    this.embedMode = false;
    this.embedSurfaceName =
      validateSurfaceName(p.surface) ?? `gliff-${slugifyHost(this.sessionHost || "session")}`;
    this.embedStatus = { state: "idle", message: "Idle" };
    this.embedConnecting = false;
    this.embedAppHome = null;
    this.embedPidFile = null;
    this.embedStatusFile = null;
    this.embedLogFile = null;
    this.embedLastPid = null;

    this.loading = !checking();
    this.refreshing = false;
    this.machines = [];
    this.instances = [];
    this.query = "";
    this.selectedIdx = 0;
    this.showOptions = Boolean(this.sessionHost && this.embedModeOverride === "external");
    this.globalOpts = loadGlobalOptions();
    this.hostOptsMap = loadAllHostOptions();
    this.statusMsg = "";
    this.error = "";

    this.handle = cx.focus_handle();
    this.input = null;
    this.inputFocused = false;
    if (!this.sessionHost) {
      this.input = InputState.new({ placeholder: "Filter machines or type user@host…" });
      this.inputFocused = true;
      this.input.on("change", (_e, cx) => {
        this.query = this.input.value();
        this.selectedIdx = 0;
        this.error = "";
        this.syncOptionInputs();
        cx.notify();
      });
      this.input.on("submit", (_e, cx) => this.activateSelection(cx));
      this.input.on("focus", (_e, cx) => {
        this.inputFocused = true;
        cx.notify();
      });
      this.input.on("blur", (_e, cx) => {
        this.inputFocused = false;
        cx.notify();
      });
    }

    this.outputInput = null;
    this.serverBinInput = null;
    this.syncedOptionTarget = null;
    this.syncOptionInputs();

    if (checking()) return;

    this.handle.focus();
    if (this.input) {
      this.input.focus();
      cx.timer.after(150, () => this.input?.focus());
    }

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.handle.focus();
          this.input?.focus();
          cx.notify();
        }
      }
    });

    cx.spawn(async (cx) => {
      await this.bootstrap(cx);
    });

    cx.timer.every(3000, (cx) => {
      if (window()?.visible === false) return;
      if (this.sessionHost && this.embedMode) return;
      this.refreshInstances(cx);
    });

    cx.timer.every(1000, (cx) => {
      if (window()?.visible === false) return;
      if (this.sessionHost && this.embedMode) {
        this.pollEmbedStatus(cx);
      }
    });
  }

  close(_cx) {
    killPidNow(this.embedLastPid);
    if (this.embedPidFile) {
      stopGliffEmbed(this.embedPidFile, this.embedLastPid).catch(() => {});
    }
    this.input?.release();
    this.outputInput?.release();
    this.serverBinInput?.release();
  }

  activeSpaceMachine() {
    return spaces().find((s) => s.active)?.machine ?? null;
  }

  filteredMachines() {
    const q = this.query.trim().toLowerCase();
    if (!q) return this.machines;
    return this.machines.filter(
      (m) =>
        m.target.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        (m.subtitle && m.subtitle.toLowerCase().includes(q)),
    );
  }

  selectedRow() {
    const list = this.filteredMachines();
    if (list.length === 0) return null;
    const idx = Math.max(0, Math.min(this.selectedIdx, list.length - 1));
    return list[idx] ?? null;
  }

  optionTarget() {
    if (this.sessionHost) return this.sessionHost;
    const sel = this.selectedRow();
    if (sel) return sel.target;
    return validateHost(this.query) ?? null;
  }

  currentOptions(target = this.optionTarget()) {
    if (target && this.hostOptsMap[target]) {
      return normalizeOptions(this.hostOptsMap[target]);
    }
    return normalizeOptions(this.globalOpts);
  }

  updateOption(patch, cx) {
    const target = this.optionTarget();
    const next = normalizeOptions({ ...this.currentOptions(target), ...patch });
    if (target) {
      this.hostOptsMap[target] = saveHostOptions(target, next);
    } else {
      this.globalOpts = saveGlobalOptions(next);
    }
    cx?.notify();
  }

  resetOptions(cx) {
    const target = this.optionTarget();
    if (target && this.hostOptsMap[target]) {
      clearHostOptions(target);
      delete this.hostOptsMap[target];
    } else {
      this.globalOpts = saveGlobalOptions({ ...DEFAULT_OPTIONS });
    }
    this.syncedOptionTarget = "__force_resync__";
    this.syncOptionInputs();
    cx?.notify();
  }

  syncOptionInputs() {
    const target = this.optionTarget() ?? "__global__";
    if (this.syncedOptionTarget === target && this.outputInput && this.serverBinInput) return;
    this.syncedOptionTarget = target;
    const opts = this.currentOptions(target === "__global__" ? null : target);

    this.outputInput?.release();
    this.outputInput = InputState.new({ value: opts.output, placeholder: "DP-1" });
    this.outputInput.on("change", (_e, cx) => {
      this.updateOption({ output: this.outputInput.value() }, cx);
    });
    this.outputInput.on("submit", (_e, cx) => this.activateSelection(cx));

    this.serverBinInput?.release();
    this.serverBinInput = InputState.new({ value: opts.serverBin, placeholder: "gliff-server" });
    this.serverBinInput.on("change", (_e, cx) => {
      this.updateOption({ serverBin: this.serverBinInput.value() }, cx);
    });
    this.serverBinInput.on("submit", (_e, cx) => this.activateSelection(cx));
  }

  async resolveEmbedPaths() {
    if (this.embedAppHome) return;
    const appHome = await resolveHerdrAppHome();
    const slug = slugifyHost(`${this.embedSurfaceName}-${this.sessionHost || "session"}`);
    this.embedAppHome = appHome;
    this.embedPidFile = `${appHome}/gliff-embed-${slug}.pid`;
    this.embedStatusFile = `${appHome}/gliff-embed-${slug}.status.json`;
    this.embedLogFile = `${appHome}/gliff-embed-${slug}.log`;
  }

  async pollEmbedStatus(cx) {
    if (!this.embedStatusFile) return;
    if (this.embedPidFile) {
      this.embedLastPid = await readEmbedPid(this.embedPidFile);
    }
    const next = await readEmbedStatus(this.embedStatusFile);
    if (!next) return;
    const changed =
      next.state !== this.embedStatus.state ||
      next.message !== this.embedStatus.message ||
      next.width !== this.embedStatus.width ||
      next.height !== this.embedStatus.height ||
      next.fps !== this.embedStatus.fps ||
      next.video !== this.embedStatus.video;
    if (changed) {
      this.embedStatus = next;
      if (next.state === "error" && next.message) {
        this.error = next.message;
      } else if (next.state === "connected") {
        this.error = "";
      }
      cx.notify();
    }
  }

  async connectEmbed(cx) {
    if (!this.sessionHost || !this.embedSupported || this.embedConnecting) return;
    this.embedConnecting = true;
    this.error = "";
    this.embedStatus = { state: "connecting", message: `Connecting to ${this.sessionHost}…` };
    cx.notify();

    try {
      await this.resolveEmbedPaths();
      await stopGliffEmbed(this.embedPidFile, this.embedLastPid);
      this.embedLastPid = null;

      const socket = await readEmbedSocketPath(this.embedAppHome);
      const opts = this.currentOptions(this.sessionHost);
      const args = buildGliffEmbedArgs(this.sessionHost, opts, {
        socket,
        surface: this.embedSurfaceName,
        statusFile: this.embedStatusFile,
        pidFile: this.embedPidFile,
        logFile: this.embedLogFile,
      });
      await launchGliffEmbed(this.env.embedBin, args);
      cx.timer.after(250, (cx) => this.pollEmbedStatus(cx));
    } catch (err) {
      this.error = String(err?.message ?? err);
      this.embedStatus = { state: "error", message: this.error };
    } finally {
      this.embedConnecting = false;
      cx.notify();
    }
  }

  async disconnectEmbed(cx) {
    await this.resolveEmbedPaths();
    await stopGliffEmbed(this.embedPidFile, this.embedLastPid);
    this.embedLastPid = null;
    this.embedStatus = { state: "closed", message: "Disconnected" };
    cx.notify();
  }

  async bootstrap(cx) {
    try {
      const [env, comp] = await Promise.all([
        detectEnvironment(),
        import("gpui-component").catch(() => null),
      ]);
      this.env = env;
      this.nativeSurface = typeof comp?.native_surface === "function" ? comp.native_surface : null;
      this.embedSupported = Boolean(this.nativeSurface && this.env.embedBin);
      if (this.sessionHost && this.embedSupported && this.embedModeOverride !== "external") {
        this.embedMode = true;
        this.showOptions = false;
      } else if (this.sessionHost && !this.embedSupported) {
        this.showOptions = true;
      }
      await this.loadAll();
    } catch (e) {
      this.error = String(e?.message ?? e);
    } finally {
      this.loading = false;
      this.syncOptionInputs();
      cx.notify();
      if (this.sessionHost && this.embedMode && this.embedSupported) {
        await this.connectEmbed(cx);
      }
    }
  }

  async loadAll() {
    this.instances = await listRunningInstances(this.env.hasHyprctl);
    this.machines = await loadMachineCatalog(this.activeSpaceMachine(), this.instances);
  }

  refreshInstances(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        await this.loadAll();
        cx.notify();
      } finally {
        this.refreshing = false;
      }
    });
  }

  closeSelf() {
    const ov = props()?.overlay;
    if (ov) closeOverlay(ov);
  }

  waitTick(cx, ms) {
    return new Promise((resolve) => cx.timer.after(ms, (nextCx) => resolve(nextCx)));
  }

  async ensureMachineGliffTab(herdrName, target, label, cx) {
    if (!herdrName || !target) return;
    let curCx = cx;
    try {
      const mState = machines().find((m) => m.name === herdrName);
      if (mState?.layout === "unavailable") return;

      const resolved = findGliffSessionTarget(spaces(), panes(), herdrName);
      if (resolved.kind === "existing-tab") {
        run("space.select", { id: resolved.spaceId });
        run("tab.select", { id: resolved.tabId });
        return;
      }

      if (resolved.kind === "existing-space") {
        run("space.select", { id: resolved.spaceId });
        run("tab.new", {
          space: resolved.spaceId,
          name: "Gliff",
          mod: "gliff",
          props: { host: target, machine: herdrName, label },
        });
        return;
      }

      if (resolved.kind === "create-space") {
        this.statusMsg = `Creating Gliff space on ${herdrName}…`;
        curCx.notify();

        const beforeIds = new Set(spaces().map((s) => s.id));
        run("space.new", { name: "Gliff", machine: herdrName });

        let newSpace = null;
        for (let i = 0; i < 25; i++) {
          curCx = await this.waitTick(curCx, 120);
          newSpace = spaces().find((s) => s.machine === herdrName && !beforeIds.has(s.id));
          if (newSpace) break;
        }
        if (!newSpace) return;

        const initialTabId = newSpace.tabs?.[0]?.id ?? null;
        run("tab.new", {
          space: newSpace.id,
          name: "Gliff",
          mod: "gliff",
          props: { host: target, machine: herdrName, label },
        });

        for (let i = 0; i < 15; i++) {
          curCx = await this.waitTick(curCx, 100);
          const updated = spaces().find((s) => s.id === newSpace.id);
          if ((updated?.tabs?.length ?? 0) >= 2) {
            if (initialTabId && updated.tabs.some((t) => t.id === initialTabId)) {
              run("tab.close", { id: initialTabId, confirmed: true });
            }
            break;
          }
        }
      }
    } catch {}
  }

  async openOrFocusTarget(target, forceNew, cx, machineEntry = null) {
    this.error = "";
    this.statusMsg = "";

    if (!this.env.installed) {
      this.error = "gliff is not installed on this machine (omarchy pkg add gliff).";
      cx.notify();
      return;
    }

    const opts = this.currentOptions(target);
    const validTarget = target ? validateHost(target) : null;
    if (target && !validTarget) {
      this.error = "Invalid SSH host target.";
      cx.notify();
      return;
    }

    const entry = machineEntry ?? (validTarget ? this.machines.find((m) => m.target === validTarget) : null);

    if (!this.sessionHost && validTarget && entry?.herdrName && !forceNew && !opts.isolated && this.embedSupported) {
      const mState = machines().find((m) => m.name === entry.herdrName);
      if (mState?.layout !== "unavailable") {
        await this.ensureMachineGliffTab(entry.herdrName, validTarget, entry.label || entry.herdrName, cx);
        this.closeSelf();
        return;
      }
    }

    if (validTarget && !forceNew && !opts.isolated && this.env.hasHyprctl) {
      const match = this.instances.find((inst) => inst.host === validTarget && inst.address);
      if (match) {
        try {
          await focusGliffWindow(match.address);
          if (!this.sessionHost && entry?.herdrName) {
            await this.ensureMachineGliffTab(entry.herdrName, validTarget, entry.label || entry.herdrName, cx);
          }
          this.closeSelf();
          return;
        } catch (e) {
          this.error = String(e?.message ?? e);
          cx.notify();
          return;
        }
      }
    }

    try {
      await launchGliff(validTarget, opts, this.env);
      const label = validTarget ?? "last session";
      this.statusMsg = `Launched ${label}`;
      notify({ title: "Gliff", body: `Opening ${label}` });
      if (!this.sessionHost && validTarget && entry?.herdrName) {
        await this.ensureMachineGliffTab(entry.herdrName, validTarget, entry.label || entry.herdrName, cx);
      }
      if (props()?.overlay) {
        this.closeSelf();
      } else {
        cx.timer.after(600, (cx) => this.refreshInstances(cx));
        cx.notify();
      }
    } catch (e) {
      this.error = String(e?.message ?? e);
      cx.notify();
    }
  }

  activateSelection(cx) {
    if (this.sessionHost) {
      cx.spawn(async (cx) => this.openOrFocusTarget(this.sessionHost, false, cx));
      return;
    }
    const sel = this.selectedRow();
    const typed = validateHost(this.query);
    if (sel) {
      cx.spawn(async (cx) => this.openOrFocusTarget(sel.target, false, cx, sel));
      return;
    }
    if (typed) {
      cx.spawn(async (cx) => this.openOrFocusTarget(typed, false, cx));
    }
  }

  onKeyDown(e, cx) {
    const k = e.key;
    if (k === "escape") {
      if (props()?.overlay) {
        this.closeSelf();
      } else {
        this.input?.blur();
      }
      cx.stop_propagation();
      return;
    }
    if (this.sessionHost) {
      if (k === "enter") {
        this.activateSelection(cx);
        cx.stop_propagation();
      }
      return;
    }
    const list = this.filteredMachines();
    if (k === "down" && list.length > 0) {
      this.selectedIdx = (this.selectedIdx + 1) % list.length;
      this.syncOptionInputs();
      cx.stop_propagation();
      cx.notify();
    } else if (k === "up" && list.length > 0) {
      this.selectedIdx = (this.selectedIdx - 1 + list.length) % list.length;
      this.syncOptionInputs();
      cx.stop_propagation();
      cx.notify();
    } else if (k === "enter") {
      this.activateSelection(cx);
      cx.stop_propagation();
    }
  }

  pillButton(t, id, label, active, onClick) {
    return h_flex()
      .id(id)
      .h(26)
      .px(10)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(active ? t.accent : t.input)
      .bg(active ? t.selected : t.raised)
      .text_size(11.5)
      .font_medium()
      .text_color(active ? t.foreground : t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(label);
  }

  renderHeader(t, isOverlay) {
    const runningCount = this.instances.length;
    return h_flex()
      .items_center()
      .gap(8)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .items_center()
          .gap(8)
          .child(svg(ICON_MONITOR).size(16).text_color(t.accent))
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Gliff"))
          .when(runningCount > 0, (el) =>
            el.child(
              h_flex()
                .h(20)
                .px(7)
                .items_center()
                .gap(5)
                .rounded(999)
                .bg(t.raised)
                .text_size(11)
                .text_color(t.muted)
                .child(div().size(6).rounded_full().bg(t.ansi2))
                .child(`${runningCount} running`),
            ),
          ),
      )
      .child(
        this.pillButton(t, "gliff-last-session", "Last session", false, (_e, cx) => {
          cx.spawn(async (cx) => this.openOrFocusTarget(null, true, cx));
        }),
      )
      .child(
        this.pillButton(t, "gliff-opts-toggle", this.showOptions ? "Hide options" : "Options", this.showOptions, (_e, cx) => {
          this.showOptions = !this.showOptions;
          cx.notify();
        }),
      )
      .when(isOverlay, (el) =>
        el.child(
          div()
            .id("gliff-esc")
            .px(6)
            .py(3)
            .rounded(5)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.closeSelf())
            .child("Esc"),
        ),
      );
  }

  renderActiveSpaceBanner(t) {
    const activeEntry = this.machines.find((m) => m.isActiveSpace);
    if (!activeEntry) return null;
    const runningMatch = activeEntry.running[0];
    return h_flex()
      .mt(10)
      .px(12)
      .py(9)
      .gap(10)
      .items_center()
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(11).font_medium().text_color(t.accent).child("Active space"))
              .child(div().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(activeEntry.label)),
          )
          .when(Boolean(activeEntry.subtitle), (el) =>
            el.child(div().truncate().text_size(11.5).text_color(t.dim).child(activeEntry.subtitle)),
          ),
      )
      .child(
        h_flex()
          .id("gliff-active-open")
          .h(28)
          .px(12)
          .items_center()
          .rounded(7)
          .bg(t.solid)
          .text_size(12)
          .font_medium()
          .text_color(t.solid_foreground)
          .cursor_pointer()
          .hover((s) => s.opacity(0.88))
          .on_click((_e, cx) => {
            cx.spawn(async (cx) => this.openOrFocusTarget(activeEntry.target, false, cx, activeEntry));
          })
          .child(runningMatch ? "Focus" : "Open"),
      );
  }

  renderOptionsPanel(t) {
    if (!this.showOptions) return null;
    const target = this.optionTarget();
    const opts = this.currentOptions(target);
    const hasCustom = Boolean(target && this.hostOptsMap[target]);
    const scopeLabel = target
      ? hasCustom
        ? `Settings for ${target}`
        : `Settings for ${target} (from defaults)`
      : "Default settings";

    return v_flex()
      .mt(10)
      .p(12)
      .gap(10)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(11.5).font_medium().text_color(t.muted).child(scopeLabel))
          .child(
            div()
              .id("gliff-opts-reset")
              .px(7)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.resetOptions(cx))
              .child("Reset"),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(90).text_size(12).text_color(t.muted).child("Display"))
          .child(
            h_flex()
              .gap(6)
              .child(this.pillButton(t, "gliff-mode-focused", "Focused", opts.displayMode === "focused", (_e, cx) => this.updateOption({ displayMode: "focused" }, cx)))
              .child(this.pillButton(t, "gliff-mode-headless", "Headless", opts.displayMode === "headless", (_e, cx) => this.updateOption({ displayMode: "headless" }, cx)))
              .child(this.pillButton(t, "gliff-mode-output", "Output", opts.displayMode === "output", (_e, cx) => this.updateOption({ displayMode: "output" }, cx))),
          ),
      )
      .when(opts.displayMode === "output" && Boolean(this.outputInput), (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().w(90).text_size(12).text_color(t.muted).child("Output name"))
            .child(
              Input.new(this.outputInput)
                .flex_1()
                .h(28)
                .px(8)
                .rounded(7)
                .border_1()
                .border_color(t.input)
                .bg(t.background)
                .text_size(12)
                .text_color(t.foreground),
            ),
        ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(90).text_size(12).text_color(t.muted).child("Video"))
          .child(
            h_flex()
              .gap(6)
              .child(this.pillButton(t, "gliff-vid-auto", "Auto", opts.video === "auto", (_e, cx) => this.updateOption({ video: "auto" }, cx)))
              .child(this.pillButton(t, "gliff-vid-gpu", "GPU", opts.video === "gpu", (_e, cx) => this.updateOption({ video: "gpu" }, cx)))
              .child(this.pillButton(t, "gliff-vid-cpu", "CPU", opts.video === "cpu", (_e, cx) => this.updateOption({ video: "cpu" }, cx))),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(90).text_size(12).text_color(t.muted).child("Options"))
          .child(
            h_flex()
              .gap(6)
              .child(
                this.pillButton(t, "gliff-opt-clip", opts.clipboard ? "Clipboard: On" : "Clipboard: Off", opts.clipboard, (_e, cx) =>
                  this.updateOption({ clipboard: !opts.clipboard }, cx),
                ),
              )
              .child(
                this.pillButton(t, "gliff-opt-iso", opts.isolated ? "Isolated: On" : "Isolated: Off", opts.isolated, (_e, cx) =>
                  this.updateOption({ isolated: !opts.isolated }, cx),
                ),
              )
              .when(opts.displayMode === "headless" && Boolean(this.env.caps?.showLocalPointer), (el) =>
                el.child(
                  this.pillButton(
                    t,
                    "gliff-opt-ptr",
                    opts.showLocalPointer ? "Local pointer: On" : "Local pointer: Off",
                    opts.showLocalPointer,
                    (_e, cx) => this.updateOption({ showLocalPointer: !opts.showLocalPointer }, cx),
                  ),
                ),
              ),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(90).text_size(12).text_color(t.muted).child("Release key"))
          .child(
            h_flex()
              .gap(6)
              .children(
                RELEASE_HOTKEYS.map((hk) =>
                  this.pillButton(t, `gliff-hk-${hk}`, hk, opts.releaseHotkey === hk, (_e, cx) =>
                    this.updateOption({ releaseHotkey: hk }, cx),
                  ),
                ),
              ),
          ),
      )
      .when(Boolean(this.serverBinInput), (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().w(90).text_size(12).text_color(t.muted).child("Server bin"))
            .child(
              Input.new(this.serverBinInput)
                .flex_1()
                .h(28)
                .px(8)
                .rounded(7)
                .border_1()
                .border_color(t.input)
                .bg(t.background)
                .text_size(12)
                .text_color(t.foreground),
            ),
        ),
      );
  }

  renderRunningInstances(t, list = this.instances, heading = "Running Gliff windows") {
    if (list.length === 0) return null;
    return v_flex()
      .mt(12)
      .gap(4)
      .child(div().px(2).text_size(11).font_medium().text_color(t.dim).child(heading))
      .children(
        list.map((inst, idx) =>
          h_flex()
            .id(`gliff-inst-${idx}-${inst.address ?? inst.pid ?? idx}`)
            .h(34)
            .px(10)
            .gap(8)
            .items_center()
            .rounded(7)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .child(div().size(7).rounded_full().bg(t.ansi2))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(inst.title))
            .when(Boolean(inst.workspace), (el) =>
              el.child(
                div()
                  .px(6)
                  .py(2)
                  .rounded(5)
                  .bg(t.raised)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(`ws ${inst.workspace}`),
              ),
            )
            .when(Boolean(inst.address && this.env.hasHyprctl), (el) =>
              el
                .child(
                  this.pillButton(t, `gliff-inst-focus-${idx}`, "Focus", false, (_e, cx) => {
                    cx.spawn(async (cx) => {
                      try {
                        await focusGliffWindow(inst.address);
                        this.closeSelf();
                      } catch (err) {
                        this.error = String(err?.message ?? err);
                        cx.notify();
                      }
                    });
                  }),
                )
                .child(
                  this.pillButton(t, `gliff-inst-close-${idx}`, "Close", false, (_e, cx) => {
                    cx.spawn(async (cx) => {
                      try {
                        await closeGliffWindow(inst.address);
                        cx.timer.after(250, (cx) => this.refreshInstances(cx));
                      } catch (err) {
                        this.error = String(err?.message ?? err);
                        cx.notify();
                      }
                    });
                  }),
                ),
            ),
        ),
      );
  }

  renderMachineRow(t, m, idx, isSelected) {
    const isRunning = m.running.length > 0;
    const badge = m.isActiveSpace
      ? "Space"
      : m.sources.includes("herdr")
        ? "Herdr"
        : m.sources.includes("gliff")
          ? "Recent"
          : m.sources.includes("ssh")
            ? "SSH"
            : "Live";

    return h_flex()
      .id(`gliff-machine-${idx}-${m.target}`)
      .h(40)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(8)
      .when(isSelected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(isSelected ? t.selected : t.hover))
      .cursor_pointer()
      .on_click((_e, cx) => {
        this.selectedIdx = idx;
        this.syncOptionInputs();
        cx.spawn(async (cx) => this.openOrFocusTarget(m.target, false, cx, m));
      })
      .child(div().size(7).rounded_full().bg(isRunning ? t.ansi2 : t.dim))
      .child(div().flex_none().text_size(13).font_medium().text_color(t.foreground).child(m.label))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(m.subtitle || (m.label !== m.target ? m.target : "")))
      .child(
        div()
          .px(6)
          .py(2)
          .rounded(5)
          .bg(t.raised)
          .text_size(10.5)
          .text_color(t.muted)
          .child(badge),
      )
      .when(isRunning, (el) =>
        el.child(
          this.pillButton(t, `gliff-new-${idx}`, "New", false, (_e, cx) => {
            cx.stop_propagation();
            cx.spawn(async (cx) => this.openOrFocusTarget(m.target, true, cx, m));
          }),
        ),
      )
      .child(
        div()
          .text_size(11.5)
          .font_medium()
          .text_color(isRunning ? t.ansi2 : t.accent)
          .child(isRunning ? "Focus" : "Open"),
      );
  }

  renderEmbeddedSessionTab(t) {
    const opts = this.currentOptions(this.sessionHost);
    const isHeadless = opts.displayMode === "headless";
    const state = this.embedStatus?.state ?? "idle";
    const dotColor =
      state === "connected"
        ? t.ansi2
        : state === "error"
          ? t.blocked
          : state === "connecting"
            ? t.ansi3
            : t.dim;
    const dims =
      this.embedStatus?.width && this.embedStatus?.height
        ? `${this.embedStatus.width}x${this.embedStatus.height}`
        : "";
    const fps = typeof this.embedStatus?.fps === "number" ? `${this.embedStatus.fps} fps` : "";
    const statusText = [state, dims, fps, this.embedStatus?.video].filter(Boolean).join(" · ");
    const optionsPanel = this.renderOptionsPanel(t);

    return v_flex()
      .id("gliff-mod-embedded-session")
      .size_full()
      .min_h(0)
      .bg(t.surface)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(36)
          .px(10)
          .gap(8)
          .items_center()
          .border_b_1()
          .border_color(t.border)
          .bg(t.raised)
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .child(svg(ICON_MONITOR).size(14).text_color(t.accent))
              .child(div().size(7).rounded_full().bg(dotColor))
              .child(div().text_size(12.5).font_semibold().child(this.sessionLabel))
              .child(div().text_size(11.5).text_color(t.muted).child(statusText || "idle")),
          )
          .child(div().flex_1())
          .child(
            this.pillButton(
              t,
              "gliff-embed-headless",
              isHeadless ? "Headless" : "Mirror",
              isHeadless,
              (_e, cx) => {
                this.updateOption({ displayMode: isHeadless ? "focused" : "headless" }, cx);
                cx.spawn(async (cx) => this.connectEmbed(cx));
              },
            ),
          )
          .child(
            this.pillButton(
              t,
              "gliff-embed-connect",
              state === "connected" ? "Reconnect" : "Connect",
              false,
              (_e, cx) => {
                cx.spawn(async (cx) => this.connectEmbed(cx));
              },
            ),
          )
          .child(
            this.pillButton(t, "gliff-embed-disconnect", "Disconnect", false, (_e, cx) => {
              cx.spawn(async (cx) => this.disconnectEmbed(cx));
            }),
          )
          .child(
            this.pillButton(t, "gliff-embed-external", "External window", false, (_e, cx) => {
              this.embedModeOverride = "external";
              this.embedMode = false;
              this.showOptions = true;
              cx.spawn(async (cx) => this.disconnectEmbed(cx));
            }),
          )
          .child(
            this.pillButton(t, "gliff-embed-opts", this.showOptions ? "Hide options" : "Options", this.showOptions, (_e, cx) => {
              this.showOptions = !this.showOptions;
              cx.notify();
            }),
          )
          .child(
            this.pillButton(t, "gliff-embed-all", "All machines", false, () => {
              run("mod.open", { name: "gliff" });
            }),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          div()
            .px(10)
            .py(6)
            .bg(t.raised)
            .border_b_1()
            .border_color(t.blocked)
            .text_size(11.5)
            .text_color(t.foreground)
            .child(this.error),
        ),
      )
      .when(Boolean(optionsPanel), (el) => el.child(div().px(12).pb(10).child(optionsPanel)))
      .child(
        div()
          .flex_1()
          .w_full()
          .min_h(0)
          .bg(t.background)
          .child(this.nativeSurface(this.embedSurfaceName).size_full()),
      );
  }

  renderSessionTab(t) {
    if (this.embedMode && this.embedSupported && this.nativeSurface) {
      return this.renderEmbeddedSessionTab(t);
    }

    const matching = this.instances.filter((inst) => inst.host === this.sessionHost);
    const primaryMatch = matching.find((inst) => inst.address) ?? null;
    const isRunning = matching.length > 0;
    const primaryLabel = primaryMatch && this.env.hasHyprctl ? "Focus Gliff window" : "Open Gliff window";
    const optionsPanel = this.renderOptionsPanel(t);
    const runningPanel = this.renderRunningInstances(t, matching, "Active windows for this machine");

    return v_flex()
      .id("gliff-mod-session")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .size_full()
      .min_h(0)
      .bg(t.surface)
      .text_color(t.foreground)
      .p(16)
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .items_center()
              .gap(8)
              .child(svg(ICON_MONITOR).size(16).text_color(t.accent))
              .child(div().text_size(15).font_semibold().text_color(t.foreground).child(this.sessionLabel))
              .when(this.sessionLabel !== this.sessionHost, (el) =>
                el.child(div().truncate().text_size(12.5).text_color(t.dim).child(this.sessionHost)),
              )
              .child(
                h_flex()
                  .h(20)
                  .px(7)
                  .items_center()
                  .gap(5)
                  .rounded(999)
                  .bg(t.raised)
                  .text_size(11)
                  .text_color(t.muted)
                  .child(div().size(6).rounded_full().bg(isRunning ? t.ansi2 : t.dim))
                  .child(isRunning ? (primaryMatch?.workspace ? `Running · ws ${primaryMatch.workspace}` : "Running") : "Not running"),
              ),
          )
          .child(
            this.pillButton(t, "gliff-session-opts", this.showOptions ? "Hide options" : "Options", this.showOptions, (_e, cx) => {
              this.showOptions = !this.showOptions;
              cx.notify();
            }),
          )
          .when(this.embedSupported, (el) =>
            el.child(
              this.pillButton(t, "gliff-session-embed", "Embed in tab", false, (_e, cx) => {
                this.embedModeOverride = "embedded";
                this.embedMode = true;
                this.showOptions = false;
                cx.spawn(async (cx) => this.connectEmbed(cx));
              }),
            ),
          )
          .child(
            this.pillButton(t, "gliff-all-machines", "All machines", false, () => {
              run("mod.open", { name: "gliff" });
            }),
          ),
      )
      .when(this.env.platform !== "linux" || !this.env.installed, (el) =>
        el.child(
          div()
            .mt(10)
            .px(12)
            .py(9)
            .rounded(8)
            .border_1()
            .border_color(t.blocked)
            .bg(t.raised)
            .text_size(12)
            .text_color(t.foreground)
            .child(
              this.env.platform !== "linux"
                ? "Gliff requires Linux with Hyprland."
                : "gliff was not found on PATH. Install it with: omarchy pkg add gliff",
            ),
        ),
      )
      .child(
        h_flex()
          .mt(12)
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .id("gliff-session-primary")
              .h(32)
              .px(14)
              .items_center()
              .rounded(8)
              .bg(t.solid)
              .text_size(12.5)
              .font_medium()
              .text_color(t.solid_foreground)
              .cursor_pointer()
              .hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => {
                cx.spawn(async (cx) => this.openOrFocusTarget(this.sessionHost, false, cx));
              })
              .child(primaryLabel),
          )
          .child(
            this.pillButton(t, "gliff-session-new", "New window", false, (_e, cx) => {
              cx.spawn(async (cx) => this.openOrFocusTarget(this.sessionHost, true, cx));
            }),
          )
          .when(Boolean(primaryMatch && this.env.hasHyprctl), (el) =>
            el.child(
              this.pillButton(t, "gliff-session-close", "Close window", false, (_e, cx) => {
                cx.spawn(async (cx) => {
                  try {
                    await closeGliffWindow(primaryMatch.address);
                    cx.timer.after(250, (cx) => this.refreshInstances(cx));
                  } catch (err) {
                    this.error = String(err?.message ?? err);
                    cx.notify();
                  }
                });
              }),
            ),
          ),
      )
      .child(
        div()
          .mt(10)
          .text_size(11.5)
          .text_color(t.dim)
          .child("Gliff renders in its own native Hyprland window for zero-copy 4:4:4 GPU streaming; this tab tracks and controls the session for this machine."),
      )
      .when(Boolean(runningPanel), (el) => el.child(runningPanel))
      .when(Boolean(optionsPanel), (el) => el.child(optionsPanel))
      .child(div().flex_1())
      .child(
        h_flex()
          .pt(10)
          .items_center()
          .justify_between()
          .text_size(11)
          .child(
            div()
              .text_color(this.error ? t.blocked : this.statusMsg ? t.ansi2 : t.dim)
              .child(this.error || this.statusMsg || "Enter to open or focus · All machines opens switcher"),
          )
          .when(Boolean(this.env.version), (el) => el.child(div().text_color(t.dim).child(this.env.version))),
      );
  }

  render(cx) {
    const t = theme();
    if (this.sessionHost) {
      return this.renderSessionTab(t);
    }
    const isOverlay = Boolean(props()?.overlay);
    const filtered = this.filteredMachines();
    const clampedIdx = filtered.length > 0 ? Math.max(0, Math.min(this.selectedIdx, filtered.length - 1)) : -1;
    const typedTarget = validateHost(this.query);
    const primaryTarget = filtered[clampedIdx]?.target ?? typedTarget;
    const activeBanner = this.renderActiveSpaceBanner(t);
    const optionsPanel = this.renderOptionsPanel(t);
    const runningPanel = this.renderRunningInstances(t);

    let root = v_flex()
      .id("gliff-mod")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .w_full()
      .min_h(0)
      .bg(isOverlay ? t.popover : t.surface)
      .text_color(t.foreground)
      .p(isOverlay ? 16 : 14);

    if (!isOverlay) {
      root = root.size_full();
    }

    let listBox = v_flex()
      .id("gliff-machine-list")
      .min_h(0)
      .overflow_y_scroll();
    listBox = isOverlay ? listBox.max_h(300) : listBox.flex_1();

    const listChildren = this.loading
      ? [div().px(10).py(12).text_size(12.5).text_color(t.dim).child("Loading machines…")]
      : filtered.length > 0
        ? filtered.map((m, idx) => this.renderMachineRow(t, m, idx, idx === clampedIdx))
        : [
            div()
              .px(10)
              .py(12)
              .text_size(12.5)
              .text_color(t.dim)
              .child(
                typedTarget
                  ? `Press Enter or click Open to connect to ${typedTarget}`
                  : "No machines found in Herdr, Gliff, or ~/.ssh/config. Type user@host above.",
              ),
          ];

    return root
      .child(this.renderHeader(t, isOverlay))
      .when(this.env.platform !== "linux" || !this.env.installed, (el) =>
        el.child(
          div()
            .mt(10)
            .px(12)
            .py(9)
            .rounded(8)
            .border_1()
            .border_color(t.blocked)
            .bg(t.raised)
            .text_size(12)
            .text_color(t.foreground)
            .child(
              this.env.platform !== "linux"
                ? "Gliff requires Linux with Hyprland."
                : "gliff was not found on PATH. Install it with: omarchy pkg add gliff",
            ),
        ),
      )
      .when(Boolean(activeBanner), (el) => el.child(activeBanner))
      .child(
        h_flex()
          .mt(10)
          .gap(8)
          .child(
            Input.new(this.input)
              .flex_1()
              .h(34)
              .px(10)
              .items_center()
              .rounded(8)
              .border_1()
              .border_color(this.inputFocused ? t.accent : t.input)
              .bg(t.background)
              .text_size(13)
              .text_color(t.foreground),
          )
          .child(
            h_flex()
              .id("gliff-open-primary")
              .h(34)
              .px(14)
              .items_center()
              .rounded(8)
              .bg(t.solid)
              .text_size(12.5)
              .font_medium()
              .text_color(t.solid_foreground)
              .when(!primaryTarget, (el) => el.opacity(0.4))
              .cursor_pointer()
              .hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => {
                if (primaryTarget) {
                  cx.spawn(async (cx) => this.openOrFocusTarget(primaryTarget, false, cx));
                }
              })
              .child("Open"),
          ),
      )
      .when(Boolean(optionsPanel), (el) => el.child(optionsPanel))
      .when(Boolean(runningPanel), (el) => el.child(runningPanel))
      .child(div().pt(12).pb(4).px(2).text_size(11).font_medium().text_color(t.dim).child("Machines"))
      .child(listBox.children(listChildren))
      .child(
        h_flex()
          .pt(10)
          .items_center()
          .justify_between()
          .text_size(11)
          .child(
            div()
              .text_color(this.error ? t.blocked : this.statusMsg ? t.ansi2 : t.dim)
              .child(this.error || this.statusMsg || "Enter to open · ↑↓ select · Esc close"),
          )
          .when(Boolean(this.env.version), (el) => el.child(div().text_color(t.dim).child(this.env.version))),
      );
  }
}
