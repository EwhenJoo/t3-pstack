// Each runtime's shipped SessionStart command, run for real: in a session T3
// Code started, the mandate is injected, followed by the model sheet's role
// lines, unless the sheet turns it off, and anywhere else nothing is. The sheet
// is the machine's, or, until the installer moves it there, that runtime's home
// sheet.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { agentSkills } from "../tools/generate.mjs";
import { hooksFile as antigravityHooksFile } from "../tools/install/antigravity.mjs";
import { hookCommand as kiroHookCommand } from "../tools/install/kiro.mjs";
import { hostCases, t3Env } from "./session-hook-hosts.mjs";
import { naming, sheetCases, withSheet, writeSheet } from "./session-hook-sheets.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
// OpenCode's text names each skill bare, since OpenCode skills have no namespace.
const openCodeMandate = mandate.replaceAll("t3-pstack:", "");
const codexManifest = JSON.parse(readFileSync(join(pluginRoot, ".codex-plugin/plugin.json"), "utf8"));

// Claude Code loads hooks/hooks.json by convention; Codex loads the file its
// manifest names; Devin loads hooks.json at the plugin root; Antigravity loads
// the hooks.json the installer writes at its copy's root; Kiro loads the hooks
// file the installer writes into its home; OpenCode loads hooks/opencode.mjs,
// which runs the hook as below for a session that holds T3's section.
const sessionStart = Object.fromEntries(
  Object.entries({ claude: "hooks/hooks.json", codex: codexManifest.hooks }).map(([runtime, file]) => [
    runtime,
    JSON.parse(readFileSync(join(pluginRoot, file), "utf8")).hooks.SessionStart[0],
  ]),
);
const devinHooks = JSON.parse(readFileSync(join(pluginRoot, "hooks.json"), "utf8"));
const antigravityHooks = (platform) => JSON.parse(antigravityHooksFile(platform))["t3-pstack"].SessionStart;
const commands = {
  claude: sessionStart.claude.hooks[0].command,
  codex: sessionStart.codex.hooks[0].command,
  antigravity: antigravityHooks("linux")[0].command,
  devin: devinHooks.SessionStart?.[0].hooks[0].command,
  kiro: kiroHookCommand(pluginRoot),
  opencode: `sh '${join(pluginRoot, "hooks/session-start.sh")}' opencode '${pluginRoot}'`,
};

// Antigravity replies in JSON and injects each step's text as a system message.
const decodeAntigravity = (out) => {
  const steps = JSON.parse(out).injectSteps;
  expect(steps).toHaveLength(1);
  return steps[0].systemMessage.systemMessage;
};

// Devin injects SessionStart context only from this JSON.
const decodeDevin = (out) => {
  const reply = JSON.parse(out);
  expect(reply).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: expect.any(String) } });
  return reply.hookSpecificOutput.additionalContext;
};

// Kiro's paragraph is one line after the mandate, before any sheet lines.
const decodeKiro = (out) => {
  const [paragraph = ""] = out.slice(mandate.length).match(/^\n[^\n]*\n/) ?? [];
  for (const text of ["`/t3-pstack:<name>` is `/<name>`", `\`<plugin root>\` is \`${pluginRoot}\``, "`t3-code` MCP server"]) {
    expect(paragraph).toContain(text);
  }
  return out.slice(0, mandate.length) + out.slice(mandate.length + paragraph.length);
};

