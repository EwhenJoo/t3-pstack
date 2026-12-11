#!/usr/bin/env node
// Node 20 or later, no dependencies.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { doctorAntigravity, installAntigravity, parkAntigravity } from "./install/antigravity.mjs";
import { doctorClaude, installClaude, retireClaude } from "./install/claude.mjs";
import { doctorCodex, installCodex, parkCodex } from "./install/codex.mjs";
import { check, hasCli, HOME_REPO, installHint, npxOrigin, parseSource, readJson } from "./install/common.mjs";
import { dataRoot, provision, receipt, remember, summary } from "./install/control.mjs";
import { discoverHomes } from "./install/homes.mjs";
import { doctorKiro, installKiro, retireKiro } from "./install/kiro.mjs";
import { doctorOpenCode, installOpenCode, retireOpenCode } from "./install/opencode.mjs";
import { doctorSheet, moveSheet, sheetPath } from "./install/sheet.mjs";
import { FROZEN_HOOKS } from "./plugin.mjs";

const HARNESSES = {
  claude: { name: "Claude Code", install: installClaude, doctor: doctorClaude, off: retireClaude },
  codex: { name: "Codex", install: installCodex, doctor: doctorCodex, off: parkCodex },
  antigravity: { name: "Antigravity", install: installAntigravity, doctor: doctorAntigravity, off: parkAntigravity },
  kiro: { name: "Kiro", install: installKiro, doctor: doctorKiro, off: retireKiro },
  opencode: { name: "OpenCode", install: installOpenCode, doctor: doctorOpenCode, off: retireOpenCode },
};
// Released versions read a model sheet only in Claude Code and Codex homes.
const SHEET_HARNESSES = new Set(["claude", "codex"]);

const USAGE =
  "usage: t3-pstack <install|update|doctor|enable|disable|status> [--source <owner/repo|git URL|dir>] " +
  "[--claude-home <dir>]... [--codex-home <dir>]... [--kiro-home <dir>]... [--catalog <file>] [--json]";

