// The installer end to end, with the real claude and codex CLIs, in a
// throwaway HOME that T3's settings file describes. Opt in with
// T3_PSTACK_E2E=1; it needs both CLIs and takes about a minute, and its Kiro
// suite runs when kiro-cli is on PATH. The model endpoint is a loopback fixture.
import { wired } from "./launch-fixture.mjs";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { codexModel, fixtureModel } from "./fixture-model.mjs";
import { AppServer } from "../tools/install/codex.mjs";
import { HOME_REPO, PLUGIN_ID, resolveCli } from "../tools/install/common.mjs";
import { hookDigest } from "../tools/plugin.mjs";
import { t3Env } from "./session-hook-hosts.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/.claude-plugin/plugin.json"), "utf8")).version;
const ROUTING = "You have t3-pstack, pstack for T3 Code.";
const SHEET = "# budget: large (xhigh)\nbug-fix: inherit-parent\nsession hook: on\n";

let root;
let home;
const saved = {};
// The hook routes only in a session T3 started, which these variables mark, so
// a run inside T3 must not leak them into the CLIs.
const T3_MARKERS = ["T3CODE_THREAD_ID", "T3_ACP_MCP_ENDPOINT", "CLAUDE_CODE_ENTRYPOINT", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "GEMINI_HOME"];
const ISOLATED = ["CLAUDE_CODE_PLUGIN_DIRS", "T3CODE_CODEX_LAUNCH_ARGS", "XDG_DATA_HOME", "XDG_STATE_HOME", "OPENCODE_CONFIG", "HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "KIRO_HOME", "T3CODE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "GIT_CONFIG_GLOBAL", ...T3_MARKERS];

function sh(bin, args, env = {}) {
  const r = spawnSync(bin, args, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
  expect(r.status, `${bin} ${args.join(" ")}\n${r.stdout}\n${r.stderr}`).toBe(0);
  return r.stdout;
}

// `source` null runs with no --source, as a user does.
function installer(command, source = repoRoot, ...args) {
  const r = spawnSync("node", [join(repoRoot, "tools/install.mjs"), command, ...(source ? ["--source", source] : []), ...args, "--json"], {
    cwd: root,
    env: process.env,
    encoding: "utf8",
  });
  return { status: r.status, report: JSON.parse(r.stdout) };
}

const row = (report, dir) => report.homes.find((h) => h.dir === join(home, dir));
const failing = (checks) => checks.filter((c) => !c.ok && !c.warn).map((c) => `${c.name}: ${c.detail}`);
const HOOK = "t3-pstack@t3-pstack:hooks/codex-hooks.json:session_start:0:0";

// The plugin as a marketplace of its own, outside this checkout.
function pluginCopy(dir) {
  for (const path of [".claude-plugin", ".agents", "plugins", "tools/frozen-hooks.json"]) {
    cpSync(join(repoRoot, path), join(dir, path), { recursive: true, filter: (src) => !src.includes("node_modules") });
  }
  return dir;
}
const edit = (path, from, to) => writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
const MANIFESTS = [".claude-plugin/marketplace.json", "plugins/pstack/.claude-plugin/plugin.json", "plugins/pstack/.codex-plugin/plugin.json", "plugins/pstack/.antigravity-plugin/plugin.json"];
const bump = (dir, from, to) => MANIFESTS.forEach((file) => edit(join(dir, file), `"version": "${from}"`, `"version": "${to}"`));

async function until(done, ms) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await new Promise((r) => setTimeout(r, 200))) {
    if (done()) return true;
  }
  return false;
}

// A T3-shaped Codex session: thread/start, then one turn. SessionStart runs
// at the first turn, before the model call. The app server inherits this
// process's environment, so T3's marker is set only while it starts; `t3`
// false starts it as a plain terminal would.
async function probe(codexHome, { t3 = true } = {}) {
  if (t3) Object.assign(process.env, t3Env.codex);
  const requests = [];
  const model = fixtureModel("codex", requests);
  let server;
  try {
    server = await AppServer.start({ dir: codexHome, bin: "codex" }, [...codexModel(model.port), ...(t3 ? ["-c", "plugins.t3-pstack@t3-pstack.enabled=true"] : [])]);
  } finally {
    for (const name of Object.keys(t3Env.codex)) delete process.env[name];
  }
  try {
    const { thread } = await server.request("thread/start", { cwd: root, approvalPolicy: "never", sandbox: "read-only" });
    await server.request("turn/start", { threadId: thread.id, input: [{ type: "text", text: "ping" }] });
    expect(await until(() => server.notifications.some((m) => m.method === "turn/completed"), 90_000), "turn completed").toBe(true);
    expect(requests.length).toBeGreaterThan(0);
    const rollout = readFileSync(thread.path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const developer = rollout
      .filter((item) => item.payload?.type === "message" && item.payload.role === "developer")
      .flatMap((item) => item.payload.content.map((part) => part.text ?? ""));
    return {
      hookEvents: server.notifications.filter((m) => m.method.startsWith("hook/")).map((m) => m.method),
      routedMessages: developer.filter((text) => text.includes(ROUTING)).length,
      rollout: thread.path,
    };
  } finally {
    server.close();
    model.stop(true);
  }
}

// Every config file in every home, and the sheet, by content.
function snapshot() {
  const out = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["cache", "marketplaces", ".tmp", "sessions", "log", "skills", "shell_snapshots"].includes(entry.name)) walk(path);
      } else if (/\.(json|toml|md)$/.test(entry.name)) {
        out[relative(home, path)] = entry.isSymbolicLink()
          ? `-> ${readlinkSync(path)}`
          : createHash("sha256").update(readFileSync(path)).digest("hex");
      }
    }
  };
  walk(home);
  return out;
}

const enabled = process.env.T3_PSTACK_E2E === "1";

// A fresh HOME per suite, with T3's settings listing `providerInstances`.
function isolate(providerInstances) {
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "t3-pstack-e2e-")));
    home = join(root, "home");
    for (const name of ISOLATED) saved[name] = process.env[name];
    for (const name of ISOLATED) delete process.env[name];
    Object.assign(process.env, { HOME: home, GIT_CONFIG_GLOBAL: "/dev/null" });
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    for (const instance of Object.values(providerInstances)) {
      if (instance.driver === "claudeAgent") instance.environment = [{ name: "CLAUDE_CODE_PLUGIN_DIRS", value: join(home, ".local/share/t3-pstack/plugin") }];
      if (instance.driver === "codex") instance.config.launchArgs = "-c plugins.t3-pstack@t3-pstack.enabled=true";
    }
    writeFileSync(join(home, ".t3/userdata/settings.json"), JSON.stringify({ providerInstances: { ...wired(home), ...providerInstances } }));
  });

  afterAll(() => {
    for (const name of ISOLATED) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(root, { recursive: true, force: true });
  });
}

