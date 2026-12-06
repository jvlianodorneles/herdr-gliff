// Terminal link handler for `gliff://user@host?...` URLs.
import { notify } from "herdr";
import { DEFAULT_OPTIONS, normalizeOptions, parseGliffUrl } from "./core.js";
import {
  detectEnvironment,
  focusGliffWindow,
  launchGliff,
  listRunningInstances,
  loadGlobalOptions,
  loadHostOptions,
} from "./gliff.js";

export async function handleLink(click) {
  if (click?.link?.kind !== "url") return "pass";
  const parsed = parseGliffUrl(click.link.url ?? click.link.raw);
  if (!parsed) return "pass";

  const env = await detectEnvironment();
  if (!env.installed) {
    notify({
      title: "Gliff not installed",
      body: "Install with: omarchy pkg add gliff",
      level: "warning",
    });
    return "handled";
  }

  const base = loadHostOptions(parsed.host) ?? loadGlobalOptions() ?? DEFAULT_OPTIONS;
  const merged = normalizeOptions({ ...base, ...parsed.opts });

  if (!merged.isolated && env.hasHyprctl) {
    const running = await listRunningInstances(true);
    const match = running.find((inst) => inst.host === parsed.host && inst.address);
    if (match) {
      await focusGliffWindow(match.address);
      notify({ title: "Gliff", body: `Focused ${parsed.host}` });
      return "handled";
    }
  }

  await launchGliff(parsed.host, merged, env);
  notify({ title: "Gliff", body: `Opening ${parsed.host}` });
  return "handled";
}
