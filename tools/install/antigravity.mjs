// Antigravity: T3 starts each antigravity instance on Antigravity CLI 1.5.0 or
// newer as `<cli> acp --gemini-dir <profile>`, where the profile is <T3 userdata>/providers/antigravity/<the
// SHA-256 of the instance ID> (apps/server antigravityAuthSupport.ts), and agy
// discovers a plugin at <profile>/config/plugins/<dir>. `agy plugin install`
// writes ~/.gemini whatever GEMINI_HOME says, so the installer copies the
// plugin tree into each profile itself. The older ACP runtime (1.4.x) that
// earlier T3 releases installed loads no plugins or session-start hooks.
import { lstatSync, rmSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { check, ownedPlugin, preserveExtras, pluginIntact, readJson, swapInCopy } from "./common.mjs";

export const ANTIGRAVITY_MANIFEST = ".antigravity-plugin/plugin.json";
// The install directory, which keys Antigravity's enabled state in config.json.
const DIR = "t3-pstack";

const installPath = (home) => join(home.dir, "config", "plugins", DIR);
const installedVersion = (path) => (existsSync(join(path, ANTIGRAVITY_MANIFEST)) ? readJson(join(path, ANTIGRAVITY_MANIFEST)).version : undefined);

// agy loads a plugin's hooks only from hooks.json at its root, and runs each
// command in that directory with `sh -c` on Unix and `cmd /c` on Windows. Its
// hooks file has no Windows command, so the installer writes the copy's
// hooks.json for the platform it runs on. The plugin's own root hooks.json is
// Devin's.
const hookCommand = (platform) =>
  platform === "win32" ? "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./hooks/session-start.ps1 antigravity" : "sh ./hooks/session-start.sh antigravity";
export const hooksFile = (platform) =>
  JSON.stringify({ "t3-pstack": { SessionStart: [{ type: "command", command: hookCommand(platform) }] } }, null, 2) + "\n";

// The session-start hook's scripts and what they read. A copy routes as
// released only while each matches the plugin this run installs, and its
// hooks.json is the one this run writes.
const HOOK_FILES = ["hooks/session-start.sh", "hooks/session-start.ps1", "hooks/session-start-context.md", "skills/setup-pstack/scripts/read-sheet.sh"];
const intact = (path, { pluginRoot, skills, platform }) =>
  pluginIntact(path, ANTIGRAVITY_MANIFEST, skills) &&
  HOOK_FILES.every((file) => existsSync(join(path, file)) && readFileSync(join(path, file)).equals(readFileSync(join(pluginRoot, file)))) &&
  existsSync(join(path, "hooks.json")) &&
  readFileSync(join(path, "hooks.json"), "utf8") === hooksFile(platform);
// config.json wins over the manifest wherever it has an entry, and the
// manifest ships the plugin on.
const enabled = (home) => {
  const config = join(home.dir, "config", "config.json");
  return !existsSync(config) || readJson(config).plugins?.[DIR]?.enabled !== false;
};

export function installAntigravity(home, { pluginRoot, version, skills, platform = process.platform }) {
  const path = installPath(home);
  const present = lstatSync(path, { throwIfNoEntry: false });
  if (present && !ownedPlugin(path, pluginRoot)) throw new Error(`unrecognized copy at ${path}. Move it aside before updating`);
  const before = installedVersion(path);
  if (before === version && intact(path, { pluginRoot, skills, platform })) return [];
  // T3 creates the profile private, and keeps it so when it starts the instance.
  mkdirSync(home.dir, { recursive: true, mode: 0o700 });
  const steps = [];
  if (present) preserveExtras(path, pluginRoot, join(home.dir, "config"), steps);
  swapInCopy(pluginRoot, path, (fresh) => writeFileSync(join(fresh, "hooks.json"), hooksFile(platform)));
  return [...steps, before === undefined ? `installed ${version}` : before === version ? `reinstalled ${version}, whose files were missing or changed` : `updated ${before} to ${version}`];
}

export function doctorAntigravity(home, { pluginRoot, version, skills, hint, platform = process.platform }) {
  const path = installPath(home);
  const installed = installedVersion(path);
  const whole = intact(path, { pluginRoot, skills, platform });
  const on = enabled(home);
  return [
    check(
      "installed",
      installed === version && whole,
      !installed ? "not installed" : installed !== version ? `${installed}, expected ${version}` : whole ? installed : `${installed}, but its files at ${path} are missing or changed`,
      hint,
    ),
    check("enabled", on, on ? "yes" : `no, ${join(home.dir, "config", "config.json")} turns it off`, `turn t3-pstack on in that file's "plugins" map`),
  ];
}

export function retireAntigravity(home, { pluginRoot, hint }, write, steps = []) {
  const path = installPath(home);
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  const hook = join(path, "hooks.json");
  const owned = ownedPlugin(path, pluginRoot) && installedVersion(path) &&
    existsSync(hook) && readFileSync(hook, "utf8") === hooksFile(process.platform);
  if (!owned) return [check("discovery", false, `${path} has unknown ownership`, `review and move ${path} aside`)];
  if (!write) return [check("discovery", false, `${path} is active`, hint)];
  preserveExtras(path, pluginRoot, join(home.dir, "config"), steps);
  rmSync(path, { recursive: true });
  steps.push(`removed ${path}`);
  return [];
}
