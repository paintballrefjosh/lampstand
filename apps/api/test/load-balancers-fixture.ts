import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A file under fixtures/load-balancers/ (captured from the trial, docs/load-balancers-trial.md). */
export function fixtureFile(rel: string): string {
  return readFileSync(join(__dirname, "fixtures/load-balancers", rel), "utf8");
}

/**
 * The body of a captured Data Plane API answer: the `#` header lines and the trailing `HTTP <code>` line removed. For
 * configuration files, use `fixtureFile` (their own `#` lines are part of the configuration).
 */
export function fixtureBody(rel: string): string {
  const lines = fixtureFile(rel).split("\n");
  while (lines.length > 0 && lines[0]!.startsWith("# ")) lines.shift();
  while (lines.length > 0 && (lines[lines.length - 1]!.trim() === "" || /^HTTP \d{3}$/.test(lines[lines.length - 1]!))) lines.pop();
  return lines.join("\n").trim();
}
