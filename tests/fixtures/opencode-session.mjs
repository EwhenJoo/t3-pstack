// Runs hooks/opencode.mjs the way one OpenCode major does, and prints what
// the plugin added as JSON: { hooks, skillPaths, skills, systems }.
//
//   bun opencode-session.mjs <plugin module> <shape> <steps JSON>
//
// <shape> is `server`, as OpenCode 1.x loads a plugin: it calls `server`,
// hands the config hook a config that already lists one skills path, and asks
// the system transform for each request's system prompt. Or `setup`, as
// OpenCode 2.x does: it calls `setup` with a context whose skill editor and
// session hook record what the plugin adds. Or `setup-1x`, the context
// OpenCode 1.x passes to `setup` too, which has a skill editor and no session.
//
// A step is { session, system }, one request in session `session` whose
// system prompt holds the text `system`, or { sheet }, which writes the
// machine's model sheet before the next request.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [module, shape, stepsJson] = process.argv.slice(2);
const plugin = (await import(pathToFileURL(module).href)).default;

const added = [];
const editor = { add: (skill) => added.push(skill) };
let config = null;
let request = async () => [];
let hooks = [];
if (shape === "server") {
  const registered = await plugin.server({});
  hooks = Object.keys(registered);
  config = { skills: { paths: ["/user/skills"] } };
  await registered.config?.(config);
  request = async (sessionID, system) => {
    const output = { system: [`You are opencode.\n${system}`] };
    await registered["experimental.chat.system.transform"]?.({ sessionID, model: {} }, output);
    return output.system.slice(1);
  };
} else {
  let context;
  const ctx = {
    skill: {
      transform: async (edit) => {
        hooks.push("skill.transform");
        edit(editor);
      },
    },
    ...(shape === "setup" && {
      session: {
        hook: async (name, fn) => {
          hooks.push(`session.${name}`);
          context = fn;
        },
      },
    }),
  };
  await plugin.setup(ctx);
  request = async (sessionID, system) => {
    const event = { sessionID, system: [{ type: "text", text: "You are opencode." }, { type: "text", text: system }], tools: {} };
    await context?.(event);
    return event.system.slice(2).map((part) => part.text);
  };
}

const systems = [];
for (const step of JSON.parse(stepsJson)) {
  if ("sheet" in step) {
    const sheet = join(process.env.HOME, ".config/t3-pstack/models.md");
    mkdirSync(dirname(sheet), { recursive: true });
    writeFileSync(sheet, step.sheet);
    continue;
  }
  systems.push(await request(step.session, step.system));
}
const skills = added.map(({ id, name, description, autoinvoke, path, content }) => ({ id, name, description, autoinvoke, path, start: content.slice(0, 40) }));
console.log(JSON.stringify({ hooks, skillPaths: config?.skills.paths ?? null, skills, systems }));
