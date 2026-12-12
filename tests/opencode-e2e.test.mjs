// The installer and hooks/opencode.mjs against real OpenCode CLIs, in a
// throwaway HOME with only node, bun, and opencode on PATH beyond /usr/bin and
// /bin, so the installer skips every other host. It runs when T3_PSTACK_E2E=1,
// once for each OpenCode binary: `opencode` on PATH, and each path in
// T3_PSTACK_OPENCODE, a PATH-style list, so one machine covers both majors.
// OpenCode talks to a stand-in provider served here, which records each
// request, so a test reads the exact system prompt a session sent. OpenCode
// fetches the provider's npm package on its first run, so this needs the
// network. Without T3, a project AGENTS.md that holds T3's heading stands in
// for T3's section: both majors put it in the system prompt before the
// plugin's hook reads it.
//
// With T3_PSTACK_T3 naming a `t3` binary, or `t3` on PATH, it also starts a
// throwaway T3 server and a real T3 thread on each OpenCode binary. That test
// fails when T3 no longer sends the heading the plugin matches, the one way
// the plugin's gate can break without an error (docs/OPENCODE.md).
//
//   T3_PSTACK_E2E=1 T3_PSTACK_OPENCODE=<opencode 2.x> T3_PSTACK_T3=<t3> GIT_CONFIG_GLOBAL=/dev/null bun test tests/opencode-e2e.test.mjs --timeout 300000
import { wired } from "./launch-fixture.mjs";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { T3_HEADING } from "../plugins/pstack/hooks/opencode.mjs";
import { resolveCli } from "../tools/install/common.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const ROUTING = "You have t3-pstack, pstack for T3 Code.";
// OpenCode refuses `t3-pstack:poteto-mode`, so the text names the skill bare.
const BARE = "Invoke the `poteto-mode` skill";
const enabled = process.env.T3_PSTACK_E2E === "1";
// Without the opt-in, one placeholder keeps the tests listed as skipped.
const binaries = enabled ? [...new Set([resolveCli("opencode"), ...(process.env.T3_PSTACK_OPENCODE ?? "").split(delimiter)].filter(Boolean))] : ["opencode"];
const t3 = enabled ? process.env.T3_PSTACK_T3 || resolveCli("t3") : undefined;

// An OpenAI-compatible provider that records each request body and streams a
// reply: `state.toolCall` for a request that offers tools and has no tool
// result yet, and "OK" otherwise.
function serve(state) {
  const chunk = (delta, finish = null) =>
    `data: ${JSON.stringify({ id: "e2e", object: "chat.completion.chunk", created: 0, model: "echo", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = await req.json();
      state.requests.push(body);
      const call = state.toolCall && body.tools?.length && !body.messages.some((m) => m.role === "tool");
      const reply = call
        ? chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: state.toolCall.name, arguments: JSON.stringify(state.toolCall.arguments) } }] }) +
          chunk({}, "tool_calls")
        : chunk({ role: "assistant", content: "OK" }) + chunk({}, "stop");
      return new Response(`${reply}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
}

// Run without blocking, since the stand-in provider answers from this process.
function run(bin, args, { cwd, env }) {
  return new Promise((done) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => done({ code, stdout, stderr, out: stdout + stderr }));
  });
}

const systemOf = (body) => body.messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

