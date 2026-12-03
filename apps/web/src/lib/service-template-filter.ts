/**
 * The search over service templates in "Add a service to monitor": every word typed must appear in the template's name or
 * description (case-insensitive), so "raid" finds the mdadm template by its description. An empty search shows all of them,
 * in the order given. Names that contain the first word come first, so a typed name is not buried under description matches.
 */
export interface SearchableTemplate {
  name: string;
  description?: string | null;
}

export function filterServiceTemplates<T extends SearchableTemplate>(templates: readonly T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...templates];
  const first = words[0]!;
  const matches: { t: T; byName: boolean }[] = [];
  for (const t of templates) {
    const name = t.name.toLowerCase();
    const text = `${name} ${(t.description ?? "").toLowerCase()}`;
    if (words.every((w) => text.includes(w))) matches.push({ t, byName: name.includes(first) });
  }
  return [...matches.filter((m) => m.byName), ...matches.filter((m) => !m.byName)].map((m) => m.t);
}
