import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_OPTIONS,
  buildDetachedLaunchSpec,
  buildGliffArgs,
  buildGliffEmbedArgs,
  buildHyprDispatchSpecs,
  findGliffSessionTarget,
  isHyprDispatchOk,
  mergeMachines,
  parseGliffConfig,
  parseGliffHelp,
  parseGliffUrl,
  parseHyprlandClients,
  parsePgrepGliff,
  parseSshConfigLines,
  shellQuote,
  slugifyHost,
  validateAddress,
  validateHost,
  validateSurfaceName,
} from "../mods/gliff/core.js";

test("validateHost accepts valid targets and rejects unsafe ones", () => {
  assert.equal(validateHost("user@host"), "user@host");
  assert.equal(validateHost("  dev-box.local  "), "dev-box.local");
  assert.equal(validateHost(""), null);
  assert.equal(validateHost("   "), null);
  assert.equal(validateHost("-oProxyCommand=evil"), null);
  assert.equal(validateHost("user@host --headless"), null);
  assert.equal(validateHost("user@host\nid"), null);
  assert.equal(validateHost(null), null);
});

test("validateAddress checks Hyprland hex addresses", () => {
  assert.equal(validateAddress("0x55a1b2c3"), "0x55a1b2c3");
  assert.equal(validateAddress("  0xDEADBEEF "), "0xDEADBEEF");
  assert.equal(validateAddress("55a1b2c3"), null);
  assert.equal(validateAddress("0x123; rm -rf /"), null);
  assert.equal(validateAddress(""), null);
});

test("slugifyHost produces safe config directory names", () => {
  assert.equal(slugifyHost("alice@workstation.local"), "alice_workstation.local");
  assert.equal(slugifyHost("../.."), "host");
  assert.equal(slugifyHost(".."), "host");
  assert.equal(slugifyHost("."), "host");
  assert.equal(slugifyHost("   "), "host");
});

test("shellQuote escapes single quotes safely", () => {
  assert.equal(shellQuote("simple"), "'simple'");
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
});

test("parseGliffHelp detects 0.4.3 vs main flags", () => {
  const help043 = `
Options:
      --no-clipboard
      --headless
      --output <OUTPUT>
      --release-hotkey <RELEASE_HOTKEY>
      --server-bin <SERVER_BIN>
      --video <VIDEO>
`;
  const caps043 = parseGliffHelp(help043);
  assert.equal(caps043.headless, true);
  assert.equal(caps043.output, true);
  assert.equal(caps043.video, true);
  assert.equal(caps043.noClipboard, true);
  assert.equal(caps043.releaseHotkey, true);
  assert.equal(caps043.serverBin, true);
  assert.equal(caps043.showLocalPointer, false);

  const capsMain = parseGliffHelp(help043 + "\n      --show-local-pointer\n");
  assert.equal(capsMain.showLocalPointer, true);
});

test("buildGliffArgs handles all option combinations and bare launch", () => {
  assert.deepEqual(buildGliffArgs(null, DEFAULT_OPTIONS, { showLocalPointer: false }), []);
  assert.deepEqual(buildGliffArgs("user@host", DEFAULT_OPTIONS, { showLocalPointer: false }), ["user@host"]);

  const args = buildGliffArgs(
    "dev@box",
    {
      displayMode: "headless",
      video: "cpu",
      clipboard: false,
      releaseHotkey: "double-escape",
      serverBin: "gliff-server --low-bandwidth",
      showLocalPointer: true,
    },
    { headless: true, video: true, noClipboard: true, releaseHotkey: true, serverBin: true, showLocalPointer: true },
  );
  assert.deepEqual(args, [
    "--headless",
    "--show-local-pointer",
    "--no-clipboard",
    "--video",
    "cpu",
    "--release-hotkey",
    "double-escape",
    "--server-bin",
    "gliff-server --low-bandwidth",
    "dev@box",
  ]);

  // Omits --show-local-pointer when unsupported by installed binary
  const args043 = buildGliffArgs(
    "dev@box",
    { displayMode: "headless", showLocalPointer: true },
    { headless: true, showLocalPointer: false },
  );
  assert.deepEqual(args043, ["--headless", "dev@box"]);

  // Output mode
  const outArgs = buildGliffArgs("dev@box", { displayMode: "output", output: "DP-1" }, { output: true });
  assert.deepEqual(outArgs, ["--output", "DP-1", "dev@box"]);

  assert.throws(() => buildGliffArgs("-bad", {}), /Invalid host/);
  assert.throws(() => buildGliffArgs("dev@box", { displayMode: "output", output: "-evil" }, { output: true }), /Invalid output/);
});

