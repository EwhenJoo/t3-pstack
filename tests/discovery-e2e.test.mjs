// Real CLI turns against a recording model. No credentials, shared agent
// homes, provider servers or inherited host markers.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCli } from "../tools/install/common.mjs";
import { antigravityProfile } from "../tools/install/homes.mjs";
import { codexModel, fixtureModel } from "./fixture-model.mjs";
import { t3Env } from "./session-hook-hosts.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const override = "plugins.t3-pstack@t3-pstack.enabled=true";

const agents = ["claude", "codex", "agy"];
if (process.env.T3_PSTACK_E2E === "1") {
  for (const agent of agents) if (!resolveCli(agent)) console.warn(`Skipping ${agent} discovery because it is missing from PATH`);
}
describe.skipIf(process.env.T3_PSTACK_E2E !== "1").each(agents.filter(resolveCli))("%s discovery", (agent) => {
  let home, env, host, server, args, settings;
  const requests = [];
  async function run(cmd, extra = {}) {
    const child = Bun.spawn(cmd, { cwd: home, env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    expect(code, stdout + stderr).toBe(0);
    return stdout;
  }

  beforeAll(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "discovery-")));
    env = { HOME: home, PATH: process.env.PATH };
    settings = join(home, ".t3/userdata/settings.json");
    mkdirSync(join(home, ".t3/userdata"), { recursive: true });
    const plugin = join(home, ".local/share/t3-pstack/plugin");
    writeFileSync(settings, JSON.stringify({ providerInstances: {
      claudeAgent: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CODE_PLUGIN_DIRS", value: plugin }] },
      codex: { driver: "codex", config: { launchArgs: "-c " + override } },
      agy: { driver: "antigravity" },
      opencode: { driver: "opencode", environment: [{ name: "OPENCODE_CONFIG", value: join(home, ".local/share/t3-pstack/opencode.json") }] },
    } }));
    await run(["node", join(repo, "tools/install.mjs"), "install", "--source", repo]);
    server = fixtureModel(agent, requests);
    const url = "http://127.0.0.1:" + server.port;
    if (agent === "claude") {
      Object.assign(env, { ANTHROPIC_API_KEY: "fixture", ANTHROPIC_BASE_URL: url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
      host = { ...t3Env.claude, CLAUDE_CODE_PLUGIN_DIRS: plugin };
      args = ["-p", "--verbose", "--output-format", "stream-json"];
    } else if (agent === "codex") {
      host = t3Env.codex;
      args = ["exec", "--skip-git-repo-check", "--json", ...codexModel(server.port)];
    } else {
      Object.assign(env, { GEMINI_API_KEY: "fixture", GOOGLE_GEMINI_BASE_URL: url });
      // agy print mode uses ~/.gemini, only ACP accepts --gemini-dir.
      const profile = antigravityProfile(settings, "agy");
      const mirror = join(home, "host");
      mkdirSync(mirror);
      symlinkSync(profile, join(mirror, ".gemini"));
      for (const dir of [profile, join(home, ".gemini")]) {
        mkdirSync(join(dir, "antigravity-cli"), { recursive: true });
        writeFileSync(join(dir, "antigravity-cli/settings.json"), '{"modelProvider":"gemini"}');
      }
      host = { HOME: mirror, GEMINI_HOME: profile, T3CODE_THREAD_ID: "fixture" };
      args = ["--output-format", "stream-json", "-p"];
    }
  });
  afterAll(() => {
    server?.stop(true);
    if (home) rmSync(home, { recursive: true, force: true });
  });

  async function checkLaunch(t3, expected) {
    const extra = t3 ? host : {};
    const flags = t3 && agent === "codex" ? ["-c", override] : [];
    requests.length = 0;
    const output = await run([agent, ...flags, ...args, "Reply OK"], extra);
    const request = requests.find((r) => r.tools?.length);
    expect(request).toBeDefined();
    const text = JSON.stringify(request);
    const listed = text.includes("poteto-mode");
    const routed = text.includes("You have t3-pstack");
    requests.length = 0;
    await run([agent, ...flags, ...args, (agent === "codex" ? "$" : "/") + "t3-pstack:poteto-mode"], extra);
    expect(requests.length).toBeGreaterThan(0);
    const callable = JSON.stringify(requests).includes("Bundled skills live");
    expect({ listed, routed, callable }).toEqual({ listed: expected, routed: expected, callable: expected });
    expect(text).not.toContain("orca-pstack:");
    if (agent === "claude") {
      const events = output.trim().split("\n").map((line) => JSON.parse(line));
      const init = events.find((e) => e.subtype === "init");
      expect(events.filter((e) => e.subtype === "hook_response")).toHaveLength(Number(expected));
      expect(init.plugins.filter((p) => p.name.includes("pstack"))).toHaveLength(Number(expected));
      expect(init.agents.some((a) => a.includes("poteto-agent"))).toBe(expected);
      expect(init.slash_commands.includes("t3-pstack:poteto-mode")).toBe(expected);
    } else if (agent === "agy") {
      expect((await run(["agy", "plugin", "list", "--json"], extra)).includes("t3-pstack")).toBe(expected);
      expect((await run(["agy", "agent"], extra)).includes("poteto-agent")).toBe(expected);
    } else {
      expect(/t3-pstack@t3-pstack\s+installed, enabled/.test(await run(["codex", ...flags, "plugin", "list"], extra))).toBe(expected);
    }
  }

  test("a direct launch cannot list, invoke or route pstack", () => checkLaunch(false, false));
  test("only the T3 launch sees this port", () => checkLaunch(true, true));
  test("disable and enable restore only the T3 launch with unchanged settings", async () => {
    await run(["node", join(repo, "tools/install.mjs"), "disable", "--source", repo]);
    await checkLaunch(true, false);
    await run(["node", join(repo, "tools/install.mjs"), "enable", "--source", repo]);
    await checkLaunch(true, true);
    await checkLaunch(false, false);
  });
});
