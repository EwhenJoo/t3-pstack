// Every Claude Code, Codex, Kiro, and OpenCode home the installer serves: the
// Claude Code and Codex defaults, OpenCode's config folder, the shell's
// CLAUDE_CONFIG_DIR, CODEX_HOME, and
// KIRO_HOME, each claudeAgent, codex, and kiro instance in T3's settings,
// enabled or not, and the homes named by flag. Each antigravity instance adds
// the Antigravity profile T3 keeps for it.
// An instance's home resolves as T3 resolves it (apps/server
// Drivers/ClaudeHome.ts and Drivers/CodexHomeLayout.ts): `config.homePath`,
// else the instance's CLAUDE_CONFIG_DIR or CODEX_HOME, else the default. T3
// expands a leading `~` in the first two and in `config.binaryPath`
// (provider-core pathExpansion.ts). Kiro settings have no home path
// (packages/provider-kiro/src/settings.ts), and T3 passes a kiro instance's
// KIRO_HOME as written, over T3's own (provider-core instanceEnvironment.ts),
// so its home is the one kiro-cli makes of the instance's value, else of the
// installer's: the value when it is absolute and does not hold the home
// folder, else ~/.kiro. T3 runs its `config.binaryPath`, else kiro-cli
// (packages/provider-kiro/src/server/acpSupport.ts and driver.ts).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

import { check, expandHome as expand, hasCli, readJsonText } from "./common.mjs";

const DRIVERS = { claudeAgent: "claude", codex: "codex", antigravity: "antigravity", kiro: "kiro" };
const HARNESSES = {
  claude: { env: "CLAUDE_CONFIG_DIR", home: ".claude", cli: "claude" },
  codex: { env: "CODEX_HOME", home: ".codex", cli: "codex" },
  kiro: { env: "KIRO_HOME", home: ".kiro", cli: "kiro-cli" },
};

// T3 keeps its state in `${T3CODE_HOME:-~/.t3}/userdata` (apps/server os-jank.ts and config.ts).
export function t3SettingsPath(env, home) {
  const base = env.T3CODE_HOME?.trim() ? resolve(expand(env.T3CODE_HOME.trim(), home)) : join(home, ".t3");
  return join(base, "userdata", "settings.json");
}

export function readT3Settings(path) {
  // Match T3's deriveProviderInstanceConfigMap. A custom id does not
  // replace a built-in instance of the same driver.
  const defaults = { claudeAgent: { driver: "claudeAgent" }, codex: { driver: "codex" }, opencode: { driver: "opencode" } };
  try {
    const settings = JSON.parse(readJsonText(path));
    const instances = settings.providerInstances ?? {};
    for (const [id, instance] of Object.entries({ ...defaults, antigravity: { driver: "antigravity" } })) instances[id] ??= instance;
    return { instances, overrides: settings.projectSettingsOverrides ?? {} };
  } catch (err) {
    // JSON.parse's message quotes the text around the fault, which can hold a token.
    return { instances: defaults, overrides: {}, error: err.code === "ENOENT" ? "not found" : err instanceof SyntaxError ? "invalid JSON" : err.message };
  }
}

// T3 names an Antigravity instance's profile by the SHA-256 of its ID
// (apps/server antigravityAuthSupport.ts resolveAntigravityInstanceDirectories).
export const antigravityProfile = (settingsPath, id) =>
  join(dirname(settingsPath), "providers", "antigravity", createHash("sha256").update(id).digest("hex"));

const trimmed = (text) => text?.trim() || undefined;
const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));

export const samePath = (path, expected) => !!path && real(path) === real(expected);

// kiro-cli collapses `.` and `..`, then resolves symlinks, before it compares
// the paths, and logs "ignoring KIRO_HOME" when it falls back to ~/.kiro.
function kiroHome(value, home) {
  const dir = trimmed(value);
  const fallback = join(home, HARNESSES.kiro.home);
  if (!dir) return { dir: fallback };
  if (!isAbsolute(dir) || join(real(home), sep).startsWith(join(real(resolve(dir)), sep))) return { dir: fallback };
  return { dir: resolve(dir) };
}