// CODEX_HOME and CLAUDE_CONFIG_DIR are only present when the user has
// relocated that runtime's directory. PLUGIN_ROOT is a generic name any shell
// profile may export, so it must not move a Claude Code session to Codex's sheet.
const runtimes = {
  claude: { hooks: "claude", sheetDir: ".claude", env: () => ({}) },
  "claude with CLAUDE_CONFIG_DIR": {
    hooks: "claude",
    sheetDir: "claude-config",
    env: (sheetRoot) => ({ CLAUDE_CONFIG_DIR: sheetRoot }),
  },
  "claude with PLUGIN_ROOT exported": { hooks: "claude", sheetDir: ".claude", env: () => ({ PLUGIN_ROOT: pluginRoot }) },
  codex: { hooks: "codex", sheetDir: ".codex", env: () => ({}) },
  "codex with CODEX_HOME": {
    hooks: "codex",
    sheetDir: "codex-home",
    env: (sheetRoot) => ({ CODEX_HOME: sheetRoot }),
  },
  // Antigravity runs the command in the plugin root and exports PLUGIN_ROOT.
  // It has no home sheet, so its cases use the machine sheet.
  antigravity: {
    hooks: "antigravity",
    sheetDir: ".config/t3-pstack",
    sheetFile: "models.md",
    env: () => ({ PLUGIN_ROOT: pluginRoot }),
    reply: decodeAntigravity,
    silent: "{}\n",
  },
  // Devin exports CLAUDE_PLUGIN_ROOT. It has no home sheet, so its cases use
  // the machine sheet.
  devin: {
    hooks: "devin",
    sheetDir: ".config/t3-pstack",
    sheetFile: "models.md",
    env: () => ({}),
    reply: decodeDevin,
    silent: "{}\n",
  },
  // Kiro names no plugin root, so the hook must use the one its command passes.
  kiro: {
    hooks: "kiro",
    sheetDir: ".config/t3-pstack",
    sheetFile: "models.md",
    env: () => ({ CLAUDE_PLUGIN_ROOT: "/nonexistent" }),
    reply: decodeKiro,
  },
  // The plugin passes the root too, and has already found T3's section, so
  // no environment marker decides. It has no home sheet.
  opencode: {
    hooks: "opencode",
    sheetDir: ".config/t3-pstack",
    sheetFile: "models.md",
    env: () => ({ CLAUDE_PLUGIN_ROOT: "/nonexistent" }),
    text: openCodeMandate,
  },
};

