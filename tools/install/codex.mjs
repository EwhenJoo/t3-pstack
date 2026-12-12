// Codex: the marketplace plugin in one CODEX_HOME, and trust for its hook.
// Codex runs a plugin hook only once `hooks.state."<key>".trusted_hash` in
// config.toml matches the hook's entry. Its TUI asks for that trust, but
// `codex app-server`, which T3 runs, never does. So the installer trusts the
// hook the way the TUI does, through the app-server, with the hash Codex
// reports, on every install and update, once its hooks file is the one
// tools/frozen-hooks.json pins. Only the hooks file is pinned, not the script
// its command runs. Codex's own trust covers the entry alone, and the script
// changes with each release, so the marketplace source check is what vouches
// for the script.
//
// Codex 0.164 and later also tie that trust to every file in the plugin, so a
// release that Codex's own marketplace auto-upgrade installs turns the hook
// off. So the installer pins a Git marketplace to this release's tag, and only
// the installer, which trusts the hook again, moves it.
import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, rmSync, openSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { hookDigest } from "../plugin.mjs";
import {
  check,
  codexSource,
  installHint,
  launch,
  MARKETPLACE,
  marketplaceCheck,
  neutralCwd,
  PLUGIN_ID,
  pluginIntact,
  preserveExtras,
  replaceTree,
  runCli,
  sameNameCheck,
  sameNameSkill,
  treeDigest,
  trustedOnly,
  updated,
} from "./common.mjs";

const REQUEST_TIMEOUT = 60_000;

// A JSON-RPC client over `codex app-server` stdio.
export class AppServer {
  static async start(home, args = []) {
    const server = new AppServer(home, args);
    await server.request("initialize", { clientInfo: { name: "t3-pstack-installer", version: "1" } });
    server.proc.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
    return server;
  }

