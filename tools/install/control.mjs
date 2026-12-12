export function summary(report) {
  const { on, failed, settings, homes, hook } = report;
  const unchecked = settings.error || settings.secrets.length || [...settings.checks, ...homes.flatMap((h) => h.checks)]
    .some((c) => c.detail.includes("unchecked") || c.name === "same-name skills" || (c.name === "CLI" && !c.ok));
  const parts = [`T3 ${on ? "on" : "off"}`];
  const setup = settings.checks.filter((c) => c.name === "launch" && !c.ok && !c.warn);
  if (setup.length) parts.push("setup needed");
  if (failed > setup.length) parts.push("incomplete");
  else parts.push(unchecked ? "standalone unchecked" : "standalone clean");
  if (on) parts.push(`session hook ${hook}`);
  if (on && hook === "off") parts.push("skills available on request");
  if (on && !settings.instances) parts.push("host settings unverified");
  return parts.join(" | ");
}