// T3 keeps a secret variable's value out of settings.json and resolves it only
// to start the CLI (apps/server/src/serverSettings.ts persistSettingsSecrets).
function kiroInstanceHome(instance, home, inherited) {
  const variable = (instance.environment ?? []).findLast((v) => v.name === HARNESSES.kiro.env);
  if (variable?.secret || variable?.sensitive || variable?.valueRedacted === true) return { secret: true };
  const bin = trimmed(instance.config?.binaryPath);
  return { ...kiroHome(variable ? variable.value : inherited, home), bin: bin && expand(bin, home) };
}

function instanceHome(instance, harness, home, inherited) {
  if (harness === "kiro") return kiroInstanceHome(instance, home, inherited);
  const config = instance.config ?? {};
  const variable = (instance.environment ?? []).findLast((v) => v.name === HARNESSES[harness].env);
  if (!trimmed(config.homePath) && (variable?.secret || variable?.valueRedacted || variable?.sensitive)) return { secret: true };
  const dir = trimmed(config.homePath) ?? trimmed(variable?.value);
  const bin = trimmed(config.binaryPath);
  const shadow = trimmed(config.shadowHomePath);
  return {
    dir: dir ? resolve(expand(dir, home)) : join(home, HARNESSES[harness].home),
    bin: bin && expand(bin, home),
    shadow: shadow && resolve(expand(shadow, home)),
  };
}

function settingsHomes({ instances, overrides }, settingsPath, home, inherited) {
  const found = [];
  for (const [id, instance] of Object.entries(instances)) {
    const harness = DRIVERS[instance.driver];
    if (!harness) continue;
    const disabled = instance.enabled === false || instance.config?.enabled === false;
    const from = `T3 instance ${id}${disabled ? " (disabled)" : ""}`;
    const at = harness === "antigravity" ? { dir: antigravityProfile(settingsPath, id) } : instanceHome(instance, harness, home, inherited);
    found.push({ harness, from, ...at });
  }
  // T3's built-in kiro instance runs unconfigured wherever a project turns it
  // on (apps/server ProviderInstanceRegistryHydration.ts deriveProviderInstanceConfigMap).
  if (!("kiro" in instances) && Object.values(overrides).some((project) => project?.providerInstances?.kiro?.enabled === true)) {
    found.push({ harness: "kiro", from: "T3 instance kiro (on in a project)", ...kiroHome(inherited, home) });
  }
  return found;
}

