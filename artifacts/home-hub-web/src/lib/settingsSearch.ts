// Settings search (pages/Settings.tsx), kept free of React so test/settings-search.test.mjs
// can run it on its own. Everything happens in the browser: no request is made.
//
// A section matches on its title, description, group and keywords. A setting inside a
// section (its `items`) matches when at least one typed word is in the setting's own
// label or keywords, and every typed word is somewhere in the setting, its section or
// its group. So "pin" finds Exit PIN, and "wake" finds Voice → Wake name.

export interface SearchableSetting {
  /** Shown in results, e.g. "Wake name". */
  label: string;
  /** Other words people might type. */
  keywords?: string[];
  /** The visible text to find and highlight inside the section; defaults to `label`. */
  find?: string;
}

export interface SearchableSection {
  id: string;
  group: string;
  title: string;
  description: string;
  keywords?: string[];
  items?: SearchableSetting[];
}

export interface SettingsMatch<S extends SearchableSection> {
  section: S;
  /** Set when the match is one setting inside the section. */
  item?: SearchableSetting;
  score: number;
}

/** Lower case, no accents, British spellings folded, so "Colour" finds "color". */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/colour/g, "color")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function words(query: string): string[] {
  return normalize(query).split(" ").filter(Boolean);
}

/** A typed word matches the start of a word, so "pin" finds "PIN" but not "shopping". */
const has = (haystack: string, word: string) => ` ${haystack}`.includes(` ${word}`);

/** Results, best first (registry order breaks ties). At most `limit`. */
export function searchSettingsIndex<S extends SearchableSection>(
  query: string,
  sections: S[],
  groupTitle: (groupId: string) => string,
  limit = 30,
): SettingsMatch<S>[] {
  const typed = words(query);
  if (typed.length === 0) return [];
  const phrase = typed.join(" ");
  const matches: (SettingsMatch<S> & { order: number })[] = [];
  let order = 0;

  for (const section of sections) {
    const title = normalize(section.title);
    const description = normalize(section.description);
    const group = normalize(groupTitle(section.group));
    const keywords = normalize((section.keywords ?? []).join(" "));
    const sectionText = [title, description, group, keywords].join(" ");

    if (typed.every(word => has(sectionText, word))) {
      const score = title.startsWith(phrase) ? 95
        : typed.every(word => has(title, word)) ? 75
        : typed.every(word => has(`${title} ${description}`, word)) ? 60
        : 45;
      matches.push({ section, score, order: order++ });
    }

    for (const item of section.items ?? []) {
      const label = normalize(item.label);
      const own = `${label} ${normalize((item.keywords ?? []).join(" "))}`;
      if (!typed.some(word => has(own, word))) continue;
      if (!typed.every(word => has(`${own} ${title} ${group}`, word))) continue;
      const score = label.startsWith(phrase) ? 100
        : typed.every(word => has(label, word)) ? 80
        : 50;
      matches.push({ section, item, score, order: order++ });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ section, item, score }) => (item ? { section, item, score } : { section, score }));
}
