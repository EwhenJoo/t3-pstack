import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { check, readJson, resolveCli, tempBeside, writeAtomic } from "./common.mjs";

export const dataRoot = (home) => join(home, ".local/share/t3-pstack");
const receiptPath = (data) => join(data, "receipt.json");
const recovery = "run npx -y github:chhoumann/t3-pstack update";

export function receipt(data) {
  if (!existsSync(receiptPath(data))) return;
  const record = readJson(receiptPath(data));
  if (record.schema !== 1 || record.port !== "t3" || typeof record.on !== "boolean") {
    throw new Error(`unrecognized ${receiptPath(data)}`);
  }
  return record;
}

export function remember(data, homes, { on, source, version }) {
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const targets = homes.map(({ harness, dir, bin, from }) => ({ harness, dir, bin, ...(from.includes("legacy") ? { legacy: true } : {}) }));
  const record = { schema: 1, port: "t3", on, version, source: source.arg, targets };
  writeAtomic(receiptPath(data), JSON.stringify(record, null, 2) + "\n");
}

function command(home, root) {
  const bin = join(home, ".local/bin");
  const script = readFileSync(join(root, "tools/pstack.mjs"), "utf8");
  const windows = process.platform === "win32";
  const path = join(bin, windows ? "pstack.cmd" : "pstack");
  const other = resolveCli("pstack");
  if (other && resolve(other) !== path) throw new Error(`${other} already provides pstack`);
  const files = windows
    ? [[join(bin, "pstack.mjs"), script], [path, '@node "%~dp0pstack.mjs" %*\r\n']]
    : [[path, script]];
  mkdirSync(bin, { recursive: true });
  for (const [file, text] of files) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) writeFileSync(file, text, { flag: "wx", mode: 0o755 });
    else if (!stat.isFile() || readFileSync(file, "utf8") !== text) throw new Error(`unrecognized ${file}`);
  }
  return path;
}

// Keep a runnable copy independent of the npx cache and of any live plugin.
// Only the installer executes. A local --source supplies plugin data and pins.
export function provision(home, data, root, sourceRoot) {
  const path = join(data, "installer");
  if (resolve(root) !== path) {
    const old = path + ".previous";
    if (!existsSync(path) && existsSync(old)) renameSync(old, path);
    for (const dir of [path, old]) {
      if (existsSync(dir) && !existsSync(join(dir, ".t3-pstack"))) throw new Error(`unrecognized ${dir}`);
    }
    const fresh = tempBeside(path);
    mkdirSync(fresh);
    writeFileSync(join(fresh, ".t3-pstack"), "");
    for (const file of ["tools/install.mjs", "tools/install", "tools/pstack.mjs", "tools/plugin.mjs"]) {
      cpSync(join(root, file), join(fresh, file), { recursive: true });
    }
    for (const file of ["plugins/pstack", "tools/frozen-hooks.json"]) {
      cpSync(realpathSync(join(sourceRoot, file)), join(fresh, file), { recursive: true });
    }
    if (existsSync(old)) rmSync(old, { recursive: true });
    if (existsSync(path)) renameSync(path, old);
    renameSync(fresh, path);
    if (existsSync(old)) rmSync(old, { recursive: true });
  }
  try {
    const bin = command(home, root);
    return check("command", true, bin);
  } catch (err) {
    return check("command", false, err.message, `keep the other command and use npx -y github:chhoumann/t3-pstack disable, or move it and ${recovery}`);
  }
}

export function summary(report) {
  const { on, failed, settings, homes, hook } = report;
  const unchecked = on || settings.error || settings.secrets.length || homes.some((h) => h.checks.some((c) => c.name === "CLI" && !c.ok));
  const parts = [`T3 ${on ? "on" : "off"}`];
  if (failed) parts.push("incomplete");
  else parts.push(unchecked ? "standalone unchecked" : "standalone clean");
  if (on) parts.push(`session hook ${hook}`);
  return parts.join(" | ");
}

export function park(path, parked) {
  if (!existsSync(path)) return [];
  if (existsSync(parked)) throw new Error(`both ${path} and ${parked} exist`);
  mkdirSync(dirname(parked), { recursive: true });
  renameSync(path, parked);
  return [`parked ${path}`];
}
