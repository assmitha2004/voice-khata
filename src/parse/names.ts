import { nameKey, baseKey, nameSoundKey, editDistance } from './phonetic.ts';

export { baseKey } from './phonetic.ts';

export interface NamedCustomer { id: number; name: string; phone?: string | null }

export type NameMatch =
  | { status: 'matched'; customer: NamedCustomer }
  /**
   * The shopkeeper taps the right one. Why we're unsure:
   *  same_name: several customers have this name and no mobile number told them apart
   *  phone_differs: the number said is nobody's, but someone has this name (maybe a new person)
   *  similar: names that sound close ("Muru" -> Murugan, Murali)
   */
  | { status: 'uncertain'; candidates: NamedCustomer[]; reason: 'same_name' | 'phone_differs' | 'similar' }
  | { status: 'not_found' };                              // offer "add new customer"

/**
 * Match a spoken name (and mobile number, if one was said) to the shop's customers.
 * A mobile number is unique in a shop, so it settles who it is. Names match across scripts and spellings
 * ("ரவி அண்ணா" = "Ravi anna"). Only one clear match is auto-selected: we never silently pick who owes money.
 */
export function matchCustomer(spoken: string | null, customers: NamedCustomer[], spokenPhone?: string | null): NameMatch {
  const byName = nameMatch(spoken, customers);
  if (spokenPhone) {
    const owner = customers.find((c) => c.phone === spokenPhone);
    if (owner) {
      // The number is theirs. If a name was said too, it must sound like theirs; otherwise ask.
      const fits = !spoken?.trim() || byName.status === 'matched' && byName.customer.id === owner.id
        || byName.status === 'uncertain' && byName.candidates.some((c) => c.id === owner.id);
      return fits ? { status: 'matched', customer: owner } : { status: 'uncertain', candidates: [owner], reason: 'similar' };
    }
    // Nobody has this number: a new person, even if someone else has the same name.
    const named = byName.status === 'matched' ? [byName.customer] : byName.status === 'uncertain' && byName.reason === 'same_name' ? byName.candidates : [];
    return named.length ? { status: 'uncertain', candidates: named, reason: 'phone_differs' } : { status: 'not_found' };
  }
  return byName;
}

function nameMatch(spoken: string | null, customers: NamedCustomer[]): NameMatch {
  if (!spoken || !spoken.trim()) return { status: 'not_found' };
  const key = nameKey(spoken), base = baseKey(spoken), sound = nameSoundKey(spoken);
  const tiers = [
    customers.filter((c) => nameKey(c.name) === key),
    customers.filter((c) => baseKey(c.name) === base),
    customers.filter((c) => nameSoundKey(c.name) === sound),
  ];
  const named = tiers.find((t) => t.length);
  if (named) {
    // Everyone who sounds like this name: an exact spelling match doesn't settle it if another "Ravi" exists.
    const sameName = customers.filter((c) => nameSoundKey(c.name) === sound);
    const pool = sameName.length > named.length ? sameName : named;
    return pool.length === 1 ? { status: 'matched', customer: pool[0]! } : { status: 'uncertain', candidates: pool, reason: 'same_name' };
  }

  const near = customers.filter((c) => {
    const cb = nameSoundKey(c.name);
    const maxDist = [...sound].length <= 5 ? 1 : 2;
    const firstWord = (s: string) => s.split(' ')[0]!;
    return editDistance(cb, sound) <= maxDist
      || cb.startsWith(sound + ' ') || sound.startsWith(cb + ' ')
      || ([...sound].length >= 3 && cb.startsWith(sound)) // "Muru" -> Murugan, Murali
      || (firstWord(cb) === firstWord(sound) && firstWord(sound).length >= 3);
  });
  if (!near.length) return { status: 'not_found' };
  return { status: 'uncertain', candidates: near.slice(0, 5), reason: 'similar' };
}
