// The sheet grammar every SessionStart implementation must agree on:
// session-start.sh and session-start.ps1. The sheet is UTF-8, or UTF-16 LE
// when it starts with that byte-order mark, which is what Windows PowerShell
// 5.1's `>` writes. A leading byte-order mark is dropped, lines end at LF, and
// one CR before the LF is dropped; any other CR is part of the line. Only a
// line that is then exactly `session hook: off` disables injection. A sheet
// that cannot be read as a file leaves injection on, as a missing sheet does.
//
// When the hook injects, it shows the sheet's role lines after its context,
// with the `# defaults:` and `# budget:` lines, and drops every other `#` line,
// blank lines, and `session hook:` lines. A sheet with no role line adds
// nothing. `shown` is what each case's sheet adds.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";

export const UNREADABLE = Symbol("unreadable sheet");
export const NO_READ_PERMISSION = Symbol("sheet without read permission");

// chmod cannot deny a read on Windows, or to root.
export const chmodDeniesReads = process.platform !== "win32" && process.getuid?.() !== 0;

// A sheet as /setup-pstack writes it.
const SETUP_SHEET = `# pstack model configuration (T3). One line per role. Delete a line to fall back to the skill default.
# \`inherit-parent\` or \`auto\` as a value: the role runs on the parent chat's model (\`delegate_task\` omits \`target\`).
# defaults: 3
# budget: small (low)
feature, refactoring: claudeAgent/claude-opus-5-5 effort=low
swarm workers: claudeAgent/claude-opus-5-5 effort=low
interrogate reviewers: claudeAgent/claude-fable-5-2 effort=high, codex/gpt-6.2-astra reasoningEffort=high

session hook: on
`;

export const sheetCases = [
  { name: "no session hook line", sheet: "bug-fix: configured-model\n", off: false, shown: ["bug-fix: configured-model"] },
  { name: "on", sheet: "bug-fix: configured-model\nsession hook: on\n", off: false, shown: ["bug-fix: configured-model"] },
  {
    name: "the lines /setup-pstack writes",
    sheet: SETUP_SHEET,
    off: false,
    shown: [
      "# defaults: 3",
      "# budget: small (low)",
      "feature, refactoring: claudeAgent/claude-opus-5-5 effort=low",
      "swarm workers: claudeAgent/claude-opus-5-5 effort=low",
      "interrogate reviewers: claudeAgent/claude-fable-5-2 effort=high, codex/gpt-6.2-astra reasoningEffort=high",
    ],
  },
  { name: "defaults and budget but no role line", sheet: "# defaults: 3\n# budget: small (low)\n\nsession hook: on\n", off: false, shown: [] },
  { name: "role lines with CRLF endings", sheet: "# defaults: 3\r\nbug-fix: configured-model\r\n", off: false, shown: ["# defaults: 3", "bug-fix: configured-model"] },
  {
    name: "role lines in UTF-16 LE after a byte-order mark",
    sheet: Buffer.from("﻿bug-fix: configured-model\r\nsession hook: on\r\n", "utf16le"),
    off: false,
    shown: ["bug-fix: configured-model"],
  },
  { name: "quotes, a backslash, a tab, and non-ASCII in a role line", sheet: 'bug-fix: "a\\b"\tcafé 中文\n', off: false, shown: ['bug-fix: "a\\b"\tcafé 中文'] },
  { name: "off", sheet: "bug-fix: configured-model\nsession hook: off\n", off: true },
  { name: "off without a trailing newline", sheet: "session hook: off", off: true },
  { name: "off with CRLF endings", sheet: "bug-fix: configured-model\r\nsession hook: off\r\n", off: true },
  { name: "off after a byte-order mark", sheet: "﻿session hook: off\n", off: true },
  { name: "off in UTF-16 LE after a byte-order mark", sheet: Buffer.from("﻿session hook: off\r\n", "utf16le"), off: true },
  { name: "a CR before the LF and another after off", sheet: "session hook: off\r\r\n", off: false, shown: [] },
  { name: "lone CRs around off", sheet: "a\rsession hook: off\r", off: false, shown: ["a\rsession hook: off"] },
  { name: "a CR inside off", sheet: "session hook: o\rff\n", off: false, shown: [] },
  { name: "capitalised key", sheet: "Session hook: off\n", off: false, shown: ["Session hook: off"] },
  { name: "uppercase value", sheet: "session hook: OFF\n", off: false, shown: [] },
  { name: "leading space", sheet: " session hook: off\n", off: false, shown: [" session hook: off"] },
  { name: "trailing space", sheet: "session hook: off \n", off: false, shown: [] },
  { name: "longer value", sheet: "session hook: offline\n", off: false, shown: [] },
  { name: "a directory in place of the file", sheet: UNREADABLE, off: false, shown: [] },
  ...(chmodDeniesReads ? [{ name: "no read permission on the file", sheet: NO_READ_PERMISSION, off: false, shown: [] }] : []),
];

// The text the hook injects for a sheet that shows `shown`, with `<sheet>` in
// place of the sheet's path.
export const withSheet = (context, shown = []) =>
  shown.length ? `${context}\nModel sheet (<sheet>):\n${shown.map((line) => `${line}\n`).join("")}` : context;

// `out` with each spelling of the sheet's path, as written and as escaped in a
// JSON reply, replaced by `<sheet>`.
export const naming = (out, sheetPath) =>
  out.replaceAll(JSON.stringify(sheetPath).slice(1, -1), "<sheet>").replaceAll(sheetPath, "<sheet>");

// Write a case's sheet at path; UNREADABLE puts a directory there instead, and
// NO_READ_PERMISSION an off sheet that only a reader ignoring permissions could see.
export function writeSheet(path, sheet) {
  if (sheet === UNREADABLE) mkdirSync(path);
  else if (sheet === NO_READ_PERMISSION) {
    writeFileSync(path, "session hook: off\n");
    chmodSync(path, 0o000);
  } else writeFileSync(path, sheet);
}
