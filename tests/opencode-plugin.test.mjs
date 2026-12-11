// hooks/opencode.mjs as each OpenCode major runs it, through
// fixtures/opencode-session.mjs: 1.x calls `server`, 2.x calls `setup`, and
// 1.x calls `setup` too, with no session. T3 sets no marker on the OpenCode
// server it starts, so the plugin adds the skills wherever Orca's markers do
// not claim the process, and the routing text, by running session-start.sh,
// only to a session whose system prompt holds T3's orchestration section
// (docs/OPENCODE.md). tests/opencode-e2e.test.mjs runs it in the real CLIs.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseFrontmatter } from "../tools/derive-t3.mjs";
import { naming, withSheet } from "./session-hook-sheets.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const SESSION = fileURLToPath(new URL("fixtures/opencode-session.mjs", import.meta.url));
// The routing text as the hook prints it for OpenCode, which names each skill bare.
const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8").replaceAll("t3-pstack:", "");
// The start of the section T3 0.1.15 puts in an OpenCode session's system
// prompt when it attached its MCP tools.
const T3_SECTION = "## T3 Code orchestration\nOrdinary coding tasks need no T3 tools.";
const t3Request = (session = "ses_1") => ({ session, system: T3_SECTION });

let fixture;
let plugin;
beforeAll(() => {
  fixture = mkdtempSync(join(tmpdir(), "t3-pstack opencode "));
  plugin = join(fixture, "plugin with spaces");
  cpSync(pluginRoot, plugin, { recursive: true });
});
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

// One OpenCode process in a fresh home. Each text names the sheet as `<sheet>`.
function run(shape, { env = {}, steps = [t3Request()], root = plugin } = {}) {
  const home = mkdtempSync(join(fixture, "home "));
  const r = spawnSync(process.execPath, [SESSION, join(root, "hooks/opencode.mjs"), shape, JSON.stringify(steps)], {
    env: { PATH: process.env.PATH, HOME: home, ...env },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`opencode-session.mjs exited ${r.status}: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  const sheet = join(home, ".config/t3-pstack/models.md");
  return { ...out, systems: out.systems.map((texts) => texts.map((text) => naming(text, sheet))), stderr: r.stderr };
}

// What a shape's skill hook added: 1.x's config paths, or 2.x's skills.
const skillsOf = (shape, out) => (shape === "server" ? out.skillPaths : out.skills.length);
const withSkills = (shape) => (shape === "server" ? ["/user/skills", join(plugin, "skills")] : readdirSync(join(pluginRoot, "skills")).length);
const withoutSkills = (shape) => (shape === "server" ? ["/user/skills"] : 0);

describe.each([
  ["server", "OpenCode 1.x"],
  ["setup", "OpenCode 2.x"],
])("%s, as %s calls it", (shape) => {
  test("a session whose system prompt holds T3's section gets the routing text and the skills", () => {
    const out = run(shape);
    expect(out.systems).toEqual([[mandate]]);
    expect(skillsOf(shape, out)).toEqual(withSkills(shape));
  });

  test("a session without T3's section gets the skills and no text", () => {
    const out = run(shape, { steps: [{ session: "ses_1", system: "You are opencode in a plain terminal." }] });
    expect(out.systems).toEqual([[]]);
    expect(skillsOf(shape, out)).toEqual(withSkills(shape));
  });

  test("the sheet's role lines follow the text, and an off sheet drops the text and keeps the skills", () => {
    expect(run(shape, { steps: [{ sheet: "# defaults: 1\nbug-fix: configured-model\n" }, t3Request()] }).systems).toEqual([
      [withSheet(mandate, ["# defaults: 1", "bug-fix: configured-model"])],
    ]);
    const off = run(shape, { steps: [{ sheet: "bug-fix: configured-model\nsession hook: off\n" }, t3Request()] });
    expect(off.systems).toEqual([[]]);
    expect(skillsOf(shape, off)).toEqual(withSkills(shape));
  });

  // OpenCode builds the system prompt again for every request.
  test("a session keeps the text it started with, and a new session reads the sheet again", () => {
    const steps = [t3Request("ses_1"), { sheet: "bug-fix: configured-model\n" }, t3Request("ses_1"), t3Request("ses_2")];
    expect(run(shape, { steps }).systems).toEqual([[mandate], [mandate], [withSheet(mandate, ["bug-fix: configured-model"])]]);
  });

  // orca-pstack's own plugin acts under these markers, with skills of the same names.
  for (const marker of ["ORCA_AGENT_SESSION_ID", "ORCA_PANE_KEY"]) {
    test(`does nothing under ${marker}, even in a session that holds T3's section`, () => {
      const out = run(shape, { env: { [marker]: "1" } });
      expect(out).toMatchObject({ hooks: [], systems: [[]] });
      expect(skillsOf(shape, out)).toEqual(withoutSkills(shape));
    });
  }

  // OpenCode fails the request when a system hook throws (docs/OPENCODE.md).
  test("a hook script that fails adds no text, says so, and leaves the session running", () => {
    const broken = join(fixture, `broken ${shape}`);
    cpSync(plugin, broken, { recursive: true });
    writeFileSync(join(broken, "hooks/session-start.sh"), "exit 3\n");
    const out = run(shape, { root: broken });
    expect(out.systems).toEqual([[]]);
    expect(out.stderr).toContain("t3-pstack: the session-start hook failed");
  });
});

describe("OpenCode 1.x", () => {
  test("registers the config hook and the system transform, and adds the copy's skills after the config's own paths", () => {
    expect(run("server")).toMatchObject({ hooks: ["config", "experimental.chat.system.transform"], skillPaths: ["/user/skills", join(plugin, "skills")] });
  });

  // 1.x hands `setup` a context with a skill editor and no session.
  test("leaves its `setup` call to `server`, adding no skill and no hook there", () => {
    expect(run("setup-1x")).toMatchObject({ hooks: [], skills: [], systems: [[]] });
  });
});

describe("OpenCode 2.x", () => {
  // As OpenCode 2.x's own loader reads a SKILL.md (config/plugin/skill-file.ts).
  test("adds each skill with its frontmatter's name and description, its body, and autoinvoke off where model invocation is disabled", () => {
    const expected = readdirSync(join(pluginRoot, "skills"))
      .sort()
      .map((id) => {
        const path = join(plugin, "skills", id, "SKILL.md");
        const { data, body } = parseFrontmatter(readFileSync(path, "utf8"));
        return { id, name: data.name, description: data.description, ...(data["disable-model-invocation"] === true && { autoinvoke: false }), path, start: body.slice(0, 40) };
      });
    const { hooks, skills } = run("setup");
    expect(hooks).toEqual(["skill.transform", "session.context"]);
    expect(skills.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(expected);
    expect(skills.find((skill) => skill.id === "poteto-mode")).not.toHaveProperty("autoinvoke");
  });

  test("ignores non-directory files such as .DS_Store in skills/", () => {
    const withDsStore = join(fixture, "with dsstore");
    cpSync(plugin, withDsStore, { recursive: true });
    writeFileSync(join(withDsStore, "skills/.DS_Store"), "");
    const { hooks, skills } = run("setup", { root: withDsStore });
    expect(hooks).toEqual(["skill.transform", "session.context"]);
    expect(skills.map((skill) => skill.id).sort()).toEqual(
      readdirSync(join(pluginRoot, "skills"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort(),
    );
  });
});
