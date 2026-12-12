# t3-pstack

pstack for [T3 Code](https://github.com/pingdotgg/t3code). It is Lauren Tan's (poteto's) [pstack](https://github.com/cursor/plugins/tree/main/pstack), with its Cursor mechanics rewritten in place for T3. Every subagent, panel, fan-out, schedule, and PR watch dispatches through T3's `t3-code` MCP tools, so an `interrogate` or `arena` panel can run Claude, Gemini, GPT, and Grok reviewers side by side, from a Claude Code, Codex, Antigravity, Kiro, or OpenCode thread.

The skill text is Lauren's. A generated set of substitutions rewrites only what names Cursor (its `Task` tool, its model slugs, its `.mdc` rule, its cloud agents, `/loop`), and a few declared forks carry what a substitution cannot. Nothing else needs loading: the T3 rules sit where Lauren's dispatch rules sit.

t3-pstack works only inside T3.

## Turn pstack off or on

```shell
npx -y github:chhoumann/t3-pstack disable
npx -y github:chhoumann/t3-pstack enable
npx -y github:chhoumann/t3-pstack status
```

These commands affect only t3-pstack for this user on this machine. Restart provider servers and open fresh chats after switching. Existing chats keep their history. The model sheet's `session hook: off` silences automatic routing while leaving skills callable.

`status` checks the same homes as `doctor`, which prints the details. `disable` creates an empty `~/.local/share/t3-pstack/off` file so an update can distinguish a disabled install from a new machine. `enable` removes it and installs again. Fetching the installer or reinstalling from a Git marketplace may require network access.

## Install, update, and check

```shell
npx -y github:chhoumann/t3-pstack install
npx -y github:chhoumann/t3-pstack update
npx -y github:chhoumann/t3-pstack doctor
```

Run `install` for a new machine or `update` for an existing installation. Both preserve an explicit off setting. **Upgrading from 2.x removes standalone discovery even before you finish T3 setup.** The installer reads T3 settings and prints the changes for you to make. It never writes T3 settings. A missing launch setting for an enabled instance with an available CLI produces `setup needed` and exit status 1. Disabled instances and missing CLIs get warnings with the lines to add before using them.

### One-time T3 setup

Use the absolute paths the installer prints. Here `D` stands for the absolute path to `~/.local/share/t3-pstack`. Change each provider instance you use, including built-in defaults and instances enabled in a project. OpenCode is off by default. **Turn Sensitive off for the non-secret path variables below.** If you already saved a path as Sensitive, turn it off and re-enter the path. T3 hides sensitive values from the installer. Keep credentials sensitive. Keep these settings through future switches. Putting them in your shell or a project would expose the plugin outside T3.

| Provider | T3 instance setting |
| --- | --- |
| Claude Code (`claudeAgent`) | Set `CLAUDE_CODE_PLUGIN_DIRS=D/plugin` in Environment. Append the path to any existing list using `:` on Unix or `;` on Windows. |
| Codex (`codex`) | Append `-c plugins.t3-pstack@t3-pstack.enabled=true` to Launch arguments. If the instance sets `T3CODE_CODEX_LAUNCH_ARGS`, append the argument there instead. Choose an existing Codex installation. T3's managed Codex replaces launch arguments and cannot load this plugin. |
| Antigravity (`antigravity`) | No setting. T3 already supplies a private profile per instance. Use Antigravity 1.5 or later. |
| OpenCode 1 or 2 (`opencode`) | Leave `serverUrl` blank. Set `OPENCODE_CONFIG=D/opencode.json` in Environment. See [OpenCode](docs/OPENCODE.md) if you already use an overlay or external server. |
| Kiro (`kiro`) | Set `KIRO_HOME=D/kiro/<instance-id>` in Environment, using the exact absolute directory printed for your instance. A separate login may be needed. No credentials are copied. Kiro's hook needs `sh`. |

Rerun `npx -y github:chhoumann/t3-pstack update` after setup so Kiro can install in its private home. Run `doctor`, restart servers and open a new T3 thread. Run `/t3-pstack:setup-pstack` in T3 to choose the models for each role on this machine. Without a sheet at `~/.config/t3-pstack/models.md`, the skills use their defaults.

### Migration and verification

The installer checks the default homes, shell overrides, T3 instances in `${T3CODE_HOME:-~/.t3}/userdata/settings.json`. Use the same `T3CODE_HOME` on every run. Supply any other old or secret homes with `--claude-home <dir>`, `--codex-home <dir>` or `--kiro-home <dir>`. Repeat those flags on every command. The installer stores no paths or provider list. Review any unknown sources, manual copies or project overrides it reports. A clean status covers checked homes only. Other ports need their own migration.

- Claude Code loads one private copy. The installer retires verified user marketplace installs and their auto-updates. Claude accounts and transcripts stay in place.
- Codex can show an installed, disabled row in a direct launch. The installer pins Git marketplaces to the release tag and verifies the plugin and frozen hook before trusting the hook. Disabling removes the registration, cache and verified single-plugin Git marketplace. Otherwise a Git refresh under T3’s launch arguments can reinstall the plugin. Local marketplaces remain. Review shared or unverified Git marketplaces manually.
- The installer removes recognized global Antigravity copies, retires matching global OpenCode loaders and removes verified Kiro links and hooks from shared homes. Separate Kiro accounts stay separate.

Run `update` after each release. The commands above fetch the installer from `main`. To select a release use its tag, for example `npx -y github:chhoumann/t3-pstack#v3.0.0 doctor`. For a fork, run the fork's own installer, for example `npx -y github:owner/t3-pstack update`. A remote `--source` selects the marketplace. The private plugin files still come from the installer package. A local `--source ./t3-pstack` supplies both and needs no tag. Repeat the same source on each command and keep credentials out of URLs.

### Going back to 2.11.1

Run `disable`, undo the T3 launch settings above and run the [2.11.1 install command](CHANGES.md#300---load-pstack-only-on-t3-launches). This restores global discovery. Delete the empty off marker with `rm ~/.local/share/t3-pstack/off` (PowerShell `Remove-Item ~/.local/share/t3-pstack/off`). Otherwise a later `update` will remove the global install and leave T3 off. Use the `#v2.11.1` tag for every command while on 2.11.1. Claude Code may fetch the latest marketplace version and report a version mismatch. When returning to 3.0.0, run `update` and repeat setup.

## Use

```text
Use poteto-mode to fix the search filter resetting when I change pages.
```

The session-start hook tells each new chat T3 Code starts when to enter `poteto-mode` on its own: work that touches more than one file, a design choice, or a bug whose cause is unknown. A chat in a plain terminal or another app, such as Orca, gets nothing from it, since the routing text names T3's tools. The hook also shows the chat the model sheet's role lines and has it start every pstack subagent through `delegate_task` on its role's target, since the host's own subagent tool cannot set a reasoning level. `poteto-mode` matches the task to a playbook and opens the other skills from there. They ship as upstream ships them, invoked by `poteto-mode` or typed by you (`/t3-pstack:<name>` on Claude Code and Antigravity, `$t3-pstack:<name>` on Codex, `/<name>` on Kiro, and `<name>` with no prefix on OpenCode).

The plugin carries 68 skill directories, 24 of them `principle-*` leaves, and 4 agents.

## Staying current

This repository syncs from Lauren's tree directly, synced against upstream `aa9d1df`. `tools/upstream.json` pins each component, `tools/substitutions.json` holds the rewrite rules and a denylist of Cursor terms, and `tools/forks.json` declares every file the port keeps in its own form and why. `bun tools/sync.mjs <component> <sha>` derives each upstream file through the rules, merges it three ways with the port's copy, and fails on an undeclared fork, a denylist hit, or a rule that no longer matches upstream. [CONTRIBUTING.md](CONTRIBUTING.md#the-sync-boundary) has the details.

## Data handling

t3-pstack has no server or telemetry. Anything its skills ask your agent to read, including session transcripts, goes to your model provider. Scripts run locally, and PR tools use your GitHub CLI login.

## Contributing

Bug reports, documentation fixes, and T3 improvements are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks and where your change belongs. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

t3-pstack is [MIT-licensed](LICENSE). Its T3 modifications and additions are © 2026 Christian Bager Bach Houmann. It builds on:

- [pstack](https://github.com/cursor/plugins/tree/main/pstack) in cursor/plugins, MIT, © 2026 Lauren Tan (poteto), the skill stack itself.
- [pstack-claude](https://github.com/michael-denyer/pstack-claude), MIT, © 2026 Michael Denyer, whose sync, generator, and validation tooling this port still uses.
- The skills imported from [cursor-team-kit](https://github.com/cursor/plugins/tree/main/cursor-team-kit), MIT, © 2026 Cursor. See [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit).
- The skills and review agents imported from [thermos](https://github.com/cursor/plugins/tree/main/thermos), MIT, © 2026 Cursor. See [LICENSE-thermos](LICENSE-thermos).

[NOTICE.md](NOTICE.md) lists each upstream component with its source commit and license file.
