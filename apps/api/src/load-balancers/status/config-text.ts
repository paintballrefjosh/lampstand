/**
 * Reading `haproxy.cfg` as the Data Plane API writes it (docs/load-balancers-trial.md, d): redaction for display and the
 * section-by-section comparison between nodes. Both work on text only; nothing here talks to a node.
 */

const HIDDEN = "[hidden]";
/** Words after which a secret follows on the same line: `user x password <hash>`, `stats auth user:pass`, `set-header Authorization ...`. */
const SECRET_WORD = /\b(password|passwd|secret|token|api[-_]?key|authorization|auth|key)\b/i;

/**
 * One line with every secret replaced: crypt hashes ($6$...), basic auth values, user:password in URLs, and everything after a
 * secret word (a password, a stats login, an authorization header). Line for line, so line numbers still match.
 */
export function redactConfigLine(line: string): string {
  let out = line.replace(/\$[1-9a-z]+\$\S+/gi, HIDDEN);
  out = out.replace(/Basic\s+[A-Za-z0-9+/=]{8,}/g, `Basic ${HIDDEN}`);
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${HIDDEN}@`);
  const match = SECRET_WORD.exec(out);
  if (match) {
    const end = match.index + match[0].length;
    const rest = out.slice(end).trim();
    if (rest !== "" && rest !== HIDDEN) out = `${out.slice(0, end)} ${HIDDEN}`;
  }
  return out;
}

/** The whole file with its secrets replaced (see `redactConfigLine`). */
export function redactConfig(text: string): string {
  return text.split("\n").map(redactConfigLine).join("\n");
}

/** The API's own header lines, which differ between nodes for reasons that are not configuration. */
const API_HEADER = /^#\s*(_md5hash=|_version=|Dataplaneapi managed File|changing file directly)/;

/**
 * The file as sections: a key per section ("global", "defaults", "frontend http-in", "backend web") and its lines in file order,
 * normalised. Comments, the API's header lines, blank lines and the "from <defaults>" part of a section line are dropped, so
 * a file the API rewrote compares equal to the same configuration written by hand.
 */
export function parseSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "" || /^\s*#/.test(raw) || API_HEADER.test(raw)) continue;
    const code = raw.replace(/\s+#.*$/, "").replace(/\s+/g, " ").trim();
    if (code === "") continue;
    if (!/^\s/.test(raw)) {
      const key = code.replace(/\s+from\s+\S+$/, "");
      current = sections.get(key) ?? [];
      sections.set(key, current);
      continue;
    }
    if (current) current.push(code);
  }
  return sections;
}

/** Sections whose directives have no order of their own: the API reorders them, so they are compared as sets. */
const ORDER_FREE = /^(global|defaults|userlist|resolvers|peers|cache|mailers|program|ring|crt-store)\b/;

/** The same sections with the order-free ones sorted, so a reordering alone is not a difference. */
function comparable(sections: Map<string, string[]>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, lines] of sections) out.set(key, ORDER_FREE.test(key) ? [...lines].sort() : lines);
  return out;
}

export interface ConfigDifference {
  section: string;
  /** One entry per node that was read: whether it has the section, and its redacted lines. */
  nodes: { nodeId: string; present: boolean; lines: string[] }[];
}

/**
 * The sections that are not the same on every node. Compared on the real content (secrets included), so a changed
 * password shows as a difference; the lines returned are the redacted ones, for display.
 */
export function compareNodeConfigs(readable: { nodeId: string; text: string }[]): ConfigDifference[] {
  const parsed = readable.map((n) => ({ nodeId: n.nodeId, real: comparable(parseSections(n.text)), shown: parseSections(redactConfig(n.text)) }));
  const keys = new Set<string>();
  for (const p of parsed) for (const key of p.real.keys()) keys.add(key);
  const out: ConfigDifference[] = [];
  for (const key of keys) {
    const first = parsed[0]?.real.get(key);
    const same = parsed.every((p) => {
      const lines = p.real.get(key);
      if (first === undefined || lines === undefined) return first === lines;
      return lines.length === first.length && lines.every((line, i) => line === first[i]);
    });
    if (same) continue;
    out.push({
      section: key,
      nodes: parsed.map((p) => ({ nodeId: p.nodeId, present: p.real.has(key), lines: p.shown.get(key) ?? [] })),
    });
  }
  return out.sort((a, b) => a.section.localeCompare(b.section));
}
