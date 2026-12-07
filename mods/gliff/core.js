// Pure helpers for the Gliff Herdr mod. Kept free of host-only imports
// ("herdr", "gpui-kit", "gpui-base") so unit tests can import it directly.

export const DEFAULT_OPTIONS = Object.freeze({
  displayMode: "focused", // "focused" | "headless" | "output"
  output: "",
  video: "auto", // "auto" | "gpu" | "cpu"
  clipboard: true,
  releaseHotkey: "shift+escape",
  serverBin: "gliff-server",
  isolated: false,
  showLocalPointer: false,
});

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const WHITESPACE_RE = /\s/;
const HYPR_ADDR_RE = /^0x[0-9a-fA-F]+$/;

export function hasControlChars(value) {
  return CONTROL_CHARS_RE.test(String(value ?? ""));
}

/** Validates an SSH target / host alias; rejects empty, whitespace, control chars, or leading '-'. */
export function validateHost(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (CONTROL_CHARS_RE.test(trimmed) || WHITESPACE_RE.test(trimmed)) return null;
  if (trimmed.startsWith("-")) return null;
  return trimmed;
}

const SURFACE_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/** Validates a native_surface slot name (1..=63 safe ASCII bytes, no slashes or whitespace). */
export function validateSurfaceName(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 63 || !SURFACE_NAME_RE.test(trimmed)) return null;
  return trimmed;
}

/** Validates CLI arguments passed to `gliff-embed` for an embedded session tab. */
export function buildGliffEmbedArgs(host, opts = {}, paths = {}) {
  const validHost = validateHost(host);
  if (!validHost) {
    throw new Error("Invalid host target");
  }
  const o = normalizeOptions(opts);
  const args = [];

  if (paths.socket) {
    if (hasControlChars(paths.socket)) throw new Error("Invalid socket path");
    args.push("--socket", String(paths.socket));
  }
  if (paths.surface) {
    const surface = validateSurfaceName(paths.surface);
    if (!surface) throw new Error("Invalid surface name");
    args.push("--surface", surface);
  }
  if (paths.statusFile) {
    if (hasControlChars(paths.statusFile)) throw new Error("Invalid status file path");
    args.push("--status-file", String(paths.statusFile));
  }
  if (paths.pidFile) {
    if (hasControlChars(paths.pidFile)) throw new Error("Invalid pid file path");
    args.push("--pid-file", String(paths.pidFile));
  }
  if (paths.logFile) {
    if (hasControlChars(paths.logFile)) throw new Error("Invalid log file path");
    args.push("--log-file", String(paths.logFile));
  }

  if (o.displayMode === "headless") {
    args.push("--headless");
  } else if (o.displayMode === "output" && o.output) {
    if (hasControlChars(o.output) || WHITESPACE_RE.test(o.output) || o.output.startsWith("-")) {
      throw new Error("Invalid output name");
    }
    args.push("--output", o.output);
  }

  if (!o.clipboard) {
    args.push("--no-clipboard");
  }

  if (o.serverBin && o.serverBin !== DEFAULT_OPTIONS.serverBin) {
    if (hasControlChars(o.serverBin) || o.serverBin.startsWith("-")) {
      throw new Error("Invalid server binary");
    }
    args.push("--server-bin", o.serverBin);
  }

  args.push(validHost);
  return args;
}

/** Validates a Hyprland window address (e.g. "0x55a1b2c3"). */
export function validateAddress(addr) {
  if (typeof addr !== "string") return null;
  const trimmed = addr.trim();
  return HYPR_ADDR_RE.test(trimmed) ? trimmed : null;
}

/** Converts a host target into a safe directory slug for isolated XDG_CONFIG_HOME. */
export function slugifyHost(host) {
  const cleaned = String(host ?? "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^[._]+|[._]+$/g, "")
    .slice(0, 64);
  if (!cleaned || cleaned === "." || cleaned === "..") return "host";
  return cleaned;
}

/** POSIX single-quote escaping for commands passed through hyprctl dispatch exec. */
export function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, "'\\''")}'`;
}

/** Inspects `gliff --help` output to detect supported CLI flags across versions. */
export function parseGliffHelp(helpText) {
  const text = String(helpText ?? "");
  return {
    headless: /--headless\b/.test(text),
    output: /--output\b/.test(text),
    video: /--video\b/.test(text),
    noClipboard: /--no-clipboard\b/.test(text),
    releaseHotkey: /--release-hotkey\b/.test(text),
    serverBin: /--server-bin\b/.test(text),
    showLocalPointer: /--show-local-pointer\b/.test(text),
  };
}

