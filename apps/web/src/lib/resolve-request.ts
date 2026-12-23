/**
 * Recognise a complete booking request without the language model.
 *
 * "Sunset charter at Lxry42 this Friday" names a business, one of its services and a day. Sending
 * that through the chat model costs four rounds and about twenty seconds only to arrive at
 * something a few lookups can find. `resolveRequest` finds it directly, and the app then runs its
 * own booking flow over REST. It is deliberately strict: one business named in full, one of its
 * services named in full, and no sign that the message is about something other than booking.
 * Anything less returns null and the chat model answers as before.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = SupabaseClient<any, any, any>;

export interface ResolvedRequest {
  business: { id: string; name: string; currency: string; closest_location_id: string | null; timezone: string };
  service: {
    id: string; name: string; price: number; duration_minutes: number;
    deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null;
    pricing_type: string; service_type: string; capacity: number | null;
  };
  /** YYYY-MM-DD in the business's timezone, or null when the message names no day. */
  date: string | null;
  /** HH:MM (24 h) when the message names a time. */
  time: string | null;
  time_label: string | null;
  party_size: number | null;
}

// ── Text ────────────────────────────────────────────────────────────────────

/** Lowercase words without accents or punctuation; "Dan's" becomes "dans". */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'dj')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

const same = (a: string, b: string): boolean => a === b || a === `${b}s` || b === `${a}s`;

/** Where `phrase` occurs in `list` as consecutive words (-1 when it does not). */
function phraseAt(list: string[], phrase: string[]): number {
  if (phrase.length === 0 || phrase.length > list.length) return -1;
  for (let i = 0; i + phrase.length <= list.length; i++) {
    if (phrase.every((w, k) => same(list[i + k]!, w))) return i;
  }
  return -1;
}

// A message about something other than making a booking is left to the chat model.
const NOT_A_BOOKING = /\b(cancel|cancell?ed|cancell?ing|reschedul\w*|refund\w*|complain\w*|reviews?|how much|price|prices|cost|costs|what time|opening|open(?:ing)? hours|hours|closed?|where|address|directions?|phone|number|my booking|my appointment|my reservation|otkaz\w*|pomjer\w*|pomer\w*|koliko|cijena|cena|gdje|gde|adresa)\b/i;

const TABLE_WORDS = new Set(['table', 'tables', 'sto', 'stol', 'rezervacija', 'rezervaciju']);
const SERVICE_FILLER = new Set(['a', 'an', 'the', 'and', 'of', 'for', 'with', 'at', 'in', 'on', 'to', 'i', 'u', 'za', 'sa']);

// ── Day ─────────────────────────────────────────────────────────────────────

const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6,
  nedjelja: 0, nedelja: 0, nedjelju: 0, nedelju: 0,
  ponedjeljak: 1, ponedeljak: 1, utorak: 2,
  srijeda: 3, sreda: 3, srijedu: 3, sredu: 3,
  cetvrtak: 4, petak: 5, subota: 6, subotu: 6,
};
const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

/** Today's date in a timezone, as YYYY-MM-DD. */
export function todayIn(timezone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return iso(now);
  }
}

