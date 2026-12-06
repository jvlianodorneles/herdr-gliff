// Host runtime bridge for the Gliff Herdr mod.
import { exec, home, readTextFile, window } from "herdr";
import {
  DEFAULT_OPTIONS,
  buildDetachedLaunchSpec,
  buildGliffArgs,
  mergeMachines,
  normalizeOptions,
  parseGliffConfig,
  parseGliffHelp,
  parseHyprlandClients,
  parsePgrepGliff,
  parseSshConfigLines,
  slugifyHost,
  validateAddress,
} from "./core.js";

const GLOBAL_OPTS_KEY = "gliff.options.global";
const HOST_OPTS_KEY = "gliff.options.hosts";

export async function detectEnvironment() {
  const platform = window()?.platform ?? "linux";
  if (platform !== "linux") {
    return {
      platform,
      installed: false,
      version: null,
      caps: parseGliffHelp(""),
      hasHyprctl: false,
    };
  }

  const [whichRes, verRes, helpRes, hyprRes] = await Promise.all([
    exec("which", ["gliff"], { timeout: 3000 }).catch(() => null),
    exec("gliff", ["--version"], { timeout: 3000 }).catch(() => null),
    exec("gliff", ["--help"], { timeout: 3000 }).catch(() => null),
    exec("hyprctl", ["version"], { timeout: 2000 }).catch(() => null),
  ]);

  const installed = Boolean(
    (whichRes && whichRes.code === 0) || (verRes && verRes.code === 0) || (helpRes && helpRes.code === 0),
  );

  return {
    platform,
    installed,
    version: verRes?.code === 0 ? verRes.stdout.trim() : null,
    caps: parseGliffHelp(helpRes?.stdout ?? ""),
    hasHyprctl: Boolean(hyprRes && hyprRes.code === 0),
  };
}

export async function listRunningInstances(hasHyprctl) {
  if (hasHyprctl) {
    const r = await exec("hyprctl", ["clients", "-j"], { timeout: 3000 }).catch(() => null);
    if (r?.code === 0) {
      return parseHyprlandClients(r.stdout);
    }
  }
  const pg = await exec("pgrep", ["-a", "-x", "gliff"], { timeout: 3000 }).catch(() => null);
  if (pg?.code === 0) {
    return parsePgrepGliff(pg.stdout);
  }
  return [];
}

async function expandIncludeFiles(value) {
  const userHome = home();
  const paths = (value.match(/"[^"]*"|\S+/g) ?? [])
    .map((p) => p.replace(/^"|"$/g, ""))
    .map((p) =>
      p.startsWith("~/")
        ? `${userHome}/${p.slice(2)}`
        : p.startsWith("/")
          ? p
          : `${userHome}/.ssh/${p}`,
    );

  const files = [];
  for (const p of paths) {
    if (!/[*?[]/.test(p)) {
      files.push(p);
      continue;
    }
    const r = await exec(
      "sh",
      ["-c", 'IFS=; for p in "$@"; do for f in $p; do [ -f "$f" ] && printf "%s\\n" "$f"; done; done', "sh", p],
      { timeout: 3000 },
    ).catch(() => null);
    files.push(...(r?.stdout ?? "").split("\n").filter(Boolean));
  }
  return files;
}

async function readSshHostsRecursive(path, hosts = [], depth = 0) {
  if (depth >= 16) return hosts;
  const text = await readTextFile(path).catch(() => null);
  if (!text) return hosts;

  const parsed = parseSshConfigLines(text);
  for (const h of parsed.hosts) {
    if (!hosts.some((x) => x.alias === h.alias || x.aliases.includes(h.alias))) {
      hosts.push(h);
    }
  }
  for (const inc of parsed.includes) {
    for (const file of await expandIncludeFiles(inc)) {
      await readSshHostsRecursive(file, hosts, depth + 1);
    }
  }
  return hosts;
}

export async function loadSshHosts() {
  return readSshHostsRecursive(`${home()}/.ssh/config`);
}

export async function loadHerdrMachines() {
  const r = await exec("hc", ["machine", "ls", "--json"], { timeout: 3000 }).catch(() => null);
  if (!r || r.code !== 0) return [];
  try {
    const data = JSON.parse(r.stdout);
    return (data.machines ?? []).filter((m) => !m.temporary);
  } catch {
    return [];
  }
}

export async function loadGliffRecent() {
  const text = await readTextFile(`${home()}/.config/gliff/config.toml`).catch(() => null);
  return parseGliffConfig(text ?? "");
}

export async function loadMachineCatalog(activeMachine, runningInstances) {
  const [herdrMachines, gliffRecent, sshHosts] = await Promise.all([
    loadHerdrMachines(),
    loadGliffRecent(),
    loadSshHosts(),
  ]);
  return mergeMachines({
    activeMachine,
    herdrMachines,
    gliffRecent,
    sshHosts,
    runningInstances,
  });
}

export async function launchGliff(host, opts, env) {
  const gliffArgs = buildGliffArgs(host, opts, env?.caps);
  let isolatedConfigDir = null;

  if (opts?.isolated && host) {
    isolatedConfigDir = `${home()}/.cache/herdr-gliff/isolated/${slugifyHost(host)}`;
    const mk = await exec("mkdir", ["-p", isolatedConfigDir], { timeout: 3000 }).catch(() => null);
    if (!mk || mk.code !== 0) {
      throw new Error("Could not create isolated Gliff config directory");
    }
  }

  const spec = buildDetachedLaunchSpec(gliffArgs, {
    useHyprctl: Boolean(env?.hasHyprctl),
    isolatedConfigDir,
  });

  const res = await exec(spec.cmd, spec.args, { timeout: 5000 });
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || res.stdout?.trim() || `Launch failed (exit ${res.code})`);
  }
  return { args: gliffArgs, isolatedConfigDir };
}

export async function focusGliffWindow(address) {
  const valid = validateAddress(address);
  if (!valid) throw new Error("Invalid window address");
  const res = await exec("hyprctl", ["dispatch", "focuswindow", `address:${valid}`], { timeout: 3000 });
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || "Could not focus window");
  }
}

export async function closeGliffWindow(address) {
  const valid = validateAddress(address);
  if (!valid) throw new Error("Invalid window address");
  const res = await exec("hyprctl", ["dispatch", "closewindow", `address:${valid}`], { timeout: 3000 });
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || "Could not close window");
  }
}

export function loadGlobalOptions() {
  try {
    const raw = localStorage.getItem(GLOBAL_OPTS_KEY);
    if (!raw) return { ...DEFAULT_OPTIONS };
    return normalizeOptions(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}

export function saveGlobalOptions(opts) {
  const normalized = normalizeOptions(opts);
  try {
    localStorage.setItem(GLOBAL_OPTS_KEY, JSON.stringify(normalized));
  } catch {}
  return normalized;
}

export function loadAllHostOptions() {
  try {
    const raw = localStorage.getItem(HOST_OPTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function loadHostOptions(host) {
  if (!host) return null;
  const all = loadAllHostOptions();
  return all[host] ? normalizeOptions(all[host]) : null;
}

export function saveHostOptions(host, opts) {
  if (!host) return saveGlobalOptions(opts);
  const all = loadAllHostOptions();
  all[host] = normalizeOptions(opts);
  try {
    localStorage.setItem(HOST_OPTS_KEY, JSON.stringify(all));
  } catch {}
  return all[host];
}

export function clearHostOptions(host) {
  if (!host) return;
  const all = loadAllHostOptions();
  delete all[host];
  try {
    localStorage.setItem(HOST_OPTS_KEY, JSON.stringify(all));
  } catch {}
}