/** Normalizes and merges partial options onto DEFAULT_OPTIONS. */
export function normalizeOptions(opts = {}) {
  const merged = { ...DEFAULT_OPTIONS, ...(opts ?? {}) };
  if (!["focused", "headless", "output"].includes(merged.displayMode)) {
    merged.displayMode = "focused";
  }
  if (!["auto", "gpu", "cpu"].includes(merged.video)) {
    merged.video = "auto";
  }
  merged.output = typeof merged.output === "string" ? merged.output.trim() : "";
  merged.releaseHotkey =
    typeof merged.releaseHotkey === "string" && merged.releaseHotkey.trim()
      ? merged.releaseHotkey.trim()
      : DEFAULT_OPTIONS.releaseHotkey;
  merged.serverBin =
    typeof merged.serverBin === "string" && merged.serverBin.trim()
      ? merged.serverBin.trim()
      : DEFAULT_OPTIONS.serverBin;
  merged.clipboard = merged.clipboard !== false;
  merged.isolated = Boolean(merged.isolated);
  merged.showLocalPointer = Boolean(merged.showLocalPointer);
  return merged;
}

/** Builds validated CLI arguments for `gliff`. Pass host=null/"" for bare "last session" launch. */
export function buildGliffArgs(host, opts = {}, caps = {}) {
  const o = normalizeOptions(opts);
  const c = {
    headless: true,
    output: true,
    video: true,
    noClipboard: true,
    releaseHotkey: true,
    serverBin: true,
    showLocalPointer: false,
    ...(caps ?? {}),
  };

  let validHost = null;
  if (host !== null && host !== undefined && String(host).trim() !== "") {
    validHost = validateHost(String(host));
    if (!validHost) {
      throw new Error("Invalid host target");
    }
  }

  const args = [];

  if (o.displayMode === "headless" && c.headless) {
    args.push("--headless");
    if (o.showLocalPointer && c.showLocalPointer) {
      args.push("--show-local-pointer");
    }
  } else if (o.displayMode === "output" && c.output && o.output) {
    if (hasControlChars(o.output) || WHITESPACE_RE.test(o.output) || o.output.startsWith("-")) {
      throw new Error("Invalid output name");
    }
    args.push("--output", o.output);
  }

  if (!o.clipboard && c.noClipboard) {
    args.push("--no-clipboard");
  }

  if ((o.video === "gpu" || o.video === "cpu") && c.video) {
    args.push("--video", o.video);
  }

  if (o.releaseHotkey && o.releaseHotkey !== DEFAULT_OPTIONS.releaseHotkey && c.releaseHotkey) {
    if (hasControlChars(o.releaseHotkey) || WHITESPACE_RE.test(o.releaseHotkey) || o.releaseHotkey.startsWith("-")) {
      throw new Error("Invalid release hotkey");
    }
    args.push("--release-hotkey", o.releaseHotkey);
  }

  if (o.serverBin && o.serverBin !== DEFAULT_OPTIONS.serverBin && c.serverBin) {
    if (hasControlChars(o.serverBin) || o.serverBin.startsWith("-")) {
      throw new Error("Invalid server binary");
    }
    args.push("--server-bin", o.serverBin);
  }

  if (validHost) {
    args.push(validHost);
  }

  return args;
}

/**
 * Builds a non-blocking detached process invocation for Herdr's `exec()`,
 * using `setsid -f` with stdio closed so Lua and classic Hyprland both behave identically.
 */
export function buildDetachedLaunchSpec(gliffArgs, { isolatedConfigDir = null } = {}) {
  const safeArgs = Array.isArray(gliffArgs) ? gliffArgs.map(String) : [];
  if (isolatedConfigDir && hasControlChars(isolatedConfigDir)) {
    throw new Error("Invalid isolated config directory");
  }

  const innerArgv = isolatedConfigDir
    ? ["env", `XDG_CONFIG_HOME=${isolatedConfigDir}`, "gliff", ...safeArgs]
    : ["gliff", ...safeArgs];

  return {
    cmd: "sh",
    args: ["-c", 'setsid -f "$@" </dev/null >/dev/null 2>&1', "sh", ...innerArgv],
  };
}

