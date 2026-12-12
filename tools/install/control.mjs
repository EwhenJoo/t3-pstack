export function summary(report) {
  const { on, failed, settings, homes, hook } = report;
  const unchecked = on || settings.error || settings.secrets.length || homes.some((h) => h.checks.some((c) => c.name === "same-name skills" || (c.name === "CLI" && !c.ok)));
  const parts = [`T3 ${on ? "on" : "off"}`];
  if (failed) parts.push("incomplete");
  else parts.push(unchecked ? "standalone unchecked" : "standalone clean");
  if (on) parts.push(`session hook ${hook}`);
  return parts.join(" | ");
}
