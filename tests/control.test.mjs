import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  const control = (...args) => run(join(bin, "pstack"), ...args);
  return { path, data, settings, install, control };
}

test("off remembers a removed instance, repairs drift on retry and survives update", () => {
  const { path, settings, install, control } = fixture();
  const profile = antigravityProfile(settings, "agy");
  const active = join(profile, "config/plugins/t3-pstack");
  expect(install("install").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  writeFileSync(settings, "{}");
  const off = control("off", "t3");
  expect(existsSync(active), "off must stop discovery in recorded Antigravity profiles").toBe(false);
  expect(off.status, off.stderr).toBe(0);
  expect(install("update").status).toBe(0);
  expect(existsSync(active)).toBe(false);
  expect(control("status").stdout).toContain("T3 off");
  expect(install("doctor").stdout).toContain("T3 off");
  expect(control("on", "t3").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  expect(control("off").status).toBe(0);
  const entry = path(".config/opencode/plugins/t3-pstack.js");
  mkdirSync(join(entry, ".."), { recursive: true });
  writeFileSync(entry, "user code");
  expect(control("off").status).toBe(1);
  expect(readFileSync(entry, "utf8")).toBe("user code");
  expect(control("status").stdout).toContain("incomplete");
  expect(existsSync(path(".local/share/orca-pstack"))).toBe(false);
});

test("a command of the same name is never replaced", () => {
  const { path, install } = fixture();
  const file = path(".local/bin/pstack");
  writeFileSync(file, "some other tool");
  const result = install("install");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("pstack");
  expect(readFileSync(file, "utf8")).toBe("some other tool");
});

test("the shared dispatcher calls installed ports in order even when one fails", () => {
  const { path, install, control } = fixture();
  expect(install("install").status).toBe(0);
  const other = path(".local/share/orca-pstack");
  mkdirSync(join(other, "installer/tools"), { recursive: true });
  writeFileSync(join(other, "receipt.json"), "{}");
  writeFileSync(join(other, "installer/tools/install.mjs"), 'console.log("Orca", process.argv[2]); process.exitCode = 1;');
  const both = control("off");
  expect(both.status).toBe(1);
  expect(both.stdout).toStartWith("Orca disable\nT3 off");
  expect(control("on", "t3").stdout).not.toContain("Orca");
  expect(control("status", "orca").stdout.trim()).toBe("Orca status");
  expect(control("off", "../bad").status).toBe(2);
});
