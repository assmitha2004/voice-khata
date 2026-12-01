/**
 * Customer name matching. People say the same customer many ways:
 * "Ravi", "Ravi anna", "ravi bro", "Ravi sir". We strip common Tamil/English
 * honorifics, then compare with a small edit-distance allowance.
 */

const HONORIFICS = new Set([
  'anna', 'annan', 'akka', 'akka.', 'thambi', 'thangachi', 'amma', 'appa', 'ayya', 'paati', 'thatha', 'mama', 'mami',
  'bro', 'sis', 'sir', 'madam', 'mam', 'maam', 'aunty', 'uncle', 'ji', 'garu', 'avargal', 'kaaru',
]);

/** "  Ravi   Anna " -> "ravi anna" (stored for search). */
export function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** "ravi anna" -> "ravi" (used only for matching, not stored). */
export function coreName(name: string): string {
  const words = nameKey(name).split(' ').filter(Boolean);
  const core = words.filter((w) => !HONORIFICS.has(w));
  return (core.length ? core : words).join(' ');
}

/** "ravi anna" -> "Ravi" : how to save a new customer heard by voice. */
export function displayName(said: string): string {
  const core = coreName(said) || nameKey(said);
  return core.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

export interface NameCandidate { id: string; name: string; note: string | null }
export type MatchResult<T extends NameCandidate> =
  | { kind: 'exact'; customer: T }
  | { kind: 'ambiguous'; options: T[] }
  | { kind: 'suggest'; options: T[] }
  | { kind: 'none' };

/**
 * Finds which customer a spoken/typed name refers to.
 * - exact: exactly one customer whose core name matches
 * - ambiguous: several customers share that name ("which Ravi?")
 * - suggest: no exact match, but close spellings ("Did you mean Ravikumar?")
 */
export function matchCustomer<T extends NameCandidate>(said: string, customers: T[]): MatchResult<T> {
  const target = coreName(said);
  if (!target) return { kind: 'none' };
  const exact = customers.filter((c) => coreName(c.name) === target || nameKey(c.name) === nameKey(said));
  if (exact.length === 1) return { kind: 'exact', customer: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', options: exact };
  const allow = target.length <= 4 ? 1 : 2;
  const close = customers
    .map((c) => {
      const core = coreName(c.name);
      const first = core.split(' ')[0];
      const d = Math.min(editDistance(target, core), editDistance(target, first));
      const prefix = core.startsWith(target) || target.startsWith(core);
      return { c, score: prefix ? 0.5 : d };
    })
    .filter((x) => x.score <= allow)
    .sort((a, b) => a.score - b.score)
    .slice(0, 5)
    .map((x) => x.c);
  return close.length ? { kind: 'suggest', options: close } : { kind: 'none' };
}