// Returns `{ homes, settings }`. A home is `{ harness, dir, from, bin }`:
// `from` lists where it was found, and `bin` is the CLI T3 runs for it, or
// null for an Antigravity profile, which the installer writes without one.
export function discoverHomes({ env, home, claudeHomes = [], codexHomes = [], kiroHomes = [], config }) {
  const homes = new Map();
  const add = ({ harness, dir, from, bin }) => {
    const key = `${harness}\0${real(dir)}`;
    const cli = HARNESSES[harness]?.cli ?? null;
    const entry = homes.get(key) ?? { harness, dir, from: [], bin: cli };
    entry.from.push(from);
    if (bin && entry.bin === cli) entry.bin = bin;
    homes.set(key, entry);
    return entry;
  };

  for (const harness of ["claude", "codex"]) add({ harness, dir: join(home, HARNESSES[harness].home), from: "default" });
  // Every OpenCode session reads one config folder, T3's included.
  const xdg = trimmed(env.XDG_CONFIG_HOME);
  add({ harness: "opencode", dir: join(xdg ? resolve(xdg) : join(home, ".config"), "opencode"), from: xdg ? "XDG_CONFIG_HOME" : "default", bin: "opencode" });

  const settingsPath = t3SettingsPath(env, home);
  const settings = config ?? readT3Settings(settingsPath);
  const found = settings.error ? [] : settingsHomes(settings, settingsPath, home, env[HARNESSES.kiro.env]);
  const secrets = found.filter((at) => at.secret).map(({ from, harness }) => ({ from, harness }));
  found.filter((at) => !at.secret).forEach(add);
  // A Codex shadow home is T3's auth overlay: its config.toml, plugins, and
  // skills are symlinks into the shared home, which is the one to install into.
  const shadows = new Set(found.map(({ shadow }) => shadow).filter(Boolean));
  for (const [harness, { env: variable }] of Object.entries(HARNESSES)) {
    const value = trimmed(env[variable]);
    if (!value) continue;
    const at = harness === "kiro" ? kiroHome(value, home) : { dir: resolve(value) };
    if (!shadows.has(at.dir)) add({ harness, from: variable, ...at });
  }
  for (const { shadow, dir, bin } of found) {
    if (!shadow || !existsSync(join(shadow, "config.toml"))) continue;
    const distinct = (part) => {
      const path = join(shadow, part);
      const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? resolve(shadow, readlinkSync(path)) : path;
      return real(target) !== real(join(dir, part));
    };
    const configPrivate = distinct("config.toml");
    const pluginsPrivate = distinct("plugins");
    if (configPrivate || pluginsPrivate) {
      const entry = add({ harness: "codex", dir: shadow, from: "distinct shadow", bin });
      if (configPrivate !== pluginsPrivate) entry.partialShadow = dir;
    }
  }
  const flagged = { claude: claudeHomes, codex: codexHomes, kiro: kiroHomes };
  for (const [harness, dirs] of Object.entries(flagged)) {
    for (const dir of dirs) add({ harness, dir: resolve(expand(dir, home)), from: `--${harness}-home` });
  }

  const shared = join(home, ".kiro");
  const stat = lstatSync(shared, { throwIfNoEntry: false });
  if (stat) {
    // A dangling link can become live when we create the private home.
    const dir = stat.isSymbolicLink() ? resolve(home, readlinkSync(shared)) : shared;
    add({ harness: "kiro", dir, from: "standalone" });
  }

  const counted = settings.error ? 0 : Object.values(settings.instances).filter((instance) => DRIVERS[instance.driver] || instance.driver === "opencode").length;
  return { homes: [...homes.values()], settings: { path: settingsPath, instances: counted, error: settings.error, secrets } };
}

function optionalLaunch(id, instance, overrides, home) {
  const projectEnabled = Object.values(overrides).some((o) => o?.providerInstances?.[id]?.enabled === true);
  const config = instance.config ?? {};
  const defaultOff = id === "opencode" || id === "kiro";
  const disabled = instance.enabled === false || config.enabled === false ||
    (defaultOff && instance.enabled == null && config.enabled == null);
  if (disabled && !projectEnabled) return true;
  if (instance.driver === "codex" && config.setupMode === "managed") return false;
  const bin = trimmed(config.binaryPath) ?? (instance.driver === "opencode" ? "opencode" : HARNESSES[DRIVERS[instance.driver]]?.cli);
  return !bin || !hasCli(expand(bin, home));
}

