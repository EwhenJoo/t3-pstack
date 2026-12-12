# OpenCode as a host

## Current setup

Set `OPENCODE_CONFIG` in each T3 OpenCode instance to the absolute path of `~/.local/share/t3-pstack/opencode.json`. Turn Sensitive off for this path. Leave `serverUrl` blank so T3 launches its own server. A client cannot control discovery inside a shared server. A separately managed server needs its own dedicated process, environment and restart, and the installer cannot verify it.

OpenCode still reads the base configuration. If you already set `OPENCODE_CONFIG`, review the previous file and move settings you want everywhere into the base config. Keep instance-only settings in that provider's own configuration. Resolve conflicts before changing the variable. Keep the generated overlay under installer control. A static plugin entry in `OPENCODE_CONFIG_CONTENT` would bypass the switch.

The overlay names a local package directory by file URI. Version 2 rejects a raw module path. The package imports the plugin from the private copy shared with Claude Code. Off leaves only the schema URL in the overlay. OpenCode 1.19.6 rewrote an empty object with a trailing comma when adding the schema itself. Supplying the schema keeps the file valid across restarts.

Run `update` to retire the generated global loader. Review any unrecognized files it reports. Restart provider servers after changing the setup or switching. On Linux, `tests/opencode-e2e.test.mjs` exercised T3 0.1.16-nightly.20261211.6068 with OpenCode 1.19.6 and 2.5.1. A direct launch with the orchestration heading in the project could neither list nor invoke the skill. Real T3 threads received the routing text on both majors.

## Historical measurements for 2.11

The remainder describes the earlier global loader. Its installation instructions and standalone behavior applied to 2.11 only. The session heading still controls routing after T3 loads the plugin.