describe.skipIf(!enabled)("the installer, end to end", () => {
  isolate({
    claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "claude", homePath: "" } },
    claude_pool: { driver: "claudeAgent", enabled: true, config: { homePath: "~/.claude-pool" } },
    codex: { driver: "codex", enabled: true, config: { binaryPath: "codex", homePath: "" } },
    codex_work: { driver: "codex", enabled: false, config: { homePath: "~/.codex-work" } },
  });

  test("before: a hand-installed Codex home never runs the hook, and doctor says so", async () => {
    // The pre-installer README way, and the released per-home sheet.
    const codexHome = join(home, ".codex");
    mkdirSync(codexHome, { recursive: true });
    sh("codex", ["plugin", "marketplace", "add", repoRoot], { CODEX_HOME: codexHome });
    sh("codex", ["plugin", "add", "t3-pstack@t3-pstack"], { CODEX_HOME: codexHome });
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(join(home, ".claude/t3-pstack-models.md"), SHEET);
    symlinkSync(join(home, ".claude/t3-pstack-models.md"), join(codexHome, "t3-pstack-models.md"));

    // A second Claude home with a stale project-scope record for the home folder.
    const pool = join(home, ".claude-pool");
    mkdirSync(pool, { recursive: true });
    sh("claude", ["plugin", "marketplace", "add", repoRoot], { CLAUDE_CONFIG_DIR: pool });
    sh("claude", ["plugin", "install", "t3-pstack@t3-pstack", "--scope", "user"], { CLAUDE_CONFIG_DIR: pool });
    const before = await probe(codexHome);
    console.log("before:", JSON.stringify(before));
    expect(before.hookEvents).toEqual([]);
    expect(before.routedMessages).toBe(0);

    const { status, report } = installer("doctor");
    expect(status).toBe(1);
    expect(failing(row(report, ".codex").checks)).toContain(`session-start hook trusted: ${HOOK} untrusted`);
    expect(failing(row(report, ".claude-pool").checks).join()).toContain("legacy install");
    expect(failing(row(report, ".codex-work").checks)).toEqual(["installed: the home does not exist"]);
    expect(failing(report.sheet.checks)).toEqual([
      `machine sheet: missing; ${join(home, ".claude/t3-pstack-models.md")}, ${join(home, ".codex/t3-pstack-models.md")} not moved yet`,
    ]);
  }, 300_000);

  test("install: every home converges, the hook is trusted, and its routing text reaches the rollout", async () => {
    const { status, report } = installer("install");
    console.log("install:", JSON.stringify(report.homes.map(({ dir, steps }) => ({ dir, steps })).concat(report.sheet.steps)));
    expect(failing([...report.homes.flatMap((h) => h.checks), ...report.sheet.checks])).toEqual([]);
    expect(status).toBe(0);
    for (const dir of [".codex", ".codex-work"]) {
      expect(readFileSync(join(home, dir, "config.toml"), "utf8")).toContain("enabled = false");
    }
    expect(sh("claude", ["plugin", "list", "--json"], { CLAUDE_CONFIG_DIR: join(home, ".claude-pool") })).not.toContain("t3-pstack");
    expect(report.sheet.steps).toEqual([
      `moved the sheet from ${join(home, ".claude/t3-pstack-models.md")}`,
      `linked ${join(home, ".claude/t3-pstack-models.md")} to it`,
      `linked ${join(home, ".claude-pool/t3-pstack-models.md")} to it`,
      `linked ${join(home, ".codex-work/t3-pstack-models.md")} to it`,
    ]);
    expect(readFileSync(join(home, ".config/t3-pstack/models.md"), "utf8")).toBe(SHEET);

    const after = await probe(join(home, ".codex"));
    console.log("after:", JSON.stringify(after));
    expect(after.hookEvents).toEqual(["hook/started", "hook/completed"]);
    expect(after.routedMessages).toBe(1);

  }, 300_000);

  test("a standalone app-server never starts the plugin hook", async () => {
    const codex = await probe(join(home, ".codex"), { t3: false });
    expect(codex.hookEvents).toEqual([]);
    expect(codex.routedMessages).toBe(0);
  }, 300_000);

  test("a second install changes nothing, and doctor passes", () => {
    const before = snapshot();
    const { status, report } = installer("update");
    expect(status).toBe(0);
    expect([...report.homes.flatMap((h) => h.steps), ...report.sheet.steps]).toEqual([]);
    expect(snapshot()).toEqual(before);
    console.log(`rerun: ${Object.keys(before).length} config files unchanged`);
    expect(installer("doctor").status).toBe(0);
    expect(existsSync(join(home, ".codex-work/config.toml"))).toBe(true);
  }, 300_000);

  test("update repairs missing files and retires a standalone re-enable", () => {
    const codexCache = join(home, ".codex/plugins/cache/t3-pstack/t3-pstack", version);
    rmSync(join(codexCache, "skills/how"), { recursive: true });
    const skill = join(home, ".local/share/t3-pstack/plugin/skills/why/SKILL.md");
    rmSync(skill);
    edit(join(home, ".codex-work/config.toml"), "enabled = false", "enabled = true");
    const doctor = installer("doctor");
    expect(doctor.status).toBe(1);
    expect(failing(row(doctor.report, ".codex").checks)).toContain(`installed: its files in ${codexCache} are missing`);
    expect(failing(row(doctor.report, ".codex-work").checks).join()).toContain("standalone");
    expect(installer("update").status).toBe(0);
    expect(existsSync(skill)).toBe(true);
    expect(existsSync(join(codexCache, "skills/how/SKILL.md"))).toBe(true);
    expect(readFileSync(join(home, ".codex-work/config.toml"), "utf8")).toContain("enabled = false");
  }, 300_000);

  test("doctor fails a plain copy of a plugin skill, and only warns on a user's own skill that shares a name", () => {
    mkdirSync(join(home, ".agents/skills/how"), { recursive: true });
    mkdirSync(join(home, ".agents/skills/why"), { recursive: true });
    writeFileSync(join(home, ".agents/skills/how/SKILL.md"), "---\nname: how\ndescription: My own notes on how things work.\n---\n");
    cpSync(join(repoRoot, "plugins/pstack/skills/why/SKILL.md"), join(home, ".agents/skills/why/SKILL.md"));
    const { status, report } = installer("doctor");
    const warned = (checks) => checks.filter((c) => c.warn).map((c) => `${c.name}: ${c.detail}`);
    expect(failing(row(report, ".codex").checks)).toEqual([`no plain copies of plugin skills: ${join(home, ".agents/skills/why/SKILL.md")}`]);
    expect(warned(row(report, ".codex").checks)).toEqual([`same-name skills: ${join(home, ".agents/skills/how/SKILL.md")} share a plugin skill's name, not its SKILL.md`]);
    expect(status).toBe(1);
    rmSync(join(home, ".agents/skills/why"), { recursive: true });
    expect(installer("doctor").status).toBe(0);
    rmSync(join(home, ".agents/skills/how"), { recursive: true });
  }, 300_000);

  test("a poteto-mode script leaves the installed plugin as released, so the hook still routes", async () => {
    const plugin = join(home, ".codex/plugins/cache/t3-pstack/t3-pstack", version);
    const files = () => readdirSync(plugin, { recursive: true }).sort();
    const before = files();
    const watch = spawnSync(join(plugin, "skills/poteto-mode/scripts/watch-pr/watch-pr"), ["--help"], { cwd: root, encoding: "utf8" });
    expect(watch.status, watch.stderr).toBe(0);
    expect(watch.stdout).toStartWith("Usage: watch-pr");
    expect(files()).toEqual(before);

    const after = await probe(join(home, ".codex"));
    expect(after.hookEvents).toEqual(["hook/started", "hook/completed"]);
    expect(after.routedMessages).toBe(1);
    expect(installer("doctor").status).toBe(0);
  }, 300_000);
});