// A named home can still be the shell's home. Accept only the dedicated
// per-instance directory and reject links back into shared discovery.
export function privateKiroHomes({ instances, overrides }, env, home, data, homes) {
  const checks = [];
  const configured = Object.entries(instances).filter(([, i]) => i.driver === "kiro");
  if (!("kiro" in instances) && Object.values(overrides).some((o) => o?.providerInstances?.kiro?.enabled)) configured.push(["kiro", { driver: "kiro" }]);
  for (const [id, instance] of configured) {
    const key = /^[a-zA-Z0-9_-]+$/.test(id) ? id : createHash("sha256").update(id).digest("hex");
    const dir = join(data, "kiro", key);
    const warn = optionalLaunch(id, instance, overrides, home);
    const configuredDir = kiroInstanceHome(instance, home).dir;
    const target = homes.find((h) => h.harness === "kiro" && h.dir === dir);
    const linked = [dirname(dir), dir, join(dir, "hooks"), join(dir, "skills")].some((p) => lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());
    if (target?.from.includes("standalone")) {
      checks.push(check("launch", false, `kiro ${id} shares its home with standalone Kiro`,
        `Separate ${join(home, ".kiro")} from ${dir}, then rerun update.`, warn));
    } else if (target && configuredDir === dir &&
        !linked && !target.from.includes("KIRO_HOME") && (!env.KIRO_HOME || real(env.KIRO_HOME) !== real(dir))) {
      target.private = true;
    } else {
      checks.push(check("launch", false, `kiro ${id} needs a private home`,
        `Set KIRO_HOME=${dir} only in the environment for ${id}. Turn Sensitive off and re-enter this path. A separate login may be needed. Rerun update.`, warn));
    }
  }
  return checks;
}

export function launchChecks({ instances, overrides }, env, home, data) {
  const checks = [];
  for (const [id, instance] of Object.entries(instances)) {
    const { driver } = instance;
    const config = instance.config ?? {};
    const warn = optionalLaunch(id, instance, overrides, home);
    const variable = (key) => (instance.environment ?? []).findLast((v) => v.name === key);
    const secret = (v) => v?.secret || v?.valueRedacted || v?.sensitive;
    function requireSetting(ok, line, field, hidden) {
      const detail = `${driver} ${id} ${field}`;
      const plain = field.startsWith("environment") || hidden;
      const fix = hidden ? `For ${id}, turn Sensitive off and re-enter ${line}.`
        : `Add ${line} to ${field} for ${id}.` + (plain ? " Turn Sensitive off for this variable." : "");
      checks.push(check("launch", !!ok, hidden ? `${detail} unchecked (secret)` : detail, fix, !ok && warn));
    }
    if (driver === "claudeAgent") {
      const name = "CLAUDE_CODE_PLUGIN_DIRS";
      const entry = variable(name);
      const path = join(data, "plugin");
      const hidden = secret(entry);
      const set = !hidden && entry?.value?.split(delimiter).includes(path);
      requireSetting(set, name + "=" + path, entry ? `environment (append the path with ${delimiter})` : "environment", hidden);
    }
    if (driver === "opencode") {
      const expected = join(data, "opencode.json");
      const entry = variable("OPENCODE_CONFIG");
      const inherited = entry ? entry.value : env.OPENCODE_CONFIG;
      if (config.serverUrl?.trim()) {
        checks.push(check("launch", false, `${id} external server unchecked`, `Use a dedicated server for ${id}, or clear serverUrl and add OPENCODE_CONFIG=${expected} to its environment with Sensitive off.`, warn));
      } else {
        const conflict = inherited && inherited !== expected;
        const field = conflict ? "environment after merging the existing provider settings into the base OpenCode config" : "environment";
        requireSetting(!secret(entry) && entry?.value === expected, "OPENCODE_CONFIG=" + expected, field, secret(entry));
      }
    }
    if (driver === "codex") {
      if (config.setupMode === "managed") {
        checks.push(check("launch", false, `codex ${id} is managed by T3 and ignores launch arguments`, "Use an existing Codex installation for this instance.", warn));
        continue;
      }
      const name = "T3CODE_CODEX_LAUNCH_ARGS";
      const entry = variable(name);
      const hidden = secret(entry);
      const override = entry?.value?.trim();
      const args = override || config.launchArgs || "";
      const matches = [...args.matchAll(/(?:^|\s)(?:-c|--config)(?:\s+|=)["']?plugins\."?t3-pstack@t3-pstack"?\.enabled=(true|false)["']?(?=\s|$)/g)];
      requireSetting(!hidden && matches.at(-1)?.[1] === "true", (hidden ? name + "=" : "") + "-c plugins.t3-pstack@t3-pstack.enabled=true", override || hidden ? name : "launch arguments", hidden);
    }
  }
  return checks;
}
