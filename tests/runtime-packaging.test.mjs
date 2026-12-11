// Runtime packaging contracts: manifests and hook commands.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAntigravityHooks, validateCodexMarketplace, validateHooks } from "../tools/generate.mjs";
import { hooksFile as antigravityHooksFile } from "../tools/install/antigravity.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("validateCodexMarketplace", () => {
  const manifest = (plugins) => JSON.stringify({ plugins });
  test("needs one entry whose name matches and whose path exists", () => {
    const ok = { name: "pstack", source: { path: "./plugins/pstack" } };
    expect(() =>
      validateCodexMarketplace(manifest([ok]), { expectedName: "pstack", pathExists: () => true }),
    ).not.toThrow();
    expect(() => validateCodexMarketplace(manifest([]), { expectedName: "pstack", pathExists: () => true })).toThrow(
      "expected 1 plugin entry, found 0",
    );
    expect(() =>
      validateCodexMarketplace(manifest([{ ...ok, name: "other" }]), { expectedName: "pstack", pathExists: () => true }),
    ).toThrow('plugin name "other" != Codex manifest name "pstack"');
    expect(() => validateCodexMarketplace(manifest([ok]), { expectedName: "pstack", pathExists: () => false })).toThrow(
      "does not resolve to a directory",
    );
  });
});

describe("manifests", () => {
  const json = (rel) => JSON.parse(readFileSync(join(repoRoot, rel), "utf8"));
  const claude = json("plugins/pstack/.claude-plugin/plugin.json");
  const codex = json("plugins/pstack/.codex-plugin/plugin.json");
  const antigravity = json("plugins/pstack/.antigravity-plugin/plugin.json");
  const claudeMarketplace = json(".claude-plugin/marketplace.json");
  const codexMarketplace = json(".agents/plugins/marketplace.json");
  const devPackage = json("package.json");

  test("the plugin and marketplace manifests agree on every fact they repeat", () => {
    const shared = ({ name, author, homepage, repository, license, keywords }) =>
      ({ name, author, homepage, repository, license, keywords });
    expect(Object.values(shared(claude))).not.toContain(undefined);
    expect(shared(codex)).toEqual(shared(claude));
    expect(claudeMarketplace.owner).toEqual(claude.author);
    expect(claudeMarketplace.plugins.map(({ name, source }) => [name, source])).toEqual([[claude.name, "./plugins/pstack"]]);
    expect(codex.version).toBe(claude.version);
    // Claude Code 2.1.340 rejects a plugin manifest with a key it does not know,
    // and it does not know displayName.
    expect(claude).not.toHaveProperty("displayName");
    // Antigravity silently drops a top-level field it does not know, such as
    // license or keywords, and reads a relative logo path.
    const { name, author, homepage, repository, displayName, version } = antigravity;
    expect({ name, author, homepage, repository, displayName, version }).toEqual({
      name: claude.name,
      author: claude.author,
      homepage: claude.homepage,
      repository: claude.repository,
      displayName: "t3-pstack (pstack for T3 Code)",
      version: claude.version,
    });
    expect(existsSync(join(repoRoot, "plugins/pstack", antigravity.logo))).toBe(true);
    expect(claudeMarketplace.plugins[0].version).toBe(claude.version);
    expect(devPackage.version).toBe(claude.version);
    expect(codexMarketplace.name).toBe(claudeMarketplace.name);
    expect(codexMarketplace.interface.displayName).toBe(codex.interface.displayName);
    expect(codexMarketplace.plugins.map(({ name, source, category }) => [name, source.path, category])).toEqual([
      [codex.name, claudeMarketplace.plugins[0].source, codex.interface.category],
    ]);
  });

  // Upstream ships this file, and tools/upstream.json excludes it from the sync.
  test("there is no root Agent Plugins manifest", () => {
    expect(
      existsSync(join(repoRoot, "plugins/pstack/plugin.json")),
      "delete plugins/pstack/plugin.json: Codex reads a plugin with that Agent Plugins manifest as an Agent Plugin and truncates each injected SKILL.md to 8,000 bytes, which cuts poteto-mode off mid-file",
    ).toBe(false);
  });
});