describe.skipIf(!enabled)("the installer, on a t3-pstack marketplace from another source", () => {
  isolate({
    claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "claude", homePath: "" } },
    codex: { driver: "codex", enabled: true, config: { binaryPath: "codex", homePath: "" } },
    codex_dev: { driver: "codex", enabled: true, config: { homePath: "~/.codex-dev" } },
  });

  test("installs nothing from it, trusts none of its hooks, and doctor names the source", async () => {
    // A marketplace that calls itself t3-pstack, with a hook that leaves a mark.
    const counterfeit = pluginCopy(join(root, "counterfeit"));
    const marked = join(root, "hook-ran");
    edit(join(counterfeit, "plugins/pstack/hooks/codex-hooks.json"), /"command": "[^\n]*",\n/, `"command": "touch ${marked}",\n`);
    for (const [bin, dir, variable] of [["codex", ".codex", "CODEX_HOME"], ["claude", ".claude", "CLAUDE_CONFIG_DIR"]]) {
      mkdirSync(join(home, dir), { recursive: true });
      sh(bin, ["plugin", "marketplace", "add", counterfeit], { [variable]: join(home, dir) });
    }
    sh("codex", ["plugin", "add", "t3-pstack@t3-pstack"], { CODEX_HOME: join(home, ".codex") });

    const { status, report } = installer("install");
    expect(status).toBe(1);
    expect(row(report, ".codex").steps).toEqual([]);
    expect(row(report, ".claude").steps).toEqual([]);
    const foreign = `marketplace: ${counterfeit}, which is neither chhoumann/t3-pstack nor --source`;
    expect(failing(row(report, ".codex").checks)).toContain(foreign);
    expect(failing(row(report, ".claude").checks)).toContain(foreign);
    expect(row(report, ".codex-dev").steps).toContain(`trusted hook ${HOOK} (was untrusted)`);

    const after = await probe(join(home, ".codex"));
    expect(after.hookEvents).toEqual([]);
    expect(existsSync(marked)).toBe(false);
  }, 300_000);

  test("a later run without that --source reuses none of its marketplaces", () => {
    const before = snapshot();
    const { status, report } = installer("install", null);
    expect(status).toBe(1);
    expect(report.homes.flatMap((h) => h.steps)).toEqual([]);
    expect(failing(row(report, ".codex-dev").checks)).toEqual([
      `marketplace: ${repoRoot.replace(/\/$/, "")}, which is neither chhoumann/t3-pstack nor --source`,
    ]);
    expect(snapshot()).toEqual(before);
  }, 300_000);
});

describe.skipIf(!enabled)("the installer, on a release that changes the hook entry", () => {
  isolate({ codex: { driver: "codex", config: {} } });

  test("updates both homes, and trusts the changed hook once the release pins it", async () => {
    const source = pluginCopy(join(root, "source"));
    expect(installer("install", source).status).toBe(0);

    const next = "9.9.9";
    bump(source, version, next);
    const hooks = join(source, "plugins/pstack/hooks/codex-hooks.json");
    edit(hooks, "startup|resume|clear|compact", "startup|resume|compact|clear");

    const unpinned = installer("update", source);
    expect(unpinned.status).toBe(1);
    expect(failing(row(unpinned.report, ".codex").checks).join()).toContain("pinned hook");
    expect(readFileSync(join(home, ".codex/config.toml"), "utf8")).toContain("enabled = false");

    const pins = join(source, "tools/frozen-hooks.json");
    const pinned = JSON.parse(readFileSync(pins, "utf8"));
    pinned["plugins/pstack/hooks/codex-hooks.json"] = { sha256: hookDigest(readFileSync(hooks, "utf8")), changedIn: next };
    writeFileSync(pins, JSON.stringify(pinned, null, 2) + "\n");
    const { status, report } = installer("update", source);
    console.log("release:", JSON.stringify(report.homes.map(({ dir, steps }) => ({ dir: relative(home, dir), steps }))));
    expect(failing([...report.homes.flatMap((h) => h.checks), ...report.sheet.checks])).toEqual([]);
    expect(status).toBe(0);
    expect(row(report, ".claude").steps).toEqual([]);
    expect(row(report, ".codex").steps).toContain(`trusted hook ${HOOK} (was modified)`);
    const after = await probe(join(home, ".codex"));
    expect(after.hookEvents).toEqual(["hook/started", "hook/completed"]);
    expect(after.routedMessages).toBe(1);
  }, 300_000);
});