test("buildDetachedLaunchSpec creates setsid specs for shared and isolated launches", () => {
  const shared = buildDetachedLaunchSpec(["--headless", "user@host"]);
  assert.equal(shared.cmd, "sh");
  assert.deepEqual(shared.args, [
    "-c",
    'setsid -f "$@" </dev/null >/dev/null 2>&1',
    "sh",
    "gliff",
    "--headless",
    "user@host",
  ]);

  const isolated = buildDetachedLaunchSpec(["user@host"], {
    isolatedConfigDir: "/home/u/.cache/herdr-gliff/isolated/user_host",
  });
  assert.equal(isolated.cmd, "sh");
  assert.deepEqual(isolated.args, [
    "-c",
    'setsid -f "$@" </dev/null >/dev/null 2>&1',
    "sh",
    "env",
    "XDG_CONFIG_HOME=/home/u/.cache/herdr-gliff/isolated/user_host",
    "gliff",
    "user@host",
  ]);
});

test("buildHyprDispatchSpecs builds Lua and classic Hyprland candidates and validates address", () => {
  assert.deepEqual(buildHyprDispatchSpecs("focus", "0x1234abcd"), [
    { cmd: "hyprctl", args: ["dispatch", 'hl.dsp.focus({ window = "address:0x1234abcd" })'] },
    { cmd: "hyprctl", args: ["dispatch", "focuswindow", "address:0x1234abcd"] },
  ]);
  assert.deepEqual(buildHyprDispatchSpecs("close", "0x1234abcd"), [
    { cmd: "hyprctl", args: ["dispatch", 'hl.dsp.window.close({ window = "address:0x1234abcd" })'] },
    { cmd: "hyprctl", args: ["dispatch", "closewindow", "address:0x1234abcd"] },
  ]);
  assert.throws(() => buildHyprDispatchSpecs("focus", "bad-addr"), /Invalid window address/);
});

test("isHyprDispatchOk detects ok, empty, Lua error output, and nonzero codes", () => {
  assert.equal(isHyprDispatchOk({ code: 0, stdout: "ok\n", stderr: "" }), true);
  assert.equal(isHyprDispatchOk({ code: 0, stdout: "", stderr: "" }), true);
  assert.equal(
    isHyprDispatchOk({ code: 0, stdout: 'error: [string "..."]:1: attempt to call a nil value', stderr: "" }),
    false,
  );
  assert.equal(isHyprDispatchOk({ code: 1, stdout: "", stderr: "failed" }), false);
});

test("parseGliffConfig parses machines, open, and shown", () => {
  const toml = `
# Gliff config
machines = [
  "alice@dev",
  "bob@build", # inline comment
]
open = ["alice@dev"]
shown = "alice@dev"
`;
  assert.deepEqual(parseGliffConfig(toml), {
    machines: ["alice@dev", "bob@build"],
    open: ["alice@dev"],
    shown: "alice@dev",
  });
  assert.deepEqual(parseGliffConfig(""), { machines: [], open: [], shown: null });
});

test("parseSshConfigLines parses hosts and includes while ignoring wildcards", () => {
  const cfg = `
Include conf.d/*.conf

Host * !bastion
  ServerAliveInterval 60

Host devbox dev
  HostName 10.0.0.12
  User dorneles

Host gpu-node
  HostName 10.0.0.20
`;
  const parsed = parseSshConfigLines(cfg);
  assert.deepEqual(parsed.includes, ["conf.d/*.conf"]);
  assert.deepEqual(parsed.hosts, [
    { alias: "devbox", aliases: ["dev"], hostname: "10.0.0.12", user: "dorneles" },
    { alias: "gpu-node", aliases: [], hostname: "10.0.0.20", user: null },
  ]);
});

test("parseHyprlandClients filters gliff windows and extracts hosts safely", () => {
  const clients = JSON.stringify([
    { address: "0x1111", pid: 101, class: "ghostty", title: "zsh", workspace: { id: 1, name: "1" } },
    { address: "0x2222", pid: 202, class: "gliff", title: "alice@dev — Gliff", workspace: { id: 2, name: "2" } },
    { address: "0x3333", pid: 303, initialClass: "gliff", title: "Gliff", workspace: { id: 3, name: "remote" } },
    { address: "bad-addr", pid: 404, class: "gliff", title: "evil — Gliff", workspace: { id: 4, name: "4" } },
  ]);
  assert.deepEqual(parseHyprlandClients(clients), [
    { address: "0x2222", pid: 202, title: "alice@dev — Gliff", host: "alice@dev", workspace: "2" },
    { address: "0x3333", pid: 303, title: "Gliff", host: null, workspace: "remote" },
  ]);
});

test("parsePgrepGliff parses fallback process list", () => {
  const out = "4123 gliff --headless --video cpu alice@dev\n4124 gliff\n";
  assert.deepEqual(parsePgrepGliff(out), [
    {
      address: null,
      pid: 4123,
      title: "alice@dev — Gliff",
      host: "alice@dev",
      workspace: null,
      args: ["--headless", "--video", "cpu", "alice@dev"],
    },
    {
      address: null,
      pid: 4124,
      title: "Gliff",
      host: null,
      workspace: null,
      args: [],
    },
  ]);
});