/**
 * Builds ordered `hyprctl dispatch` candidates for window actions:
 * Lua Hyprland syntax (`hl.dsp.*`) first, then classic Hyprland syntax.
 */
export function buildHyprDispatchSpecs(action, address) {
  const valid = validateAddress(address);
  if (!valid) {
    throw new Error("Invalid window address");
  }
  if (action === "focus") {
    return [
      { cmd: "hyprctl", args: ["dispatch", `hl.dsp.focus({ window = "address:${valid}" })`] },
      { cmd: "hyprctl", args: ["dispatch", "focuswindow", `address:${valid}`] },
    ];
  }
  if (action === "close") {
    return [
      { cmd: "hyprctl", args: ["dispatch", `hl.dsp.window.close({ window = "address:${valid}" })`] },
      { cmd: "hyprctl", args: ["dispatch", "closewindow", `address:${valid}`] },
    ];
  }
  throw new Error(`Unsupported Hyprland action: ${action}`);
}

/** Checks whether a `hyprctl dispatch` exec result succeeded without Lua/dispatcher error text. */
export function isHyprDispatchOk(res) {
  if (!res || res.code !== 0) return false;
  const out = String(res.stdout ?? "").trim();
  const err = String(res.stderr ?? "").trim();
  return err === "" && (out === "" || out === "ok");
}

/** Strips `#` comments outside double/single quoted strings in TOML lines. */
function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
    } else if (quote === "'") {
      if (ch === "'") quote = null;
    } else {
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "#") return line.slice(0, i);
    }
  }
  return line;
}

function unquoteTomlString(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  return s;
}

function parseTomlStringArray(raw) {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
  const items = [];
  let cur = "";
  let quote = null;
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ",") {
      const val = unquoteTomlString(cur);
      if (val) items.push(val);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const tail = unquoteTomlString(cur);
  if (tail) items.push(tail);
  return items;
}

/** Parses `~/.config/gliff/config.toml` (`machines`, `open`, `shown`). */
export function parseGliffConfig(tomlText) {
  const result = { machines: [], open: [], shown: null };
  if (typeof tomlText !== "string" || !tomlText.trim()) return result;

  const lines = tomlText.split(/\r?\n/).map(stripTomlComment);
  let i = 0;
  let inTable = false;

  while (i < lines.length) {
    const line = lines[i].trim();
    i++;
    if (!line) continue;
    if (line.startsWith("[")) {
      inTable = true;
      continue;
    }
    if (inTable) continue;

    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();

    if ((key === "machines" || key === "recent_machines" || key === "open") && val.startsWith("[")) {
      while (!val.includes("]") && i < lines.length) {
        val += " " + lines[i].trim();
        i++;
      }
      const list = parseTomlStringArray(val).map(validateHost).filter(Boolean);
      const deduped = [...new Set(list)];
      if (key === "open") result.open = deduped;
      else result.machines = deduped;
    } else if (key === "shown") {
      const h = validateHost(unquoteTomlString(val));
      if (h) result.shown = h;
    }
  }

  return result;
}

