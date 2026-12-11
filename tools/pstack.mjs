#!/usr/bin/env node
// pstack dispatcher v1. Dynamic imports also work in an extensionless Node 20 executable.
async function main() {
  const { spawnSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const [verb, port, ...extra] = process.argv.slice(2);
  const ports = ["orca", "t3"];
  const commands = { off: "disable", on: "enable", status: "status" };
  if (!Object.hasOwn(commands, verb) || (port !== undefined && !ports.includes(port)) || extra.length) {
    console.error("usage: pstack <off|on|status> [orca|t3]");
    return 2;
  }
  const home = homedir();
  let failed = false;
  let found = false;
  for (const name of port ? [port] : ports) {
    const id = name + "-pstack";
    const root = join(home, ".local/share", id);
    const installer = join(root, "installer/tools/install.mjs");
    const receipt = existsSync(join(root, "receipt.json"));
    const label = name === "t3" ? "T3" : "Orca";
    if (!receipt || !existsSync(installer)) {
      const legacy = [
        join(root, "plugin"),
        join(process.env.CODEX_HOME || join(home, ".codex"), "plugins/cache", id),
        join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "plugins/cache", id),
        join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode/plugins", id + ".js"),
        join(home, ".gemini/config/plugins", id),
      ].some(existsSync);
      if (receipt || legacy) {
        console.error(label + (receipt ? " incomplete" : " legacy install") + " | Run npx -y github:chhoumann/" + id + " update.");
        failed = found = true;
      }
      continue;
    }
    found = true;
    const run = spawnSync(process.execPath, [installer, commands[verb]], { stdio: "inherit" });
    if (run.status !== 0) failed = true;
  }
  if (!found) console.log((port || "pstack") + " not installed.");
  else if (verb !== "status") console.log("Restart open chats and provider servers.");
  return failed ? 1 : 0;
}
main().then((code) => { process.exitCode = code; });