  constructor(home, args) {
    const run = launch(home.bin, ["app-server", ...args]);
    this.proc = spawn(run.file, run.args, {
      ...run.options,
      cwd: neutralCwd(),
      env: { ...process.env, CODEX_HOME: home.dir },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.nextId = 0;
    this.pending = new Map();
    this.notifications = [];
    const failAll = (err) => {
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(err);
      }
      this.pending.clear();
    };
    this.proc.on("error", failAll);
    this.proc.stdin.on("error", failAll);
    this.proc.on("exit", (code) => failAll(new Error(`codex app-server exited with ${code}`)));
    let buffer = "";
    this.proc.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        let message;
        try {
          message = line ? JSON.parse(line) : {};
        } catch {
          // Not quoted: the line could hold anything the server printed.
          failAll(new Error("codex app-server printed a line that is not JSON-RPC"));
          this.close();
          return;
        }
        if (message.method) this.notifications.push(message);
        const waiter = this.pending.get(message.id);
        if (!waiter || message.method) continue;
        this.pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(`${waiter.method}: ${JSON.stringify(message.error)}`));
        else waiter.resolve(message.result);
      }
    });
  }

  request(method, params) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no reply from codex app-server in ${REQUEST_TIMEOUT / 1000}s`));
      }, REQUEST_TIMEOUT);
      this.pending.set(id, { resolve, reject, method, timer });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  // On Windows the process may be cmd.exe running npm's shim, and killing it
  // leaves the server it started; closing stdin ends that server too.
  close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

async function withServer(home, use, args) {
  const server = await AppServer.start(home, args);
  try {
    return await use(server);
  } finally {
    server.close();
  }
}

// Codex keeps one cache directory per installed version and removes the old
// one when it installs another.
const cacheDir = (dir) => join(dir, "plugins/cache", MARKETPLACE, PLUGIN_ID.split("@")[0]);
function installedVersions(dir) {
  const cache = cacheDir(dir);
  return existsSync(cache) ? readdirSync(cache).filter((name) => !name.startsWith(".")) : [];
}

const marketplaceSources = (config) => (config.marketplaces?.[MARKETPLACE] ? [codexSource(config.marketplaces[MARKETPLACE])] : []);

async function pluginState(server, dir, skills) {
  const { config } = await server.request("config/read", {});
  const { marketplaces = [] } = await server.request("plugin/list", {});
  const plugin = marketplaces.flatMap((m) => m.plugins ?? []).find((p) => p.id === PLUGIN_ID);
  const versions = installedVersions(dir);
  return {
    marketplace: config.marketplaces?.[MARKETPLACE],
    sources: marketplaceSources(config),
    installed: plugin?.installed === true,
    enabled: plugin?.enabled === true,
    versions,
    intact: versions.length === 1 && pluginIntact(join(cacheDir(dir), versions[0]), ".codex-plugin/plugin.json", skills),
  };
}

async function pluginHooks(server) {
  const { data } = await server.request("hooks/list", {});
  return data.flatMap((entry) => entry.hooks).filter((hook) => hook.pluginId === PLUGIN_ID);
}

// Codex trusts a plugin hook with a hash of every file in the plugin. When it
// cannot hash them, as with a symlink in the plugin, it lists no hook and
// says why in a warning that names the plugin's real path.
async function pluginHookWarnings(server, dir) {
  if (!existsSync(cacheDir(dir))) return [];
  const cache = realpathSync(cacheDir(dir));
  const { data } = await server.request("hooks/list", {});
  return data.flatMap((entry) => entry.warnings ?? []).filter((warning) => warning.includes(cache));
}

// A file's text, read once without following a symlink, or null when it is a
// symlink or not a regular file.
function readRegularFile(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null;
  } finally {
    closeSync(fd);
  }
}

// The listed hook is an entry of the hooks file the Codex manifest names, read
// at the pinned digest. Codex hashes the file when it lists it, so the listed
// event, matcher, and command must be an entry of that text, with the plugin
// root for ${CLAUDE_PLUGIN_ROOT}, or the hash Codex reports is of other text.
function isPinned(hook, pin) {
  const unix = (path) => path.replaceAll("\\", "/");
  if (!unix(hook.sourcePath).endsWith(`/${pin.path}`)) return false;
  const text = readRegularFile(hook.sourcePath);
  if (text === null || hookDigest(text) !== pin.sha256) return false;
  const root = hook.sourcePath.slice(0, -pin.path.length - 1);
  const entries = Object.entries(JSON.parse(text).hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) => group.hooks.map((entry) => ({ event, matcher: group.matcher ?? null, entry }))),
  );
  const expand = (line) => unix(line.replaceAll("${CLAUDE_PLUGIN_ROOT}", root));
  return entries.some(
    ({ event, matcher, entry }) =>
      event[0].toLowerCase() + event.slice(1) === hook.eventName &&
      matcher === hook.matcher &&
      [entry.command, entry.commandWindows].some((line) => line !== undefined && expand(line) === unix(hook.command)),
  );
}

// Codex plugin add always enables the plugin. Run it in an empty home on
// the cache filesystem, then publish only the verified version directory.
function verified(path, { digest, version, codexHook }) {
  const root = join(path, version);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ||
      readdirSync(path).join() !== version || !lstatSync(root).isDirectory()) return false;
  if (treeDigest(root) !== digest) return false;
  const text = readRegularFile(join(root, codexHook.path));
  return text !== null && hookDigest(text) === codexHook.sha256;
}

function preserveCache(home, target, pluginRoot, steps) {
  if (!existsSync(target)) return;
  if (!lstatSync(target).isDirectory()) throw new Error(`Move the unrecognized cache at ${target} aside`);
  for (const version of readdirSync(target)) {
    preserveExtras(join(target, version), pluginRoot, join(home.dir, "plugins"), steps);
  }
}

function stage(home, marketplace, target, context, steps) {
  const plugins = join(home.dir, "plugins");
  mkdirSync(plugins, { recursive: true });
  const dir = mkdtempSync(join(plugins, ".t3-pstack-"));
  const plugin = (...args) => runCli(home.bin, ["plugin", ...args], { CODEX_HOME: dir });
  try {
    const ref = marketplace.source_type === "git" ? ["--ref", "v" + context.version] : [];
    plugin("marketplace", "add", marketplace.source, ...ref);
    plugin("add", PLUGIN_ID);
    if (!verified(cacheDir(dir), context)) throw new Error(`staged Codex plugin differs from the verified release ${context.version} or its pinned hook`);
    mkdirSync(dirname(target), { recursive: true });
    preserveCache(home, target, context.pluginRoot, steps);
    replaceTree(cacheDir(dir), target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function installCodex(home, context) {
  const { source, trusted, version, skills, codexHook } = context;
  const steps = [];
  const plugin = (...args) => runCli(home.bin, ["plugin", ...args], { CODEX_HOME: home.dir });
  const state = () => withServer(home, (server) => pluginState(server, home.dir, skills));
  mkdirSync(home.dir, { recursive: true });
  const tag = `v${version}`;
  let before = await state();
  if (!before.sources.length) {
    plugin("marketplace", "add", source.arg, ...(source.local ? [] : ["--ref", tag]));
    steps.push(`added the ${MARKETPLACE} marketplace from ${source.arg}`);
    before = await state();
  }
  if (!trustedOnly(before.sources, trusted)) return steps;
  steps.push(...await withServer(home, (server) => turnOff(server, trusted)));
  const active = cacheDir(home.dir);
  if (before.marketplace.source_type === "git" && before.marketplace.ref !== tag) {
    steps.push(...await pinMarketplace(home, trusted, tag, () => plugin("marketplace", "upgrade", MARKETPLACE)));
    if ((await state()).marketplace?.ref !== tag) return steps;
  }
  if (!verified(active, context)) {
    const versions = existsSync(active) ? readdirSync(active) : [];
    stage(home, before.marketplace, active, context, steps);
    steps.push(!versions.length ? `installed ${version}` : versions.join() !== version
      ? updated(versions.join(), version, version) : `reinstalled ${version}, whose files were missing or changed`);
  }
  steps.push(...await withServer(home, (server) => trustHooks(server, trusted, codexHook, active, context), enableArgs));
  return steps;
}

// Codex's auto-upgrade moves a Git marketplace only when the hash `git
// ls-remote` reports for its ref differs from the commit it installed, so a
// lightweight tag, as each release's is, holds it. The ref is written before
// `upgrade` makes Codex fetch it, so an app-server that starts in between,
// such as the installer's own, fetches the tag too. A source without the tag, such as a
// fork that never pushed it, gets its old ref back and updates as before.
async function pinMarketplace(home, trusted, tag, upgrade) {
  const keyPath = `marketplaces.${MARKETPLACE}.ref`;
  const pinned = await withServer(home, async (server) => {
    const { config, layers } = await server.request("config/read", { includeLayers: true });
    if (!trustedOnly(marketplaceSources(config), trusted)) return null;
    const user = layers.find((layer) => layer.name.type === "user");
    const written = await server.request("config/value/write", { keyPath, value: tag, mergeStrategy: "replace", expectedVersion: user.version });
    return { was: config.marketplaces[MARKETPLACE].ref ?? null, version: written.version };
  });
  if (!pinned) return [];
  try {
    upgrade();
  } catch (err) {
    await withServer(home, (server) =>
      server.request("config/value/write", { keyPath, value: pinned.was, mergeStrategy: "replace", expectedVersion: pinned.version }),
    );
    const stays = pinned.was ? `on ${pinned.was}` : "unpinned";
    return [`Codex could not fetch ${tag}, so the marketplace stays ${stays} (${err.message.split("\n")[0]})`];
  }
  return [`pinned the marketplace to ${tag} (was ${pinned.was ?? "unpinned"})`];
}