/** Parses named hosts and Include directives from an SSH config file. */
export function parseSshConfigLines(text) {
  const hosts = [];
  const includes = [];
  let cur = null;

  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = trimmed.match(/^([^\s#=]+)\s*=?\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();

    if (key === "host" || key === "match") {
      const names =
        key === "host"
          ? value
              .split(/\s+/)
              .filter((h) => h && !/[*?!]/.test(h) && !hosts.some((x) => x.alias === h || x.aliases.includes(h)))
          : [];
      cur = names.length ? { alias: names[0], aliases: names.slice(1), hostname: null, user: null } : null;
      if (cur) hosts.push(cur);
    } else if (key === "include") {
      includes.push(value);
    } else if (cur && key === "hostname") {
      cur.hostname = value;
    } else if (cur && key === "user") {
      cur.user = value;
    }
  }

  return { hosts, includes };
}

/** Filters and parses `hyprctl clients -j` output into Gliff window descriptors. */
export function parseHyprlandClients(jsonText) {
  let clients;
  try {
    clients = typeof jsonText === "string" ? JSON.parse(jsonText) : jsonText;
  } catch {
    return [];
  }
  if (!Array.isArray(clients)) return [];

  const out = [];
  for (const c of clients) {
    if (!c || (c.class !== "gliff" && c.initialClass !== "gliff")) continue;
    const address = validateAddress(c.address);
    if (!address) continue;
    const title = typeof c.title === "string" && c.title.trim() ? c.title.trim() : "Gliff";
    let host = null;
    const suffix = " — Gliff";
    if (title.endsWith(suffix)) {
      host = validateHost(title.slice(0, -suffix.length));
    }
    const workspace =
      c.workspace && typeof c.workspace.name === "string" && c.workspace.name
        ? c.workspace.name
        : c.workspace && c.workspace.id !== undefined && c.workspace.id !== null
          ? String(c.workspace.id)
          : null;
    out.push({
      address,
      pid: typeof c.pid === "number" ? c.pid : null,
      title,
      host,
      workspace,
    });
  }
  return out;
}

const FLAGS_WITH_VALUE = new Set(["--output", "--video", "--release-hotkey", "--server-bin", "--connect"]);

/** Fallback parser for `pgrep -a -x gliff` when Hyprland IPC is unavailable. */
export function parsePgrepGliff(stdout) {
  if (typeof stdout !== "string" || !stdout.trim()) return [];
  const out = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const tokens = m[2].trim().split(/\s+/);
    const args = tokens.slice(1);
    let host = null;
    let skipNext = false;
    for (const tok of args) {
      if (skipNext) {
        skipNext = false;
        continue;
      }
      if (tok.startsWith("--")) {
        const flagName = tok.split("=")[0];
        if (!tok.includes("=") && FLAGS_WITH_VALUE.has(flagName)) {
          skipNext = true;
        }
        continue;
      }
      if (tok.startsWith("-")) continue;
      const candidate = validateHost(tok);
      if (candidate) host = candidate;
    }
    out.push({ address: null, pid, title: host ? `${host} — Gliff` : "Gliff", host, workspace: null, args });
  }
  return out;
}

function parseBoolParam(val) {
  if (val === null || val === undefined) return null;
  const v = String(val).toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (v === "0" || v === "false" || v === "no" || v === "off") return false;
  return null;
}

/** Parses `gliff://user@host?headless=1&video=cpu...` URLs for terminal link clicks. */
export function parseGliffUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const m = rawUrl.trim().match(/^gliff:\/\/([^?#]+)(?:\?([^#]*))?(?:#.*)?$/i);
  if (!m) return null;

  let decodedHost;
  try {
    decodedHost = decodeURIComponent(m[1].replace(/\/+$/, ""));
  } catch {
    return null;
  }
  const host = validateHost(decodedHost);
  if (!host) return null;

  const opts = {};
  const query = m[2] ?? "";
  if (query) {
    const params = new URLSearchParams(query);
    const headless = parseBoolParam(params.get("headless"));
    if (headless === true) opts.displayMode = "headless";

    const output = params.get("output");
    if (output && !hasControlChars(output) && !WHITESPACE_RE.test(output) && !output.startsWith("-")) {
      opts.displayMode = "output";
      opts.output = output.trim();
    }

    const video = params.get("video")?.toLowerCase();
    if (video === "gpu" || video === "cpu" || video === "auto") {
      opts.video = video;
    }

    const noClip = parseBoolParam(params.get("no_clipboard"));
    const clip = parseBoolParam(params.get("clipboard"));
    if (noClip === true) opts.clipboard = false;
    else if (clip !== null) opts.clipboard = clip;

    const isolated = parseBoolParam(params.get("isolated"));
    if (isolated !== null) opts.isolated = isolated;

    const slp = parseBoolParam(params.get("show_local_pointer"));
    if (slp !== null) opts.showLocalPointer = slp;

    const hk = params.get("release_hotkey");
    if (hk && !hasControlChars(hk) && !WHITESPACE_RE.test(hk) && !hk.startsWith("-")) {
      opts.releaseHotkey = hk.trim();
    }

    const sb = params.get("server_bin");
    if (sb && !hasControlChars(sb) && !sb.startsWith("-")) {
      opts.serverBin = sb.trim();
    }
  }

  return { host, opts };
}

/** Merges and deduplicates machines from active space, Herdr, Gliff recents, SSH config, and running windows. */
export function mergeMachines({
  activeMachine = null,
  herdrMachines = [],
  gliffRecent = { machines: [], open: [], shown: null },
  sshHosts = [],
  runningInstances = [],
} = {}) {
  const byTarget = new Map();
  const openSet = new Set(gliffRecent?.open ?? []);
  const runningByHost = new Map();

  for (const inst of runningInstances ?? []) {
    if (!inst?.host) continue;
    if (!runningByHost.has(inst.host)) runningByHost.set(inst.host, []);
    runningByHost.get(inst.host).push(inst);
  }

  const upsert = (rawTarget, patch) => {
    const target = validateHost(rawTarget);
    if (!target) return null;
    let entry = byTarget.get(target);
    if (!entry) {
      entry = {
        target,
        label: patch.label || target,
        subtitle: patch.subtitle || "",
        sources: [],
        herdrName: null,
        isActiveSpace: false,
        openInGliffConfig: openSet.has(target),
        shownInGliffConfig: gliffRecent?.shown === target,
        running: runningByHost.get(target) ?? [],
      };
      byTarget.set(target, entry);
    }
    if (patch.source && !entry.sources.includes(patch.source)) {
      entry.sources.push(patch.source);
    }
    if (patch.label && (!entry.herdrName || patch.source === "herdr")) {
      entry.label = patch.label;
    }
    if (patch.herdrName) entry.herdrName = patch.herdrName;
    if (patch.subtitle && !entry.subtitle) entry.subtitle = patch.subtitle;
    if (patch.isActiveSpace) entry.isActiveSpace = true;
    return entry;
  };

  for (const hm of herdrMachines ?? []) {
    if (!hm || hm.temporary) continue;
    const target = hm.target || hm.host || hm.name;
    const isActive = Boolean(activeMachine && (hm.name === activeMachine || target === activeMachine));
    upsert(target, {
      label: hm.name || target,
      herdrName: hm.name || null,
      subtitle: target !== hm.name ? target : hm.state || "",
      source: "herdr",
      isActiveSpace: isActive,
    });
  }

  if (activeMachine) {
    const existingByHerdr = [...byTarget.values()].find((e) => e.herdrName === activeMachine || e.target === activeMachine);
    if (existingByHerdr) {
      existingByHerdr.isActiveSpace = true;
      if (!existingByHerdr.sources.includes("active")) existingByHerdr.sources.unshift("active");
    } else {
      upsert(activeMachine, {
        label: activeMachine,
        subtitle: "Active space machine",
        source: "active",
        isActiveSpace: true,
      });
    }
  }

  for (const m of gliffRecent?.machines ?? []) {
    upsert(m, {
      label: m,
      subtitle: openSet.has(m) ? "Last open in Gliff" : "Recent in Gliff",
      source: "gliff",
    });
  }

  for (const h of sshHosts ?? []) {
    if (!h?.alias) continue;
    const sub = [h.user, h.hostname].filter(Boolean).join("@") || (h.aliases?.length ? `also ${h.aliases.join(", ")}` : "");
    upsert(h.alias, {
      label: h.alias,
      subtitle: sub,
      source: "ssh",
    });
  }

  for (const inst of runningInstances ?? []) {
    if (inst?.host) {
      upsert(inst.host, {
        label: inst.host,
        subtitle: inst.workspace ? `Workspace ${inst.workspace}` : "Running",
        source: "running",
      });
    }
  }

  const rank = (e) => {
    if (e.isActiveSpace) return 0;
    if (e.running.length > 0) return 1;
    if (e.sources.includes("herdr")) return 2;
    if (e.sources.includes("gliff")) return 3;
    return 4;
  };

  return [...byTarget.values()].sort((a, b) => rank(a) - rank(b));
}

/**
 * Finds an existing Gliff mod tab or space on a Herdr machine, or indicates a new space is needed.
 */
export function findGliffSessionTarget(allSpaces, allPanes, herdrName) {
  if (!herdrName) return { kind: "none" };
  const machineSpaces = (allSpaces ?? []).filter((s) => s && s.machine === herdrName);
  if (machineSpaces.length === 0) {
    return { kind: "create-space" };
  }

  const gliffTabs = new Set(
    (allPanes ?? []).filter((p) => p && p.mod === "gliff").map((p) => p.tab),
  );

  for (const sp of machineSpaces) {
    const matchTab = (sp.tabs ?? []).find((t) => gliffTabs.has(t.id));
    if (matchTab) {
      return { kind: "existing-tab", spaceId: sp.id, tabId: matchTab.id };
    }
  }

  const namedGliffSpace = machineSpaces.find(
    (s) => typeof s.name === "string" && s.name.trim().toLowerCase() === "gliff",
  );
  const chosen = namedGliffSpace ?? machineSpaces[0];
  return { kind: "existing-space", spaceId: chosen.id };
}