/** The day a message names, relative to `today` (YYYY-MM-DD). Null when it names none. */
export function parseDay(list: string[], today: string): string | null {
  const text = ` ${list.join(' ')} `;
  const explicit = text.match(/ (\d{4}) (\d{2}) (\d{2}) /);
  if (explicit && Number(explicit[2]) >= 1 && Number(explicit[2]) <= 12 && Number(explicit[3]) >= 1 && Number(explicit[3]) <= 31) {
    return `${explicit[1]}-${explicit[2]}-${explicit[3]}`;
  }
  if (/ (day after tomorrow|prekosutra) /.test(text)) return addDays(today, 2);
  if (/ (tomorrow|tmrw|sutra) /.test(text)) return addDays(today, 1);
  if (/ (today|tonight|this evening|this afternoon|this morning|danas|veceras|nocas) /.test(text)) return today;

  // "December 25", "25th of December", "Dec 25"
  for (let i = 0; i < list.length; i++) {
    const month = MONTHS[list[i]!];
    if (!month) continue;
    const dayOf = (w: string | undefined): number | null => {
      const m = w?.match(/^(\d{1,2})(st|nd|rd|th)?$/);
      const n = m ? Number(m[1]) : NaN;
      return n >= 1 && n <= 31 ? n : null;
    };
    const day = dayOf(list[i + 1]) ?? dayOf(list[i - 1]) ?? (list[i - 1] === 'of' ? dayOf(list[i - 2]) : null);
    if (!day) continue;
    const year = Number(today.slice(0, 4));
    const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return candidate < today ? `${year + 1}${candidate.slice(4)}` : candidate;
  }

  // A weekday: the coming one. "This Friday" on a Friday is today; "next Friday" is never today.
  const todayDow = new Date(`${today}T12:00:00Z`).getUTCDay();
  for (let i = 0; i < list.length; i++) {
    const dow = WEEKDAYS[list[i]!];
    if (dow === undefined) continue;
    // "sat" and "sun" are also words; take the short forms only after a pointer ("on sat", "this sun").
    if (list[i]!.length <= 3 && !['on', 'this', 'next', 'coming'].includes(list[i - 1] ?? '')) continue;
    let ahead = (dow - todayDow + 7) % 7;
    const next = ['next', 'sledeci', 'sljedeci', 'sledece', 'sljedece', 'iduci', 'iduce'].includes(list[i - 1] ?? '');
    if (ahead === 0 && next) ahead = 7;
    return addDays(today, ahead);
  }
  return null;
}

// ── Time and party size ─────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  dvoje: 2, dva: 2, dvije: 2, troje: 3, tri: 3, cetvoro: 4, cetiri: 4, petoro: 5, pet: 5, sest: 6,
};

const clock = (hour: number, minute: number): string => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

