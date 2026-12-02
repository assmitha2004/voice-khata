import { nameKey, baseKey, nameSoundKey, editDistance, compareAddresses } from './phonetic.ts';

export { baseKey } from './phonetic.ts';

export interface NamedCustomer { id: number; name: string; address?: string | null }

export type NameMatch =
  | { status: 'matched'; customer: NamedCustomer }
  /**
   * The shopkeeper taps the right one. Why we're unsure:
   *  same_name: several customers have this name and no address told them apart
   *  address_differs: the only customer with this name lives somewhere else (maybe a new person)
   *  similar: names that sound close ("Muru" -> Murugan, Murali)
   */
  | { status: 'uncertain'; candidates: NamedCustomer[]; reason: 'same_name' | 'address_differs' | 'similar' }
  | { status: 'not_found' };                              // offer "add new customer"

/**
 * Match a spoken name (and address, if one was said) to the shop's customers.
 * Names match across scripts and spellings ("ரவி அண்ணா" = "Ravi anna"); addresses by meaning
 * ("காந்தி தெரு" = "Gandhi st"). Only one clear match is auto-selected —
 * we never silently pick who owes money.
 */
export function matchCustomer(spoken: string | null, customers: NamedCustomer[], spokenAddress?: string | null): NameMatch {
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
    return byAddress(pool, spokenAddress);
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
  // A close-sounding name plus the address said: if exactly one of them lives there, still only suggest — but first.
  if (spokenAddress?.trim()) {
    const there = near.filter((c) => compareAddresses(spokenAddress, c.address) === 'same');
    if (there.length) return { status: 'uncertain', candidates: [...there, ...near.filter((c) => !there.includes(c))].slice(0, 5), reason: 'similar' };
  }
  return { status: 'uncertain', candidates: near.slice(0, 5), reason: 'similar' };
}

/** Same-name customers, told apart by the spoken address. */
function byAddress(pool: NamedCustomer[], spokenAddress?: string | null): NameMatch {
  if (!spokenAddress?.trim()) {
    return pool.length === 1 ? { status: 'matched', customer: pool[0]! } : { status: 'uncertain', candidates: pool, reason: 'same_name' };
  }
  const same = pool.filter((c) => compareAddresses(spokenAddress, c.address) === 'same');
  if (same.length === 1) return { status: 'matched', customer: same[0]! };
  const maybe = pool.filter((c) => compareAddresses(spokenAddress, c.address) !== 'different');
  if (same.length > 1 || maybe.length) return { status: 'uncertain', candidates: same.length > 1 ? same : maybe, reason: 'same_name' };
  // Nobody of this name is known at that address: maybe them (address never saved), maybe a new person.
  return { status: 'uncertain', candidates: pool, reason: pool.length === 1 ? 'address_differs' : 'same_name' };
}