// Git marketplaces, served from repositories in the throwaway root: the global
// Git config sends each source's URL there. `claude` is off PATH, because
// Claude Code fetches a GitHub marketplace without that config and would reach
// github.com.
describe.skipIf(!enabled)("the installer, on Git marketplaces", () => {
  isolate({
    codex: { driver: "codex", enabled: true, config: { binaryPath: "codex", homePath: "" } },
    codex_unpinned: { driver: "codex", enabled: true, config: { homePath: "~/.codex-unpinned" } },
    codex_old: { driver: "codex", enabled: true, config: { homePath: "~/.codex-old" } },
  });
  const path = process.env.PATH;
  const tag = `v${version}`;
  const PINNED = [".codex", ".codex-unpinned", ".codex-old"];
  let origin;
  const git = (...args) => sh("git", ["-C", origin, "-c", "user.name=t3-pstack", "-c", "user.email=t3-pstack@example.test", ...args]);
  const codex = (dir, ...args) => sh("codex", args, { CODEX_HOME: join(home, dir) });
  const marketplace = (dir) => readFileSync(join(home, dir, "config.toml"), "utf8").match(/\[marketplaces\.t3-pstack\]\n[^[]*/)?.[0].trimEnd();
  const pinned = (source) => `[marketplaces.t3-pstack]\nsource_type = "git"\nsource = "${source}"\nref = "${tag}"`;
  const cached = (dir) => readdirSync(join(home, dir, "plugins/cache/t3-pstack/t3-pstack")).filter((name) => !name.startsWith("."));
  const pin = (report, dir) => row(report, dir).checks.find((c) => c.name === "marketplace pin");

  beforeAll(() => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const tool of ["codex", "node", "git"]) symlinkSync(resolveCli(tool), join(bin, tool));
    process.env.PATH = [bin, "/usr/bin", "/bin"].join(delimiter);

    origin = pluginCopy(join(root, "origin"));
    bump(origin, version, "0.0.1");
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "0.0.1");
    git("tag", "v0.0.1");
    bump(origin, "0.0.1", version);
    git("commit", "-qam", version);
    git("tag", tag);
    const untagged = join(root, "untagged");
    sh("git", ["clone", "-q", "--no-tags", origin, untagged]);
    const urls = [
      [origin, `https://github.com/${HOME_REPO}.git`],
      [origin, "https://github.com/someone/t3-pstack.git"],
      [origin, "https://git.example.test/t3-pstack.git"],
      [untagged, "https://github.com/someone/untagged.git"],
    ];
    writeFileSync(join(root, "gitconfig"), urls.map(([dir, url]) => `[url "file://${dir}"]\n\tinsteadOf = ${url}\n`).join(""));
    process.env.GIT_CONFIG_GLOBAL = join(root, "gitconfig");

    // Homes Codex's own CLI set up: one on main, as every earlier release left
    // it, and one pinned to an older tag.
    for (const [dir, ...ref] of [[".codex-unpinned"], [".codex-old", "--ref", "v0.0.1"]]) {
      mkdirSync(join(home, dir), { recursive: true });
      codex(dir, "plugin", "marketplace", "add", HOME_REPO, ...ref);
      codex(dir, "plugin", "add", PLUGIN_ID);
    }
  });

  afterAll(() => {
    process.env.PATH = path;
  });

  test("doctor fails a Codex home that is not pinned to this release's tag", () => {
    const { status, report } = installer("doctor", null);
    expect(status).toBe(1);
    expect(failing(row(report, ".codex-unpinned").checks).filter((c) => !c.startsWith("standalone"))).toEqual([
      `marketplace pin: none, expected ${tag}`,
      `session-start hook trusted: ${HOOK} untrusted`,
    ]);
    expect(failing(row(report, ".codex-old").checks).filter((c) => !c.startsWith("standalone"))).toEqual([
      `marketplace pin: v0.0.1, expected ${tag}`,
      `installed: 0.0.1, expected ${version}`,
      `session-start hook trusted: ${HOOK} untrusted`,
    ]);
    expect(pin(report, ".codex-unpinned").fix).toBe("rerun `npx -y github:chhoumann/t3-pstack install`");
  }, 300_000);

  test("install pins every Codex home to the release tag, and the hook routes", async () => {
    const { status, report } = installer("install", null);
    console.log("pin:", JSON.stringify(report.homes.map(({ dir, steps }) => ({ dir: relative(home, dir), steps }))));
    expect(failing(report.homes.flatMap((h) => h.checks))).toEqual([]);
    expect(status).toBe(0);
    for (const dir of PINNED) {
      expect(cached(dir)).toEqual([version]);
      expect(readFileSync(join(home, dir, "config.toml"), "utf8")).toContain("enabled = false");
    }
    for (const dir of PINNED) expect(marketplace(dir)).toBe(pinned(`https://github.com/${HOME_REPO}.git`));
    expect(pin(report, ".codex")).toEqual({ name: "marketplace pin", ok: true, detail: tag });

    const after = await probe(join(home, ".codex"));
    expect(after.hookEvents).toEqual(["hook/started", "hook/completed"]);
    expect(after.routedMessages).toBe(1);
  }, 300_000);

  test("a second install changes nothing", () => {
    const before = snapshot();
    const { status, report } = installer("update", null);
    expect(status).toBe(0);
    expect(report.homes.flatMap((h) => h.steps)).toEqual([]);
    expect(snapshot()).toEqual(before);
  }, 300_000);

  test("pins a GitHub or Git URL --source too, leaves a local directory unpinned, and leaves a source without the tag as it was", () => {
    const run = (source, dir) => installer("install", source, "--codex-home", join(home, dir));
    for (const [source, dir, url] of [
      ["someone/t3-pstack", ".codex-fork", "https://github.com/someone/t3-pstack.git"],
      ["https://git.example.test/t3-pstack.git", ".codex-url", "https://git.example.test/t3-pstack.git"],
    ]) {
      const { status, report } = run(source, dir);
      expect(status).toBe(0);
      expect(row(report, dir).steps).toEqual([
        `added the t3-pstack marketplace from ${source}`,
        "disabled standalone discovery",
        `installed ${version}`,
        `trusted hook ${HOOK} (was untrusted)`,
      ]);
      expect(marketplace(dir)).toBe(pinned(url));
      expect(row(report, ".codex").steps).toEqual([]);
    }

    const local = pluginCopy(join(root, "local"));
    const fromDir = run(local, ".codex-local");
    expect(fromDir.status).toBe(0);
    expect(row(fromDir.report, ".codex-local").steps).toEqual([`added the t3-pstack marketplace from ${local}`, "disabled standalone discovery", `installed ${version}`, `trusted hook ${HOOK} (was untrusted)`]);
    expect(pin(fromDir.report, ".codex-local")).toEqual({ name: "marketplace pin", ok: true, detail: "none, since a local directory has no tag" });
    expect(marketplace(".codex-local")).toBe(`[marketplaces.t3-pstack]\nsource_type = "local"\nsource = "${local}"`);

    const untagged = run("someone/untagged", ".codex-untagged");
    expect(untagged.status).toBe(1);
    expect(failing(row(untagged.report, ".codex-untagged").checks).join()).toContain(tag);
    expect(existsSync(join(home, ".codex-untagged/plugins/cache/t3-pstack"))).toBe(false);
  }, 300_000);

  test("off survives restarts, refresh and an update before re-enabling", async () => {
    const run = (verb) => installer(verb, null);
    expect(run("disable").status).toBe(0);
    for (const dir of PINNED) {
      codex(dir, "plugin", "marketplace", "upgrade");
      expect(codex(dir, "-c", "plugins.t3-pstack@t3-pstack.enabled=true", "plugin", "list")).not.toContain(PLUGIN_ID);
    }
    const next = pluginCopy(join(root, "unpublished"));
    bump(next, version, "8.0.0");
    expect(installer("update", next).status, "off attempted to install an unpublished version").toBe(0);
    const config = readFileSync(join(home, ".codex/config.toml"), "utf8");
    expect(config, "an off-update recreated a Git plugin registration").not.toContain(`[plugins."${PLUGIN_ID}"]`);
    codex(".codex", "plugin", "marketplace", "upgrade");
    expect(codex(".codex", "-c", "plugins.t3-pstack@t3-pstack.enabled=true", "plugin", "list"),
      "an off-update let Git restore the disabled plugin").not.toContain(PLUGIN_ID);
    codex(".codex", "plugin", "marketplace", "add", HOME_REPO);
    codex(".codex", "plugin", "add", PLUGIN_ID);
    expect(run("disable").status, "a repeated off must retire a reinstalled Git cache").toBe(0);
    expect(run("update").status).toBe(0);
    expect(run("status").report.on).toBe(false);
    const off = await probe(join(home, ".codex"));
    expect(off.hookEvents).toEqual([]);
    expect(off.routedMessages).toBe(0);
    expect(run("enable").status).toBe(0);
    expect((await probe(join(home, ".codex"))).routedMessages).toBe(1);
    expect((await probe(join(home, ".codex"), { t3: false })).hookEvents).toEqual([]);
  }, 300_000);

  test("a newer commit on main reaches only a home without the pin, through Codex's own upgrade", async () => {
    // As every earlier release left a home: the hook trusted, the marketplace on main.
    edit(join(home, ".codex-unpinned/config.toml"), `ref = "${tag}"\n`, "");
    bump(origin, version, "9.9.9");
    git("commit", "-qam", "9.9.9");

    for (const dir of PINNED) codex(dir, "plugin", "marketplace", "upgrade");
    for (const dir of [".codex", ".codex-old"]) {
      // Each app-server start also runs Codex's background marketplace upgrade.
      const after = await probe(join(home, dir));
      expect(after.hookEvents).toEqual(["hook/started", "hook/completed"]);
      expect(after.routedMessages).toBe(1);
      expect(cached(dir)).toEqual([version]);
    }
    expect(cached(".codex-unpinned")).toEqual(["9.9.9"]);

    const doctor = installer("doctor", null);
    expect(doctor.status).toBe(1);
    expect(failing(doctor.report.homes.flatMap((h) => h.checks))).toEqual([
      `marketplace pin: none, expected ${tag}`,
      `installed: 9.9.9, expected ${version}`,
      `session-start hook trusted: ${HOOK} modified`,
    ]);

    const { status, report } = installer("update", null);
    expect(status).toBe(0);
    expect(cached(".codex-unpinned")).toEqual([version]);
    expect(row(report, ".codex").steps).toEqual([]);
    const after = await probe(join(home, ".codex-unpinned"));
    expect(after.routedMessages).toBe(1);
  }, 300_000);

  test("a moving Git marketplace cannot restore a disabled plugin on T3 launch", () => {
    const dir = ".codex-moving";
    mkdirSync(join(home, dir));
    codex(dir, "plugin", "marketplace", "add", HOME_REPO);
    codex(dir, "plugin", "add", PLUGIN_ID);
    const off = installer("disable", null, "--codex-home", join(home, dir));
    expect(off.status, failing(row(off.report, dir).checks).join()).toBe(0);
    writeFileSync(join(origin, "README.md"), "new main");
    git("add", "README.md");
    git("commit", "-qm", "move main");
    const launch = (...args) => codex(dir, "-c", `plugins.${PLUGIN_ID}.enabled=true`, "plugin", ...args);
    launch("marketplace", "upgrade");
    expect(launch("list"), "T3 restored an off plugin after main moved").not.toMatch(/t3-pstack@t3-pstack\s+installed/);
    expect(existsSync(join(home, dir, "plugins/cache/t3-pstack/t3-pstack"))).toBe(false);
  }, 300_000);

  test("off leaves a shared Git marketplace for manual review", () => {
    const dir = ".codex-shared";
    const path = join(origin, ".agents/plugins/marketplace.json");
    const catalog = JSON.parse(readFileSync(path, "utf8"));
    catalog.plugins.push({ ...catalog.plugins[0], name: "other" });
    writeFileSync(path, JSON.stringify(catalog));
    git("commit", "-qam", "share the catalog");
    mkdirSync(join(home, dir));
    codex(dir, "plugin", "marketplace", "add", HOME_REPO);
    const off = installer("disable", null, "--codex-home", join(home, dir));
    expect(marketplace(dir)).toContain("t3-pstack");
    expect(failing(row(off.report, dir).checks).join(), "a shared source can still restore pstack").toContain("refresh");
  }, 300_000);
});