export function clockLabel(time: string): string {
  const [h, m] = time.split(':').map(Number) as [number, number];
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** An hour given without AM / PM: 1 to 7 is the afternoon, 8 to 11 the morning. */
const guessHour = (hour: number): number => (hour >= 1 && hour <= 7 ? hour + 12 : hour);

/** The time a message names, as HH:MM. Reads the raw text because "2:30" and "p.m." lose their marks as words. */
export function parseTime(raw: string): string | null {
  const text = ` ${raw.toLowerCase().replace(/\bp\.\s?m\.?/g, 'pm').replace(/\ba\.\s?m\.?/g, 'am')} `;
  if (/\b(noon|midday|podne)\b/.test(text)) return '12:00';

  const withMinutes = text.match(/(?:^|[^\d:.])(\d{1,2})[:.](\d{2})\s*(am|pm|h)?(?![\d:.])/);
  if (withMinutes) {
    let hour = Number(withMinutes[1]);
    const minute = Number(withMinutes[2]);
    if (hour > 23 || minute > 59) return null;
    if (withMinutes[3] === 'pm' && hour < 12) hour += 12;
    else if (withMinutes[3] === 'am' && hour === 12) hour = 0;
    else if (!withMinutes[3]) hour = guessHour(hour);
    return clock(hour, minute);
  }
  const meridiem = text.match(/(?:^|[^\d:.])(\d{1,2})\s*(am|pm)\b/);
  if (meridiem) {
    let hour = Number(meridiem[1]);
    if (hour < 1 || hour > 12) return null;
    if (meridiem[2] === 'pm' && hour < 12) hour += 12;
    if (meridiem[2] === 'am' && hour === 12) hour = 0;
    return clock(hour, 0);
  }
  const hourOnly = text.match(/\b(?:at|u)\s+(\d{1,2})\s*(?:h\b|o'?clock\b|sati\b|casova\b)?(?!\s*(?:people|guests?|persons?|osob\w*|[:.\d]))/);
  if (hourOnly) {
    const hour = Number(hourOnly[1]);
    if (hour < 1 || hour > 23) return null;
    return clock(hour > 12 ? hour : guessHour(hour), 0);
  }
  const spoken = text.match(/\bat\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?:\s+(thirty))?/);
  if (spoken) return clock(guessHour(NUMBER_WORDS[spoken[1]!]!), spoken[2] ? 30 : 0);
  return null;
}

/** "a table for two", "for 4 people", "6 guests", "za dvoje". */
export function parsePartySize(raw: string): number | null {
  const text = raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const number = (w: string | undefined): number | null => {
    if (!w) return null;
    const n = /^\d{1,3}$/.test(w) ? Number(w) : NUMBER_WORDS[w] ?? null;
    return n && n >= 1 && n <= 200 ? n : null;
  };
  const counted = text.match(/\b(\d{1,3}|[a-z]+)\s+(?:people|persons?|guests?|adults|osobe?|osoba|gost\w*)\b/);
  if (counted && number(counted[1])) return number(counted[1]);
  const forN = text.match(/\b(?:for|za)\s+(\d{1,3}|[a-z]+)\b(?!\s*(?:am|pm|h\b|o'?clock|sati|minutes?|mins?|hours?|days?|nights?|dana|[:.]\d))/);
  if (forN && number(forN[1])) return number(forN[1]);
  return null;
}

// ── Business and service ────────────────────────────────────────────────────

type TenantRow = { id: string; name: string };
type ServiceRow = ResolvedRequest['service'] & { visibility?: string | null };
type LocationRow = { id: string; latitude: number | null; longitude: number | null; currency: string | null; timezone: string | null };

/** The one business a message names in full. Null when none or when two fit equally well. */
export function matchBusiness<T extends TenantRow>(list: string[], tenants: T[]): { tenant: T; at: number; length: number } | null {
  let best: { tenant: T; at: number; length: number; size: number } | null = null;
  let tie = false;
  for (const tenant of tenants) {
    const name = words(tenant.name);
    if (name.length === 0) continue;
    let at = phraseAt(list, name);
    let length = name.length;
    const size = name.join('').length;
    if (at < 0 && size >= 6) {
      // "LXRY 42" for Lxry42, "Lotta Café" for LottaCafe: the same letters, split differently.
      const joined = name.join('');
      for (let i = 0; i < list.length && at < 0; i++) {
        let run = '';
        for (let k = i; k < list.length && run.length < joined.length; k++) {
          run += list[k];
          if (run === joined) { at = i; length = k - i + 1; }
        }
      }
    }
    if (at < 0) continue;
    if (size < 3) continue;
    if (!best || size > best.size) { best = { tenant, at, length, size }; tie = false; }
    else if (size === best.size && tenant.id !== best.tenant.id) tie = true;
  }
  return best && !tie ? { tenant: best.tenant, at: best.at, length: best.length } : null;
}

/** The one service of a business that a message names in full (its own words, in any order). */
export function matchService<S extends { id: string; name: string }>(rest: string[], services: S[], businessWords: string[]): S | null {
  const squashed = rest.join('');
  const own = new Set(businessWords.flatMap((w) => [w, `${w}s`]));
  let best: { service: S; score: number } | null = null;
  let tie = false;
  for (const service of services) {
    const all = words(service.name);
    // "Dan's Hair Cut" at Dan the Barber is asked for as "a haircut": the owner's name is not needed.
    const needed = all.filter((w) => !SERVICE_FILLER.has(w) && !own.has(w));
    if (needed.length === 0) continue;
    const letters = needed.join('').length;
    if (letters < 4) continue;
    let score = 0;
    if (phraseAt(rest, all) >= 0) score = 300 + letters;
    else if (phraseAt(rest, needed) >= 0) score = 200 + letters;
    else if (needed.every((w) => rest.some((r) => same(r, w)))) score = 100 + letters;
    else if (letters >= 6 && squashed.includes(needed.join(''))) score = 100 + letters; // "haircut" for Hair Cut
    if (score === 0) continue;
    if (!best || score > best.score) { best = { service, score }; tie = false; }
    else if (score === best.score) tie = true;
  }
  return best && !tie ? best.service : null;
}

const distance = (aLat: number, aLng: number, bLat: number, bLng: number): number => {
  const rad = Math.PI / 180;
  const x = (bLng - aLng) * rad * Math.cos(((aLat + bLat) / 2) * rad);
  const y = (bLat - aLat) * rad;
  return Math.sqrt(x * x + y * y) * 6371;
};

export interface ResolveOptions {
  /** Limit the search to these businesses (a property portal or a place). */
  tenantIds?: string[] | null;
  at?: { lat: number; lng: number } | null;
  now?: Date;
}

export async function resolveRequest(supabase: AdminClient, message: string, options: ResolveOptions = {}): Promise<ResolvedRequest | null> {
  const text = message.trim();
  if (text.length < 6 || text.length > 200 || text.includes('[[') || NOT_A_BOOKING.test(text)) return null;
  const list = words(text);
  if (list.length < 2 || list.length > 30) return null;

  let query = supabase.from('tenants').select('id, name').eq('status', 'active').not('user_id', 'is', null).limit(3000);
  if (options.tenantIds?.length) query = query.in('id', options.tenantIds);
  const { data: tenantRows } = await query;
  const found = matchBusiness(list, (tenantRows ?? []) as TenantRow[]);
  if (!found) return null;
  const { tenant } = found;

  const [{ data: serviceRows }, { data: locationRows }] = await Promise.all([
    supabase
      .from('services')
      .select('id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, pricing_type, service_type, capacity')
      .eq('tenant_id', tenant.id)
      .eq('visibility', 'public')
      .limit(300),
    supabase.from('tenant_locations').select('id, latitude, longitude, currency, timezone').eq('tenant_id', tenant.id),
  ]);
  const rest = [...list.slice(0, found.at), ...list.slice(found.at + found.length)];
  const offered = (serviceRows ?? []) as ServiceRow[];
  let service = matchService(rest, offered, words(tenant.name));
  if (!service && rest.some((w) => TABLE_WORDS.has(w))) {
    // "A table for two at Lotta Cafe": the venue's one table service, whatever it is called.
    const tables = offered.filter((s) => s.service_type === 'table');
    if (tables.length === 1) service = tables[0]!;
  }
  if (!service) return null;

  // Where: the service's own locations when it is tied to some, the nearest to the customer first.
  let locations = (locationRows ?? []) as LocationRow[];
  if (locations.length > 1) {
    const { data: links } = await supabase.from('service_locations').select('location_id').eq('service_id', service.id);
    const linked = new Set(((links ?? []) as { location_id: string }[]).map((l) => l.location_id));
    if (linked.size > 0) locations = locations.filter((l) => linked.has(l.id));
    const at = options.at;
    if (at) {
      const far = (l: LocationRow) => (l.latitude != null && l.longitude != null ? distance(at.lat, at.lng, Number(l.latitude), Number(l.longitude)) : Number.MAX_SAFE_INTEGER);
      locations = [...locations].sort((a, b) => far(a) - far(b));
    }
  }
  const location = locations[0] ?? null;
  const timezone = location?.timezone || 'Europe/Podgorica';

  const time = parseTime(text);
  return {
    business: { id: tenant.id, name: tenant.name, currency: location?.currency ?? 'USD', closest_location_id: location?.id ?? null, timezone },
    service: {
      id: service.id,
      name: service.name,
      price: Number(service.price ?? 0),
      duration_minutes: Number(service.duration_minutes ?? 0),
      deposit_enabled: Boolean(service.deposit_enabled),
      deposit_amount: service.deposit_amount ?? null,
      deposit_type: service.deposit_type ?? null,
      pricing_type: service.pricing_type ?? 'per_service',
      service_type: service.service_type ?? 'standard',
      capacity: service.capacity ?? null,
    },
    date: parseDay(rest, todayIn(timezone, options.now)),
    time,
    time_label: time ? clockLabel(time) : null,
    party_size: parsePartySize(text),
  };
}
