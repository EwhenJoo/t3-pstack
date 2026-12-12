import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { antigravityProfile } from "../tools/install/homes.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const node = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "control-"));
  roots.push(home);
  const path = (...parts) => join(home, ...parts);
  const bin = path(".local/bin");
  const data = path(".local/share/t3-pstack");
  const settings = path(".t3/userdata/settings.json");
  mkdirSync(bin, { recursive: true });
  mkdirSync(path(".t3/userdata"), { recursive: true });
  writeFileSync(settings, JSON.stringify({ providerInstances: { agy: { driver: "antigravity" } } }));
  const run = (...args) => spawnSync(node, args, { cwd: home, encoding: "utf8", env: { HOME: home, PATH: bin } });
  const install = (command, ...args) => run(join(repo, "tools/install.mjs"), command, "--source", repo, ...args);
  return { path, data, settings, install };
}

test("disable survives update without a receipt, dispatcher or installer copy", () => {
  const { install, path, data, settings } = fixture();
  const active = join(antigravityProfile(settings, "agy"), "config/plugins/t3-pstack");
  expect(install("install").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  for (const verb of ["disable", "disable", "update", "status", "doctor"]) {
    const result = install(verb);
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain("T3 off");
    expect(existsSync(active)).toBe(false);
  }
  expect(existsSync(path(".local/bin/pstack")), "installer wrote a dispatcher").toBe(false);
  expect(existsSync(join(data, "receipt.json"))).toBe(false);
  expect(existsSync(join(data, "installer"))).toBe(false);
  expect(readFileSync(join(data, "off"), "utf8")).toBe("");
  expect(install("enable").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  expect(existsSync(join(data, "off"))).toBe(false);
});

test("a removed instance is not remembered or recreated", () => {
  const { install, settings, path } = fixture();
  const profile = antigravityProfile(settings, "agy");
  expect(install("install").status).toBe(0);
  rmSync(profile, { recursive: true });
  writeFileSync(settings, JSON.stringify({ providerInstances: {} }));
  expect(install("update").status).toBe(0);
  expect(existsSync(profile), "update resurrected a removed instance").toBe(false);
});

test("repeated updates never promote a cleanup-only Kiro home", () => {
  const { install, path } = fixture();
  mkdirSync(path(".kiro"));
  symlinkSync(node, path(".local/bin/kiro-cli"));
  for (const command of ["install", "update"]) {
    expect(install(command).status).toBe(0);
    expect(existsSync(path(".kiro/skills/poteto-mode")), "update installed into a shared Kiro home").toBe(false);
  }
});

test("enable restores Antigravity and reports unavailable OpenCode without removing it", () => {
  const { path, install, settings, data } = fixture();
  expect(install("install").status).toBe(0);
  expect(install("disable").status).toBe(0);
  const entry = path(".config/opencode/plugins/t3-pstack.js");
  mkdirSync(join(entry, ".."), { recursive: true });
  const hook = pathToFileURL(path(".config/opencode/t3-pstack/hooks/opencode.mjs"));
  writeFileSync(entry, `export { default } from ${JSON.stringify(hook.href)};\n`);
  const result = install("enable");
  expect(existsSync(entry), "enable ran the off adapter for an unsupported provider").toBe(true);
  const active = join(antigravityProfile(settings, "agy"), "config/plugins/t3-pstack");
  expect(existsSync(active), "unavailable OpenCode blocked Antigravity activation").toBe(true);
  expect(existsSync(join(data, "off"))).toBe(false);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("T3 on | incomplete");
});

test("the installer never prints SCP credentials", () => {
  const { path } = fixture();
  const result = spawnSync(node, [join(repo, "tools/install.mjs"), "install", "--source", "user:secret@example.test:repo.git"], { env: { HOME: path(), PATH: path(".local/bin") }, encoding: "utf8" });
  expect(result.stdout + result.stderr).not.toContain("secret");
});

test("status reads a PowerShell model sheet", () => {
  const { install, path } = fixture();
  mkdirSync(path(".config/t3-pstack"), { recursive: true });
  const sheet = path(".config/t3-pstack/models.md");
  writeFileSync(sheet, Buffer.from("\ufeffsession hook: off\r\n", "utf16le"));
  expect(install("install").stdout).toContain("session hook off");
});

test("doctor diagnoses a directory at the model sheet path", () => {
  const { install, path } = fixture();
  expect(install("install").status).toBe(0);
  const sheet = path(".config/t3-pstack/models.md");
  mkdirSync(sheet, { recursive: true });
  const result = install("doctor");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("regular file");
});

test("disable hints keep the source of a fork", () => {
  const { path, settings } = fixture();
  writeFileSync(settings, JSON.stringify({ providerInstances: { kiro: { driver: "kiro", environment: [{ name: "KIRO_HOME", valueRedacted: true }] } } }));
  const result = spawnSync(node, [join(repo, "tools/install.mjs"), "disable", "--source", "example/fork"], {
    env: { HOME: path(), PATH: path(".local/bin") }, encoding: "utf8",
  });
  expect(result.stdout, "the retry command switched marketplace sources").toContain("github:example/fork disable --source example/fork");
});