Issue [#77](https://github.com/chhoumann/t3-pstack/issues/77) asks for t3-pstack's skills and session-start routing text in a T3 thread that runs on OpenCode. This record holds what was measured on a real T3 and on both OpenCode majors, the options for how the plugin recognizes a T3 session, the one the owner chose, and the design as built, with the real sessions that prove it ([section 9](#9-proof-on-real-sessions)).

The Orca port did the same work in [orca-pstack PR 16](https://github.com/chhoumann/orca-pstack/pull/16). Its plugin gates on the environment markers that `session-start.sh` reads. Under T3 that gate fails, because T3 sets no marker on the OpenCode process (E1, E2, E3).

## Versions and method

Run on 2026-12-07 on a Linux host:

- T3 Code `0.1.15-nightly.20261206.5825`, the build this host's T3 service runs.
- OpenCode `1.19.6`, the npm `opencode-ai` latest. `opencode --version` prints `1.19.6`.
- OpenCode `2.4.5`, the `opencode-linux-x64.tar.gz` asset of the `v2.4.5` release of `anomalyco/opencode`. Its SHA-256 matched the release's `SHA256SUMS` line (`51a439e5...40fdff`). `opencode --version` prints `opencode v2.4.5`. npm has no 2.x release. The issue used 2.3.0, which was not tested.

Evidence labels:

- **measured**: ran here, and the output line is quoted.
- **source**: read in the T3 server bundle (`strings` of the `t3` binary, which keeps the TypeScript module paths) or in OpenCode's source at the tag.
- **inferred**: follows from the above.

Every run used a throwaway `HOME` with its own `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, and `XDG_STATE_HOME`, and `env -i`, so no marker from this shell leaked in. The real `~/.config/opencode` and `~/.t3` were not written.

- **A throwaway T3.** `t3 serve --base-dir <tmp>/t3 --port 3991 --host 127.0.0.1 --no-browser`, then `t3 project add <tmp>/proj`. Its `settings.json` held two OpenCode instances, `opencode` and `opencode2`. Each `binaryPath` pointed at a wrapper that wrote its arguments and `env | sort` to a file and then ran the real binary.
- **A T3 thread.** `t3 thread start . "Reply with exactly: OK" --provider <instance> --model e2e/echo --wait --json --base-dir <tmp>/t3`. Every thread below printed `"status":"completed","reply":"OK","error":null`.
- **A stand-in model.** OpenCode's config named an OpenAI-compatible provider on `127.0.0.1` that logged each request body and replied `OK`, or with one scripted tool call. It is the provider in orca-pstack's `tests/opencode-e2e.test.mjs`. So each finding about a session reads the exact system prompt and tools the session sent.
- **A spike plugin.** One file in `<config>/opencode/plugins/` that logs what each major calls, adds the skills, and appends a fixed marker string to the system prompt when T3's orchestration section is there. Its source is in [the appendix](#appendix-the-spike-plugin).

## Results

| Id | Question | Answer | Evidence |
| --- | --- | --- | --- |
| E1 | What T3 sets on an OpenCode 1.19.6 process | No T3 marker | measured, [section 1](#1-what-t3-sets-on-an-opencode-process) |
| E2 | The same on OpenCode 2.4.5 | No T3 marker | measured, section 1 |
| E3 | `session-start.sh` under that environment | Prints nothing | measured, section 1 |
| S1 | A per-session sign of a T3 thread | T3's `## T3 Code orchestration` section in the system prompt, on both majors | measured, [section 2](#2-what-marks-a-t3-session) |
| S2 | When T3 sends that section | Only when its MCP tools are attached to the session | source, section 2 |
| P1 | A global plugin in OpenCode 1.19.6 under T3 | Loads in T3's `opencode serve` | measured, [section 3](#3-the-plugin-on-both-majors) |
| P2 | The same in OpenCode 2.4.5 | Loads, with the 2.x plugin API | measured, section 3 |
| P3 | One module for both majors | Works. 1.19.6 runs both of its shapes | measured, section 3 |
| K1 | Skills on 1.19.6 | `skills.paths` loads all 68 from an absolute path | measured, [section 4](#4-skills-and-plugin-root) |
| K2 | Skills on 2.4.5 | `ctx.skill.transform` adds all 68 | measured, section 4 |
| K3 | `<plugin root>` | The skill tool names the copy's skill folder on both majors | measured, section 4 |
| K4 | `t3-pstack:poteto-mode` | Refused on both majors | measured, section 4 |
| C1 | Beside orca-pstack PR 16 | One `poteto-mode` and one routing text in every case | measured, [section 5](#5-coexistence-with-orca-pstack) |
| C2 | orca-pstack PR 16 on OpenCode 2.4.5 | Failed to load at `24d7fc3`. Loads at `27aa02b` | measured, section 5 and section 9 |
| D1 | Dispatch from an OpenCode thread | `orchestrator_capabilities` and `delegate_task` work | measured, [section 6](#6-dispatch) |
| D2 | Sheet entries for OpenCode | Accepted and checked per instance. `models.json` needs no change | measured, section 6 |
| D3 | An instance's own `environment` in T3's settings | Reaches `opencode serve` | measured, section 6 |

## 1. What T3 sets on an OpenCode process

T3 starts OpenCode as `opencode serve --hostname=127.0.0.1 --port=<n>` and drives it over HTTP. It does not use ACP (measured: the wrapper logged `ARGS: serve --hostname=127.0.0.1 --port=33995` for thread `mcp:27e0427c`). It picks the 1.x or 2.x adapter from `opencode --version` (source: `provider-opencode/src/server/versionProbe.ts`, `generation: major >= 2 ? "v2" : "v1"`).

The environment of the thread's `serve` process, with the values of the two passwords left out:

| Variable | 1.19.6 (thread `mcp:27e0427c`) | 2.4.5 (thread `mcp:61404aae`) |
| --- | --- | --- |
| `OPENCODE_CONFIG_CONTENT` | `{}` | `{}` |
| `OPENCODE_SERVER_PASSWORD` | set | set |
| `OPENCODE_PASSWORD` | | set |
| `NoDefaultCurrentDirectoryInExePath` | `1` | `1` |
| Everything else | T3's own environment | T3's own environment |

There is no `T3CODE_THREAD_ID`, no `T3_ACP_MCP_ENDPOINT`, and no other `T3*` variable. T3 builds the environment from its own and the instance's (source: `OpenCodeAdapterV2Driver.create` calls `mergeProviderInstanceEnvironment(input.environment, hostEnvironment)`, and `startServerAttempt` adds only `OPENCODE_SERVER_PASSWORD` and `OPENCODE_CONFIG_CONTENT`). On 2.x, T3 shares one server between threads (source: `OpenCodeServerOwner`, with a 30-second idle TTL), so it could not set a thread ID on the process.

This host's T3 service runs with `T3CODE_HOME`, `T3CODE_HOST`, `T3CODE_PORT`, `T3CODE_TELEMETRY_ENABLED`, `T3CODE_OTEL_SDK_DISABLED`, `T3_SERVICE_LAUNCHER_CONTEXT`, and `T3_BOOT_SERVICE_UNIT` (measured: the variable names in `/proc/<pid>/environ` of `t3 serve`). An OpenCode process it starts would inherit them (inferred from the table). They are no gate. A `t3 serve` from a terminal has none of them (E1). Two of them, `T3CODE_TELEMETRY_ENABLED` and `T3CODE_OTEL_SDK_DISABLED`, also reached an Orca worker in orca-pstack's own spike.

The hook script itself confirms it (E3). With the environment of the 1.19.6 `serve` process above, `env -i <that environment> CLAUDE_PLUGIN_ROOT=plugins/pstack sh plugins/pstack/hooks/session-start.sh codex` printed 0 bytes. The same with `T3CODE_THREAD_ID=t` added printed 2,262 bytes, starting `You have t3-pstack, pstack for T3 Code.`

## 2. What marks a T3 session

T3 marks the session, not the process.

- **OpenCode 1.19.6.** T3 adds its MCP server as `t3-code` with `client.mcp.add` and passes its instructions as the prompt's system text (source: `provider-opencode/src/server/adapter.ts`). The thread's request offered 92 tools, 81 of them `t3-code_*`, and its one system message held `## T3 Code orchestration` (measured, thread `mcp:27e0427c`).
- **OpenCode 2.4.5.** T3 adds one MCP server per thread, named `t3-code-<16 characters of a SHA-256 of the thread ID>`. It writes its instructions with `client.session.instructions.entry.put` under the key `t3-code` (source: `provider-opencode/src/server/v2/adapter.ts`, `INSTRUCTIONS_KEY = "t3-code"`). The request offered 12 tools, with T3's tools behind OpenCode's `execute` code-mode tool, and its system text held `## T3 Code orchestration` (measured, thread `mcp:61404aae`). The plugin's `context` hook saw an instructions part whose keys were `core/codemode`, `core/skill-guidance`, `core/date`, `core/environment`, and `api/t3-code` (measured, thread `mcp:43755069`).

T3 sends that section only when it attached its MCP tools to the session (source: `provider-core/src/server/orchestrationInstructions.ts`, `t3OrchestrationSystemPrompt(hasT3Mcp, ...)` returns nothing without them, and the 1.x adapter sets `hasT3Mcp` only when T3 started the server itself). Those tools are what the routing text tells the chat to use. The heading is in all three T3 builds on this host (measured: `strings t3 | grep -c -F '## T3 Code orchestration'` prints `1` for `0.0.46-nightly.20261014.3105`, `0.1.15-nightly.20261206.5812`, and `0.1.15-nightly.20261206.5825`).

The section also reaches a `delegate_task` child that runs on OpenCode (D1), as the routing text reaches a child on the other hosts. On 1.19.6 it also reaches the title request, which has no tools (measured: request 0 of thread `mcp:51b3465d`).

## 3. The plugin on both majors

OpenCode 1.x loads a module's `default` export as `{ id, server }` (source: `readV1Plugin` in `packages/opencode/src/plugin/shared.ts`). OpenCode 2.x loads it as `{ id, setup }` or `{ id, effect }` and fails any other module (source: `packages/core/src/plugin/module.ts`). The spike plugin exports `{ id, server, setup }`.

| | 1.19.6 | 2.4.5 |
| --- | --- | --- |
| Loads from `<config>/opencode/plugins/` in a plain `opencode run` | yes | yes, with `--standalone` |
| Loads in T3's `opencode serve` | yes, thread `mcp:9204f5ed` | yes, thread `mcp:43755069` |
| Calls `server` | yes | no |
| Calls `setup` | yes, with `ctx` keys `options, agent, aisdk, catalog, command, integration, plugin, reference, skill` and no `session` | yes, with `session`, `skill`, and 24 other keys |
| Hook that edits the system prompt | `experimental.chat.system.transform`, `output.system` is `string[]` | `ctx.session.hook("context")`, `event.system` holds `{ type: "text", text }` parts |
| T3's section visible in that hook | yes, `"t3":true` | yes, `"t3":true` |
| Marker appended in a T3 thread | yes | yes |
| Marker appended in a plain session | no, `"t3":false` | no, `"t3":false` |

1.19.6 calls `setup` too, and the spike's `setup` threw on the missing `ctx.session`. OpenCode logged nothing for that at `--log-level DEBUG` and the turn completed. So a real plugin must return from `setup` when `ctx.session` is missing, and let `server` do the work on 1.x.

A system transform that throws fails the turn on 1.19.6 (orca-pstack measured `Error: spike: hook failed`, exit 1). A 2.x `context` hook that fails fails the execution too (source: the plugin README in `packages/plugin/src/README.md`). The real hook catches its own errors.

## 4. Skills and `<plugin root>`

The spike copied `plugins/pstack` to `<config>/opencode/t3-pstack`, outside every folder OpenCode scans. Both majors scan `<config>/opencode/skills`, and with their compatibility roots `~/.claude/skills` and `~/.agents/skills` (source: 1.x as orca-pstack recorded it, 2.x `packages/core/src/config/plugin/skill.ts`). Claude Code and Codex read the last two, and orca-pstack's skills have the same names, so the copy stays out of all three.

- **1.19.6.** The `config` hook appended `<copy>/skills` to `skills.paths`. `opencode debug skill` listed 69 skills, 68 plus the built-in one, with `poteto-mode` at `<copy>/skills/poteto-mode/SKILL.md` (measured).
- **2.4.5.** The config has a top-level `skills` array of extra paths (source: `packages/schema/src/config.ts`), but a 2.x plugin gets no config hook. The spike added each skill with `ctx.skill.transform` and `editor.add`, and the editor then listed 70, 68 plus the 2 built-in ones (measured). It passed each SKILL.md whole, so the skill tool showed the frontmatter. A real plugin passes the body.

The skill tool names the skill's folder on both majors, so `<plugin root>` is two levels up from it, as on Claude Code. A scripted `skill` call for `poteto-mode` returned `Base directory for this skill: <config>/opencode/t3-pstack/skills/poteto-mode` on 1.19.6 and on 2.4.5 (measured). Every `<plugin root>/...` path in the skill text, such as `skills/poteto-mode/scripts/watch-pr/watch-pr` and `skills/setup-pstack/scripts/t3-sheet.mjs`, is in the copy.

Neither major has skill namespaces (K4). On 1.19.6 a `skill` call for `t3-pstack:poteto-mode` returned `Skill "t3-pstack:poteto-mode" not found. Available skills: architect, arena, ...`. On 2.4.5 it returned `{"error":{"type":"tool.execution","message":"Unable to load skill t3-pstack:poteto-mode"},"content":[]}`. So on OpenCode the routing text must name the skill `poteto-mode`, as Kiro's paragraph does.

## 5. Coexistence with orca-pstack

orca-pstack PR 16 at `24d7fc3` was installed beside the spike plugin with its own installer (`node tools/install.mjs install --source <clone> --json`, with only `node` and `opencode` on `PATH`). It reported `installed 0.3.0` and `wrote <config>/opencode/plugins/orca-pstack.js`, with both doctor checks passing. The spike plugin was silent whenever `ORCA_AGENT_SESSION_ID` or `ORCA_PANE_KEY` was set.

| Session | `poteto-mode` listed | From | orca-pstack text | t3-pstack marker |
| --- | --- | --- | --- | --- |
| 1.19.6, no marker | once | t3-pstack's copy | no | no |
| 1.19.6, `ORCA_AGENT_SESSION_ID` | once | orca-pstack's copy | yes | no |
| 1.19.6, T3 thread `mcp:8580c09c` | once | t3-pstack's copy | no | yes |
| 2.4.5, no marker | once | t3-pstack's copy, inferred | no | no |
| 2.4.5, `ORCA_AGENT_SESSION_ID` | none | | no | no |
| 2.4.5, T3 thread `mcp:0cc52742` | once | t3-pstack's copy, inferred | no | yes |

No run logged `duplicate skill name`. On 1.19.6 the `From` column comes from `opencode debug skill` for the two plain runs, and from the `<location>` in the system prompt of T3 thread `mcp:5a9f9739`. The 2.4.5 system prompt lists skills without their paths, so there the column is inferred: orca-pstack's plugin did not load (C2), which leaves t3-pstack's copy as the only source.

On 2.4.5 orca-pstack's plugin does not load (C2). Both 2.4.5 `opencode run --print-logs` sessions above logged `message="failed to load plugin" target=<config>/opencode/plugins/orca-pstack.js ... Plugin must export a default definition with an id and an effect or setup function`, and the turn still completed. That is why the 2.4.5 Orca row lists no skill. orca-pstack fixed it at `27aa02b` with the module shape in section 3, and section 9 measures t3-pstack's plugin beside that one on both majors.

## 6. Dispatch

- **Capabilities.** In thread `mcp:d663ca4b` on 1.19.6, a scripted `t3-code_orchestrator_capabilities` call returned both OpenCode instances with `canRunChildTask` true. Their models included `opencode/big-pickle` and `e2e/echo` (measured).
- **A child.** In thread `mcp:51b3465d`, a scripted `t3-code_delegate_task` call with `"target":{"providerInstanceId":"opencode","model":"e2e/echo"}` returned `"status":"completed","workState":"result_available"` (measured). The child's request carried T3's section and the spike marker.
- **The sheet.** `t3-sheet.mjs <sheet> <catalog>`, with the catalog that call returned, passed `bug-fix: opencode/opencode/deepseek-v4.1-flash-free variant=high`. It failed `variant=ultra` with `variant=ultra is not one of t3:default, low, high, max` (measured). The two majors offer different option IDs for the same model: `e2e/echo` has `agent` on the 1.x instance and `variant` on the 2.x one. So `swarm workers: opencode2/e2e/echo agent=build` failed with `no option "agent" (has variant)` (measured). The grammar has accepted `<instance>/<provider>/<model>` since 1.0.14. `models.json` needs no change, because its tiers name no OpenCode entry and a user adds one on the sheet.
- **An instance's environment.** With `"environment":[{"name":"T3_PSTACK_SPIKE_MARKER","value":"1"}]` added to the `opencode` instance in the throwaway T3's `settings.json` while T3 ran, the next thread's `serve` process had the variable (measured, thread `mcp:2b1de204`). T3 kept the edit.

## 7. The decision: how the plugin recognizes a T3 session

The routing text must reach a T3 thread on OpenCode and no other session. The environment gate cannot see T3 there (E1 to E3). These were the options, and the owner chose A.

| | A. T3's section, per session | B. A marker T3 sets | C. A marker the installer sets |
| --- | --- | --- | --- |
| What the plugin checks | The system prompt holds `## T3 Code orchestration` | An environment variable on `opencode serve` | An environment variable on `opencode serve` |
| Works today on both majors | yes, measured | no, T3 sets none | yes, measured for the variable |
| Change outside this repo | none | T3 | none, but the installer writes T3's `settings.json` |
| Skills gated too | no, the skill hooks run before any session | yes | yes |
| Speaks exactly where T3's tools are | yes, by S2 | in every session on T3's server, title requests included | the same as B |
| How it breaks | T3 renames the heading, and the text disappears without an error | | a user adds an OpenCode instance and does not rerun `update`, or edits the variable away |

A keeps t3-pstack's skills in every OpenCode session that Orca does not mark. That matches the other hosts, where the plugin's skills load in every Claude Code or Codex session and only the text is gated. B and C would put OpenCode in line with the hosts' environment gate. C is the first time the installer would write T3's settings, which today it only reads. The effect of T3 writing that file at the same moment was not measured.

**Chosen: A.** It is the only option that works today on both majors with no change outside this repo and no write to T3's files. Its condition, T3's tools attached to this session, is the routing text's own precondition. Its risk is the heading. `tests/opencode-e2e.test.mjs` starts a throwaway T3 server and a real T3 thread on each OpenCode binary when `t3` is available, and fails naming the heading when T3 stops sending it. CI has no T3, so the test is opt-in like `T3_PSTACK_E2E`. If T3 later takes a change, B is the more robust gate, and the plugin's check becomes one environment read.

## 8. The design as built

- **The plugin.** `plugins/pstack/hooks/opencode.mjs`, a port-only file, exports `default { id: "t3-pstack", server, setup }`. OpenCode 1.x calls `server`. OpenCode 2.x calls `setup`, and `setup` returns when `ctx.session` is missing, which is how 1.x calls it (P3).
- **Silent under Orca.** Under `ORCA_AGENT_SESSION_ID` or `ORCA_PANE_KEY` it adds nothing, and orca-pstack's own plugin acts (C1).
- **Skills.** On 1.x the `config` hook appends the copy's `skills` folder to `skills.paths` (K1). On 2.x `ctx.skill.transform` adds each skill as 2.x's own loader reads a SKILL.md: the frontmatter's `name` and `description`, the body, and `autoinvoke: false` where the frontmatter sets `disable-model-invocation` (K2).
- **The gate.** A request whose system prompt holds `## T3 Code orchestration` gets the routing text (option A). On 1.x the plugin reads `output.system` in `experimental.chat.system.transform`. On 2.x it reads `event.system` in `ctx.session.hook("context")`.
- **The text.** The plugin runs `sh hooks/session-start.sh opencode <plugin root>`, or `session-start.ps1 opencode` on Windows, once per session, and appends what it prints. The new `opencode` case reads only the machine sheet, so `session hook: off` and the sheet's role lines work as on the other hosts. It skips the environment gate, which cannot see T3 here (E3). A hook script that fails adds no text and prints `t3-pstack: the session-start hook failed`, because a system hook that throws fails the turn.
- **Bare names.** The `opencode` case prints the routing text with every `t3-pstack:` namespace removed, so it says "Invoke the `poteto-mode` skill" and "still enter through `poteto-mode`" (K4). The routing text also names OpenCode's own subagent tools, `task` on 1.x and `subagent` on 2.x (measured: the tool lists of threads `mcp:27e0427c` and `mcp:61404aae`).
- **The installer.** Where `opencode` is on PATH, it copies the plugin to `<config>/t3-pstack` and writes `<config>/plugins/t3-pstack.js`, which re-exports the copy's module. `<config>` is `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. A folder at the copy's path that is not a t3-pstack copy stays as it is. `doctor` checks the copy (`installed`) and the entry (`plugin entry`). Uninstalling is deleting those two paths.
- **A child's fallback.** The worker.md fallback and poteto-agent's search list name `${XDG_CONFIG_HOME:-~/.config}/opencode/t3-pstack/`, through the two substitutions that already name the Antigravity and Kiro copies.
- **Unchanged.** `hooks/hooks.json`, `hooks/codex-hooks.json`, `tools/frozen-hooks.json`, `models.json`, and `tools/forks.json`.

## 9. Proof on real sessions

The plugin as shipped in 2.11.0, installed by `node tools/install.mjs install --source <checkout>` into the throwaway home of section 1, with orca-pstack at `27aa02b` installed beside it by its own installer. The throwaway T3 ran `opencode` 1.19.6 as instance `opencode` and 2.4.5 as instance `opencode2`. A script started each T3 thread with `t3 thread start` and each plain session with `opencode run`, then read the request that offered tools from the stand-in provider's log (measured):

"Bare name" means the text holds "Invoke the `poteto-mode` skill" and no `t3-pstack:poteto-mode`.

| Session | T3 heading | t3-pstack text | Bare name | orca-pstack text | Sheet lines |
| --- | --- | --- | --- | --- | --- |
| T3 thread on 1.19.6, `mcp:673860ca`, no sheet | yes | yes | yes | no | none |
| T3 thread on 2.4.5, `mcp:c283a518`, no sheet | yes | yes | yes | no | none |
| T3 thread on 1.19.6, `mcp:6c0c7884`, a role line | yes | yes | yes | no | `# defaults: 1`, `bug-fix: opencode/opencode/big-pickle` |
| T3 thread on 2.4.5, `mcp:a647af6b`, a role line | yes | yes | yes | no | the same |
| T3 thread on 1.19.6, `mcp:cc702360`, `session hook: off` | yes | no | no | no | none |
| T3 thread on 2.4.5, `mcp:7388aa62`, `session hook: off` | yes | no | no | no | none |
| `opencode run` on 1.19.6 | no | no | no | no | none |
| `opencode run` on 1.19.6 with `ORCA_AGENT_SESSION_ID` | no | no | no | yes | none |
| `opencode --standalone run` on 2.4.5 | no | no | no | no | none |
| `opencode --standalone run` on 2.4.5 with `ORCA_AGENT_SESSION_ID` | no | no | no | yes | none |

Every session listed `poteto-mode`. In the same two installs, `opencode run --print-logs` logged neither `duplicate skill name` nor `failed to load plugin` on either major, in a plain session, under `ORCA_AGENT_SESSION_ID`, or with the heading in a project `AGENTS.md`. The skill tool's base directory names the copy that should own the session (measured, `skill` calls for `poteto-mode` in fresh throwaway homes):

- 1.19.6 with no marker and in a session that holds the heading: `opencode debug skill` lists 69 skills, `poteto-mode` at `<config>/opencode/t3-pstack/skills/poteto-mode/SKILL.md`. With `ORCA_AGENT_SESSION_ID` it lists 69, `poteto-mode` at `<config>/opencode/orca-pstack/skills/poteto-mode/SKILL.md`.
- 2.4.5 with no marker: `Base directory for this skill: <config>/opencode/t3-pstack/skills/poteto-mode`. With `ORCA_AGENT_SESSION_ID`: `Base directory for this skill: <config>/opencode/orca-pstack/skills/poteto-mode`.

`tests/opencode-e2e.test.mjs` repeats the T3 thread and the OpenCode sessions on both majors. With `T3_PSTACK_E2E=1`, `T3_PSTACK_OPENCODE` naming the 2.4.5 binary, and `T3_PSTACK_T3` naming the `t3` binary, it passed 12 of 12, 6 per major.

## Not checked

- OpenCode 2.3.0, the issue's version. Only 2.4.5 ran.
- A real model. Every session used the stand-in provider.
- OpenCode's own subagents (1.x `task`, 2.x `subagent`), and whether T3's section and the hooks reach their sessions.
- T3's desktop app and macOS. Windows, where the plugin runs `session-start.ps1 opencode`: CI's Windows job runs that script and the plugin's PowerShell branch, and no Windows host ran OpenCode itself.
- OpenCode 2.x's way to call a skill by hand. 1.19.6 runs a skill as a command (measured: `opencode run --command poteto-mode` sent the skill's body), and 2.4.5's `run` sent `/poteto-mode` as plain text, so the README names the bare skill without a slash form.
- A T3 that connects to an existing OpenCode server through `serverUrl`. By source, T3 then attaches no MCP tools and sends no section, so the plugin adds no text.

## Appendix: the spike plugin

This is the file that ran as `<config>/opencode/plugins/t3-pstack-spike.js` for sections 1 to 6. It wrote one JSON line per call to the log file. `plugins/pstack/hooks/opencode.mjs` replaced it.

<details>
<summary>t3-pstack-spike.js</summary>

```js
// Spike plugin: one default export both OpenCode majors accept ({ id, server } for 1.x, { id, setup } for 2.x).
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const LOG = "/tmp/t3-77/spike/logs/plugin.jsonl";
const COPY = "/tmp/t3-77/spike/home/.config/opencode/t3-pstack";
const log = (event, data = {}) => appendFileSync(LOG, JSON.stringify({ event, pid: process.pid, ...data }) + "\n");
const markers = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(T3|ORCA_|OPENCODE_CONFIG_CONTENT|CLAUDE_CODE_ENTRYPOINT|CODEX_INTERNAL)/.test(k)).map(([k, v]) => [k, k.includes("PASSWORD") ? "<set>" : v.slice(0, 80)]));
const T3_HEADER = "## T3 Code orchestration";
const TEXT = "T3PSTACK-SPIKE-ROUTING-TEXT";
const orca = () => Boolean(process.env.ORCA_AGENT_SESSION_ID || process.env.ORCA_PANE_KEY);

const server = async (input) => {
  log("v1.load", { markers: markers(), directory: input?.directory, orca: orca() });
  if (orca()) return {};
  return {
    config: async (config) => {
      config.skills ??= {};
      config.skills.paths = [...(config.skills.paths ?? []), join(COPY, "skills")];
      log("v1.config", { paths: config.skills.paths });
    },
    "experimental.chat.system.transform": async (inp, output) => {
      const joined = output.system.join("\n");
      const t3 = joined.includes(T3_HEADER);
      log("v1.transform", { sessionID: inp.sessionID, parts: output.system.length, t3 });
      if (t3) output.system.push(TEXT);
    },
  };
};

const setup = async (ctx) => {
  log("v2.setup", { markers: markers(), ctxKeys: Object.keys(ctx), orca: orca() });
  if (orca()) return;
  await ctx.session.hook("context", (event) => {
    const keys = event.system.map((p) => p?.metadata?.experimental?.instructions?.map?.((i) => i.key) ?? null);
    const joined = event.system.map((p) => p.text).join("\n");
    const t3 = joined.includes(T3_HEADER);
    log("v2.context", { sessionID: event.sessionID, parts: event.system.length, partKeys: event.system.map((p) => Object.keys(p)), instructionKeys: keys, t3, tools: Object.keys(event.tools).length });
    if (t3) event.system.push({ type: "text", text: TEXT });
  });
  try {
    await ctx.skill.transform((editor) => {
      for (const name of readdirSync(join(COPY, "skills"))) {
        const path = join(COPY, "skills", name, "SKILL.md");
        let content; try { content = readFileSync(path, "utf8"); } catch { continue; }
        const description = /description:\s*(.+)/.exec(content)?.[1] ?? name;
        editor.add({ id: name, name, description, path, content });
      }
      log("v2.skills", { count: editor.list().length });
    });
  } catch (err) { log("v2.skill.error", { message: String(err?.message ?? err) }); }
};

export default { id: "t3-pstack-spike", server, setup };
```

</details>