// `host` is the environment T3 or another app hands the host; by default, T3's.
// The output names the sheet's path as `<sheet>`.
function runHook(runtime, sheet, command = commands[runtimes[runtime].hooks], host = t3Env[runtimes[runtime].hooks]) {
  const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
  const { sheetDir, sheetFile = "t3-pstack-models.md", env } = runtimes[runtime];
  const sheetRoot = join(home, sheetDir);
  const sheetPath = join(sheetRoot, sheetFile);
  if (sheet !== null) {
    mkdirSync(sheetRoot, { recursive: true });
    writeSheet(sheetPath, sheet);
  }
  try {
    const r = spawnSync("sh", ["-c", command], {
      cwd: pluginRoot,
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...host, ...env(sheetRoot) },
      encoding: "utf8",
    });
    return { status: r.status, out: naming(r.stdout, sheetPath), err: r.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("SessionStart hook", () => {
  // The manifest names Codex's own hooks file instead of relying on Codex's
  // default discovery; `resume` keeps the mandate present after a restart.
  test("declares the hook in the Codex manifest", () => {
    expect(codexManifest.hooks).toBe("./hooks/codex-hooks.json");
    expect(sessionStart.claude.matcher).toBe("startup|resume|clear|compact");
    expect(sessionStart.codex.matcher).toBe("startup|resume|clear|compact");
  });

  test("names only skills that exist", () => {
    const named = [...mandate.matchAll(/(?:pstack:|`\/)([a-z0-9-]+)/g)].map((m) => m[1]);
    const skills = new Set(agentSkills(join(pluginRoot, "skills")).map(({ name }) => name));
    expect(named).toContain("poteto-mode");
    expect(named.filter((name) => !skills.has(name))).toEqual([]);
  });

  // OpenCode skills have no namespace, and OpenCode 1.19.6 and 2.4.5 both
  // refuse `t3-pstack:poteto-mode` (docs/OPENCODE.md, K4).
  test("names each skill on OpenCode without the t3-pstack: namespace OpenCode refuses", () => {
    const { out } = runHook("opencode", null);
    expect(out).not.toContain("t3-pstack:");
    expect(out).toContain("Invoke the `poteto-mode` skill");
    expect(out).toContain("still enter through `poteto-mode`");
  });

  for (const arg of ["cursor", "copilot", ""]) {
    test(`fails on runtime argument ${JSON.stringify(arg)}`, () => {
      const r = runHook("claude", null, `"\${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" ${arg}`);
      expect(r.status).not.toBe(0);
      expect(r.out).toBe("");
      expect(r.err.trimEnd().split("\n")).toEqual([`session-start.sh: unknown runtime '${arg}' (expected claude, codex, antigravity, devin, kiro, or opencode)`]);
    });
  }

  for (const runtime of Object.keys(runtimes)) {
    const { reply = (out) => out, silent = "", text = mandate } = runtimes[runtime];
    const wrap = (out) => (out === silent ? out : reply(out));
    const expected = (off) => (off ? silent : text);
    describe(runtime, () => {
      test("injects the mandate when no sheet exists", () => {
        const r = runHook(runtime, null);
        expect({ ...r, out: wrap(r.out) }).toEqual({ status: 0, out: expected(false), err: "" });
      });

      // iconv rejects a UTF-16 LE sheet that ends mid-character, so the hook
      // cannot decode it and must inject as it does for a missing sheet.
      test("injects the mandate when the sheet cannot be decoded", () => {
        const r = runHook(runtime, Buffer.from([0xff, 0xfe, 0x73, 0x00, 0x65]));
        expect({ status: r.status, out: wrap(r.out) }).toEqual({ status: 0, out: expected(false) });
      });

      for (const { name, sheet, off, shown } of sheetCases) {
        const does = off ? "injects nothing" : shown.length ? "injects the mandate and the sheet's lines" : "injects the mandate";
        test(`${does} when the sheet has ${name}`, () => {
          const r = runHook(runtime, sheet);
          expect({ ...r, out: off ? r.out : wrap(r.out) }).toEqual({ status: 0, out: off ? silent : withSheet(text, shown), err: "" });
        });
      }
    });
  }
});

// OpenCode's gate is the plugin's, per session (tests/opencode-plugin.test.mjs).
describe("the host gate", () => {
  for (const runtime of Object.keys(commands).filter((runtime) => runtime !== "opencode")) {
    const { reply = (out) => out, silent = "" } = runtimes[runtime];
    describe(runtime, () => {
      for (const { name, env, t3 } of hostCases) {
        test(`${t3 ? "injects the mandate" : "injects nothing"} in ${name}`, () => {
          const r = runHook(runtime, null, undefined, env);
          expect({ ...r, out: t3 ? reply(r.out) : r.out }).toEqual({ status: 0, out: t3 ? mandate : silent, err: "" });
        });
        if (t3) {
          test(`injects the mandate and the sheet's lines in ${name}`, () => {
            const r = runHook(runtime, "bug-fix: configured-model\n", undefined, env);
            expect({ ...r, out: reply(r.out) }).toEqual({ status: 0, out: withSheet(mandate, ["bug-fix: configured-model"]), err: "" });
          });
          test(`injects nothing in ${name} when the sheet turns the hook off`, () => {
            expect(runHook(runtime, "bug-fix: configured-model\nsession hook: off\n", undefined, env)).toEqual({ status: 0, out: silent, err: "" });
          });
        } else {
          test(`injects nothing in ${name} when the sheet has role lines`, () => {
            expect(runHook(runtime, "bug-fix: configured-model\nsession hook: on\n", undefined, env)).toEqual({ status: 0, out: silent, err: "" });
          });
        }
      }
    });
  }
});