// What to converge on comes from the plugin this run installs: the local
// source, or else this package, which is the marketplace's own repo. `skills`
// maps each skill to its SKILL.md, and `codexHook` is the hooks file the
// Codex manifest names, with its pinned digest.
function pluginFacts(root) {
  const plugin = join(root, "plugins/pstack");
  const { roles, tiers, retired } = readJson(join(plugin, "models.json"));
  const hooks = readJson(join(plugin, ".codex-plugin/plugin.json")).hooks.replace(/^\.\//, "");
  const skills = readdirSync(join(plugin, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  return {
    pluginRoot: plugin,
    version: readJson(join(plugin, ".claude-plugin/plugin.json")).version,
    skills: new Map(skills.map(({ name }) => [name, readFileSync(join(plugin, "skills", name, "SKILL.md"), "utf8")])),
    codexHook: { path: hooks, sha256: readJson(join(root, FROZEN_HOOKS))[`plugins/pstack/${hooks}`].sha256 },
    roles,
    tiers,
    retired,
  };
}

async function run(argv, env, home) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      source: { type: "string" },
      "claude-home": { type: "string", multiple: true, default: [] },
      "codex-home": { type: "string", multiple: true, default: [] },
      "kiro-home": { type: "string", multiple: true, default: [] },
      catalog: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["install", "update", "doctor", "status", "enable", "disable"].includes(command)) return { usage: true };

  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const data = dataRoot(home);
  const saved = receipt(data);
  const local = resolve(packageRoot) === join(data, "installer");
  const write = !["doctor", "status"].includes(command);
  const update = ["install", "update"].includes(command);
  const on = command === "enable" || (command !== "disable" && (saved?.on ?? true));
  const origin = npxOrigin(packageRoot) ?? HOME_REPO;
  const spec = values.source || (!update && saved?.source) || origin;
  if (/^[a-z]+:\/\/[^/]*@/i.test(spec) && !spec.startsWith("ssh://git@")) throw new Error("use a credential-free source URL");
  const source = local && isAbsolute(spec) && !existsSync(spec)
    ? { key: "local:" + spec, arg: spec, label: spec, local: spec }
    : parseSource(spec, home);
  const sourceRoot = local ? packageRoot : source.local ?? packageRoot;
  const facts = pluginFacts(sourceRoot);
  const trusted = new Set([parseSource(HOME_REPO, home).key, source.key]);
  const hint = on ? installHint(source) : "run pstack off t3 again";
  const context = { data, on, update, source, trusted, hint, pluginRoot: facts.pluginRoot, version: facts.version, skills: facts.skills, codexHook: facts.codexHook };
  const { homes, settings } = discoverHomes({
    env,
    home,
    recorded: saved?.targets,
    claudeHomes: values["claude-home"],
    codexHomes: values["codex-home"],
    kiroHomes: values["kiro-home"],
  });
  if (saved?.targets.some((h) => h.harness === "kiro") || existsSync(join(home, ".kiro"))) {
    const dir = join(home, ".kiro");
    if (!homes.some((h) => h.dir === dir)) homes.push({ harness: "kiro", dir, from: ["legacy"], bin: "kiro-cli" });
  }
  const catalog = values.catalog ? readJson(values.catalog) : null;

  const secretChecks = settings.secrets.map((from) =>
    check(
      from,
      false,
      "its KIRO_HOME is a secret, which the installer cannot read, so it skipped that instance",
      `${hint} with \`--kiro-home <dir>\`, naming the directory that KIRO_HOME holds`,
      true,
    ),
  );
  const report = { command, on, version: facts.version, source: source.arg, settings: { ...settings, checks: secretChecks }, homes: [] };
  if (write) {
    remember(data, homes, context);
    if (!local) report.control = provision(home, data, packageRoot, sourceRoot);
  } else if (!saved) secretChecks.push(check("receipt", false, "legacy install or missing receipt", "run npx -y github:chhoumann/t3-pstack update"));
  for (const target of homes) {
    const harness = HARNESSES[target.harness];
    const row = { harness: target.harness, dir: target.dir, from: target.from, steps: [], checks: [] };
    report.homes.push(row);
    const cleanup = !on || target.from.includes("legacy") || (command === "enable" && target.harness !== "antigravity");
    const needsCLI = ["codex", "claude"].includes(target.harness);
    if (target.bin !== null && !hasCli(target.bin) && (!cleanup || needsCLI)) {
      row.checks.push(check("CLI", false, `${target.bin} not found, so this home was skipped`, `install ${harness.name} if T3 runs it`, true));
      continue;
    }
    if (!cleanup && !write && !existsSync(target.dir)) {
      row.checks.push(check("installed", false, "the home does not exist", hint));
      continue;
    }
    try {
      if (cleanup) {
        row.checks.push(...await harness.off(target, context, write));
        if (on && command === "enable" && !target.from.includes("legacy") && hasCli(target.bin)) {
          row.checks.push(check("setup", false, "host-only activation needs the scoped installer", "run update with the scoped release"));
        }
        continue;
      }
      if (write) row.steps = await harness.install(target, context);
      row.checks.push(...(await harness.doctor(target, context)));
    } catch (err) {
      row.checks.push(check(command === "doctor" ? "doctor" : "install", false, err.message, hint));
    }
  }
  const sheet = sheetPath(env, home);
  const sheetHomes = homes.filter((target) => SHEET_HARNESSES.has(target.harness));
  report.sheet = { path: sheet, steps: [], checks: [] };
  try {
    if (update && on) report.sheet.steps = moveSheet(sheet, sheetHomes);
  } catch (err) {
    report.sheet.checks.push(check("move", false, err.message, hint));
  }
  report.hook = existsSync(sheet) && /^session hook: off\s*$/m.test(readFileSync(sheet, "utf8")) ? "off" : "on";
  if (on) report.sheet.checks.push(...doctorSheet(sheet, sheetHomes, { catalog, roles: facts.roles, tiers: facts.tiers, retired: facts.retired, hint }));
  const all = [...(report.control ? [report.control] : []), ...secretChecks, ...report.homes.flatMap((row) => row.checks), ...report.sheet.checks];
  report.failed = all.filter((c) => !c.ok && !c.warn).length;
  report.warnings = all.filter((c) => !c.ok && c.warn).length;
  report.summary = summary(report);
  return { report, json: values.json };
}

function render({ command, version, source, settings, homes, sheet, failed, warnings, summary, control }) {
  const brief = ["enable", "disable", "status"].includes(command);
  if (brief && !failed) return summary;
  const lines = [`t3-pstack ${version} from ${source}`];
  const section = (title, steps, checks) => {
    lines.push("", title);
    for (const step of steps) lines.push(`  - ${step}`);
    for (const c of checks) {
      lines.push(`  ${c.ok ? "ok  " : c.warn ? "warn" : "FAIL"}  ${c.name}: ${c.detail}`);
      if (!c.ok) lines.push(`        fix: ${c.fix}`);
    }
  };
  if (control) section("Local switch", [], [control]);
  section(
    `T3 settings: ${settings.path}${settings.error ? ` (${settings.error})` : `, ${settings.instances} Claude Code, Codex, Antigravity, or Kiro instances`}`,
    [],
    settings.checks,
  );
  for (const row of homes) section(`${HARNESSES[row.harness].name}  ${row.dir}  (${row.from.join(", ")})`, row.steps, row.checks);
  section(`Model sheet  ${sheet.path}`, sheet.steps, sheet.checks);
  const changed = [...homes.flatMap((row) => row.steps), ...sheet.steps].length;
  const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  lines.push(
    "",
    `${command === "doctor" ? "" : changed ? `${count(changed, "change")}. ` : "Nothing to change. "}` +
      (failed ? `${count(failed, "check")} failed` : "Every check passes") +
      (warnings ? `, ${count(warnings, "warning")}.` : "."),
  );
  return [...lines, summary].join("\n");
}

const home = homedir();
try {
  const { usage, report, json } = await run(process.argv.slice(2), process.env, home);
  if (usage) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    console.log(json ? JSON.stringify(report, null, 2) : render(report, home));
    process.exitCode = report.failed ? 1 : 0;
  }
} catch (err) {
  console.error(`t3-pstack: ${err.message}`);
  process.exitCode = 2;
}
