// The search bar's logic: what a query means and which rows it finds. Pure: never imports
// `vscode`, so `node --test` covers it. Rows are matched against the same label/value pairs their
// hover shows (`tooltipFields`), so what is found can always be seen.

/** What the bar holds: nothing, words that must all appear, a pattern, or a pattern that won't parse. */
export type Query =
  | { kind: 'none' }
  | { kind: 'words'; words: string[] }
  | { kind: 'pattern'; pattern: RegExp }
  | { kind: 'bad'; message: string };

export type Field = readonly [label: string, value: string];

/**
 * `/pattern/` or `/pattern/flags` is a regular expression, case-insensitive unless it carries
 * flags of its own; anything else is words, in any order and any case. A pattern still being typed
 * is `bad` rather than an empty list: the rows stay until it parses.
 */
export function parseQuery(text: string): Query {
  const t = text.trim();
  if (!t) return { kind: 'none' };
  // Only real flags: `/work/app` is a path, and must not read as a pattern flagged `app`.
  const re = /^\/(.+)\/([dgimsuvy]*)$/s.exec(t);
  if (re) {
    try {
      // `g` and `y` keep a position between tests, which would make a row match every other time.
      return { kind: 'pattern', pattern: new RegExp(re[1], (re[2] || 'i').replace(/[gy]/g, '')) };
    } catch (e) {
      return { kind: 'bad', message: e instanceof Error ? e.message : String(e) };
    }
  }
  return { kind: 'words', words: t.toLowerCase().split(/\s+/) };
}

/** Whether the query narrows the list at all (a bad pattern does not). */
export function isSearching(q: Query): boolean {
  return q.kind === 'words' || q.kind === 'pattern';
}

/**
 * The label of the field that matched, for the row to say why it is here, else null. Words may
 * each sit in a different field; the first word's field is the one named. A query that narrows
 * nothing matches nothing: ask `isSearching` first.
 */
export function findMatch(q: Query, fields: readonly Field[]): string | null {
  if (q.kind === 'pattern') return fields.find(([, v]) => q.pattern.test(v))?.[0] ?? null;
  if (q.kind !== 'words') return null;
  const lower = fields.map(([label, value]) => [label, value.toLowerCase()] as const);
  let first: string | null = null;
  for (const word of q.words) {
    const hit = lower.find(([, v]) => v.includes(word));
    if (!hit) return null;
    first ??= hit[0];
  }
  return first;
}

/** The line under the bar while searching; null when it is not. */
export function resultLine(q: Query, found: number, searched: number, more: boolean): string | null {
  if (q.kind === 'bad') return `Not a pattern yet: ${q.message}`;
  if (!isSearching(q)) return null;
  // Not "the newest N" once more exist: the list is the newest 100 plus a few of each other
  // harness (src/pages.ts), so the newest 101st session may be one nobody read.
  const of = more ? `${searched} recent sessions` : `${searched}`;
  return found === 0 ? `No session among ${of} matches.` : `${found} of ${of}`;
}