// A local directory is read in place and has no tag to pin.
export function pinCheck(marketplace, tag, hint) {
  if (marketplace?.source_type === "local") return check("marketplace pin", true, "none, since a local directory has no tag");
  const ref = marketplace?.ref;
  return check("marketplace pin", ref === tag, !marketplace ? "no marketplace" : ref === tag ? tag : `${ref ?? "none"}, expected ${tag}`, hint);
}

// One app-server session checks the marketplace source, lists the hooks, and
// writes the trust. The write names the config version the source check read,
// so Codex refuses it when config.toml changed in between. A config write
// also makes Codex read the hooks files again, so the listing after it shows
// a hooks file that changed since the check, and then the trust is taken
// back. `upsert`: `replace` would drop the user's other trusted hooks. An
// entry from any other hooks file stays untrusted, and doctor names it.
async function trustHooks(server, trusted, pin, active, context) {
  const { config, layers } = await server.request("config/read", { includeLayers: true });
  if (!trustedOnly(marketplaceSources(config), trusted)) return [];
  const user = layers.find((layer) => layer.name.type === "user");
  const pending = (await pluginHooks(server)).filter(
    (h) => (h.trustStatus === "untrusted" || h.trustStatus === "modified") && isPinned(h, pin),
  );
  if (!pending.length || !verified(active, context)) return [];
  await server.request("config/value/write", {
    keyPath: "hooks.state",
    mergeStrategy: "upsert",
    value: Object.fromEntries(pending.map((h) => [h.key, { trusted_hash: h.currentHash }])),
    expectedVersion: user.version,
  });
  const listed = new Map((await pluginHooks(server)).map((h) => [h.key, h]));
  const now = (h) => listed.get(h.key) ?? {};
  const same = (h) => now(h).command === h.command && now(h).currentHash === h.currentHash;
  const failed = pending.filter((h) => now(h).trustStatus !== "trusted" || !same(h));
  if (failed.length) {
    await server.request("config/value/write", { keyPath: "hooks.state", mergeStrategy: "replace", value: user.config.hooks?.state ?? null });
    const status = (h) => `${h.key} ${now(h).trustStatus ?? "unlisted"}${same(h) ? "" : " with another entry"}`;
    throw new Error(`Codex lists ${failed.map(status).join(", ")} after the trust write, so the installer took that trust back`);
  }
  return pending.map((h) => `trusted hook ${h.key} (was ${h.trustStatus})`);
}