// A throwaway home for one OpenCode binary, with t3-pstack installed by the
// real installer and a stand-in provider as OpenCode's only model.
async function openCodeHome(opencode) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-pstack-opencode-e2e-")));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const project = join(root, "project");
  mkdirSync(bin, { recursive: true });
  mkdirSync(project);
  for (const [name, path] of Object.entries({ node: resolveCli("node"), bun: process.execPath, opencode })) symlinkSync(path, join(bin, name));
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local/state"),
    OPENCODE_DISABLE_AUTOUPDATE: "true",
  };
  const state = { requests: [], toolCall: null };
  const server = serve(state);
  mkdirSync(join(home, ".config/opencode"), { recursive: true });
  const provider = { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${server.port}/v1`, apiKey: "e2e" }, models: { echo: { tool_call: true } } };
  writeFileSync(join(home, ".config/opencode/opencode.json"), JSON.stringify({ autoupdate: false, share: "disabled", provider: { e2e: provider }, model: "e2e/echo", small_model: "e2e/echo" }));
  const copy = join(home, ".local/share/t3-pstack/plugin");
  const overlay = join(home, ".local/share/t3-pstack/opencode.json");
  const environment = [{ name: "OPENCODE_CONFIG", value: overlay, sensitive: false }];
  const instance = { driver: "opencode", enabled: true, config: { binaryPath: opencode, serverUrl: "" }, environment };
  mkdirSync(join(home, ".t3/userdata"), { recursive: true });
  writeFileSync(join(home, ".t3/userdata/settings.json"), JSON.stringify({ providerInstances: { ...wired(home), opencode_e2e: instance } }));
  const install = spawnSync("node", [join(repoRoot, "tools/install.mjs"), "install", "--source", repoRoot, "--json"], { cwd: root, env, encoding: "utf8" });
  const row = JSON.parse(install.stdout).homes.find((h) => h.harness === "opencode");
  expect(row.checks.filter((c) => !c.ok)).toEqual([]);
  const version = spawnSync(opencode, ["--version"], { env, encoding: "utf8" }).stdout.match(/(\d+)\.\d+\.\d+/);
  return { root, home, project, env, state, server, major: Number(version[1]), copy, overlay, instance };
}

describe.skipIf(!enabled).each(binaries)("OpenCode at %s, end to end", (opencode) => {
  let at;
  beforeAll(async () => {
    at = await openCodeHome(opencode);
  });
  afterAll(() => {
    at?.server.stop(true);
    if (at) rmSync(at.root, { recursive: true, force: true });
  });

  // One `opencode run` turn in the project, and the system prompt of each
  // request that offered tools. `t3` writes the stand-in for T3's section.
  async function session({ t3: inT3 = false, direct = false, env = {}, message = "Reply with exactly: OK" } = {}) {
    rmSync(join(at.project, "AGENTS.md"), { force: true });
    if (inT3) writeFileSync(join(at.project, "AGENTS.md"), `# Project\n\n${T3_HEADING}\n\nStand-in for T3's section.\n`);
    at.state.requests = [];
    const args = at.major >= 2 ? ["--standalone", "run", "--auto", message] : ["run", message];
    args.push("--model", "e2e/echo", "--print-logs");
    const turn = await run("opencode", args, { cwd: at.project, env: { ...at.env, ...(!direct ? { OPENCODE_CONFIG: at.overlay, OPENCODE_CONFIG_CONTENT: "{}" } : {}), ...env } });
    expect(turn.code, turn.out).toBe(0);
    const offered = at.state.requests.filter((body) => body.tools?.length);
    expect(offered.length).toBeGreaterThan(0);
    return { logs: turn.out, systems: offered.map(systemOf), requests: at.state.requests };
  }

  const sheet = () => join(at.home, ".config/t3-pstack/models.md");

  test("a session that holds T3's section gets the routing text, which names the bare skill, and lists poteto-mode", async () => {
    for (const text of (await session({ t3: true })).systems) {
      expect(text).toContain(ROUTING);
      expect(text).toContain(BARE);
      expect(text).not.toContain("t3-pstack:poteto-mode");
      expect(text).toContain("poteto-mode");
    }
  });

  test("a direct launch cannot import or call pstack even when a project supplies T3's heading", async () => {
    at.state.toolCall = { name: "skill", arguments: at.major >= 2 ? { id: "poteto-mode" } : { name: "poteto-mode" } };
    try {
      const { systems, requests, logs } = await session({ t3: true, direct: true });
      const result = requests.flatMap((body) => body.messages).find((m) => m.role === "tool");
      if (at.major === 1) {
        const config = await run("opencode", ["debug", "config"], { cwd: at.project, env: at.env });
        expect(config.code).toBe(0);
        expect(config.stdout).not.toContain("t3-pstack.js");
      }
      expect({
        imported: /(?:loading plugin.*t3-pstack|t3-pstack.*loading plugin)/.test(logs),
        listed: systems.some((s) => s.includes("poteto-mode")),
        routed: systems.some((s) => s.includes(ROUTING)),
        callable: JSON.stringify(result?.content)?.includes("Bundled skills live"),
      }).toEqual({ imported: false, listed: false, routed: false, callable: false });
    } finally {
      at.state.toolCall = null;
    }
  });

  test("the sheet's role lines follow the text, and an off sheet keeps only the skills", async () => {
    mkdirSync(join(at.home, ".config/t3-pstack"), { recursive: true });
    try {
      writeFileSync(sheet(), "# defaults: 1\nbug-fix: opencode/opencode/big-pickle\n");
      for (const text of (await session({ t3: true })).systems) expect(text).toContain(`Model sheet (${sheet()}):\n# defaults: 1\nbug-fix: opencode/opencode/big-pickle\n`);
      writeFileSync(sheet(), "bug-fix: opencode/opencode/big-pickle\nsession hook: off\n");
      for (const text of (await session({ t3: true })).systems) {
        expect(text).toContain("poteto-mode");
        expect(text).not.toContain(ROUTING);
      }
    } finally {
      rmSync(sheet(), { force: true });
    }
  });

  // orca-pstack's own plugin acts under Orca's markers, with skills of the same names.
  test("under Orca's markers it adds neither the skills nor the text", async () => {
    for (const text of (await session({ t3: true, env: { ORCA_AGENT_SESSION_ID: "e2e", ORCA_STRUCTURED_SESSION: "1" } })).systems) {
      expect(text).not.toContain("poteto-mode");
      expect(text).not.toContain(ROUTING);
    }
  });

  // poteto-mode finds <plugin root> and its scripts from the skill's base directory.
  test("the skill tool loads poteto-mode from the copy and names the copy's folder as its base directory", async () => {
    at.state.toolCall = { name: "skill", arguments: at.major >= 2 ? { id: "poteto-mode" } : { name: "poteto-mode" } };
    try {
      const { requests } = await session({ message: "Load poteto-mode" });
      const result = requests.flatMap((body) => body.messages).find((m) => m.role === "tool");
      expect(JSON.stringify(result.content)).toContain(`Base directory for this skill: ${join(at.copy, "skills/poteto-mode")}`);
    } finally {
      at.state.toolCall = null;
    }
  });

  test("off leaves the provider in place and the T3 server starts without pstack", async () => {
    const control = (verb) => {
      const result = spawnSync("node", [join(repoRoot, "tools/install.mjs"), verb, "--source", repoRoot], { env: at.env, cwd: at.project, encoding: "utf8" });
      expect(result.status, result.stdout + result.stderr).toBe(0);
    };
    control("disable");
    const { systems, logs } = await session({ t3: true });
    expect(systems.join()).not.toContain("poteto-mode");
    expect(logs).not.toMatch(/loading plugin.*t3-pstack/);
    control("enable");
    expect((await session({ t3: true })).systems.join()).toContain(ROUTING);
  });

  describe.skipIf(!t3)("in a real T3 thread", () => {
    let server;
    let base;
    const t3Run = (args) => run(t3, [...args, "--base-dir", base], { cwd: at.project, env: at.env });

    beforeAll(async () => {
      base = join(at.root, "t3");
      spawnSync("git", ["init", "-q"], { cwd: at.project });
      mkdirSync(join(base, "userdata"), { recursive: true });
      writeFileSync(join(base, "userdata/settings.json"), JSON.stringify({ providerInstances: { opencode_e2e: at.instance } }));
      const port = await new Promise((done) => {
        const probe = createServer().listen(0, "127.0.0.1", () => {
          const { port } = probe.address();
          probe.close(() => done(port));
        });
      });
      server = spawn(t3, ["serve", "--base-dir", base, "--port", String(port), "--host", "127.0.0.1", "--no-browser"], { env: at.env, stdio: "ignore", detached: true });
      // T3 writes this file once it serves.
      for (let tries = 0; tries < 60 && !existsSync(join(base, "userdata/server-runtime.json")); tries++) await Bun.sleep(1000);
      const added = await t3Run(["project", "add", at.project]);
      expect(added.code, added.out).toBe(0);
    });

    // T3 stops the OpenCode servers it started as it exits.
    afterAll(async () => {
      if (!server?.pid) return;
      const exited = new Promise((done) => server.once("exit", done));
      process.kill(-server.pid, "SIGTERM");
      if ((await Promise.race([exited.then(() => true), Bun.sleep(20_000).then(() => false)])) === false) process.kill(-server.pid, "SIGKILL");
    });

    test("T3 still sends the heading the plugin matches, and the thread gets the routing text", async () => {
      rmSync(join(at.project, "AGENTS.md"), { force: true });
      at.state.requests = [];
      const thread = await t3Run(["thread", "start", ".", "Reply with exactly: OK", "--provider", "opencode_e2e", "--model", "e2e/echo", "--wait", "--json"]);
      expect({ code: thread.code, stderr: thread.stderr }).toEqual({ code: 0, stderr: "" });
      expect(JSON.parse(thread.stdout)).toMatchObject({ status: "completed", reply: "OK" });
      const offered = at.state.requests.filter((body) => body.tools?.length).map(systemOf);
      expect(offered.length).toBeGreaterThan(0);
      for (const text of offered) {
        expect(text.includes(T3_HEADING), `T3's system prompt no longer holds "${T3_HEADING}", so hooks/opencode.mjs no longer finds a T3 session`).toBe(true);
        expect(text).toContain(ROUTING);
      }
    });
  });
});
