// OpenCode: T3 starts each opencode instance as `opencode serve`, and OpenCode
// loads every file in its config's plugins folder, <config>/plugins, where
// <config> is $XDG_CONFIG_HOME/opencode, else ~/.config/opencode. So the
// installer keeps a copy of the plugin at <config>/t3-pstack and writes
// <config>/plugins/t3-pstack.js, which re-exports the copy's
// hooks/opencode.mjs. That module adds the skills and the routing text, and
// only the text waits for a T3 session (docs/OPENCODE.md). The copy stays out
// of every folder OpenCode scans for skills: OpenCode skills have no
// namespace, so orca-pstack's would collide with these by name, and Claude
// Code and Codex read ~/.claude/skills and ~/.agents/skills. Uninstalling is
// deleting those two paths.
import { lstatSync, unlinkSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { check, pluginIntact, readJson, swapInCopy } from "./common.mjs";

// The copy is the whole plugin, so it carries the Claude Code manifest, which
// holds the version every manifest shares.
const MANIFEST = ".claude-plugin/plugin.json";
// The plugin module, the session-start hook's scripts, and what they read.
const PLUGIN_FILES = [
  "hooks/opencode.mjs",
  "hooks/session-start.sh",
  "hooks/session-start.ps1",
  "hooks/session-start-context.md",
  "skills/setup-pstack/scripts/read-sheet.sh",
];

const copyPath = (home) => join(home.dir, "t3-pstack");
const entryPath = (home) => join(home.dir, "plugins", "t3-pstack.js");
export const entryFile = (copy) => `export { default } from ${JSON.stringify(pathToFileURL(join(copy, "hooks", "opencode.mjs")).href)};\n`;

const manifestOf = (path) => (existsSync(join(path, MANIFEST)) ? readJson(join(path, MANIFEST)) : undefined);
// A folder at the copy's path that is not a t3-pstack copy stays as it is.
const ours = (path) => !existsSync(path) || manifestOf(path)?.name === "t3-pstack";
const intact = (path, { pluginRoot, skills }) =>
  pluginIntact(path, MANIFEST, skills) &&
  PLUGIN_FILES.every((file) => existsSync(join(path, file)) && readFileSync(join(path, file)).equals(readFileSync(join(pluginRoot, file))));
const entryLoads = (home) => existsSync(entryPath(home)) && readFileSync(entryPath(home), "utf8") === entryFile(copyPath(home));

export function installOpenCode(home, { pluginRoot, version, skills }) {
  const path = copyPath(home);
  if (!ours(path)) return [];
  const before = manifestOf(path)?.version;
  const steps = [];
  if (before !== version || !intact(path, { pluginRoot, skills })) {
    swapInCopy(pluginRoot, path);
    steps.push(before === undefined ? `installed ${version}` : before === version ? `reinstalled ${version}, whose files were missing or changed` : `updated ${before} to ${version}`);
  }
  if (!entryLoads(home)) {
    mkdirSync(dirname(entryPath(home)), { recursive: true });
    writeFileSync(entryPath(home), entryFile(path));
    steps.push(`wrote ${entryPath(home)}`);
  }
  return steps;
}

export function doctorOpenCode(home, { pluginRoot, version, skills, hint }) {
  const path = copyPath(home);
  if (!ours(path)) return [check("installed", false, `${path} is not a t3-pstack copy`, `move it, then ${hint}`)];
  const installed = manifestOf(path)?.version;
  const whole = intact(path, { pluginRoot, skills });
  const entry = entryPath(home);
  const loads = entryLoads(home);
  return [
    check(
      "installed",
      installed === version && whole,
      !installed ? "not installed" : installed !== version ? `${installed}, expected ${version}` : whole ? installed : `${installed}, but its files at ${path} are missing or changed`,
      hint,
    ),
    check("plugin entry", loads, loads ? entry : existsSync(entry) ? `${entry} does not load ${path}` : `${entry} is missing`, hint),
  ];
}

export function retireOpenCode(home, { hint }, write) {
  const entry = entryPath(home);
  const stat = lstatSync(entry, { throwIfNoEntry: false });
  if (!stat) return [];
  if (write && stat.isFile() && entryLoads(home)) {
    unlinkSync(entry);
    return [];
  }
  return [check("global plugin", false, `${entry} ${entryLoads(home) ? "is active" : "has unknown ownership"}`, hint)];
}
