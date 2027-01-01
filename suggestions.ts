// Never forward pasted links to a keyword endpoint or turn a result into a link.
export function suggestionText(value: string) {
  const label = value.trim().replace(/\s+/g, " ");
  if (!label || label.length > 128 || /[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(label)) return "";
  return /\/\/\S|www\.|(?:file|data|blob|mailto):/i.test(label.normalize("NFKC")) ? "" : label;
}

// A singer match alone must not promote every title in their catalog.
// Preserve the provider's order among exact, prefix and substring matches.
export function matchingLabels(query: string, records: string[][]) {
  if (!query) return [];
  const fold = (label: string) => label.normalize("NFKC").toLowerCase();
  const needle = fold(query), terms = needle.split(" ");
  const seen = new Set<string>();
  const ranked: string[][] = [[], [], []];
  function add(label: string) {
    const key = fold(label);
    if (!key || !terms.every(term => key.includes(term))) return false;
    if (!seen.has(key)) {
      seen.add(key);
      ranked[key === needle ? 0 : key.startsWith(needle) ? 1 : 2].push(label);
    }
    return true;
  }
  for (const record of records) {
    const labels = record.map(suggestionText);
    let matched = false;
    for (const label of labels) if (add(label)) matched = true;
    // Combined artist/title queries can use two fields from the same record.
    if (!matched && terms.length > 1 && labels[0] && labels[1]) {
      add(suggestionText(labels[0] + " " + labels[1]));
    }
  }
  return ranked.flat().slice(0, 6);
}