describe("validateHooks", () => {
  const hooks = (command, commandWindows) =>
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command, commandWindows }] }] } });
  const exec = { mode: 0o755 };
  const plain = { mode: 0o644 };

  test("accepts an executable script under the plugin root", () => {
    const statOf = (rel) => (rel === "hooks/session-start.sh" ? exec : null);
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"'), { statOf })).not.toThrow();
  });

  test("checks the script, not the runtime argument after it", () => {
    const cmd = hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" codex');
    const statOf = (rel) => (rel === "hooks/session-start.sh" ? exec : null);
    expect(() => validateHooks(cmd, { statOf })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: () => plain })).toThrow("hooks/session-start.sh is not executable");
    expect(() => validateHooks(cmd, { statOf: () => null, file: "hooks/codex-hooks.json" })).toThrow(
      "hooks/codex-hooks.json:\n  SessionStart: hooks/session-start.sh does not exist",
    );
  });

  test("names a missing or non-executable target", () => {
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/nope"'), { statOf: () => null })).toThrow(
      "SessionStart: hooks/nope does not exist",
    );
    expect(() => validateHooks(hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"'), { statOf: () => plain })).toThrow(
      "hooks/session-start.sh is not executable",
    );
  });

  test("checks the Windows override path without requiring an executable bit for PowerShell", () => {
    const cmd = hooks(
      '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" codex',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.ps1"',
    );
    const statOf = (rel) => rel.endsWith(".sh") ? exec : plain;
    expect(() => validateHooks(cmd, { statOf })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: (rel) => rel.endsWith(".sh") ? exec : null })).toThrow(
      "SessionStart: hooks/session-start.ps1 does not exist",
    );
  });

  test("names a hook without a command, even when it has a Windows override", () => {
    const windows = 'powershell.exe -File "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.ps1"';
    for (const cmd of [hooks(undefined), hooks(undefined, windows)]) {
      expect(() => validateHooks(cmd, { statOf: () => plain })).toThrow(
        "SessionStart: hook must have required properties command",
      );
    }
  });

  test("faults a Windows override that is not a string and names the file", () => {
    const cmd = hooks('"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', 5);
    expect(() => validateHooks(cmd, { statOf: () => exec, file: "hooks/codex-hooks.json" })).toThrow(
      "hooks/codex-hooks.json:\n  SessionStart: commandWindows must be string",
    );
  });

  test("faults a key no hook type documents, so a misspelt override is not dropped", () => {
    const hook = { type: "command", command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"', commandWindow: "x.ps1" };
    const cmd = JSON.stringify({ hooks: { SessionStart: [{ hooks: [hook] }] } });
    expect(() => validateHooks(cmd, { statOf: () => exec })).toThrow("SessionStart: unknown key commandWindow");
  });

  test("accepts a prompt hook, which carries a prompt instead of a command", () => {
    const stop = (hook) => JSON.stringify({ hooks: { Stop: [{ hooks: [hook] }] } });
    expect(() => validateHooks(stop({ type: "prompt", prompt: "Review $ARGUMENTS" }), { statOf: () => null })).not.toThrow();
    expect(() => validateHooks(stop({ type: "prompt" }), { statOf: () => null })).toThrow(
      "Stop: hook must have required properties prompt",
    );
    expect(() => validateHooks(stop({ type: "webhook", command: "x" }), { statOf: () => null })).toThrow(
      'Stop: hook type "webhook" is not one of command, http, mcp_tool, prompt, agent',
    );
    expect(() => validateHooks(stop({ type: "constructor" }), { statOf: () => null })).toThrow(
      'Stop: hook type "constructor" is not one of command, http, mcp_tool, prompt, agent',
    );
  });

  test("faults an event whose value is not a list of matcher groups", () => {
    expect(() => validateHooks(JSON.stringify({ hooks: { SessionStart: {} } }), { statOf: () => exec })).toThrow(
      "hooks/hooks.json:\n  hooks.SessionStart must be array",
    );
  });

  test("a file the command reads only has to exist", () => {
    const cmd = hooks('cat "${CLAUDE_PLUGIN_ROOT}/hooks/session-start-context.md"');
    expect(() => validateHooks(cmd, { statOf: () => plain })).not.toThrow();
    expect(() => validateHooks(cmd, { statOf: () => null })).toThrow(
      "SessionStart: hooks/session-start-context.md does not exist",
    );
  });

  test("rejects a command that does not go through the plugin root", () => {
    expect(() => validateHooks(hooks("cat /etc/motd"), { statOf: () => exec })).toThrow(
      "does not reference ${CLAUDE_PLUGIN_ROOT}",
    );
  });
});


describe("validateAntigravityHooks", () => {
  const file = (spec) => JSON.stringify({ "t3-pstack": spec });
  const run = { type: "command", command: "sh ./hooks/session-start.sh antigravity" };

  test.each(["linux", "win32"])("passes the file the installer writes on %s", (platform) => {
    const statOf = (rel) => existsSync(join(repoRoot, "plugins/pstack", rel));
    expect(() => validateAntigravityHooks(antigravityHooksFile(platform), { statOf })).not.toThrow();
  });

  test("faults a PowerShell script missing from the plugin", () => {
    expect(() => validateAntigravityHooks(antigravityHooksFile("win32"), { statOf: () => null })).toThrow(
      "t3-pstack: hooks/session-start.ps1 does not exist in the plugin",
    );
  });

  test("faults a script missing from the plugin", () => {
    expect(() => validateAntigravityHooks(file({ SessionStart: [run] }), { statOf: () => null })).toThrow(
      "t3-pstack: hooks/session-start.sh does not exist in the plugin",
    );
  });

  test("faults a command that runs no plugin script, since it starts in the plugin root", () => {
    expect(() =>
      validateAntigravityHooks(file({ SessionStart: [{ command: '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh" claude' }] }), { statOf: () => true }),
    ).toThrow("command does not run a plugin script with sh ./<path> or powershell.exe -File ./<path>");
  });

  test("faults Claude Code's shape and Devin's, which Antigravity would not load", () => {
    const claudeShape = readFileSync(join(repoRoot, "plugins/pstack/hooks/hooks.json"), "utf8");
    expect(() => validateAntigravityHooks(claudeShape, { statOf: () => true })).toThrow("unknown key matcher, hooks");
    const devinShape = readFileSync(join(repoRoot, "plugins/pstack/hooks.json"), "utf8");
    expect(() => validateAntigravityHooks(devinShape, { statOf: () => true })).toThrow("SessionStart must be object");
    expect(() => validateAntigravityHooks(file({ SessionStart: [{ ...run, matcher: "startup" }] }), { statOf: () => true })).toThrow(
      "unknown key matcher",
    );
  });
});