export async function doctorCodex(home, { source, trusted, version, skills, codexHook }) {
  const hint = installHint(source);
  const plainView = await withServer(home, (server) => absent(server, home, hint, false));
  return withServer(home, async (server) => {
    const state = await pluginState(server, home.dir, skills);
    const hooks = await pluginHooks(server);
    const warnings = hooks.length ? [] : await pluginHookWarnings(server, home.dir);
    const listed = (await server.request("skills/list", { cwds: [neutralCwd()] })).data.flatMap((entry) => entry.skills);
    const named = listed.map((skill) => ({ path: skill.path, kind: sameNameSkill(skill.name, skill.path, skills) }));
    const plain = named.filter((s) => s.kind === "copy").map((s) => s.path);
    const others = named.filter((s) => s.kind === "other").map((s) => s.path);
    const few = (paths) => paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");
    const installed = state.versions.join(", ");
    const good = (h) => h.trustStatus === "trusted" && isPinned(h, codexHook);
    return [
      ...plainView,
      marketplaceCheck(state.sources, { source, trusted }, `remove it with \`CODEX_HOME=${home.dir} codex plugin marketplace remove ${MARKETPLACE}\``),
      pinCheck(state.marketplace, `v${version}`, hint),
      check(
        "installed",
        state.installed && installed === version && state.intact,
        !state.installed
          ? "not installed"
          : state.versions.length && installed !== version
            ? `${installed}, expected ${version}`
            : state.intact
              ? installed
              : `its files in ${join(cacheDir(home.dir), installed)} are missing`,
        hint,
      ),
      check("enabled", state.enabled, state.enabled ? "yes" : "no", hint),
      check(
        "session-start hook trusted",
        hooks.length > 0 && hooks.every(good),
        hooks.length
          ? hooks.map((h) => `${h.key} ${h.trustStatus}${isPinned(h, codexHook) ? "" : `, not from the ${codexHook.path} this release pins`}`).join("; ")
          : ["no t3-pstack hook listed", ...warnings.map((warning) => `Codex: ${warning}`)].join("; "),
        hooks.some((h) => h.trustStatus === "modified")
          ? `${hint}; Codex 0.164 and later turn the hook off whenever the plugin's files change, as each update does`
          : hint,
      ),
      check(
        "no plain copies of plugin skills",
        plain.length === 0,
        plain.length ? few(plain) : "none",
        "delete these copies, for example from ~/.agents/skills; the plugin ships the same skills",
      ),
      ...(others.length ? [sameNameCheck(few(others), "Codex")] : []),
    ];
  }, enableArgs);
}

