import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, ownedPlugin, preserveExtras, readJson, writeAtomic } from "./common.mjs";

const uri = (path) => pathToFileURL(path).href;
const text = (path) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error(`unrecognized file at ${path}`);
  return readFileSync(path, "utf8");
};

// Both majors accept a package URI. Version 2 rejects a raw module.
export function privateOpenCode({ data, on, version, hint }, write) {
  const entry = join(data, "opencode");
  const config = join(data, "opencode.json");
  const pkg = (v) => JSON.stringify({ name: "t3-pstack", version: v, type: "module", main: "./index.js", exports: "./index.js" }) + "\n";
  // OpenCode 1 inserts $schema even into {}, leaving a trailing comma.
  const schema = { $schema: "https://opencode.ai/config.json" };
  const active = JSON.stringify({ ...schema, plugin: [uri(entry)] }) + "\n";
  const inactive = JSON.stringify(schema) + "\n";
  const files = [
    [join(entry, "index.js"), 'export { default } from "../plugin/hooks/opencode.mjs";\n'],
    [join(entry, "package.json"), pkg(version)],
    [config, on ? active : inactive],
  ];
  if (lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`unrecognized link ${entry}`);
  if (write) mkdirSync(entry, { recursive: true });
  const checks = [];
  for (const [path, wanted] of files) {
    const old = text(path);
    if (old === wanted) continue;
    const known = old === undefined || (path === config && [active, inactive].includes(old)) ||
      (path.endsWith("package.json") && old === pkg(readJson(path).version));
    if (write && known) writeAtomic(path, wanted);
    else checks.push(check("OpenCode", false, `${path} ${known ? "needs update" : "has unknown ownership"}`, known ? hint : `review and move ${path} aside`));
  }
  return checks.length ? checks : [check("OpenCode", true, config)];
}

// A global file plugin executes even when OpenCode 2's plugin list is empty.
export function retireOpenCode(home, { hint, pluginRoot }, write, steps = []) {
  const entry = join(home.dir, "plugins/t3-pstack.js");
  const copy = join(home.dir, "t3-pstack");
  const expected = `export { default } from ${JSON.stringify(uri(join(copy, "hooks/opencode.mjs")))};\n`;
  const loader = text(entry);
  if (loader !== undefined) {
    if (!write || loader !== expected) return [check("global plugin", false, `${entry} is ${loader === expected ? "active" : "unrecognized"}`, loader === expected ? hint : `review and move ${entry} aside`)];
    unlinkSync(entry);
    steps.push(`removed ${entry}`);
  }
  if (!lstatSync(copy, { throwIfNoEntry: false })) return [];
  if (!ownedPlugin(copy, pluginRoot) || !existsSync(join(copy, "hooks/opencode.mjs"))) {
    return [check("legacy copy", false, `review ${copy}`, `move ${copy} aside before updating`)];
  }
  if (!write) return [check("legacy copy", false, copy, hint)];
  preserveExtras(copy, pluginRoot, dirname(home.dir), steps);
  rmSync(copy, { recursive: true });
  steps.push(`removed ${copy}`);
  return [];
}