describe("the machine sheet", () => {
  const run = (runtime, home, env = {}) =>
    spawnSync("sh", ["-c", sessionStart[runtime].hooks[0].command], {
      env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...t3Env[runtime], ...env },
      encoding: "utf8",
    }).stdout;

  test("Antigravity loads its one SessionStart hook with no timeout of its own", () => {
    expect(antigravityHooks("linux")).toEqual([{ type: "command", command: "sh ./hooks/session-start.sh antigravity" }]);
  });

  // session-start.ps1 writes these bytes on Windows too.
  test("Antigravity's reply is the context as one JSON string", () => {
    const reply = (text) => `{"injectSteps":[{"systemMessage":{"systemMessage":${JSON.stringify(text)}}}]}\n`;
    expect(runHook("antigravity", null)).toEqual({ status: 0, out: reply(mandate), err: "" });
    const shown = ['bug-fix: "a\\b"\tcafé'];
    expect(runHook("antigravity", `${shown[0]}\n`)).toEqual({ status: 0, out: reply(withSheet(mandate, shown)), err: "" });
  });

  // Devin fires a SessionStart hook whose matcher is empty, and not one with
  // Claude Code's matcher (#87).
  test("Devin loads its one SessionStart hook from the plugin root, with an empty matcher", () => {
    expect(devinHooks).toEqual({
      SessionStart: [{ matcher: "", hooks: [{ type: "command", command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" devin' }] }],
    });
  });

  test.each(["claude", "codex"])("decides over the %s home sheet", (runtime) => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
    try {
      const machineSheet = join(home, ".config/t3-pstack/models.md");
      mkdirSync(join(home, ".config/t3-pstack"), { recursive: true });
      mkdirSync(join(home, `.${runtime}`));
      writeFileSync(machineSheet, "session hook: off\n");
      writeFileSync(join(home, `.${runtime}`, "t3-pstack-models.md"), "session hook: on\n");
      expect(run(runtime, home)).toBe("");
      writeFileSync(machineSheet, "session hook: on\n");
      writeFileSync(join(home, `.${runtime}`, "t3-pstack-models.md"), "session hook: off\n");
      expect(run(runtime, home)).toBe(mandate);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(["claude", "codex"])("shows the machine sheet's lines over the %s home sheet's", (runtime) => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
    try {
      const machineSheet = join(home, ".config/t3-pstack/models.md");
      mkdirSync(join(home, ".config/t3-pstack"), { recursive: true });
      mkdirSync(join(home, `.${runtime}`));
      writeFileSync(machineSheet, "bug-fix: machine-model\n");
      writeFileSync(join(home, `.${runtime}`, "t3-pstack-models.md"), "bug-fix: home-model\n");
      expect(naming(run(runtime, home), machineSheet)).toBe(withSheet(mandate, ["bug-fix: machine-model"]));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(["antigravity", "devin"])("moves with XDG_CONFIG_HOME on %s", (runtime) => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
    const run = (env = {}) =>
      spawnSync("sh", ["-c", commands[runtime]], {
        cwd: pluginRoot,
        env: { PATH: process.env.PATH, HOME: home, PLUGIN_ROOT: pluginRoot, CLAUDE_PLUGIN_ROOT: pluginRoot, ...t3Env[runtime], ...env },
        encoding: "utf8",
      }).stdout;
    try {
      mkdirSync(join(home, "xdg/t3-pstack"), { recursive: true });
      writeFileSync(join(home, "xdg/t3-pstack/models.md"), "session hook: off\n");
      expect(runtimes[runtime].reply(run())).toBe(mandate);
      expect(run({ XDG_CONFIG_HOME: join(home, "xdg") })).toBe("{}\n");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(["claude", "codex"])("moves with XDG_CONFIG_HOME on %s", (runtime) => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
    try {
      mkdirSync(join(home, "xdg/t3-pstack"), { recursive: true });
      writeFileSync(join(home, "xdg/t3-pstack/models.md"), "session hook: off\n");
      expect(run(runtime, home)).toBe(mandate);
      expect(run(runtime, home, { XDG_CONFIG_HOME: join(home, "xdg") })).toBe("");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("without a machine sheet, each host reads only its own home sheet", () => {
  test("an off sheet in the other host's config directory leaves injection on", () => {
    const home = mkdtempSync(join(tmpdir(), "pstack-hook-"));
    try {
      const run = (runtime) =>
        spawnSync("sh", ["-c", sessionStart[runtime].hooks[0].command], {
          env: { PATH: process.env.PATH, HOME: home, CLAUDE_PLUGIN_ROOT: pluginRoot, ...t3Env[runtime] },
          encoding: "utf8",
        }).stdout;
      mkdirSync(join(home, ".codex"));
      writeFileSync(join(home, ".codex", "t3-pstack-models.md"), "session hook: off\n");
      expect(run("claude")).toBe(mandate);
      expect(run("codex")).toBe("");
      rmSync(join(home, ".codex"), { recursive: true });
      mkdirSync(join(home, ".claude"));
      writeFileSync(join(home, ".claude", "t3-pstack-models.md"), "session hook: off\n");
      expect(run("claude")).toBe("");
      expect(run("codex")).toBe(mandate);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
