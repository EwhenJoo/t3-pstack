# Local pstack command

Both installers ship the same [dispatcher](../tools/pstack.mjs). Install its bytes as `~/.local/bin/pstack` with executable permissions. On Windows use `pstack.mjs` there and a `pstack.cmd` shim with `@node "%~dp0pstack.mjs" %*` and CRLF. Reuse an identical command. Leave other commands alone and report the collision. Keep the dispatcher when removing one port.

The dispatcher maps `off`, `on`, and `status` to `disable`, `enable`, and `status`. The optional second argument selects `orca` or `t3`. Without it, run Orca then T3 because both can write the same Codex configuration. Report failure if either fails. Never install a missing port.

## Receipt version 1

Each port owns `~/.local/share/<port>-pstack`. Node runs only `installer/tools/install.mjs` under that directory. The package keeps its runtime files there, independent of the npm cache. The dispatcher checks for `receipt.json` beside `installer`. It never uses a command or path from JSON.

```json
{
  "schema": 1,
  "port": "t3",
  "on": false,
  "version": "2.11.1",
  "source": "chhoumann/t3-pstack",
  "targets": [
    { "harness": "codex", "dir": "/example/codex", "bin": "codex" }
  ]
}
```

The port uses its credential-free source, absolute target directories and CLI names or paths. A target without a CLI has a null `bin`. Each adapter derives its artifact paths from the target and checks ownership before changing them. The receipt alone grants no permission to overwrite a plugin.

Write intent by atomic rename before changing discovery. Keep the previous intent on update. On every run, check both recorded and newly discovered targets. Retry incomplete changes even if the requested state already matches the receipt. Status and doctor inspect discovery without changing intent.