test("parseGliffUrl parses gliff:// URLs and query flags", () => {
  assert.deepEqual(
    parseGliffUrl("gliff://alice@dev?headless=1&video=cpu&clipboard=0&isolated=1&release_hotkey=double-escape"),
    {
      host: "alice@dev",
      opts: {
        displayMode: "headless",
        video: "cpu",
        clipboard: false,
        isolated: true,
        releaseHotkey: "double-escape",
      },
    },
  );
  assert.deepEqual(parseGliffUrl("gliff://workstation?output=DP-2"), {
    host: "workstation",
    opts: { displayMode: "output", output: "DP-2" },
  });
  assert.equal(parseGliffUrl("https://example.com"), null);
  assert.equal(parseGliffUrl("gliff://-badflag"), null);
});

test("mergeMachines deduplicates targets and orders active and running first", () => {
  const merged = mergeMachines({
    activeMachine: "vps",
    herdrMachines: [
      { name: "vps", target: "root@vps.example", state: "connected" },
      { name: "temp-box", target: "tmp@1.2.3.4", temporary: true },
      { name: "build", target: "ci@build.local", state: "disconnected" },
    ],
    gliffRecent: {
      machines: ["root@vps.example", "laptop@home"],
      open: ["laptop@home"],
      shown: "laptop@home",
    },
    sshHosts: [
      { alias: "laptop@home", aliases: [], hostname: "192.168.1.5", user: "laptop" },
      { alias: "nas", aliases: [], hostname: "192.168.1.10", user: "admin" },
    ],
    runningInstances: [{ address: "0xabc", pid: 99, title: "laptop@home — Gliff", host: "laptop@home", workspace: "2" }],
  });

  assert.equal(merged.length, 4);
  assert.equal(merged[0].target, "root@vps.example");
  assert.equal(merged[0].isActiveSpace, true);
  assert.equal(merged[1].target, "laptop@home");
  assert.equal(merged[1].running.length, 1);
  assert.equal(merged[2].target, "ci@build.local");
  assert.equal(merged[3].target, "nas");
});

test("findGliffSessionTarget locates existing tab, prefers Gliff space, or requests new space", () => {
  assert.deepEqual(findGliffSessionTarget([], [], null), { kind: "none" });
  assert.deepEqual(
    findGliffSessionTarget([{ id: "s1", name: "work", machine: "other", tabs: [{ id: "t1" }] }], [], "omarchy-hp"),
    { kind: "create-space" },
  );

  const spacesWithOther = [
    { id: "s1", name: "~", machine: "omarchy-hp", tabs: [{ id: "t1" }] },
    { id: "s2", name: "Gliff", machine: "omarchy-hp", tabs: [{ id: "t2" }] },
  ];
  assert.deepEqual(findGliffSessionTarget(spacesWithOther, [], "omarchy-hp"), {
    kind: "existing-space",
    spaceId: "s2",
  });

  const spacesFallback = [{ id: "s1", name: "api", machine: "omarchy-hp", tabs: [{ id: "t1" }] }];
  assert.deepEqual(findGliffSessionTarget(spacesFallback, [], "omarchy-hp"), {
    kind: "existing-space",
    spaceId: "s1",
  });

  const panesWithGliff = [
    { pane: "p1", tab: "t1", mod: "files" },
    { pane: "p2", tab: "t2", mod: "gliff" },
  ];
  assert.deepEqual(findGliffSessionTarget(spacesWithOther, panesWithGliff, "omarchy-hp"), {
    kind: "existing-tab",
    spaceId: "s2",
    tabId: "t2",
  });
});

test("validateSurfaceName and buildGliffEmbedArgs enforce safe CLI arguments", () => {
  assert.equal(validateSurfaceName("gliff-omarchy_hp"), "gliff-omarchy_hp");
  assert.equal(validateSurfaceName("bad/name"), null);
  assert.equal(validateSurfaceName(""), null);
  assert.equal(validateSurfaceName("a".repeat(64)), null);

  const args = buildGliffEmbedArgs(
    "dorneles@omarchy-hp",
    { displayMode: "headless", clipboard: false, serverBin: "/opt/bin/gliff-server" },
    {
      socket: "/tmp/poc/native-surface.sock",
      surface: "gliff-omarchy-hp",
      statusFile: "/tmp/poc/status.json",
      pidFile: "/tmp/poc/pid",
      logFile: "/tmp/poc/embed.log",
    },
  );
  assert.deepEqual(args, [
    "--socket",
    "/tmp/poc/native-surface.sock",
    "--surface",
    "gliff-omarchy-hp",
    "--status-file",
    "/tmp/poc/status.json",
    "--pid-file",
    "/tmp/poc/pid",
    "--log-file",
    "/tmp/poc/embed.log",
    "--headless",
    "--no-clipboard",
    "--server-bin",
    "/opt/bin/gliff-server",
    "dorneles@omarchy-hp",
  ]);

  assert.throws(() => buildGliffEmbedArgs("-oProxyCommand=id"), /Invalid host target/);
  assert.throws(
    () => buildGliffEmbedArgs("dorneles@omarchy-hp", {}, { surface: "bad space" }),
    /Invalid surface name/,
  );
});