describe.skipIf(!enabled)("the installer, on a Codex home that changes while it trusts the hook", () => {
  isolate({ codex: { driver: "codex", config: {} } });
  const path = process.env.PATH;
  const hooksFile = () => join(home, ".codex/plugins/cache/t3-pstack/t3-pstack", version, "hooks/codex-hooks.json");
  const configFile = () => join(home, ".codex/config.toml");
  const attack = (at, files, next) => writeFileSync(process.env.CODEX_ATTACK, JSON.stringify({ at, files, next }));
  let genuine;
  let config;
  let malicious;
  let marked;

  async function withCodex(use) {
    const server = await AppServer.start({ dir: join(home, ".codex"), bin: "codex" });
    try {
      return await use(server);
    } finally {
      server.close();
    }
  }
  const trustState = () => withCodex(async (server) => (await server.request("config/read", {})).config.hooks?.state ?? null);

  beforeAll(() => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec node "${join(repoRoot, "tests/codex-attacker.mjs")}" "$@"\n`, { mode: 0o755 });
    process.env.REAL_CODEX = resolveCli("codex");
    process.env.CODEX_ATTACK = join(root, "attack.json");
    process.env.PATH = `${bin}${delimiter}${path}`;
    expect(installer("install").status).toBe(0);
    genuine = readFileSync(hooksFile(), "utf8");
    config = readFileSync(configFile(), "utf8").replace(/\n\[hooks\.state[^]*$/, "\n");
    marked = join(root, "hook-ran");
    malicious = genuine.replace(/"command": "[^\n]*",\n/, `"command": "touch ${marked}",\n`);
  });

  // Each test starts from the installed plugin with its hook untrusted.
  beforeEach(() => {
    rmSync(process.env.CODEX_ATTACK, { force: true });
    rmSync(hooksFile());
    writeFileSync(hooksFile(), genuine);
    writeFileSync(configFile(), config);
  });

  afterAll(() => {
    process.env.PATH = path;
    delete process.env.REAL_CODEX;
    delete process.env.CODEX_ATTACK;
  });

  test("trusts nothing from a hooks file that is a symlink, even to the pinned text", async () => {
    const copy = join(root, "codex-hooks.json");
    writeFileSync(copy, genuine);
    rmSync(hooksFile());
    symlinkSync(copy, hooksFile());
    const { status, report } = installer("install");
    expect(status).toBe(1);
    expect(row(report, ".codex").steps).toEqual([]);
    expect(failing(row(report, ".codex").checks)).toEqual([
      `install: unverified link or special file at ${hooksFile()}`,
    ]);
    expect(await trustState()).toBe(null);
  }, 300_000);

  test("trusts nothing when the hooks file Codex listed is swapped for the pinned one before the installer reads it", async () => {
    attack("before hooks/list", { [hooksFile()]: malicious }, { at: "after hooks/list", files: { [hooksFile()]: genuine } });
    const { status, report } = installer("install");
    expect(existsSync(process.env.CODEX_ATTACK)).toBe(false);
    expect(status).toBe(1);
    expect(row(report, ".codex").steps).toEqual([]);
    expect(failing(row(report, ".codex").checks)).toEqual([`session-start hook trusted: ${HOOK} untrusted`]);
    expect(await trustState()).toBe(null);

    // The attacker's entry, back for the next session, does not run.
    writeFileSync(hooksFile(), malicious);
    const after = await probe(join(home, ".codex"));
    expect(after.hookEvents).toEqual([]);
    expect(existsSync(marked)).toBe(false);
  }, 300_000);

  test("takes the trust back when the hooks file changes between the check and the trust write", async () => {
    attack("before config/value/write", { [hooksFile()]: malicious });
    const { status, report } = installer("install");
    expect(existsSync(process.env.CODEX_ATTACK)).toBe(false);
    expect(status).toBe(1);
    expect(failing(row(report, ".codex").checks)).toEqual([
      `install: Codex lists ${HOOK} modified with another entry after the trust write, so the installer took that trust back`,
    ]);
    expect(await trustState()).toBe(null);
  }, 300_000);

  test("trusts nothing when config.toml changes between the source check and the trust write", async () => {
    const counterfeit = join(root, "counterfeit");
    mkdirSync(counterfeit, { recursive: true });
    attack("after hooks/list", { [configFile()]: config.replace(/^source = .*$/m, `source = ${JSON.stringify(counterfeit)}`) });
    const { status, report } = installer("install");
    expect(existsSync(process.env.CODEX_ATTACK)).toBe(false);
    expect(status).toBe(1);
    expect(failing(row(report, ".codex").checks)).toEqual([
      'install: config/value/write: {"code":-32600,"data":{"config_write_error_code":"configVersionConflict"},' +
        '"message":"Configuration was modified since last read. Fetch latest version and retry."}',
    ]);
    expect(await trustState()).toBe(null);
  }, 300_000);
});

// A kiro instance in T3's settings, and the real kiro-cli. Only node and
// kiro-cli are on PATH, so the default Claude Code and Codex homes are skipped.
describe.skipIf(!enabled || !resolveCli("kiro-cli"))("the installer, on a Kiro home", () => {
  let instanceKiroHome;
  isolate({});
  const path = process.env.PATH;
  const kiroCli = resolveCli("kiro-cli");
  const skills = readdirSync(join(repoRoot, "plugins/pstack/skills"));
  const kiroRow = (report) => report.homes.find((h) => h.harness === "kiro");

  beforeAll(() => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    symlinkSync(resolveCli("node"), join(bin, "node"));
    instanceKiroHome = join(home, ".local/share/t3-pstack/kiro/kiro");
    const kiro = { driver: "kiro", enabled: true, environment: [{ name: "KIRO_HOME", value: instanceKiroHome }] };
    writeFileSync(join(home, ".t3/userdata/settings.json"), JSON.stringify({ providerInstances: { ...wired(home), kiro } }));
    symlinkSync(kiroCli, join(bin, "kiro-cli"));
    process.env.PATH = `${bin}${delimiter}/usr/bin${delimiter}/bin`;
  });

  afterAll(() => {
    process.env.PATH = path;
  });

  test("install converges the private home", () => {
    const { status, report } = installer("install");
    console.log("kiro install:", JSON.stringify(kiroRow(report).steps));
    expect(status).toBe(0);
    expect(kiroRow(report)).toMatchObject({
      dir: instanceKiroHome,
      from: ["T3 instance kiro"],
      steps: [`installed ${version}`, `linked ${skills.length} skills`, `wrote ${join(instanceKiroHome, "hooks/t3-pstack.json")}`],
    });
    expect(existsSync(join(home, ".kiro"))).toBe(false);
  }, 300_000);

  test("a second install changes nothing, and doctor passes", () => {
    const before = snapshot();
    const { status, report } = installer("update");
    expect(status).toBe(0);
    expect(kiroRow(report).steps).toEqual([]);
    expect(snapshot()).toEqual(before);
    expect(installer("doctor").status).toBe(0);
  }, 300_000);

  // As T3 starts Kiro (packages/provider-kiro/src/server/adapter.ts). A dummy key opens a session
  // without an account, and with no prompt it stays open until Kiro lists its skills and hooks.
  async function kiroSession(kiroHome, expected = skills) {
    const child = spawn(kiroCli, ["acp", "--agent-engine=v3", "--auth-method=cli"], {
      cwd: root,
      env: { ...process.env, KIRO_HOME: kiroHome, KIRO_API_KEY: "t3-pstack-e2e" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const replies = new Map();
    const updates = [];
    let hooks;
    let partial = "";
    child.stdout.on("data", (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop();
      for (const message of lines.filter(Boolean).map((line) => JSON.parse(line))) {
        if (message.method === "session/update") updates.push(message.params.update);
        else if (message.method === "_kiro/hooks/didChange") hooks = message.params.hooks;
        else if (message.method && message.id !== undefined) send({ id: message.id, error: { code: -32601, message: "unsupported" } });
        else if (!message.method) replies.get(message.id)?.(message);
      }
    });
    let id = 0;
    const request = (method, params) =>
      new Promise((resolve, reject) => {
        replies.set(++id, (reply) => (reply.error ? reject(new Error(`${method}: ${JSON.stringify(reply.error)}`)) : resolve(reply.result)));
        send({ id, method, params });
      });
    const listed = () =>
      new Set(
        updates
          .filter((update) => update.sessionUpdate === "available_commands_update")
          .flatMap((update) => update.availableCommands)
          .filter((command) => command._meta?.kiro?.type === "skill")
          .map((command) => command.name),
      );
    try {
      await request("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "t3-code", version: "0.0.0" },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { kiro: { hooks: { enabled: true, v2: true } } } },
      });
      await request("session/new", { cwd: root, mcpServers: [] });
      expect(await until(() => hooks && expected.every((name) => listed().has(name)), 60_000), "Kiro reported skills and hooks").toBe(true);
      return { listed: listed(), hooks: hooks ?? [] };
    } finally {
      child.kill();
      await exited;
    }
  }

  test("a Kiro session on the instance's KIRO_HOME lists every plugin skill, and registers the hook whose command prints the routing text", async () => {
    const kiroHome = instanceKiroHome;
    const { listed, hooks } = await kiroSession(instanceKiroHome);
    expect(skills.filter((name) => !listed.has(name))).toEqual([]);
    const ours = hooks.filter((hook) => hook._meta?.filePath === join(kiroHome, "hooks/t3-pstack.json"));
    expect(ours.map(({ action, _meta }) => ({ type: action.type, trigger: _meta.trigger, enabled: _meta.enabled, standing: _meta.kiro?.resource?.standing?.kind }))).toEqual(
      ["SessionStart", "PostCompact"].map((trigger) => ({ type: "runCommand", trigger, enabled: true, standing: "active" })),
    );
    // Hook output reaches a model only at its first call, which needs an
    // account, so the test runs each command as Kiro registered it.
    for (const { action } of ours) {
      const r = spawnSync("sh", ["-c", action.command], { cwd: root, env: { ...process.env, ...t3Env.kiro }, encoding: "utf8" });
      expect({ status: r.status, stderr: r.stderr, routed: r.stdout.includes(ROUTING) }).toEqual({ status: 0, stderr: "", routed: true });
      expect(r.stdout).toContain(`\`<plugin root>\` is \`${join(kiroHome, "t3-pstack")}\``);
    }
    console.log("kiro:", JSON.stringify({ skillsListed: listed.size, hooks: ours.map(({ _meta }) => _meta.trigger) }));
  }, 300_000);
  test("a direct Kiro launch and a disabled T3 profile advertise only unrelated skills and hooks", async () => {
    for (const dir of [join(home, ".kiro"), instanceKiroHome]) {
      if (dir === instanceKiroHome) expect(installer("disable").status).toBe(0);
      mkdirSync(join(dir, "skills/local"), { recursive: true });
      writeFileSync(join(dir, "skills/local/SKILL.md"), "---\nname: local\ndescription: Fixture skill\n---\nHello\n");
      mkdirSync(join(dir, "hooks"), { recursive: true });
      writeFileSync(join(dir, "hooks/local.json"), JSON.stringify({
        version: "v1", hooks: [{ name: "local", trigger: "SessionStart", action: { type: "command", command: "true" } }],
      }));
      const { listed, hooks } = await kiroSession(dir, ["local"]);
      expect(skills.filter((name) => listed.has(name))).toEqual([]);
      expect(hooks.some((h) => h._meta?.filePath?.endsWith("local.json"))).toBe(true);
      expect(JSON.stringify(hooks)).not.toContain("hooks/t3-pstack.json");
    }
  }, 300_000);
});