export const enableArgs = ["-c", `plugins.${PLUGIN_ID}.enabled=true`];

async function turnOff(server, trusted) {
  const { config, layers } = await server.request("config/read", { includeLayers: true });
  const user = layers.find((layer) => layer.name.type === "user");
  if (!trustedOnly(marketplaceSources(config), trusted)) throw new Error("unverified Codex marketplace source");
  if (user.config.plugins?.[PLUGIN_ID]?.enabled === false) return [];
  await server.request("config/value/write", {
    keyPath: "plugins", mergeStrategy: "upsert",
    value: { [PLUGIN_ID]: { enabled: false } }, expectedVersion: user.version,
  });
  return ["disabled standalone discovery"];
}

async function absent(server, home, hint, off, skills) {
  const { config } = await server.request("config/read", {});
  const listed = (await server.request("skills/list", { cwds: [neutralCwd()] })).data.flatMap((entry) => entry.skills);
  const leak = listed.some((s) => s.name.startsWith("t3-pstack:")) || (await pluginHooks(server)).length > 0;
  const bad = config.plugins?.[PLUGIN_ID]?.enabled === true || (off && existsSync(cacheDir(home.dir)));
  const checks = [check(off ? "T3 off" : "standalone", !leak && !bad, leak || bad ? `${home.dir} still exposes ${PLUGIN_ID}` : "no plugin skills or hooks", hint)];
  if (off) {
    if (config.marketplaces?.[MARKETPLACE]?.source_type === "git") {
      checks.push(check("marketplace", false, `T3 can restore ${PLUGIN_ID} when the Git marketplace refreshes`,
        `review the plugins in ${MARKETPLACE} and its source in ${home.dir}, then ${hint}`));
    }
    for (const skill of listed) {
      const kind = sameNameSkill(skill.name, skill.path, skills);
      if (kind === "other") checks.push(sameNameCheck(skill.path, "Codex"));
      if (kind === "copy") {
        checks.push(check("plain skill", false, skill.path, "move this copy out of discovery"));
      }
    }
  }
  return checks;
}

export async function retireCodex(home, { trusted, hint, skills, pluginRoot }, write, steps = []) {
  if (!existsSync(home.dir)) return [];
  const active = cacheDir(home.dir);
  const { config } = await withServer(home, (server) => server.request("config/read", {}));
  const sources = marketplaceSources(config);
  const checks = [];
  if (config.plugins?.[PLUGIN_ID] || existsSync(active)) {
    if (!trustedOnly(sources, trusted)) {
      const problem = sources.length ? "unverified marketplace source" : "missing marketplace source";
      checks.push(check("marketplace", false, `${problem} for ${PLUGIN_ID} in ${home.dir}`,
        `review ${join(home.dir, "config.toml")} and pass the matching --source before removing it`));
    } else if (write) {
      preserveCache(home, active, pluginRoot, steps);
      runCli(home.bin, ["plugin", "remove", PLUGIN_ID], { CODEX_HOME: home.dir });
      steps.push(`removed ${PLUGIN_ID} from ${home.dir}`);
    } else if (config.plugins?.[PLUGIN_ID]) {
      checks.push(check("registration", false, `${PLUGIN_ID} can be restored by marketplace refresh`, hint));
    }
  }
  // A refresh under T3's launch override can reinstall a removed plugin.
  // Never run the off check with that override or remove a shared catalog.
  if (write && config.marketplaces?.[MARKETPLACE]?.source_type === "git" && trustedOnly(sources, trusted)) {
    const { marketplaces } = await withServer(home, (server) => server.request("plugin/list", {}));
    const plugins = marketplaces.find((m) => m.name === MARKETPLACE)?.plugins;
    if (plugins?.length === 1 && plugins[0].id === PLUGIN_ID) {
      runCli(home.bin, ["plugin", "marketplace", "remove", MARKETPLACE], { CODEX_HOME: home.dir });
      steps.push(`removed the ${MARKETPLACE} Git marketplace from ${home.dir}`);
    }
  }
  return [...checks, ...await withServer(home, (server) => absent(server, home, hint, true, skills))];
}
