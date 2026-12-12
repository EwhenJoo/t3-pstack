import { join } from "node:path";

export function wired(home) {
  const data = join(home, ".local/share/t3-pstack");
  return {
    claudeAgent: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CODE_PLUGIN_DIRS", value: join(data, "plugin") }] },
    codex: { driver: "codex", config: { launchArgs: "-c plugins.t3-pstack@t3-pstack.enabled=true" } },
    opencode: { driver: "opencode", environment: [{ name: "OPENCODE_CONFIG", value: join(data, "opencode.json") }] },
  };
}