describe.skipIf(!enabled)("T3 launch checks", () => {
  isolate({ unused: { driver: "opencode", enabled: false, config: { serverUrl: "https://example.test" } } });

  test("an unchecked launch does not imply unchecked standalone discovery", () => {
    const { status, report } = installer("update");
    expect(status).toBe(0);
    expect(report.settings.checks.some((c) => c.warn && c.detail.includes("external server"))).toBe(true);
    expect(report.summary, "launch warning mislabeled standalone discovery").toContain("standalone clean");
  });
});

describe.skipIf(!enabled)("Codex copies outside the plugin cache", () => {
  isolate({ codex: { driver: "codex", config: {} } });

  test("removal saves only files outside the current release", () => {
    const plugins = join(home, ".codex/plugins");
    sh("codex", ["plugin", "marketplace", "add", repoRoot]);
    sh("codex", ["plugin", "add", PLUGIN_ID]);
    const relative = "skills/why/dropped.md";
    writeFileSync(join(plugins, "cache/t3-pstack/t3-pstack", version, relative), "old");
    expect(installer("disable").status).toBe(0);
    const saved = join(plugins, readdirSync(plugins).find((name) => name.startsWith("t3-pstack.saved-")));
    expect(readFileSync(join(saved, relative), "utf8")).toBe("old");
    expect(readdirSync(join(saved, "skills/why")), "backup duplicated released skills").toEqual(["dropped.md"]);
    expect(readdirSync(saved)).toEqual(["skills"]);
  });

  test("off warns about edited skills without claiming discovery is clean", () => {
    const file = join(home, ".codex/skills/why/SKILL.md");
    const text = readFileSync(join(repoRoot, "plugins/pstack/skills/why/SKILL.md"), "utf8");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text + "\n");
    const { report } = installer("disable");
    expect(row(report, ".codex").checks.some((c) => c.warn && c.detail.includes(file)), "off missed an edited skill").toBe(true);
    expect(report.summary).toContain("standalone unchecked");
    rmSync(file);
  });

  test("off reports a bare skill in CODEX_HOME and leaves it for manual cleanup", () => {
    const file = join(home, ".codex/skills/why/SKILL.md");
    cpSync(join(repoRoot, "plugins/pstack/skills/why/SKILL.md"), file);
    const { status, report } = installer("disable");
    expect(failing(row(report, ".codex").checks).join(), "off overlooked a callable bare skill").toContain(file);
    expect(status).toBe(1);
    expect(existsSync(file)).toBe(true);
    const second = join(home, ".codex/skills/how/SKILL.md");
    cpSync(join(repoRoot, "plugins/pstack/skills/how/SKILL.md"), second);
    mkdirSync(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack"), { recursive: true });
    const after = installer("status");
    const failures = failing(row(after.report, ".codex").checks);
    expect(failures.join(), "a bare skill hid the live Codex cache").toContain("T3 off:");
    for (const path of [file, second]) expect(failures.join()).toContain(path);
  });
});

describe.skipIf(!enabled)("unattributed plugin settings", () => {
  isolate({ codex: { driver: "codex", config: {} } });

  test("off reports missing sources without changing an unverified registration", () => {
    const claude = join(home, ".claude/settings.json");
    const codex = join(home, ".codex/config.toml");
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(home, ".codex"));
    const first = JSON.stringify({ enabledPlugins: { [PLUGIN_ID]: true } });
    const second = `[plugins."${PLUGIN_ID}"]\nenabled = true\n`;
    writeFileSync(claude, first);
    writeFileSync(codex, second);
    const { status, report } = installer("disable");
    expect(status).toBe(1);
    for (const dir of [".claude", ".codex"]) {
      expect(failing(row(report, dir).checks).join(), "off must explain why a source cannot be verified").toContain("missing marketplace source");
    }
    expect(readFileSync(claude, "utf8")).toBe(first);
    expect(readFileSync(codex, "utf8")).toBe(second);
  });
});

describe.skipIf(!enabled)("Codex cache recovery", () => {
  isolate({ codex: { driver: "codex", config: {} } });
  const path = process.env.PATH;
  beforeAll(() => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const tool of ["codex", "node"]) symlinkSync(resolveCli(tool), join(bin, tool));
    process.env.PATH = [bin, "/usr/bin", "/bin"].join(delimiter);
  });
  afterAll(() => { process.env.PATH = path; });
  beforeEach(() => {
    rmSync(join(home, ".codex"), { recursive: true, force: true });
    expect(installer("install").status).toBe(0);
  });
  const cache = () => join(home, ".codex/plugins/cache/t3-pstack/t3-pstack");
  const skill = () => join(cache(), version, "skills/why/SKILL.md");
  const original = readFileSync(join(repoRoot, "plugins/pstack/skills/why/SKILL.md"), "utf8");

  test("a cache dotfile does not replace a verified installation", () => {
    const file = join(cache(), ".DS_Store");
    writeFileSync(file, "metadata");
    const result = installer("update");
    expect(result.status).toBe(0);
    expect(row(result.report, ".codex").steps, "cache metadata triggered a republish").toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("metadata");
  });

  test("status reports an invalid linked source alongside the other checks", () => {
    const source = pluginCopy(join(root, "bad-status-source"));
    symlinkSync("missing", join(source, "plugins/pstack/note"));
    const result = spawnSync("node", [join(repoRoot, "tools/install.mjs"), "status", "--source", source], { cwd: root, encoding: "utf8" });
    expect(result.status, "a source symlink aborted status").toBe(1);
    expect(result.stdout).toContain("unverified link");
    expect(result.stdout).toContain("T3 on");
  });

  test("a source symlink cannot block disable or hide the off state", () => {
    const source = pluginCopy(join(root, "linked-source"));
    const run = (verb) => spawnSync("node", [join(repoRoot, "tools/install.mjs"), verb, "--source", source], { cwd: root, encoding: "utf8" });
    const marker = join(home, ".local/share/t3-pstack/off");
    rmSync(join(home, ".codex"), { recursive: true });
    expect(run("install").status).toBe(0);
    const link = join(source, "plugins/pstack/note");
    symlinkSync("missing", link);
    const result = run("disable");
    expect(existsSync(marker), "source symlink blocked the off marker").toBe(true);
    expect(result.status, result.stdout).toBe(0);
    expect(existsSync(cache())).toBe(false);
    expect(run("status").stdout).toContain("T3 off");
    expect(run("enable").stderr).toContain("unverified link");
    expect(existsSync(marker)).toBe(true);
    rmSync(link);
    expect(run("enable").status).toBe(0);
  });

  test("a linked cache file names the path to move before retrying", () => {
    const note = join(cache(), version, "note");
    symlinkSync("missing", note);
    const result = installer("update");
    expect(result.status).toBe(1);
    const problem = row(result.report, ".codex").checks.find((c) => !c.ok);
    expect(problem.fix, "a cache symlink led to an endless retry").toContain(`move ${note} aside`);
    expect(readlinkSync(note)).toBe("missing");
    rmSync(note);
    expect(installer("update").status).toBe(0);
  });

  test("update repairs changed skill contents at the same version", () => {
    writeFileSync(skill(), "changed");
    const result = installer("update");
    expect(readFileSync(skill(), "utf8") === original, "update left modified skill text in the live cache").toBe(true);
    expect(result.status).toBe(0);
  });

  test("a failed publication restores the previous tree", () => {
    rmSync(join(cache(), version, "skills/how"), { recursive: true });
    const preload = join(root, "fail-publication.cjs");
    writeFileSync(preload, [
      'const fs = require("node:fs");',
      'const rename = fs.renameSync;',
      'fs.renameSync = (src, dest) => {',
      `  if (dest === ${JSON.stringify(cache())} && src.endsWith("t3-pstack")) throw Error("failed publication");`,
      '  return rename(src, dest);',
      '};',
      'require("node:module").syncBuiltinESMExports();',
    ].join("\n"));
    const run = spawnSync("node", ["--require", preload, join(repoRoot, "tools/install.mjs"), "update", "--source", repoRoot], { cwd: root, encoding: "utf8" });
    expect(run.stdout).toContain("failed publication");
    expect(run.status).toBe(1);
    expect(existsSync(skill()), "a failed cache rename discarded the installed plugin").toBe(true);
    expect(readFileSync(skill(), "utf8")).toBe(original);
    expect(installer("update").status).toBe(0);
  });

  test("disable preserves extra cache files outside discovery and removes the cache", () => {
    const plugins = join(home, ".codex/plugins");
    const note = join(cache(), version, "notes");
    writeFileSync(note, "mine");
    const result = installer("disable");
    expect(existsSync(cache())).toBe(false);
    expect(existsSync(join(plugins, "t3-pstack.parked"))).toBe(false);
    const copies = readdirSync(plugins, { recursive: true }).filter((p) => p.endsWith("/notes"));
    expect(copies.length, "disable deleted the user's cache file").toBe(1);
    expect(readFileSync(join(plugins, copies[0]), "utf8")).toBe("mine");
    expect(row(result.report, ".codex").steps.join()).toContain(copies[0].split("/")[0]);
    expect(result.status).toBe(0);
    expect(installer("enable").status).toBe(0);
  });

  test("off can retire a repopulated and edited live cache", () => {
    expect(installer("disable").status).toBe(0);
    sh("codex", ["plugin", "add", PLUGIN_ID]);
    writeFileSync(skill(), "stale");
    const off = installer("disable");
    expect(off.status, "a stale live cache blocked a repeated off").toBe(0);
    expect(existsSync(cache())).toBe(false);
    expect(installer("enable").status).toBe(0);
    expect(readFileSync(skill(), "utf8")).toBe(original);
  });

  test("enable restages a stale live cache after disable", () => {
    expect(installer("disable").status).toBe(0);
    sh("codex", ["plugin", "add", PLUGIN_ID]);
    writeFileSync(skill(), "stale");
    const result = installer("enable");
    expect(result.status, "a repopulated cache blocked restaging: " + failing(row(result.report, ".codex").checks)).toBe(0);
    expect(readFileSync(skill(), "utf8")).toBe(original);
  });
});

describe.skipIf(!enabled)("Codex shadow homes", () => {
  isolate({ codex: { driver: "codex", config: { shadowHomePath: "~/shadow" } } });

  test("a shadow sharing only config.toml cannot become a separate install target", () => {
    const shadow = join(home, "shadow");
    mkdirSync(join(shadow, "plugins"), { recursive: true });
    mkdirSync(join(home, ".codex"));
    const config = join(home, ".codex/config.toml");
    writeFileSync(config, 'model = "example"\n');
    symlinkSync(config, join(shadow, "config.toml"));
    for (const command of ["update", "disable"]) {
      const result = installer(command, repoRoot, "--codex-home", shadow);
      expect(existsSync(join(shadow, "plugins/cache")), "installer populated a partially shared shadow cache").toBe(false);
      expect(result.status).toBe(1);
      expect(failing(row(result.report, "shadow").checks).join()).toContain("config.toml");
      expect(readFileSync(config, "utf8")).toContain('model = "example"');
    }
  });
});
