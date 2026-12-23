/**
 * Tool execution handlers for the AI chatbot.
 * Each handler runs a Supabase query and returns a result object
 * that gets sent back to the AI as a tool_result.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { eventSeatings, isReservationType, resolveOwnerStaff, tableTimesForDate, tenantTimezone, type Seating } from '@/lib/hospitality';

type AdminClient = SupabaseClient;

interface ToolResult {
  success: boolean;
  data?: unknown;
  error?: string;
  _debug?: unknown;
  /** Every free time of the day, for the card the server draws. Not sent to the model. */
  _slots?: unknown;
}

// ── Timezone helpers ────────────────────────────────────────────────────────

/**
 * Get the UTC offset in minutes for a given IANA timezone at a reference date.
 * Positive = east of UTC (e.g. Europe/Berlin in summer = +120).
 */
function getTimezoneOffsetMinutes(timezone: string, refDate: Date): number {
  const utcStr = refDate.toLocaleString('en-US', { timeZone: 'UTC' });
  const tzStr = refDate.toLocaleString('en-US', { timeZone: timezone });
  return (new Date(tzStr).getTime() - new Date(utcStr).getTime()) / 60000;
}

/**
 * Convert a local date + time in a given timezone to a UTC Date.
 * dateStr: "2024-06-15", timeStr: "09:00", timezone: "America/New_York"
 */
function localTimeToUTC(dateStr: string, timeStr: string, timezone: string): Date {
  // Treat the local time as if it were UTC to get a reference point
  const asUtc = new Date(`${dateStr}T${timeStr}:00.000Z`);
  // Compute the timezone offset at that reference point
  const offsetMs = getTimezoneOffsetMinutes(timezone, asUtc) * 60000;
  // UTC = local_time - offset
  return new Date(asUtc.getTime() - offsetMs);
}

/**
 * Fetch the tenant's timezone from their first location, default to UTC.
 */
async function getTenantTimezone(supabase: AdminClient, tenantId: string): Promise<string> {
  const { data } = await supabase
    .from('tenant_locations')
    .select('timezone')
    .eq('tenant_id', tenantId)
    .limit(1)
    .single();
  return (data as { timezone: string } | null)?.timezone || 'UTC';
}

/**
 * Validate a requested datetime falls within a service's timesheet open hours
 * (restaurant table requests — bypasses the staff-hours slot engine).
 */
function checkServiceOpenHours(
  start: Date,
  timesheet: Record<string, { enabled?: boolean; start?: string; end?: string }>,
  timezone: string,
): { ok: boolean; message?: string } {
  const dayName = start.toLocaleDateString('en-US', { timeZone: timezone, weekday: 'long' }).toLowerCase();
  const day = timesheet[dayName];
  if (!day || day.enabled === false || !day.start || !day.end) {
    return { ok: false, message: `We're closed on ${dayName.charAt(0).toUpperCase()}${dayName.slice(1)}. Please choose another day.` };
  }
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(start);
  const hm = `${parts.find((p) => p.type === 'hour')?.value ?? '00'}:${parts.find((p) => p.type === 'minute')?.value ?? '00'}`;
  if (hm < day.start || hm > day.end) {
    return { ok: false, message: `That time is outside our hours that day (${day.start}–${day.end}). Please pick a time within open hours.` };
  }
  return { ok: true };
}

// ── Synonym map for search term expansion ────────────────────────────────────
// Maps common search terms to additional terms to search for.
const SEARCH_SYNONYMS: Record<string, string[]> = {
  dentist: ['dental', 'dentistry', 'teeth', 'tooth'],
  dental: ['dentist', 'dentistry', 'teeth', 'tooth'],
  barber: ['haircut', 'hair cut', 'fade', 'barbershop'],
  haircut: ['barber', 'hair cut', 'hair'],
  therapist: ['therapy', 'counseling', 'counselor'],
  therapy: ['therapist', 'counseling', 'counselor'],
  chiropractor: ['chiropractic', 'chiro'],
  chiropractic: ['chiropractor', 'chiro'],
  nail: ['manicure', 'pedicure', 'nails'],
  manicure: ['nail', 'nails', 'pedicure'],
  pedicure: ['nail', 'nails', 'manicure'],
  spa: ['massage', 'facial', 'wellness'],
  doctor: ['medical', 'physician', 'clinic'],
  vet: ['veterinary', 'veterinarian', 'pet', 'animal'],
  veterinary: ['vet', 'veterinarian', 'pet', 'animal'],
};

// ── Incompatible keyword map for semantic service-type filtering ─────────────

const INCOMPATIBLE_KEYWORDS: Record<string, string[]> = {
  haircut: ['pet', 'dog', 'cat', 'pet groom', 'paw', 'nail', 'manicure', 'pedicure', 'massage', 'spa', 'yoga', 'dental', 'therapy', 'chiro', 'coach', 'music', 'auto'],
  massage: ['haircut', 'fade', 'beard', 'pet', 'dog', 'nail', 'manicure', 'dental', 'chiro', 'auto', 'music', 'yoga'],
  manicure: ['haircut', 'fade', 'beard', 'pet', 'dog', 'massage', 'dental', 'chiro', 'auto', 'music', 'yoga', 'therapy'],
  facial: ['haircut', 'fade', 'beard', 'pet', 'dog', 'nail', 'massage', 'dental', 'chiro', 'auto', 'music', 'yoga'],
  yoga: ['haircut', 'fade', 'pet', 'dog', 'nail', 'massage', 'dental', 'chiro', 'auto', 'music'],
  dental: ['haircut', 'fade', 'pet', 'dog', 'nail', 'massage', 'yoga', 'chiro', 'auto', 'music', 'therapy'],
  dentist: ['haircut', 'fade', 'pet', 'dog', 'nail', 'massage', 'yoga', 'chiro', 'auto', 'music', 'therapy'],
};

// ── find_businesses ──────────────────────────────────────────────────────────

/**
 * Haversine distance in km between two lat/lng points.
 */
function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Estimate driving time in minutes from distance in km.
 * Uses ~30 km/h average for short urban distances, ~50 km/h for longer distances.
 */
function estimateDriveMinutes(distanceKm: number): number {
  const avgSpeedKmh = distanceKm < 5 ? 30 : 50;
  return Math.max(1, Math.round((distanceKm / avgSpeedKmh) * 60));
}

type ServiceRow = { id: string; name: string; price: number; duration_minutes: number; deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null; image_url: string | null; service_type?: string | null; pricing_type?: string | null; capacity?: number | null; seatings?: Seating[] };

/** Hospitality venues are bookable through tables/events, not staff hours. */
const hasReservable = (svcs?: ServiceRow[] | null): boolean => (svcs ?? []).some((s) => isReservationType(s.service_type));

/** Attach upcoming seatings (with seats left) to every event service in a find_businesses result. */
async function attachSeatings(supabase: AdminClient, result: ToolResult): Promise<ToolResult> {
  const businesses = (result.data as { businesses?: { id: string; all_services?: ServiceRow[] }[] } | undefined)?.businesses;
  if (!result.success || !businesses?.length) return result;
  for (const b of businesses) {
    const events = (b.all_services ?? []).filter((s) => s.service_type === 'event');
    if (events.length === 0) continue;
    const tz = await getTenantTimezone(supabase, b.id);
    const map = await eventSeatings(supabase, events.map((e) => ({ id: e.id, capacity: e.capacity ?? null })), tz);
    for (const e of events) e.seatings = map.get(e.id) ?? [];
  }
  return result;
}

/**
 * Filter services to only those available at a specific location.
 * A service is available if it has NO entries in service_locations (all locations) or includes the given location ID.
 */
function filterServicesForLocation(
  services: ServiceRow[],
  closestLocationId: string | undefined,
  svcLocMap: Map<string, Set<string>>,
): ServiceRow[] {
  if (!closestLocationId) return services;
  return services.filter((svc) => {
    const assignedLocs = svcLocMap.get(svc.id);
    if (!assignedLocs || assignedLocs.size === 0) return true;
    return assignedLocs.has(closestLocationId);
  });
}

/**
 * Auto-infer the best location for a service when the AI doesn't pass location_id.
 * Uses service_locations + user coordinates to pick the closest matching location.
 */
/**
 * The model sometimes fills location_id with another id it has seen, most often the business's own
 * id. A staff filter on such a value matches nobody ("no staff available" for a free slot), so a
 * location id counts only when it is a real location; otherwise the caller infers one.
 */
async function realLocationId(supabase: AdminClient, value: unknown): Promise<string | undefined> {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return undefined;
  const { data } = await supabase.from('tenant_locations').select('id').eq('id', value).maybeSingle();
  if (!data) console.log('[location] ignoring location_id that is not a location:', value);
  return data ? value : undefined;
}

/** Minutes after midnight for "14:00", "2 PM" or "2:30 pm"; null when the text is not a time of day. */
function clockMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = value.trim().toLowerCase().replace(/\./g, '').match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  if (m[3] === 'pm' && hour < 12) hour += 12;
  if (m[3] === 'am' && hour === 12) hour = 0;
  return hour > 23 || minute > 59 ? null : hour * 60 + minute;
}

function clockLabel(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minutes % 60).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
}

async function inferLocationForService(
  supabase: AdminClient,
  serviceId: string,
  userLocation?: { latitude: number; longitude: number } | null,
): Promise<string | undefined> {
  const { data: svcLocs, error: svcLocErr } = await supabase
    .from('service_locations')
    .select('location_id')
    .eq('service_id', serviceId);
  const locIds = ((svcLocs ?? []) as { location_id: string }[]).map((sl) => sl.location_id);

  console.log('[inferLocation] serviceId:', serviceId, 'service_locations count:', locIds.length, 'locIds:', locIds, 'error:', svcLocErr?.message);

  if (locIds.length === 0) return undefined; // Service at all locations — can't infer
  if (locIds.length === 1) return locIds[0]; // Only one location — easy

  // Multiple locations — pick the closest to user if coordinates available
  if (userLocation) {
    const { data: locs } = await supabase
      .from('tenant_locations')
      .select('id, latitude, longitude')
      .in('id', locIds);
    let bestId: string | undefined;
    let bestDist = Infinity;
    console.log('[inferLocation] raw locs from DB:', JSON.stringify(locs));
    for (const loc of (locs ?? []) as { id: string; latitude: unknown; longitude: unknown }[]) {
      // Supabase numeric columns return as strings — explicitly convert
      const lat = Number(loc.latitude);
      const lng = Number(loc.longitude);
      if (!isNaN(lat) && !isNaN(lng) && lat !== 0 && lng !== 0) {
        const dist = haversineKm(userLocation.latitude, userLocation.longitude, lat, lng);
        console.log('[inferLocation] loc:', loc.id, 'lat:', lat, 'lng:', lng, 'dist:', dist.toFixed(2), 'km');
        if (dist < bestDist) {
          bestDist = dist;
          bestId = loc.id;
        }
      }
    }
    console.log('[inferLocation] bestId:', bestId, 'bestDist:', bestDist.toFixed(2), 'km');
    if (bestId) return bestId;
  }

  // No user location — just pick the first
  return locIds[0];
}

/**
 * Build a service→locations map from service_locations rows.
 */
function buildSvcLocMap(rows: { service_id: string; location_id: string }[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const sl of rows) {
    const existing = map.get(sl.service_id) ?? new Set();
    existing.add(sl.location_id);
    map.set(sl.service_id, existing);
  }
  return map;
}

export async function handleFindBusinesses(
  supabase: AdminClient,
  _tenantId: string,
  input: Record<string, unknown>,
  propertyTenantIds?: string[] | null,
  scopeName?: string | null,
): Promise<ToolResult> {
  console.log('[find_businesses] called with params:', JSON.stringify(input));

  try {
    // White-label portal: discovery is restricted to the property's businesses.
    // We scope the query itself (not a post-filter) so pagination/limits apply
    // within the property's set instead of the global tenant pool.
    if (propertyTenantIds && propertyTenantIds.length) {
      return await attachSeatings(supabase, await handlePropertyFindBusinesses(supabase, propertyTenantIds, input, scopeName));
    }
    return await attachSeatings(supabase, await handleFindBusinessesInner(supabase, input));
  } catch (err) {
    console.error('[find_businesses] CRASHED:', err);
    return { success: false, error: `find_businesses failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

interface PortalService { id: string; name: string; price: number; duration_minutes: number; deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null; image_url: string | null; service_type?: string | null; pricing_type?: string | null; capacity?: number | null }
interface PortalLocation { id: string; name: string; address: string; latitude: number | null; longitude: number | null }

/** Lower case, no diacritics, split into words with a plain plural removed ("Mechanics" → "mechanic"). */
function scopedWords(text: string): string[] {
  return text
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/** Whole words, or a word of four letters or more starting the other: "hair" finds "haircut", "car" does not find "care". */
function scopedWordMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return (a.length >= 4 && b.startsWith(a)) || (b.length >= 4 && a.startsWith(b));
}

/** One letter added, dropped or changed: "barbar" for "barber". Only for words long enough to be unambiguous. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const [x, y] = a.length >= b.length ? [a, b] : [b, a];
  return x.slice(i + 1) === y.slice(x.length === y.length ? i + 1 : i);
}

/** A word of a name the customer said against a word of a real name: "daniel" for "dan", "barbar" for "barber". */
function nameWordMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return (short.length >= 3 && long.startsWith(short)) || oneLetterApart(a, b);
}

/**
 * Businesses whose name is close to what the customer said, for "did you mean": every word of the
 * query that is not filler is compared with the words of each name. Best first, at most three.
 */
async function similarlyNamed(supabase: AdminClient, query: string): Promise<{ id: string; name: string; category: string | null }[]> {
  const wanted = scopedWords(query).filter((w) => w.length >= 3 && !SCOPED_STOP_WORDS.has(w));
  if (wanted.length === 0) return [];
  const { data } = await supabase
    .from('tenants')
    .select('id, name, categories!category_id(name)')
    .eq('status', 'active')
    .not('user_id', 'is', null)
    .limit(3000);
  type T = { id: string; name: string; categories: { name: string } | { name: string }[] | null };
  return ((data ?? []) as unknown as T[])
    .map((t) => {
      const words = scopedWords(t.name);
      const hits = wanted.filter((w) => words.some((n) => nameWordMatch(w, n))).length;
      return { t, hits, share: hits / Math.max(wanted.length, 1) };
    })
    // One shared word is enough for a one-word query; a longer one needs most of its words.
    .filter((x) => x.hits > 0 && x.share >= 0.5)
    .sort((a, b) => b.hits - a.hits || a.t.name.length - b.t.name.length)
    .slice(0, 3)
    .map(({ t }) => ({ id: t.id, name: t.name, category: Array.isArray(t.categories) ? t.categories[0]?.name ?? null : t.categories?.name ?? null }));
}

/** Words that say nothing about which business is wanted ("show me everything available here"). */
const SCOPED_STOP_WORDS = new Set(scopedWords(
  'a an the for and or near nearby me my in at to of with on is are there here any some all every everything anything something '
  + 'what which where who i you we it this that can do does have has need want find looking look get see show list give tell please would like '
  + 'service services appointment appointments booking bookings book business businesses place places option options available good best',
));

/**
 * Discovery scoped to a white-label property or to a place. Returns only that
 * scope's active businesses, narrowed by a search term or category, with their
 * public services and locations attached. Words of the scope's own name are
 * ignored ("everything at Portonovi" is not a search for "Portonovi"). When the
 * term matches nothing by name, category or service, no business is returned
 * (the app draws a card for every returned business) and `no_match: true` comes
 * with a compact `directory` of everything in the scope, so the model can still
 * judge by meaning ("lawyer" → a law firm) and search again by that name.
 */
async function handlePropertyFindBusinesses(
  supabase: AdminClient,
  ids: string[],
  input: Record<string, unknown>,
  scopeName?: string | null,
): Promise<ToolResult> {
  const offset = (input.offset as number) || 0;
  const limit = (input.limit as number) || 12;
  // Both fields count: the model is asked to put the customer's word plus close synonyms in the query.
  const term = [input.service_type, input.query].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ').trim().toLowerCase();
  const categoryId = ((input.category_id as string) || '').trim();

  let tq = supabase
    .from('tenants')
    .select('id, name, logo_url, avg_rating, review_count, business_type, category_id, categories!category_id(name)')
    .in('id', ids)
    .eq('status', 'active');
  if (categoryId) tq = tq.eq('category_id', categoryId);
  const { data: tRows, error: tErr } = await tq;
  if (tErr) return { success: false, error: tErr.message };

  type T = { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; category_id: string | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null };
  const tenants = (tRows ?? []) as unknown as T[];
  const tenantIds = tenants.map((t) => t.id);

  const [{ data: svcRows }, { data: locRows }] = tenantIds.length
    ? await Promise.all([
        supabase.from('services').select('tenant_id, id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, image_url, service_type, pricing_type, capacity').in('tenant_id', tenantIds).eq('visibility', 'public'),
        supabase.from('tenant_locations').select('id, tenant_id, name, address, latitude, longitude').in('tenant_id', tenantIds),
      ])
    : [{ data: [] }, { data: [] }];

  const svcByTenant = new Map<string, PortalService[]>();
  for (const s of (svcRows ?? []) as (PortalService & { tenant_id: string })[]) {
    const arr = svcByTenant.get(s.tenant_id) ?? [];
    arr.push({ id: s.id, name: s.name, price: s.price, duration_minutes: s.duration_minutes, deposit_enabled: s.deposit_enabled, deposit_amount: s.deposit_amount, deposit_type: s.deposit_type, image_url: s.image_url, service_type: s.service_type ?? 'standard', pricing_type: s.pricing_type ?? null, capacity: s.capacity ?? null });
    svcByTenant.set(s.tenant_id, arr);
  }
  const locByTenant = new Map<string, PortalLocation[]>();
  for (const l of (locRows ?? []) as (PortalLocation & { tenant_id: string })[]) {
    const arr = locByTenant.get(l.tenant_id) ?? [];
    arr.push({ id: l.id, name: l.name, address: l.address, latitude: l.latitude, longitude: l.longitude });
    locByTenant.set(l.tenant_id, arr);
  }

  let businesses = tenants.map((t) => {
    const cat = Array.isArray(t.categories) ? t.categories[0]?.name ?? null : t.categories?.name ?? null;
    const svcs = svcByTenant.get(t.id) ?? [];
    const locs = locByTenant.get(t.id) ?? [];
    return {
      id: t.id, name: t.name, image_url: t.logo_url ?? undefined,
      category: cat, business_category: cat, business_type: t.business_type ?? 'service',
      avg_rating: t.avg_rating ?? undefined, review_count: t.review_count ?? 0,
      all_services: svcs, locations: locs, closest_location_id: locs[0]?.id,
    };
  });

  let noMatch = false;
  const ownName = new Set(scopedWords(scopeName ?? ''));
  const wanted = scopedWords(term).filter((w) => w.length >= 2 && !SCOPED_STOP_WORDS.has(w) && !ownName.has(w));
  if (wanted.length) {
    const scored = businesses
      .map((b) => {
        const have = scopedWords(`${b.name} ${b.category ?? ''} ${b.all_services.map((x) => x.name).join(' ')}`);
        return { b, hits: wanted.filter((w) => have.some((h) => scopedWordMatch(w, h))).length };
      })
      .filter((x) => x.hits > 0)
      .sort((x, y) => y.hits - x.hits);
    if (scored.length) businesses = scored.map((x) => x.b);
    else noMatch = true;
  }

  if (noMatch) {
    const directory = businesses.slice(0, 80).map((b) => ({ name: b.name, category: b.category, services: b.all_services.slice(0, 6).map((x) => x.name) }));
    console.log(`[find_businesses] scoped: nothing matched "${term}", directory of ${directory.length}`);
    return {
      success: true,
      data: {
        businesses: [], total_count: 0, offset: 0, limit, has_more: false, no_match: true, directory,
        note: `Nothing here matched "${term}" by name, category or service. "directory" lists every business here with what it offers. If one of them plausibly offers what was asked, call find_businesses again with query set to that business's exact name and present it. If none does, tell the customer it was not found.`,
      },
    };
  }

  const totalCount = businesses.length;
  const paged = businesses.slice(offset, offset + limit);
  console.log(`[find_businesses] scoped: ${paged.length}/${totalCount} businesses`);
  return { success: true, data: { businesses: paged, total_count: totalCount, offset, limit, has_more: offset + limit < totalCount } };
}

async function handleFindBusinessesInner(
  supabase: AdminClient,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const t0 = Date.now();
  const query = ((input.query as string) || '').trim();
  let userLat = input.latitude as number | undefined;
  let userLng = input.longitude as number | undefined;
  const radiusKm = (input.radius_km as number) || 200;
  const offset = (input.offset as number) || 0;
  const limit = (input.limit as number) || 8;

  const serviceType = ((input.service_type as string) || '').trim();
  const categoryId = ((input.category_id as string) || '').trim();
  const locationQuery = ((input.location_query as string) || '').trim();

  // Geocode location_query (city/zip) to coordinates if no lat/lng provided
  if (locationQuery && !userLat && !userLng) {
    try {
      const geoApiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
      if (geoApiKey) {
        const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(locationQuery)}&key=${geoApiKey}`;
        const geoRes = await fetch(geoUrl);
        const geoData = await geoRes.json() as { results?: { geometry?: { location?: { lat: number; lng: number } } }[]; status?: string };
        if (geoData.results?.[0]?.geometry?.location) {
          userLat = geoData.results[0].geometry.location.lat;
          userLng = geoData.results[0].geometry.location.lng;
          console.log('[find_businesses] geocoded location_query:', locationQuery, '→', userLat, userLng);
        }
      }
    } catch (err) {
      console.error('[find_businesses] geocoding failed:', err);
    }
  }

  console.log('[find_businesses] START params:', JSON.stringify({ query, serviceType, categoryId, locationQuery, userLat, userLng, radiusKm, offset, limit }));
  console.log(`[find_businesses] ⏱ init: ${Date.now() - t0}ms`);

  // ── Fast path: filter by category_id directly from DB ─────────────────────
  if (categoryId) {
    const { data: catTenants, error: catError } = await supabase
      .from('tenants')
      .select('id, name, logo_url, avg_rating, review_count, business_type, categories!category_id(name)')
      .eq('status', 'active')
      .eq('category_id', categoryId);

    if (catError) return { success: false, error: catError.message };

    let businesses = (catTenants ?? []).map((t: unknown) => {
      const row = t as { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null };
      const cat = Array.isArray(row.categories) ? row.categories[0]?.name ?? null : row.categories?.name ?? null;
      return { id: row.id, name: row.name, image_url: row.logo_url ?? undefined, category: cat, business_category: cat, business_type: row.business_type ?? 'service', avg_rating: row.avg_rating ?? undefined, review_count: row.review_count ?? 0 };
    }) as { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; avg_rating?: number; review_count?: number; business_type?: string | null; distance_km?: number; distance_mi?: number; estimated_drive_minutes?: number; locations?: { name: string; address: string; latitude: number | null; longitude: number | null }[]; all_services?: { id: string; name: string; price: number; duration_minutes: number; deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null; image_url: string | null; service_type?: string | null; pricing_type?: string | null; capacity?: number | null }[] }[];

    console.log(`[find_businesses] ⏱ category tenant query: ${Date.now() - t0}ms (${businesses.length} tenants)`);
    // Fetch locations and services in parallel (both depend on catBizIds only)
    const catBizIds = businesses.map((b) => b.id);
    const tCatParallel = Date.now();
    const [{ data: catLocs }, { data: catSvcs }, { data: catSvcLocs }] = catBizIds.length > 0
      ? await Promise.all([
          supabase.from('tenant_locations').select('id, tenant_id, name, address, latitude, longitude').in('tenant_id', catBizIds),
          supabase.from('services').select('tenant_id, id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, image_url, visibility, service_type, pricing_type, capacity').in('tenant_id', catBizIds).eq('visibility', 'public'),
          supabase.from('service_locations').select('service_id, location_id'),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }];

    // Build service→locations map for filtering
    const svcLocMap = buildSvcLocMap((catSvcLocs ?? []) as { service_id: string; location_id: string }[]);

    const catLocMap = new Map<string, { id: string; name: string; address: string; latitude: number | null; longitude: number | null }[]>();
    for (const loc of (catLocs ?? []) as { id: string; tenant_id: string; name: string; address: string; latitude: number | null; longitude: number | null }[]) {
      const existing = catLocMap.get(loc.tenant_id) ?? [];
      existing.push({ id: loc.id, name: loc.name, address: loc.address, latitude: loc.latitude, longitude: loc.longitude });
      catLocMap.set(loc.tenant_id, existing);
    }

    const catSvcMap = new Map<string, { id: string; name: string; price: number; duration_minutes: number; deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null; image_url: string | null; service_type?: string | null; pricing_type?: string | null; capacity?: number | null }[]>();
    for (const svc of (catSvcs ?? []) as (ServiceRow & { tenant_id: string })[]) {
      const existing = catSvcMap.get(svc.tenant_id) ?? [];
      existing.push({ id: svc.id, name: svc.name, price: svc.price, duration_minutes: svc.duration_minutes, deposit_enabled: svc.deposit_enabled, deposit_amount: svc.deposit_amount, deposit_type: svc.deposit_type, image_url: svc.image_url, service_type: svc.service_type ?? 'standard', pricing_type: svc.pricing_type ?? null, capacity: svc.capacity ?? null });
      catSvcMap.set(svc.tenant_id, existing);
    }
    console.log(`[find_businesses] ⏱ category parallel queries: ${Date.now() - tCatParallel}ms (locs:${catLocs?.length ?? 0}, svcs:${catSvcs?.length ?? 0}, svcLocs:${catSvcLocs?.length ?? 0})`);
    businesses = businesses.map((b) => ({ ...b, all_services: catSvcMap.get(b.id) ?? [], locations: catLocMap.get(b.id) ?? [] }));

    // Always set closest_location_id — use proximity when location available, first location as fallback
    const locMap = new Map<string, { locationId: string; latitude: number; longitude: number; distance: number }>();
    // Build a fallback map using first location per tenant (no user coords needed)
    for (const loc of (catLocs ?? []) as { id: string; tenant_id: string; latitude: number | null; longitude: number | null }[]) {
      if (!locMap.has(loc.tenant_id)) {
        locMap.set(loc.tenant_id, { locationId: loc.id, latitude: loc.latitude ?? 0, longitude: loc.longitude ?? 0, distance: 9999 });
      }
    }

    // Sort by proximity if location available — overwrite fallback with actual closest
    if (userLat && userLng) {
      for (const loc of (catLocs ?? []) as { id: string; tenant_id: string; latitude: number | null; longitude: number | null }[]) {
        if (loc.latitude && loc.longitude) {
          const dist = haversineKm(userLat, userLng, loc.latitude, loc.longitude);
          const existing = locMap.get(loc.tenant_id);
          if (!existing || dist < existing.distance) {
            locMap.set(loc.tenant_id, { locationId: loc.id, latitude: loc.latitude, longitude: loc.longitude, distance: dist });
          }
        }
      }
    }

    // Filter services to only those available at the closest/fallback location and attach closest_location_id
    businesses = businesses.map((b) => {
      const closest = locMap.get(b.id);
      return { ...b, all_services: filterServicesForLocation(b.all_services ?? [], closest?.locationId, svcLocMap), closest_location_id: closest?.locationId };
    });

    if (userLat && userLng) {
      businesses = businesses
        .map((b) => {
          const loc = locMap.get(b.id);
          if (!loc || loc.distance === 9999) return b;
          const distKm = Math.round(loc.distance * 10) / 10;
          const distMi = Math.round(distKm * 0.621371 * 10) / 10;
          return { ...b, distance_km: distKm, distance_mi: distMi, estimated_drive_minutes: estimateDriveMinutes(distKm) };
        })
        .filter((b) => b.distance_km !== undefined && b.distance_km <= radiusKm)
        .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));
    }

    const totalCount = businesses.length;
    const paged = businesses.slice(offset, offset + limit);
    const hasMore = offset + limit < totalCount;

    console.log(`[find_businesses] ⏱ category_id TOTAL: ${Date.now() - t0}ms — returning ${paged.length} businesses (total: ${totalCount})`);
    return { success: true, data: { businesses: paged, total_count: totalCount, offset, limit, has_more: hasMore, matching_services: [], location_note: userLat && userLng ? undefined : 'Showing all locations — enable location access for nearby results' } };
  }

  // If a service_type is specified, filter tenants that actually offer matching services
  if (serviceType) {
    const sanitizeForLike = (s: string) => s.replace(/%/g, '\\%').replace(/_/g, '\\_');
    const sanitizedType = sanitizeForLike(serviceType);

    // Step 1: Find services matching the service type with flexible patterns
    // Build patterns: exact match, compound splits (e.g., "haircut" → "hair%cut"), word splits
    // Also expand with synonyms (e.g., "dentist" → also search "dental", "dentistry", "teeth")
    const svcPatterns: string[] = [
      `name.ilike.%${sanitizedType}%`,
      `service_category.ilike.%${sanitizedType}%`,
      `description.ilike.%${sanitizedType}%`,
    ];

    // Add synonym patterns
    const synonyms = SEARCH_SYNONYMS[serviceType.toLowerCase()] ?? [];
    for (const syn of synonyms) {
      const sanitizedSyn = sanitizeForLike(syn);
      svcPatterns.push(`name.ilike.%${sanitizedSyn}%`);
      svcPatterns.push(`service_category.ilike.%${sanitizedSyn}%`);
      svcPatterns.push(`description.ilike.%${sanitizedSyn}%`);
    }

    // Compound word splitting: "haircut" → %hair%cut% (catches "Hair Cut", "HairCut", etc.)
    const typeNoSpaces = serviceType.replace(/\s+/g, '');
    if (!serviceType.includes(' ') && serviceType.length > 4) {
      for (let i = 3; i <= serviceType.length - 2; i++) {
        const left = sanitizeForLike(serviceType.slice(0, i));
        const right = sanitizeForLike(serviceType.slice(i));
        svcPatterns.push(`name.ilike.%${left}%${right}%`);
      }
    }

    // Multi-word service types: "hair cut" → %hair%, %cut%
    const typeWords = serviceType.split(/\s+/).filter((w: string) => w.length >= 2);
    if (typeWords.length > 1) {
      for (const w of typeWords) {
        svcPatterns.push(`name.ilike.%${sanitizeForLike(w)}%`);
      }
      // Also try joined version: "hair cut" → %haircut%
      const joined = sanitizeForLike(typeNoSpaces);
      svcPatterns.push(`name.ilike.%${joined}%`);
    }

    const uniqueSvcPatterns = [...new Set(svcPatterns)];
    console.log('[find_businesses] service_type patterns:', uniqueSvcPatterns.length);

    const tSvcQuery = Date.now();
    const { data: matchingServices, error: svcError } = await supabase
      .from('services')
      .select('tenant_id, name, price, duration_minutes')
      .or(uniqueSvcPatterns.join(','))
      .limit(200);

    console.log(`[find_businesses] ⏱ service query: ${Date.now() - tSvcQuery}ms — matching services for type: ${serviceType}, count: ${matchingServices?.length}, error: ${svcError?.message}`);

    // Also find tenants whose assigned category matches the search term
    // This catches businesses like "Dan the Barber" in "Beauty & Personal Care"
    // even when their service names don't contain the category keywords
    const { data: categoryTenants } = await supabase
      .from('tenants')
      .select('id, name, logo_url, category_id, categories!category_id(name)')
      .eq('status', 'active')
      .not('category_id', 'is', null);

    // Filter tenants whose category name matches the service type (case-insensitive)
    const catMatchTenantIds = new Set<string>();
    const typeLC = serviceType.toLowerCase();
    const typeWords2 = typeLC.split(/\s+/).filter((w: string) => w.length >= 2);
    for (const t of (categoryTenants ?? []) as unknown as { id: string; name: string; categories: { name: string } | { name: string }[] | null }[]) {
      const catName = Array.isArray(t.categories) ? t.categories[0]?.name ?? '' : t.categories?.name ?? '';
      const catLC = catName.toLowerCase();
      // Match if category contains the search term, or search term contains the category,
      // or if any significant word from the search term appears in the category name
      if (catLC.includes(typeLC) || typeLC.includes(catLC) || typeWords2.some(w => catLC.includes(w))) {
        catMatchTenantIds.add(t.id);
      }
    }
    console.log('[find_businesses] category-matched tenant IDs:', catMatchTenantIds.size);

    // Also match tenants by business name (e.g., "barber" → "Dan the Barber",
    // "barbershop" → "Milpitas Fades Barbershop")
    const nameMatchTenantIds = new Set<string>();
    for (const t of (categoryTenants ?? []) as unknown as { id: string; name: string }[]) {
      const tNameLC = t.name.toLowerCase();
      if (tNameLC.includes(typeLC) || typeWords2.some(w => w.length >= 3 && tNameLC.includes(w))) {
        nameMatchTenantIds.add(t.id);
      }
    }
    // Also search inactive-category tenants by name (categoryTenants only has those with category_id)
    if (nameMatchTenantIds.size === 0) {
      const namePatterns = [typeLC, ...typeWords2.filter(w => w.length >= 3)].map(w => `%${w}%`);
      const { data: nameTenants } = await supabase
        .from('tenants')
        .select('id, name')
        .eq('status', 'active')
        .or(namePatterns.map(p => `name.ilike.${p}`).join(','));
      for (const nt of (nameTenants ?? []) as { id: string; name: string }[]) {
        nameMatchTenantIds.add(nt.id);
      }
    }
    console.log('[find_businesses] name-matched tenant IDs:', nameMatchTenantIds.size);

    let serviceTenantMap: Map<string, { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; avg_rating?: number; review_count?: number; business_type?: string | null; matched_services: string[] }>;

    // Collect matching tenant IDs from service name search
    const svcByTenant = new Map<string, string[]>();
    if (matchingServices && matchingServices.length > 0) {
      for (const svc of matchingServices as { tenant_id: string; name: string }[]) {
        const existing = svcByTenant.get(svc.tenant_id) ?? [];
        existing.push(svc.name);
        svcByTenant.set(svc.tenant_id, existing);
      }
    }

    // Merge category-matched tenants into the service match map
    for (const catTenantId of catMatchTenantIds) {
      if (!svcByTenant.has(catTenantId)) {
        svcByTenant.set(catTenantId, ['(category match)']);
      }
    }

    // Merge name-matched tenants into the service match map
    for (const nameTenantId of nameMatchTenantIds) {
      if (!svcByTenant.has(nameTenantId)) {
        svcByTenant.set(nameTenantId, ['(name match)']);
      }
    }

    // When category matches exist, remove service-only matches that don't belong
    // to the matching category or name matches. This prevents e.g. "Peak Performance Coaching"
    // from appearing in "Beauty & Personal Care" just because a service name
    // contains "personal" or "care".
    if (catMatchTenantIds.size > 0) {
      for (const tid of [...svcByTenant.keys()]) {
        if (!catMatchTenantIds.has(tid) && !nameMatchTenantIds.has(tid)) {
          svcByTenant.delete(tid);
        }
      }
      console.log('[find_businesses] after category-priority filter:', svcByTenant.size, 'tenants');
    }

    if (svcByTenant.size === 0) {
      // Fall back to all tenants — don't return empty
      console.log('[find_businesses] no service or category match, falling back to all active tenants');
      serviceTenantMap = new Map();
    } else {

      // Filter out tenants whose services are semantically incompatible
      const incompatible = INCOMPATIBLE_KEYWORDS[serviceType.toLowerCase()] ?? [];
      if (incompatible.length > 0) {
        // Also fetch ALL services for matching tenants to check for incompatibility
        const candidateIds = [...svcByTenant.keys()];
        const { data: allTenantServices } = candidateIds.length > 0
          ? await supabase.from('services').select('tenant_id, name').in('tenant_id', candidateIds)
          : { data: [] };

        const allSvcList = (allTenantServices ?? []) as { tenant_id: string; name: string }[];
        const filteredIds = candidateIds.filter(tid => {
          const tenantSvcs = allSvcList.filter(s => s.tenant_id === tid);
          // Tenant must have at least one service that is NOT incompatible
          return tenantSvcs.some(s =>
            !incompatible.some(kw => s.name.toLowerCase().includes(kw))
          );
        });

        // Remove filtered-out tenants from the map
        for (const tid of candidateIds) {
          if (!filteredIds.includes(tid)) {
            svcByTenant.delete(tid);
          }
        }
        console.log('[find_businesses] after incompatible filter:', svcByTenant.size, 'tenants (removed', candidateIds.length - filteredIds.length, ')');
      }

      const matchingTenantIds = [...svcByTenant.keys()];
      console.log('[find_businesses] matching tenant IDs:', matchingTenantIds.length);

      // Step 2: Fetch those tenants with their details
      const { data: tenants, error: tenantError } = await supabase
        .from('tenants')
        .select('id, name, logo_url, avg_rating, review_count, business_type, categories!category_id(name)')
        .in('id', matchingTenantIds)
        .eq('status', 'active');

      console.log('[find_businesses] tenants fetched:', tenants?.length, 'error:', tenantError?.message);

      serviceTenantMap = new Map();
      for (const t of (tenants ?? []) as unknown as { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null }[]) {
        const cat = Array.isArray(t.categories) ? t.categories[0]?.name ?? null : t.categories?.name ?? null;
        serviceTenantMap.set(t.id, { id: t.id, name: t.name, image_url: t.logo_url ?? undefined, category: cat, business_category: cat, business_type: t.business_type ?? 'service', avg_rating: t.avg_rating ?? undefined, review_count: t.review_count ?? 0, matched_services: svcByTenant.get(t.id) ?? [] });
      }
    }

    if (serviceTenantMap.size > 0) {
      let businesses: { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; matched_services?: string[]; all_services?: { id: string; name: string; price: number; duration_minutes: number; deposit_enabled: boolean; deposit_amount: number | null; deposit_type: string | null; image_url: string | null; service_type?: string | null; pricing_type?: string | null; capacity?: number | null }[]; distance_km?: number; distance_mi?: number; estimated_drive_minutes?: number; locations?: { name: string; address: string; latitude: number | null; longitude: number | null }[]; has_availability?: boolean }[] = Array.from(serviceTenantMap.values());

      // Fetch locations, services, and service_locations in parallel
      const bizIds = businesses.map((b) => b.id);
      const tBizParallel = Date.now();
      const [{ data: bizLocations }, { data: allBizServices }] = bizIds.length > 0
        ? await Promise.all([
            supabase.from('tenant_locations').select('id, tenant_id, name, address, latitude, longitude').in('tenant_id', bizIds),
            supabase.from('services').select('tenant_id, id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, image_url, visibility, service_type, pricing_type, capacity').in('tenant_id', bizIds).eq('visibility', 'public'),
          ])
        : [{ data: [] }, { data: [] }];
      console.log(`[find_businesses] ⏱ biz locs+svcs parallel: ${Date.now() - tBizParallel}ms (locs:${bizLocations?.length ?? 0}, svcs:${allBizServices?.length ?? 0})`);

      // Fetch service_locations only for services we found (not the entire table)
      const tSvcLocs = Date.now();
      const svcIds = (allBizServices ?? []).map((s: { id: string }) => s.id);
      const { data: bizSvcLocs } = svcIds.length > 0
        ? await supabase.from('service_locations').select('service_id, location_id').in('service_id', svcIds)
        : { data: [] };
      console.log(`[find_businesses] ⏱ svc_locations: ${Date.now() - tSvcLocs}ms (${bizSvcLocs?.length ?? 0} rows)`);

      console.log('[find_businesses] bizLocations count:', bizLocations?.length);

      const svcLocMap = buildSvcLocMap((bizSvcLocs ?? []) as { service_id: string; location_id: string }[]);

      const bizSvcMap = new Map<string, ServiceRow[]>();
      for (const svc of (allBizServices ?? []) as (ServiceRow & { tenant_id: string })[]) {
        const existing = bizSvcMap.get(svc.tenant_id) ?? [];
        existing.push({ id: svc.id, name: svc.name, price: svc.price, duration_minutes: svc.duration_minutes, deposit_enabled: svc.deposit_enabled, deposit_amount: svc.deposit_amount, deposit_type: svc.deposit_type, image_url: svc.image_url, service_type: svc.service_type ?? 'standard', pricing_type: svc.pricing_type ?? null, capacity: svc.capacity ?? null });
        bizSvcMap.set(svc.tenant_id, existing);
      }

      // Attach all_services to each business
      businesses = businesses.map((b) => ({ ...b, all_services: bizSvcMap.get(b.id) ?? [] }));

      const bizLocMap = new Map<string, { name: string; address: string; latitude: number | null; longitude: number | null }[]>();
      for (const loc of (bizLocations ?? []) as { id: string; tenant_id: string; name: string; address: string; latitude: number | null; longitude: number | null }[]) {
        const existing = bizLocMap.get(loc.tenant_id) ?? [];
        existing.push({ name: loc.name, address: loc.address, latitude: loc.latitude, longitude: loc.longitude });
        bizLocMap.set(loc.tenant_id, existing);
      }

      // Sort by proximity if user location available
      if (userLat && userLng) {
        // Pick the CLOSEST location per tenant
        const locMap = new Map<string, { locationId: string; latitude: number; longitude: number; distance: number }>();
        for (const loc of (bizLocations ?? []) as { id: string; tenant_id: string; latitude: number | null; longitude: number | null }[]) {
          if (loc.latitude && loc.longitude) {
            const dist = haversineKm(userLat, userLng, loc.latitude, loc.longitude);
            const existing = locMap.get(loc.tenant_id);
            if (!existing || dist < existing.distance) {
              locMap.set(loc.tenant_id, { locationId: loc.id, latitude: loc.latitude, longitude: loc.longitude, distance: dist });
            }
          }
        }

        // Filter services to only those available at the closest location and attach closest_location_id
        businesses = businesses.map((b) => {
          const closest = locMap.get(b.id);
          return { ...b, all_services: filterServicesForLocation(b.all_services ?? [], closest?.locationId, svcLocMap), closest_location_id: closest?.locationId };
        });

        const businessesWithDistance = businesses.map((b) => {
          const loc = locMap.get(b.id);
          if (!loc) {
            return { ...b, distance_km: undefined, distance_mi: undefined, estimated_drive_minutes: undefined, locations: bizLocMap.get(b.id) ?? [] };
          }
          const distKm = Math.round(loc.distance * 10) / 10;
          const distMi = Math.round(distKm * 0.621371 * 10) / 10;
          return { ...b, distance_km: distKm, distance_mi: distMi, estimated_drive_minutes: estimateDriveMinutes(distKm), locations: bizLocMap.get(b.id) ?? [] };
        });

        console.log('[find_businesses] businessesWithDistance count:', businessesWithDistance.length);
        console.log('[find_businesses] sample distances:', businessesWithDistance.slice(0, 3).map(b => ({ name: b.name, dist: b.distance_km })));

        businesses = businessesWithDistance
          .filter((b) => b.distance_km !== undefined && b.distance_km <= radiusKm)
          .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));

        console.log('[find_businesses] after proximity filter count:', businesses.length, 'radiusKm used:', radiusKm);
      } else {
        businesses = businesses.map((b) => ({ ...b, locations: bizLocMap.get(b.id) ?? [] }));
      }

      // Check availability
      const tStaff = Date.now();
      const bizIdsForAvail = businesses.map((b) => b.id);
      const { data: staffForAvail } = bizIdsForAvail.length > 0
        ? await supabase.from('staff').select('tenant_id, availability_schedule').in('tenant_id', bizIdsForAvail).not('availability_schedule', 'is', null)
        : { data: [] };
      console.log(`[find_businesses] ⏱ staff availability: ${Date.now() - tStaff}ms (${staffForAvail?.length ?? 0} staff with schedules)`);
      const tenantsWithStaffSet = new Set<string>();
      for (const s of (staffForAvail ?? []) as { tenant_id: string; availability_schedule: Record<string, unknown> | null }[]) {
        if (s.availability_schedule && Object.keys(s.availability_schedule).length > 0) {
          tenantsWithStaffSet.add(s.tenant_id);
        }
      }
      businesses = businesses.map((b) => ({ ...b, has_availability: tenantsWithStaffSet.has(b.id) || hasReservable(b.all_services) }));

      const totalCount = businesses.length;
      const paged = businesses.slice(offset, offset + limit);
      const hasMore = offset + limit < totalCount;

      console.log(`[find_businesses] ⏱ TOTAL: ${Date.now() - t0}ms — returning ${paged.length} businesses (total: ${totalCount})`);

      return {
        success: true,
        data: {
          businesses: paged,
          total_count: totalCount,
          offset,
          limit,
          has_more: hasMore,
          matching_services: [],
          location_note: userLat && userLng ? undefined : 'Showing all locations — enable location access for nearby results',
        },
      };
    }
    // If no service-type matches found, fall through to general search below
    console.log('[find_businesses] service_type path found no tenants, falling through to general search');
  }

  if (!query) {
    // Return all active businesses when no query is provided
    const { data, error } = await supabase
      .from('tenants')
      .select('id, name, logo_url, avg_rating, review_count, business_type, categories!category_id(name)')
      .eq('status', 'active')
      .limit(200);

    console.log('[find_businesses] no-query result:', { count: data?.length, error: error?.message });

    if (error) return { success: false, error: error.message };

    let businesses = (data ?? []).map((t: unknown) => {
      const row = t as { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null };
      const cat = Array.isArray(row.categories) ? row.categories[0]?.name ?? null : row.categories?.name ?? null;
      return { id: row.id, name: row.name, image_url: row.logo_url ?? undefined, category: cat, business_category: cat, business_type: row.business_type ?? 'service', avg_rating: row.avg_rating ?? undefined, review_count: row.review_count ?? 0 };
    }) as { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; avg_rating?: number; review_count?: number; business_type?: string | null; distance_km?: number; distance_mi?: number; estimated_drive_minutes?: number; locations?: { name: string; address: string; latitude: number | null; longitude: number | null }[]; has_availability?: boolean }[];
    let locationNote: string | undefined;

    // Fetch locations, services, and service_locations in parallel
    const tenantIdsAll = businesses.map((b) => b.id);
    const [{ data: locationsAll }, { data: noQueryServices }, { data: noQuerySvcLocs }] = tenantIdsAll.length > 0
      ? await Promise.all([
          supabase.from('tenant_locations').select('id, tenant_id, name, address, latitude, longitude').in('tenant_id', tenantIdsAll),
          supabase.from('services').select('tenant_id, id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, image_url, visibility, service_type, pricing_type, capacity').in('tenant_id', tenantIdsAll).eq('visibility', 'public'),
          supabase.from('service_locations').select('service_id, location_id'),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }];

    const noQuerySvcLocMap = buildSvcLocMap((noQuerySvcLocs ?? []) as { service_id: string; location_id: string }[]);

    const locAllMap = new Map<string, { name: string; address: string; latitude: number | null; longitude: number | null }[]>();
    for (const loc of (locationsAll ?? []) as { id: string; tenant_id: string; name: string; address: string; latitude: number | null; longitude: number | null }[]) {
      const existing = locAllMap.get(loc.tenant_id) ?? [];
      existing.push({ name: loc.name, address: loc.address, latitude: loc.latitude, longitude: loc.longitude });
      locAllMap.set(loc.tenant_id, existing);
    }

    console.log('[find_businesses] no-query locationsAll count:', locationsAll?.length);

    const noQuerySvcMap = new Map<string, ServiceRow[]>();
    for (const svc of (noQueryServices ?? []) as (ServiceRow & { tenant_id: string })[]) {
      const existing = noQuerySvcMap.get(svc.tenant_id) ?? [];
      existing.push({ id: svc.id, name: svc.name, price: svc.price, duration_minutes: svc.duration_minutes, deposit_enabled: svc.deposit_enabled, deposit_amount: svc.deposit_amount, deposit_type: svc.deposit_type, image_url: svc.image_url, service_type: svc.service_type ?? 'standard', pricing_type: svc.pricing_type ?? null, capacity: svc.capacity ?? null });
      noQuerySvcMap.set(svc.tenant_id, existing);
    }
    businesses = businesses.map((b) => ({ ...b, all_services: noQuerySvcMap.get(b.id) ?? [] })) as typeof businesses;

    // If user location available, sort by proximity
    if (userLat && userLng && businesses.length > 0) {
      // Pick the CLOSEST location per tenant
      const locMap = new Map<string, { locationId: string; latitude: number; longitude: number; distance: number }>();
      for (const loc of (locationsAll ?? []) as { id: string; tenant_id: string; latitude: number | null; longitude: number | null }[]) {
        if (loc.latitude && loc.longitude) {
          const dist = haversineKm(userLat, userLng, loc.latitude, loc.longitude);
          const existing = locMap.get(loc.tenant_id);
          if (!existing || dist < existing.distance) {
            locMap.set(loc.tenant_id, { locationId: loc.id, latitude: loc.latitude, longitude: loc.longitude, distance: dist });
          }
        }
      }
      // Filter services to only those available at the closest location and attach closest_location_id
      businesses = businesses.map((b) => {
        const closest = locMap.get(b.id);
        return { ...b, all_services: filterServicesForLocation((b as { all_services?: ServiceRow[] }).all_services ?? [], closest?.locationId, noQuerySvcLocMap), closest_location_id: closest?.locationId };
      }) as typeof businesses;

      const businessesWithDistance = businesses
        .map((b) => {
          const loc = locMap.get(b.id);
          if (!loc) {
            return { ...b, distance_km: undefined, distance_mi: undefined, estimated_drive_minutes: undefined, locations: locAllMap.get(b.id) ?? [] };
          }
          const distKm = Math.round(loc.distance * 10) / 10;
          const distMi = Math.round(distKm * 0.621371 * 10) / 10;
          return { ...b, distance_km: distKm, distance_mi: distMi, estimated_drive_minutes: estimateDriveMinutes(distKm), locations: locAllMap.get(b.id) ?? [] };
        });

      console.log('[find_businesses] no-query businessesWithDistance count:', businessesWithDistance.length);
      console.log('[find_businesses] no-query sample distances:', businessesWithDistance.slice(0, 3).map(b => ({ name: b.name, dist: b.distance_km })));

      businesses = businessesWithDistance
        .filter((b) => b.distance_km !== undefined && b.distance_km <= radiusKm)
        .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));

      console.log('[find_businesses] no-query after proximity filter count:', businesses.length, 'radiusKm used:', radiusKm);
    } else {
      businesses = businesses.map((b) => ({ ...b, locations: locAllMap.get(b.id) ?? [] }));
      locationNote = 'Showing all locations — enable location access for nearby results';
    }

    // Check availability: each business needs at least 1 active staff with schedule
    const bizIdsForAvail = businesses.map((b: { id: string }) => b.id);
    const { data: staffForAvail } = bizIdsForAvail.length > 0
      ? await supabase
          .from('staff')
          .select('tenant_id, availability_schedule')
          .in('tenant_id', bizIdsForAvail)
      : { data: [] };

    const tenantsWithStaff = new Set<string>();
    for (const s of (staffForAvail ?? []) as { tenant_id: string; availability_schedule: Record<string, unknown> | null }[]) {
      if (s.availability_schedule && Object.keys(s.availability_schedule).length > 0) {
        tenantsWithStaff.add(s.tenant_id);
      }
    }

    businesses = businesses.map((b) => ({
      ...b,
      has_availability: tenantsWithStaff.has(b.id) || hasReservable((b as { all_services?: ServiceRow[] }).all_services),
    })) as typeof businesses;

    const totalCount = businesses.length;
    const paged = businesses.slice(offset, offset + limit);
    const hasMore = offset + limit < totalCount;

    console.log('[find_businesses] no-query returning:', paged.length, 'businesses (total:', totalCount, ')');

    return { success: true, data: { businesses: paged, total_count: totalCount, offset, limit, has_more: hasMore, matching_services: [], location_note: locationNote } };
  }

  // Sanitize query for use in Supabase filter (escape % and _ which are SQL wildcards)
  const sanitize = (s: string) => s.replace(/%/g, '\\%').replace(/_/g, '\\_');
  const sanitized = sanitize(query);

  // 1. Search tenants by name
  const { data: tenantsByName } = await supabase
    .from('tenants')
    .select('id, name, logo_url, avg_rating, review_count, business_type, categories!category_id(name)')
    .eq('status', 'active')
    .ilike('name', `%${sanitized}%`)
    .limit(50);

  // 2. Build flexible service search patterns
  //    - Full query: "haircut" → %haircut%
  //    - Individual words (multi-word queries): "hair salon" → %hair%, %salon%
  //    - Compound word splits: "haircut" → %hair%cut%, %hai%rcut% (catches "Hair Cut")
  const servicePatterns: string[] = [`name.ilike.%${sanitized}%`];

  // Add synonym patterns for general query search
  const querySynonyms = SEARCH_SYNONYMS[query.toLowerCase()] ?? [];
  for (const syn of querySynonyms) {
    servicePatterns.push(`name.ilike.%${sanitize(syn)}%`);
  }

  const words = query.split(/\s+/).filter((w) => w.length >= 2);
  if (words.length > 1) {
    for (const w of words) {
      servicePatterns.push(`name.ilike.%${sanitize(w)}%`);
    }
  }

  // For single compound words (e.g. "haircut"), try splitting at each position
  // so "haircut" generates patterns like %hair%cut% which matches "Hair Cut"
  if (!query.includes(' ') && query.length > 4) {
    for (let i = 3; i <= query.length - 2; i++) {
      const left = sanitize(query.slice(0, i));
      const right = sanitize(query.slice(i));
      servicePatterns.push(`name.ilike.%${left}%${right}%`);
    }
  }

  const uniquePatterns = [...new Set(servicePatterns)];

  const { data: serviceMatches } = await supabase
    .from('services')
    .select('tenant_id, name, price, duration_minutes, tenants!inner(id, name, logo_url, business_type, categories!category_id(name))')
    .or(uniquePatterns.join(','))
    .eq('tenants.status', 'active')
    .limit(20);

  // 3. Search tenants by category (e.g. "beauty" matches "Beauty & Personal Care")
  const { data: tenantsByCategory } = await supabase
    .from('tenants')
    .select('id, name, logo_url, avg_rating, review_count, business_type, categories!inner(name)')
    .eq('status', 'active')
    .ilike('categories.name', `%${sanitized}%`)
    .limit(50);

  // Merge all found tenants (deduplicate by id) and track matched services per business
  const tenantMap = new Map<string, { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; avg_rating?: number; review_count?: number; business_type?: string | null }>();
  const tenantMatchedServices = new Map<string, string[]>();

  // Track which tenants came from category match vs service-name match
  const categoryMatchedIds = new Set<string>();
  const nameMatchedIds = new Set<string>();

  for (const t of (tenantsByName ?? []) as unknown as { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null }[]) {
    const cat = Array.isArray(t.categories) ? t.categories[0]?.name ?? null : t.categories?.name ?? null;
    tenantMap.set(t.id, { id: t.id, name: t.name, image_url: t.logo_url ?? undefined, category: cat, business_category: cat, business_type: t.business_type ?? 'service', avg_rating: t.avg_rating ?? undefined, review_count: t.review_count ?? 0 });
    nameMatchedIds.add(t.id);
  }
  for (const s of (serviceMatches ?? []) as unknown as { tenant_id: string; name: string; price: number; tenants: { id: string; name: string; logo_url: string | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null } }[]) {
    if (s.tenants) {
      const sCat = Array.isArray(s.tenants.categories) ? s.tenants.categories[0]?.name ?? null : s.tenants.categories?.name ?? null;
      tenantMap.set(s.tenants.id, { id: s.tenants.id, name: s.tenants.name, image_url: s.tenants.logo_url ?? undefined, category: sCat, business_category: sCat, business_type: s.tenants.business_type ?? 'service' });
      const existing = tenantMatchedServices.get(s.tenants.id) ?? [];
      existing.push(s.name);
      tenantMatchedServices.set(s.tenants.id, existing);
    }
  }
  for (const t of (tenantsByCategory ?? []) as unknown as { id: string; name: string; logo_url: string | null; avg_rating: number | null; review_count: number | null; business_type?: string | null; categories: { name: string } | { name: string }[] | null }[]) {
    const cat = Array.isArray(t.categories) ? t.categories[0]?.name ?? null : t.categories?.name ?? null;
    if (!tenantMap.has(t.id)) tenantMap.set(t.id, { id: t.id, name: t.name, image_url: t.logo_url ?? undefined, category: cat, business_category: cat, business_type: t.business_type ?? 'service', avg_rating: t.avg_rating ?? undefined, review_count: t.review_count ?? 0 });
    categoryMatchedIds.add(t.id);
  }

  // Category-priority filtering: when category matches exist, remove tenants
  // that only matched via service name (e.g. "Personal Training" matching
  // "personal" when searching for "Beauty & Personal Care")
  if (categoryMatchedIds.size > 0) {
    for (const tid of [...tenantMap.keys()]) {
      if (!categoryMatchedIds.has(tid) && !nameMatchedIds.has(tid)) {
        tenantMap.delete(tid);
        tenantMatchedServices.delete(tid);
      }
    }
    console.log('[find_businesses] query path: after category-priority filter:', tenantMap.size, 'tenants');
  }

  // Nothing is called this and nothing offers it. The usual cause is a business name said slightly
  // wrong ("Daniel Barber" for "Dan the Barber"), and the model used to answer "no haircut providers
  // in your area", which is false: the service was never searched. Say what was not found, and
  // offer the names that come close.
  if (tenantMap.size === 0) {
    const didYouMean = await similarlyNamed(supabase, query);
    const names = didYouMean.map((b) => `"${b.name}"`).join(', ');
    console.log('[find_businesses] nothing matches', JSON.stringify(query), '· did you mean:', names || 'none');
    return {
      success: true,
      data: {
        businesses: [], total_count: 0, offset: 0, limit, has_more: false, matching_services: [],
        no_match: true,
        searched_for: query,
        did_you_mean: didYouMean,
        note: `Nothing is called "${query}" and no service or category matches it. `
          + `If the customer named a business, say exactly that you did not find a business called "${query}". NEVER say there are no providers of the service they want: that was not searched. `
          + (didYouMean.length > 0
            ? `Ask "Did you mean ${didYouMean.map((b) => b.name).join(' or ')}?" and add one button per name: ${didYouMean.map((b) => `[[button:${b.name}]]`).join(' ')}. When the customer picks one, carry on with what they asked for (service, day, time) at that business. `
            : '')
          + 'If they also named a service, add a button to see who offers it nearby, e.g. [[button:Show haircuts nearby]], and search by service_type only when they tap it.',
      },
    };
  }

  let businesses: { id: string; name: string; image_url?: string; category?: string | null; business_category?: string | null; avg_rating?: number; review_count?: number; business_type?: string | null; distance_km?: number; distance_mi?: number; estimated_drive_minutes?: number; matched_services?: string[]; all_services?: ServiceRow[]; locations?: { name: string; address: string; latitude: number | null; longitude: number | null }[] }[] = Array.from(tenantMap.values()).map((t) => ({
    ...t,
    matched_services: tenantMatchedServices.get(t.id),
  }));
  let locationNote: string | undefined;

  // Fetch locations, services, and service_locations in parallel
  const bizIds = businesses.map((b) => b.id);
  const [{ data: bizLocations }, { data: queryBizServices }, { data: querySvcLocs }] = bizIds.length > 0
    ? await Promise.all([
        supabase.from('tenant_locations').select('id, tenant_id, name, address, latitude, longitude').in('tenant_id', bizIds),
        supabase.from('services').select('tenant_id, id, name, price, duration_minutes, deposit_enabled, deposit_amount, deposit_type, image_url, visibility, service_type, pricing_type, capacity').in('tenant_id', bizIds).eq('visibility', 'public'),
        supabase.from('service_locations').select('service_id, location_id'),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];

  const querySvcLocMap = buildSvcLocMap((querySvcLocs ?? []) as { service_id: string; location_id: string }[]);

  const bizLocMap = new Map<string, { name: string; address: string; latitude: number | null; longitude: number | null }[]>();
  for (const loc of (bizLocations ?? []) as { id: string; tenant_id: string; name: string; address: string; latitude: number | null; longitude: number | null }[]) {
    const existing = bizLocMap.get(loc.tenant_id) ?? [];
    existing.push({ name: loc.name, address: loc.address, latitude: loc.latitude, longitude: loc.longitude });
    bizLocMap.set(loc.tenant_id, existing);
  }

  const querySvcMap = new Map<string, ServiceRow[]>();
  for (const svc of (queryBizServices ?? []) as (ServiceRow & { tenant_id: string })[]) {
    const existing = querySvcMap.get(svc.tenant_id) ?? [];
    existing.push({ id: svc.id, name: svc.name, price: svc.price, duration_minutes: svc.duration_minutes, deposit_enabled: svc.deposit_enabled, deposit_amount: svc.deposit_amount, deposit_type: svc.deposit_type, image_url: svc.image_url, service_type: svc.service_type ?? 'standard', pricing_type: svc.pricing_type ?? null, capacity: svc.capacity ?? null });
    querySvcMap.set(svc.tenant_id, existing);
  }
  businesses = businesses.map((b) => ({ ...b, all_services: querySvcMap.get(b.id) ?? [] }));

  // Sort by proximity if user location is available
  if (userLat && userLng && businesses.length > 0) {
    // Pick the CLOSEST location per tenant
    const locMap = new Map<string, { locationId: string; latitude: number; longitude: number; distance: number }>();
    for (const loc of (bizLocations ?? []) as { id: string; tenant_id: string; latitude: number | null; longitude: number | null }[]) {
      if (loc.latitude && loc.longitude) {
        const dist = haversineKm(userLat, userLng, loc.latitude, loc.longitude);
        const existing = locMap.get(loc.tenant_id);
        if (!existing || dist < existing.distance) {
          locMap.set(loc.tenant_id, { locationId: loc.id, latitude: loc.latitude, longitude: loc.longitude, distance: dist });
        }
      }
    }
    // Filter services to only those available at the closest location and attach closest_location_id
    businesses = businesses.map((b) => {
      const closest = locMap.get(b.id);
      return { ...b, all_services: filterServicesForLocation(b.all_services ?? [], closest?.locationId, querySvcLocMap), closest_location_id: closest?.locationId };
    });
    businesses = businesses
      .map((b) => {
        const loc = locMap.get(b.id);
        if (!loc) {
          return { ...b, distance_km: undefined, distance_mi: undefined, estimated_drive_minutes: undefined, locations: bizLocMap.get(b.id) ?? [] };
        }
        const distKm = Math.round(loc.distance * 10) / 10;
        const distMi = Math.round(distKm * 0.621371 * 10) / 10;
        return { ...b, distance_km: distKm, distance_mi: distMi, estimated_drive_minutes: estimateDriveMinutes(distKm), locations: bizLocMap.get(b.id) ?? [] };
      })
      .filter((b) => b.distance_km !== undefined && b.distance_km <= radiusKm)
      .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));
  } else {
    businesses = businesses.map((b) => ({ ...b, locations: bizLocMap.get(b.id) ?? [] }));
    locationNote = 'Showing all locations — enable location access for nearby results';
  }

  // Check availability: each business needs at least 1 active staff with schedule
  const bizIdsForAvailQuery = businesses.map((b) => b.id);
  const { data: staffForAvailQuery } = bizIdsForAvailQuery.length > 0
    ? await supabase
        .from('staff')
        .select('tenant_id, availability_schedule')
        .in('tenant_id', bizIdsForAvailQuery)
    : { data: [] };

  const tenantsWithStaffQuery = new Set<string>();
  for (const s of (staffForAvailQuery ?? []) as { tenant_id: string; availability_schedule: Record<string, unknown> | null }[]) {
    if (s.availability_schedule && Object.keys(s.availability_schedule).length > 0) {
      tenantsWithStaffQuery.add(s.tenant_id);
    }
  }

  businesses = businesses.map((b) => ({
    ...b,
    has_availability: tenantsWithStaffQuery.has(b.id) || hasReservable(b.all_services),
  }));

  const totalCount = businesses.length;
  const paged = businesses.slice(offset, offset + limit);
  const hasMore = offset + limit < totalCount;

  return {
    success: true,
    data: {
      businesses: paged,
      total_count: totalCount,
      offset,
      limit,
      has_more: hasMore,
      matching_services: serviceMatches ?? [],
      location_note: locationNote,
    },
  };
}

// ── get_locations ───────────────────────────────────────────────────────────

export async function handleGetLocations(
  supabase: AdminClient,
  tenantId: string,
  _input: Record<string, unknown>,
): Promise<ToolResult> {
  const { data, error } = await supabase
    .from('tenant_locations')
    .select('id, name, address, latitude, longitude, timezone')
    .eq('tenant_id', tenantId)
    .order('name');

  if (error) return { success: false, error: error.message };
  return { success: true, data: data ?? [] };
}

// ── get_services ────────────────────────────────────────────────────────────

export async function handleGetServices(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  console.log('[get_services] called with tenantId:', tenantId);
  const serviceId = input.service_id as string | undefined;

  // Base query — always scope to tenant
  let query = supabase
    .from('services')
    .select(`
      id, name, price, duration_minutes, description, image_url,
      deposit_enabled, deposit_amount, deposit_type,
      service_category, service_subcategory,
      service_type, pricing_type, capacity, is_recurring,
      service_extras (id, name, price, duration_minutes),
      service_special_days (date, start_time, is_day_off),
      service_staff (
        staff_id,
        staff:staff_id (id, name, image_url)
      )
    `)
    .eq('tenant_id', tenantId)
    .eq('visibility', 'public');

  if (serviceId) {
    query = query.eq('id', serviceId);
  }

  const { data: services, error } = await query;
  if (error) return { success: false, error: error.message };

  const rows = (services ?? []) as unknown as {
    id: string; name: string; price: number; duration_minutes: number;
    description: string | null; image_url: string | null; deposit_enabled: boolean; deposit_amount: number | null;
    deposit_type: string | null; service_category: string | null; service_subcategory: string | null;
    service_type: string | null; pricing_type: string | null; capacity: number | null; is_recurring: boolean | null;
    service_extras: { id: string; name: string; price: number; duration_minutes: number }[] | null;
    service_special_days: { date: string; start_time: string | null; is_day_off: boolean | null }[] | null;
    service_staff: { staff_id: string; staff: { id: string; name: string; image_url: string | null } | null }[] | null;
  }[];

  // For event services, compute upcoming seatings with remaining seats.
  const seatingsByService = new Map<string, { date: string; start_time: string | null; iso: string; seats_left: number }[]>();
  const eventRows = rows.filter((s) => s.service_type === 'event');
  if (eventRows.length > 0) {
    const tz = await getTenantTimezone(supabase, tenantId);
    const now = Date.now();
    const eventIds = eventRows.map((e) => e.id);
    const { data: apptRows } = await supabase
      .from('appointments')
      .select('service_id, start_time, party_size')
      .in('service_id', eventIds)
      .in('status', ['pending', 'confirmed', 'approved']);
    const takenByKey = new Map<string, number>();
    for (const a of (apptRows ?? []) as { service_id: string; start_time: string; party_size: number | null }[]) {
      const key = `${a.service_id}|${new Date(a.start_time).toISOString()}`;
      takenByKey.set(key, (takenByKey.get(key) ?? 0) + (a.party_size ?? 1));
    }
    for (const ev of eventRows) {
      const seatings = (ev.service_special_days ?? [])
        .filter((d) => !d.is_day_off && d.date)
        .map((d) => {
          const iso = localTimeToUTC(d.date, (d.start_time ?? '00:00').slice(0, 5), tz).toISOString();
          return { date: d.date, start_time: d.start_time, iso, seats_left: (ev.capacity ?? 0) - (takenByKey.get(`${ev.id}|${iso}`) ?? 0) };
        })
        .filter((s) => new Date(s.iso).getTime() > now)
        .sort((a, b) => a.iso.localeCompare(b.iso));
      seatingsByService.set(ev.id, seatings);
    }
  }

  const mapped = rows.map((s) => ({
    id: s.id,
    name: s.name,
    price: s.price,
    duration_minutes: s.duration_minutes,
    description: s.description,
    image_url: s.image_url,
    deposit_enabled: s.deposit_enabled,
    deposit_amount: s.deposit_amount,
    deposit_type: s.deposit_type,
    category: s.service_category,
    // Restaurant booking fields
    service_type: s.service_type ?? 'standard',
    pricing_type: s.pricing_type ?? 'per_service',
    is_per_person: s.pricing_type === 'per_person',
    capacity: s.capacity,
    is_recurring: s.is_recurring ?? false,
    // Upcoming event seatings (events only) with seats remaining
    seatings: s.service_type === 'event' ? (seatingsByService.get(s.id) ?? []) : undefined,
    // Extras scoped to THIS service only
    extras: s.service_extras ?? [],
    has_extras: (s.service_extras ?? []).length > 0,
    // Staff assigned to THIS service only
    staff: (s.service_staff ?? []).map((ss) => ss.staff).filter(Boolean),
    staff_ids: (s.service_staff ?? []).map((ss) => ss.staff_id),
  }));

  return { success: true, data: mapped };
}

// ── get_service_details ─────────────────────────────────────────────────────

export async function handleGetServiceDetails(
  supabase: AdminClient,
  _tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const serviceId = input.service_id as string;
  if (!serviceId) return { success: false, error: 'service_id is required' };

  const { data, error } = await supabase
    .from('services')
    .select('*, service_extras(*), categories(name)')
    .eq('id', serviceId)
    .single();

  if (error) return { success: false, error: error.message };

  // Fetch staff assigned to THIS service via service_staff junction table
  const service = data as { tenant_id: string } | null;
  if (service) {
    const { data: serviceStaffData } = await supabase
      .from('service_staff')
      .select('staff:staff_id(id, name, image_url, avg_rating, review_count)')
      .eq('service_id', serviceId);
    const assignedStaff = ((serviceStaffData ?? []) as unknown as { staff: { id: string; name: string; image_url: string | null; avg_rating: number | null; review_count: number | null } | null }[])
      .map((ss) => ss.staff)
      .filter(Boolean);
    return { success: true, data: { ...service, available_staff: assignedStaff } };
  }

  return { success: true, data };
}

// ── get_staff ───────────────────────────────────────────────────────────────

export async function handleGetStaff(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
  userLocation?: { latitude: number; longitude: number } | null,
): Promise<ToolResult> {
  const serviceId = input.service_id as string | undefined;
  let locationId = await realLocationId(supabase, input.location_id);

  // Auto-infer location from service_locations when AI doesn't pass location_id
  if (!locationId && serviceId) {
    locationId = await inferLocationForService(supabase, serviceId, userLocation);
    console.log('[get_staff] auto-inferred locationId:', locationId, 'userLocation:', userLocation ? `${userLocation.latitude},${userLocation.longitude}` : 'none');
  } else {
    console.log('[get_staff] locationId from AI:', locationId);
  }

  if (serviceId) {
    // Return only staff assigned to this specific service
    const { data, error } = await supabase
      .from('service_staff')
      .select('staff:staff_id(id, name, image_url, availability_schedule, avg_rating, review_count)')
      .eq('service_id', serviceId);

    if (error) return { success: false, error: error.message };

    let staffList = ((data ?? []) as unknown as { staff: { id: string; name: string; image_url: string | null; availability_schedule: unknown; avg_rating: number | null; review_count: number | null } | null }[])
      .map((ss) => ss.staff)
      .filter(Boolean) as { id: string; name: string; image_url: string | null; availability_schedule: unknown; avg_rating: number | null; review_count: number | null }[];

    console.log('[get_staff] all staff for service:', staffList.map(s => s.name), 'locationId:', locationId);

    // Filter by location if specified
    if (locationId && staffList.length > 0) {
      const staffIds = staffList.map((s) => s.id);
      const [{ data: staffLocs }, { data: allStaffLocs }] = await Promise.all([
        supabase.from('staff_locations').select('staff_id').in('staff_id', staffIds).eq('location_id', locationId),
        supabase.from('staff_locations').select('staff_id').in('staff_id', staffIds),
      ]);

      const staffAtLocation = new Set(((staffLocs ?? []) as { staff_id: string }[]).map((sl) => sl.staff_id));
      const staffWithAnyLocation = new Set(((allStaffLocs ?? []) as { staff_id: string }[]).map((sl) => sl.staff_id));

      console.log('[get_staff] staffAtLocation:', [...staffAtLocation], 'staffWithAnyLocation:', [...staffWithAnyLocation]);

      // Keep staff who: are assigned to this location OR have no location assignments at all
      staffList = staffList.filter((s) => staffAtLocation.has(s.id) || !staffWithAnyLocation.has(s.id));
      console.log('[get_staff] after location filter:', staffList.map(s => s.name));
    }

    return {
      success: true,
      data: staffList,
      _debug: {
        serviceId,
        locationId: locationId ?? 'NOT_INFERRED',
        locationSource: input.location_id ? 'ai_provided' : (locationId ? 'auto_inferred' : 'none'),
        userLocation: userLocation ? `${userLocation.latitude},${userLocation.longitude}` : 'NONE',
        allStaffBeforeFilter: ((data ?? []) as unknown as { staff: { id: string; name: string } | null }[]).map(ss => ss.staff?.name).filter(Boolean),
        staffAfterFilter: staffList.map(s => s.name),
      },
    };
  }

  // Fallback: all active staff for tenant
  const { data, error } = await supabase
    .from('staff')
    .select('id, name, image_url, availability_schedule, avg_rating, review_count')
    .eq('tenant_id', tenantId)
    .order('name');

  if (error) return { success: false, error: error.message };
  return { success: true, data };
}

// ── check_availability ──────────────────────────────────────────────────────

export async function handleCheckAvailability(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
  sessionInfo?: { customerId: string | null; customerName: string | null; customerPhone: string | null; chatSessionId: string; userId: string | null },
  userLocation?: { latitude: number; longitude: number } | null,
): Promise<ToolResult> {
  const serviceId = input.service_id as string;
  const date = input.date as string; // YYYY-MM-DD
  const staffId = input.staff_id as string | undefined;
  let locationId = await realLocationId(supabase, input.location_id);
  const offset = (input.offset as number) || 0;
  const MAX_SLOTS = 6;

  if (!serviceId || !date) {
    return { success: false, error: 'service_id and date are required' };
  }

  // Auto-infer location from service_locations when AI doesn't pass location_id
  if (!locationId) {
    locationId = await inferLocationForService(supabase, serviceId, userLocation);
    console.log('[check_availability] auto-inferred locationId:', locationId, 'userLocation:', userLocation ? `${userLocation.latitude},${userLocation.longitude}` : 'none');
  } else {
    console.log('[check_availability] locationId from AI:', locationId);
  }

  // Validate date format — must be YYYY-MM-DD
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { success: false, error: `Date must be in YYYY-MM-DD format. Received: ${date}` };
  }

  // 1. Get service details including buffer times
  const { data: service, error: svcErr } = await supabase
    .from('services')
    .select('duration_minutes, tenant_id, buffer_time_before, buffer_time_after, service_type, timesheet, capacity')
    .eq('id', serviceId)
    .single();

  if (svcErr || !service) return { success: false, error: 'Service not found' };
  const svc = service as { duration_minutes: number; tenant_id: string; buffer_time_before: number | null; buffer_time_after: number | null; service_type?: string | null; timesheet?: Record<string, { enabled?: boolean; start?: string; end?: string }> | null; capacity?: number | null };

  // Hospitality: tables use the service's open hours, events their seatings — never staff hours.
  if (isReservationType(svc.service_type)) {
    const tz = await tenantTimezone(supabase, tenantId, locationId);
    if (svc.service_type === 'event') {
      const seatings = (await eventSeatings(supabase, [{ id: serviceId, capacity: svc.capacity ?? null }], tz)).get(serviceId) ?? [];
      const onDate = seatings.filter((x) => x.date === date);
      const list = onDate.length ? onDate : seatings;
      return { success: true, data: { date, booking_mode: 'event', service_duration_minutes: svc.duration_minutes, available_slots: list.map((x) => ({ time: x.time, iso: x.iso, date: x.date, seats_left: x.seats_left })), message: onDate.length ? 'Seatings for this event on that date.' : (list.length ? 'No seating on that date; these are the upcoming seatings.' : 'No upcoming seatings for this event.') } };
    }
    const { data: specialRows } = await supabase.from('service_special_days').select('is_day_off, start_time, end_time').eq('service_id', serviceId).eq('date', date);
    const special = ((specialRows ?? []) as { is_day_off: boolean | null; start_time: string | null; end_time: string | null }[])[0] ?? null;
    const t = tableTimesForDate({ date, timesheet: svc.timesheet ?? null, special, durationMinutes: svc.duration_minutes, timezone: tz });
    if (t.closed) return { success: true, data: { date, booking_mode: 'table', available_slots: [], message: 'The venue is closed on that day. Offer another day.' } };
    return { success: true, data: { date, booking_mode: 'table', service_duration_minutes: svc.duration_minutes, open_hours: t.open, available_slots: t.slots.slice(offset, offset + 12), total_slots: t.slots.length, message: 'Reservation times within open hours. The venue confirms the request; overlapping requests are allowed.' }, _slots: t.slots.slice(offset, offset + 12) };
  }
  const bufferBefore = svc.buffer_time_before ?? 0;
  const bufferAfter = svc.buffer_time_after ?? 0;
  const totalSlotMinutes = bufferBefore + svc.duration_minutes + bufferAfter;

  // 2. Check service_special_days for this date (day off or special hours)
  const { data: serviceSpecialDays } = await supabase
    .from('service_special_days')
    .select('is_day_off, start_time, end_time, breaks')
    .eq('service_id', serviceId)
    .eq('date', date);

  const serviceSpecialDay = (serviceSpecialDays ?? [])[0] as { is_day_off: boolean; start_time: string | null; end_time: string | null; breaks: unknown } | undefined;

  if (serviceSpecialDay?.is_day_off) {
    return { success: true, data: { date, service_duration_minutes: svc.duration_minutes, available_slots: [], message: 'This service is not available on this date.' } };
  }

  // 3. Get staff assigned to THIS service only via service_staff junction
  const { data: serviceStaffRows } = await supabase
    .from('service_staff')
    .select('staff_id, staff:staff_id(id, name, availability_schedule)')
    .eq('service_id', serviceId);

  let eligibleStaff = ((serviceStaffRows ?? []) as unknown as { staff_id: string; staff: { id: string; name: string; availability_schedule: Record<string, unknown> } | null }[])
    .map((ss) => ss.staff)
    .filter(Boolean) as { id: string; name: string; availability_schedule: Record<string, unknown> }[];

  if (eligibleStaff.length === 0) {
    return { success: true, data: { available_slots: [], message: 'No staff assigned to this service', date, service_duration_minutes: svc.duration_minutes } };
  }

  // 3b. Filter staff by location if specified
  console.log('[check_availability] eligible staff before location filter:', eligibleStaff.map(s => s.name), 'locationId:', locationId);
  if (locationId && eligibleStaff.length > 0) {
    const eStaffIds = eligibleStaff.map((s) => s.id);
    const [{ data: staffAtLoc }, { data: allStaffLocs }] = await Promise.all([
      supabase.from('staff_locations').select('staff_id').in('staff_id', eStaffIds).eq('location_id', locationId),
      supabase.from('staff_locations').select('staff_id').in('staff_id', eStaffIds),
    ]);
    const atLocation = new Set(((staffAtLoc ?? []) as { staff_id: string }[]).map((sl) => sl.staff_id));
    const hasAnyLocation = new Set(((allStaffLocs ?? []) as { staff_id: string }[]).map((sl) => sl.staff_id));
    console.log('[check_availability] atLocation:', [...atLocation], 'hasAnyLocation:', [...hasAnyLocation]);
    // Keep staff assigned to this location OR staff with no location assignments (available everywhere)
    eligibleStaff = eligibleStaff.filter((s) => atLocation.has(s.id) || !hasAnyLocation.has(s.id));
    console.log('[check_availability] eligible staff after location filter:', eligibleStaff.map(s => s.name));
  }

  // Filter to requested staff if specified
  if (staffId) {
    eligibleStaff = eligibleStaff.filter((s) => s.id === staffId);
  }

  const staffList = eligibleStaff;
  if (staffList.length === 0) {
    return { success: true, data: { available_slots: [], message: 'Requested staff is not assigned to this service' } };
  }

  // 4. Check staff_special_days and staff_holidays for this date
  const staffIds = (staffList as { id: string }[]).map((s) => s.id);

  const { data: staffSpecialDays } = await supabase
    .from('staff_special_days')
    .select('staff_id, is_day_off, start_time, end_time, breaks')
    .in('staff_id', staffIds)
    .eq('date', date);

  const staffSpecialMap = new Map<string, { is_day_off: boolean; start_time: string | null; end_time: string | null; breaks: unknown }>();
  for (const ssd of (staffSpecialDays ?? []) as { staff_id: string; is_day_off: boolean; start_time: string | null; end_time: string | null; breaks: unknown }[]) {
    staffSpecialMap.set(ssd.staff_id, ssd);
  }

  // staff_holidays table has a single `date` column (not start_date/end_date)
  const { data: staffHolidays } = await supabase
    .from('staff_holidays')
    .select('staff_id')
    .in('staff_id', staffIds)
    .eq('date', date);

  const holidayStaffIds = new Set(((staffHolidays ?? []) as { staff_id: string }[]).map((h) => h.staff_id));

  // 5. Resolve timezone — use specific location if provided, otherwise tenant's first location
  let timezone: string;
  if (locationId) {
    const { data: locTz } = await supabase
      .from('tenant_locations')
      .select('timezone')
      .eq('id', locationId)
      .single();
    timezone = (locTz as { timezone: string } | null)?.timezone || await getTenantTimezone(supabase, tenantId);
  } else {
    timezone = await getTenantTimezone(supabase, tenantId);
  }
  console.log('[check_availability] timezone:', timezone, 'locationId:', locationId, 'date:', date, 'now:', new Date().toISOString());

  // Query existing appointments for the entire local day (converted to UTC range)
  const dayStartUtc = localTimeToUTC(date, '00:00', timezone).toISOString();
  const dayEndUtc = localTimeToUTC(date, '23:59', timezone).toISOString();

  const { data: existingAppts } = await supabase
    .from('appointments')
    .select('staff_id, start_time, end_time')
    .eq('tenant_id', tenantId)
    .gte('start_time', dayStartUtc)
    .lte('start_time', dayEndUtc)
    .in('status', ['pending', 'confirmed']);

  const appointments = (existingAppts ?? []) as { staff_id: string | null; start_time: string; end_time: string }[];

  // 6. Fetch the customer's existing appointments for this day (for conflict awareness)
  let customerAppointments: { id: string; start_time: string; end_time: string; service_name: string; business_name: string }[] = [];
  const customerId = sessionInfo?.customerId ?? null;
  let resolvedCustomerId = customerId;

  if (!resolvedCustomerId && sessionInfo?.userId) {
    const { data: byUserId } = await supabase
      .from('customers')
      .select('id')
      .eq('user_id', sessionInfo.userId)
      .limit(1)
      .maybeSingle();
    if (byUserId) resolvedCustomerId = (byUserId as { id: string }).id;
  }

  if (resolvedCustomerId) {
    const { data: custAppts } = await supabase
      .from('appointments')
      .select('id, start_time, end_time, services(name), tenants(name)')
      .eq('customer_id', resolvedCustomerId)
      .gte('start_time', dayStartUtc)
      .lte('start_time', dayEndUtc)
      .in('status', ['pending', 'confirmed']);

    customerAppointments = ((custAppts ?? []) as unknown as { id: string; start_time: string; end_time: string; services: { name: string } | null; tenants: { name: string } | null }[]).map((a) => ({
      id: a.id,
      start_time: a.start_time,
      end_time: a.end_time,
      service_name: a.services?.name ?? 'Unknown',
      business_name: a.tenants?.name ?? 'Unknown',
    }));
  }

  // 7. Generate available slots from staff schedules
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const dayOfWeek = dayNames[new Date(date).getDay()] as string;

  const slots: { time: string; local_time: string; staff_id: string; staff_name: string }[] = [];

  for (const staff of staffList as { id: string; name: string; availability_schedule: Record<string, unknown> }[]) {
    // Skip staff on holiday
    if (holidayStaffIds.has(staff.id)) continue;

    // Check staff special day
    const staffSpecial = staffSpecialMap.get(staff.id);
    if (staffSpecial?.is_day_off) continue;

    const schedule = staff.availability_schedule as Record<string, { start: string; end: string } | undefined>;
    let dayScheduleStart: string;
    let dayScheduleEnd: string;

    if (staffSpecial?.start_time && staffSpecial?.end_time) {
      // Use special day hours override
      dayScheduleStart = staffSpecial.start_time;
      dayScheduleEnd = staffSpecial.end_time;
    } else {
      const daySchedule = schedule[dayOfWeek];
      if (!daySchedule?.start || !daySchedule?.end) continue;
      dayScheduleStart = daySchedule.start;
      dayScheduleEnd = daySchedule.end;
    }

    // If service has special hours, further constrain
    if (serviceSpecialDay?.start_time && serviceSpecialDay?.end_time) {
      // Use the more restrictive window
      if (serviceSpecialDay.start_time > dayScheduleStart) dayScheduleStart = serviceSpecialDay.start_time;
      if (serviceSpecialDay.end_time < dayScheduleEnd) dayScheduleEnd = serviceSpecialDay.end_time;
    }

    // Parse schedule hours
    const startParts = dayScheduleStart.split(':').map(Number);
    const endParts = dayScheduleEnd.split(':').map(Number);
    const scheduleStartMinutes = (startParts[0] ?? 0) * 60 + (startParts[1] ?? 0);
    const scheduleEndMinutes = (endParts[0] ?? 0) * 60 + (endParts[1] ?? 0);

    // Generate slots in 30-minute increments — convert local time to UTC
    for (let minutes = scheduleStartMinutes; minutes + totalSlotMinutes <= scheduleEndMinutes; minutes += 30) {
      const slotHour = Math.floor(minutes / 60);
      const slotMin = minutes % 60;
      const localTimeStr = `${String(slotHour).padStart(2, '0')}:${String(slotMin).padStart(2, '0')}`;

      // Convert the local slot time to proper UTC (buffer_before comes before the actual start)
      const bufferStartUtc = localTimeToUTC(date, localTimeStr, timezone);
      const slotStartUtc = new Date(bufferStartUtc.getTime() + bufferBefore * 60000);
      const slotEndUtc = new Date(slotStartUtc.getTime() + svc.duration_minutes * 60000);
      const bufferEndUtc = new Date(slotEndUtc.getTime() + bufferAfter * 60000);

      // Check for conflicts against existing appointments (including buffer)
      const hasConflict = appointments.some((appt) => {
        if (appt.staff_id !== staff.id) return false;
        const apptStart = new Date(appt.start_time).getTime();
        const apptEnd = new Date(appt.end_time).getTime();
        return bufferStartUtc.getTime() < apptEnd && bufferEndUtc.getTime() > apptStart;
      });

      if (!hasConflict) {
        // Skip slots that are less than 15 minutes from now
        const nowPlus15 = Date.now() + 15 * 60000;
        if (slotStartUtc.getTime() < nowPlus15) continue;

        // Compute human-readable local start time (accounting for buffer before)
        const serviceStartMinutes = minutes + bufferBefore;
        const displayHour = Math.floor(serviceStartMinutes / 60);
        const displayMin = serviceStartMinutes % 60;
        const ampm = displayHour >= 12 ? 'PM' : 'AM';
        const displayHour12 = displayHour === 0 ? 12 : displayHour > 12 ? displayHour - 12 : displayHour;
        const localDisplay = `${displayHour12}:${String(displayMin).padStart(2, '0')} ${ampm}`;

        slots.push({
          time: slotStartUtc.toISOString(),
          local_time: localDisplay,
          staff_id: staff.id,
          staff_name: staff.name,
        });
      }
    }
  }

  // Paginate: return max 6 slots per call
  const totalSlots = slots.length;
  let pagedSlots = slots.slice(offset, offset + MAX_SLOTS);
  let hasMore = offset + MAX_SLOTS < totalSlots;

  // The customer named a time ("at 2 tomorrow"): answer about that time. The list is built staff by
  // staff, so its first page is one person's morning, and the model used to offer 9:00 for a 2 PM
  // request. Return the slots nearest the requested time across all staff, and say whether it is free.
  const wanted = offset === 0 ? clockMinutes(input.preferred_time) : null;
  let requested: { time: string; available: boolean; staff: string[]; note: string } | undefined;
  if (wanted !== null && totalSlots > 0) {
    const at = (slot: { local_time: string }) => clockMinutes(slot.local_time) ?? 0;
    const exact = slots.filter((slot) => at(slot) === wanted);
    pagedSlots = [...slots]
      .sort((a, b) => Math.abs(at(a) - wanted) - Math.abs(at(b) - wanted) || at(a) - at(b))
      .slice(0, Math.max(MAX_SLOTS, exact.length))
      .sort((a, b) => at(a) - at(b));
    hasMore = totalSlots > pagedSlots.length;
    const label = clockLabel(wanted);
    requested = {
      time: label,
      available: exact.length > 0,
      staff: exact.map((slot) => slot.staff_name),
      note: exact.length > 0
        ? `${label} is available with ${exact.map((slot) => slot.staff_name).join(', ')}. Offer ${label}; do not say it is unavailable.`
        : `${label} is not available on ${date}. available_slots holds the nearest free times; offer those.`,
    };
  } else if (wanted !== null) {
    requested = { time: clockLabel(wanted), available: false, staff: [], note: `Nothing is free on ${date}. Offer another day.` };
  }

  // Build debug info
  const nowUtc = new Date().toISOString();
  const nowPlus15Debug = new Date(Date.now() + 15 * 60000).toISOString();
  const allStaffBeforeFilter = ((serviceStaffRows ?? []) as unknown as { staff: { name: string } | null }[]).map(ss => ss.staff?.name).filter(Boolean);

  const debugInfo = {
    locationId: locationId ?? 'NOT_INFERRED',
    locationSource: input.location_id ? 'ai_provided' : (locationId ? 'auto_inferred' : 'none'),
    timezone,
    userLocation: userLocation ? `${userLocation.latitude},${userLocation.longitude}` : 'NONE',
    serverNowUtc: nowUtc,
    filterCutoffUtc: nowPlus15Debug,
    allStaffForService: allStaffBeforeFilter,
    eligibleStaffAfterLocationFilter: (staffList as { name: string }[]).map(s => s.name),
    slotsGenerated: totalSlots,
  };
  console.log('[check_availability] DEBUG:', JSON.stringify(debugInfo));

  return {
    success: true,
    data: {
      date,
      service_duration_minutes: svc.duration_minutes,
      available_slots: pagedSlots,
      total_slots: totalSlots,
      offset,
      has_more: hasMore,
      // With a requested time the page is the nearest slots, not the first six; call again without preferred_time to page.
      next_offset: hasMore && !requested ? offset + MAX_SLOTS : null,
      requested_time: requested,
      customer_appointments_on_this_day: customerAppointments.length > 0 ? customerAppointments : undefined,
      _debug_availability: debugInfo,
    },
    _debug: debugInfo,
    _slots: slots,
  };
}

// ── book_appointment ────────────────────────────────────────────────────────

export async function handleBookAppointment(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
  sessionInfo: { customerId: string | null; customerName: string | null; customerPhone: string | null; customerEmail?: string | null; chatSessionId: string; userId: string | null },
): Promise<ToolResult> {
  const serviceId = input.service_id as string;
  const startTime = input.start_time as string;
  const staffId = (input.staff_id as string) || null;
  const locationId = (await realLocationId(supabase, input.location_id)) ?? null;
  const selectedExtras = (input.selected_extras as { extra_id: string; quantity?: number }[] | undefined) ?? [];
  const couponCode = (input.coupon_code as string) || null;
  const loyaltyPointsToRedeem = (input.loyalty_points_to_redeem as number) || 0;
  const useCustomerPackage = (input.use_customer_package as boolean) || false;
  const _packageId = (input.package_id as string) || null;
  const partySize = (input.party_size as number) || null;
  let bookingType = (input.booking_type as string) || 'service';

  if (!serviceId || !startTime) {
    return { success: false, error: 'service_id and start_time are required' };
  }

  // ── Phase 3: Parallel initial queries ──────────────────────────────────────
  // Steps 1 (service), 4 (customer), 5 (location+timezone), 6 (staff) are independent.
  // Run them all in parallel to cut latency.

  const needsTimezone = !/Z$|[+-]\d{2}:\d{2}$/.test(startTime);

  const [serviceResult, customerResult, locationResult, staffResult, tenantFlagResult] = await Promise.all([
    // 1. Service details
    supabase.from('services').select('*').eq('id', serviceId).single(),

    // 4. Find customer
    (async () => {
      if (sessionInfo.customerId) return { id: sessionInfo.customerId, created: false };
      if (sessionInfo.userId) {
        const { data } = await supabase.from('customers').select('id').eq('user_id', sessionInfo.userId).limit(1).maybeSingle();
        if (data) return { id: (data as { id: string }).id, created: false };
        // Also try matching by id (customers.id = auth user id)
        const { data: byId } = await supabase.from('customers').select('id').eq('id', sessionInfo.userId).limit(1).maybeSingle();
        if (byId) return { id: (byId as { id: string }).id, created: false };
      }
      if (sessionInfo.customerEmail) {
        const { data } = await supabase.from('customers').select('id').eq('email', sessionInfo.customerEmail).limit(1).maybeSingle();
        if (data) {
          if (sessionInfo.userId) {
            await supabase.from('customers').update({ user_id: sessionInfo.userId } as never).eq('id', (data as { id: string }).id).is('user_id', null);
          }
          return { id: (data as { id: string }).id, created: false };
        }
      }
      if (sessionInfo.customerPhone) {
        const { data } = await supabase.from('customers').select('id').eq('phone', sessionInfo.customerPhone).limit(1).maybeSingle();
        if (data) {
          if (sessionInfo.userId) {
            await supabase.from('customers').update({ user_id: sessionInfo.userId } as never).eq('id', (data as { id: string }).id).is('user_id', null);
          }
          return { id: (data as { id: string }).id, created: false };
        }
      }
      // Create anonymous customer
      const email = `chat_${Date.now()}@widget.balkina.ai`;
      const { data: authUser, error: authErr } = await supabase.auth.admin.createUser({
        email, email_confirm: true,
        user_metadata: { display_name: sessionInfo.customerName ?? 'Guest', source: 'chat_widget' },
      });
      if (authErr || !authUser.user) return { id: null, error: authErr?.message ?? 'Unknown error', created: false };
      await supabase.from('customers').insert({
        id: authUser.user.id, display_name: sessionInfo.customerName,
        phone: sessionInfo.customerPhone, email: null, user_id: sessionInfo.userId ?? null,
      } as never);
      return { id: authUser.user.id, created: true };
    })(),

    // 5. Location (+ timezone for time parsing and response formatting)
    (async () => {
      if (locationId) {
        const { data } = await supabase.from('tenant_locations').select('id, address, timezone, currency').eq('id', locationId).single();
        const loc = data as { id: string; address: string; timezone: string } | null;
        return { id: loc?.id ?? locationId, address: loc?.address ?? null, timezone: loc?.timezone ?? 'UTC' };
      }
      const { data } = await supabase.from('tenant_locations').select('id, address, timezone, currency').eq('tenant_id', tenantId).limit(1);
      const loc = (data as { id: string; address: string; timezone: string }[] | null)?.[0];
      return { id: loc?.id ?? null, address: loc?.address ?? null, timezone: loc?.timezone ?? 'UTC' };
    })(),

    // 6. Staff (including requires_approval flag)
    (async () => {
      if (staffId) {
        const { data } = await supabase.from('staff').select('id, name, requires_approval').eq('id', staffId).single();
        const s = data as { id: string; name: string; requires_approval: boolean } | null;
        return { id: s?.id ?? staffId, name: s?.name ?? null, requiresApproval: s?.requires_approval ?? false };
      }
      // No staff chosen: the owner staff record approves and is notified.
      const owner = await resolveOwnerStaff(supabase, tenantId);
      return { id: owner?.id ?? null, name: owner?.name ?? null, requiresApproval: owner?.requires_approval ?? false };
    })(),

    // 7. Tenant payments_enabled flag + stripe_account_id
    supabase.from('tenants').select('payments_enabled, stripe_account_id').eq('id', tenantId).single(),
  ]);

  // Unpack payments_enabled flag (defaults to false if not found)
  const tenantFlags = tenantFlagResult.data as { payments_enabled: boolean; stripe_account_id: string | null } | null;
  const paymentsEnabled = tenantFlags?.payments_enabled ?? false;
  const tenantStripeAccountId = tenantFlags?.stripe_account_id ?? null;

  // Unpack service
  if (!serviceResult.data) return { success: false, error: 'Service not found' };
  const service = serviceResult.data;
  const svc = service as { duration_minutes: number; price: number; deposit_enabled: boolean; deposit_type: string | null; deposit_amount: number | null; tenant_id: string; service_type?: string; pricing_type?: string; capacity?: number; timesheet?: Record<string, { enabled?: boolean; start?: string; end?: string }> | null };

  // Restaurant booking: derive type + pricing from the service itself.
  const isEvent = svc.service_type === 'event';
  const isTable = svc.service_type === 'table';
  if (svc.service_type === 'event') bookingType = 'event';
  else if (svc.service_type === 'table') bookingType = 'table';
  const isPerPerson = svc.pricing_type === 'per_person';
  if ((isEvent || isTable) && !(partySize && partySize > 0)) {
    return { success: false, error: 'party_size is required for a reservation. Ask the customer how many guests and call create_booking again with party_size.' };
  }
  const guests = partySize && partySize > 0 ? partySize : 1;
  // Per-guest pricing (events): per-person price × party size.
  const eventBase = isPerPerson ? svc.price * guests : svc.price;

  // Unpack customer
  const customerId = customerResult.id;
  if (!customerId) {
    return { success: false, error: `Failed to create customer: ${(customerResult as { error?: string }).error ?? 'Unknown error'}` };
  }

  // Unpack location & timezone
  const finalLocationId = locationResult.id;
  const bookingTimezone = locationResult.timezone;
  const bookingCurrency = ((locationResult as { currency?: string }).currency ?? 'USD').toLowerCase();
  const locationAddress = locationResult.address;

  // Unpack staff
  const finalStaffId = staffResult.id;
  const staffName = staffResult.name;
  const requiresApproval = staffResult.requiresApproval;

  // 2. Calculate start/end times
  let start: Date;
  if (!needsTimezone) {
    start = new Date(startTime);
  } else {
    const [datePart, timePart] = startTime.split('T');
    if (datePart && timePart) {
      start = localTimeToUTC(datePart, timePart.slice(0, 5), bookingTimezone);
    } else {
      start = new Date(startTime);
    }
  }

  // Reject bookings less than 15 minutes from now
  const nowPlus15 = Date.now() + 15 * 60000;
  if (start.getTime() < nowPlus15) {
    return { success: false, error: 'Cannot book a time slot less than 15 minutes from now. Please choose a later time.' };
  }

  // Table reservations: validate the requested time is within the service's open hours.
  if (isTable && svc.timesheet) {
    const oh = checkServiceOpenHours(start, svc.timesheet, bookingTimezone);
    if (!oh.ok) return { success: false, error: oh.message };
  }

  // Events: the start time must be one of the event's seatings.
  if (isEvent) {
    const seatings = (await eventSeatings(supabase, [{ id: serviceId, capacity: svc.capacity ?? null }], bookingTimezone)).get(serviceId) ?? [];
    const match = seatings.find((x) => Math.abs(new Date(x.iso).getTime() - start.getTime()) < 60000);
    if (!match) {
      return { success: false, error: seatings.length ? `That is not a seating of this event. Upcoming seatings: ${seatings.map((x) => `${x.date} ${x.time} (${x.seats_left} seats left)`).join(', ')}.` : 'This event has no upcoming seatings.' };
    }
    start = new Date(match.iso);
  }

  const end = new Date(start.getTime() + svc.duration_minutes * 60000);

  // 3. Calculate deposit (skip if payments not enabled for this tenant)
  let depositAmount: number | null = null;
  if (paymentsEnabled && svc.deposit_enabled && svc.deposit_amount) {
    depositAmount = svc.deposit_type === 'percentage'
      ? (eventBase * svc.deposit_amount) / 100
      : svc.deposit_amount;
  }

  // 6c. Event capacity check — seats_left = capacity − SUM(party_size) for this seating.
  if (isEvent && svc.capacity && svc.capacity > 0) {
    const { data: seatRows } = await supabase
      .from('appointments')
      .select('party_size')
      .eq('service_id', serviceId)
      .eq('start_time', start.toISOString())
      .in('status', ['pending', 'confirmed', 'approved']);
    const seatsTaken = ((seatRows ?? []) as { party_size: number | null }[])
      .reduce((sum, r) => sum + (r.party_size ?? 1), 0);
    const seatsLeft = svc.capacity - seatsTaken;
    if (seatsLeft < guests) {
      return { success: false, error: seatsLeft <= 0 ? 'This event is sold out.' : `Only ${seatsLeft} seat(s) left for this event.` };
    }
  }

  // 7. Create the appointment. Events instant-confirm (no staff); tables are
  // always a request (pending) with the owner staff as approver.
  const finalStatus = isEvent ? 'confirmed' : (isTable ? 'pending' : (requiresApproval ? 'pending' : 'confirmed'));
  const needsApproval = finalStatus === 'pending';
  const balanceDue = depositAmount ? eventBase - depositAmount : eventBase;

  const { data: appointment, error: apptErr } = await supabase
    .from('appointments')
    .insert({
      customer_id: customerId,
      tenant_id: tenantId,
      service_id: serviceId,
      staff_id: isEvent ? null : finalStaffId,
      location_id: finalLocationId,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      status: finalStatus,
      booking_type: bookingType,
      party_size: partySize,
      total_price: eventBase,
      deposit_paid: false,
      deposit_amount_paid: depositAmount,
      balance_due: balanceDue,
    } as never)
    .select()
    .single();

  if (apptErr) return { success: false, error: apptErr.message };

  const appointmentId = (appointment as { id: string }).id;

  // Create PaymentIntent for deposit if payments enabled and deposit required.
  // Skip for requires_approval bookings — deposit is collected AFTER staff approves.
  let paymentUrl: string | null = null;
  let paymentClientSecret: string | null = null;
  if (paymentsEnabled && depositAmount && depositAmount > 0 && tenantStripeAccountId && !needsApproval) {
    try {
      const Stripe = (await import('stripe')).default;
      const stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2026-02-25.clover' });
      const depositAmountCents = Math.round(depositAmount * 100);
      const platformFeeCents = Math.round(depositAmountCents * 0.1); // 10% platform commission

      const paymentIntent = await stripeClient.paymentIntents.create({
        amount: depositAmountCents,
        currency: bookingCurrency,
        automatic_payment_methods: { enabled: true },
        transfer_data: { destination: tenantStripeAccountId },
        application_fee_amount: platformFeeCents,
        metadata: {
          appointment_id: appointmentId,
          customer_id: customerId,
          payment_type: 'deposit',
        },
        description: `Deposit for ${(service as { name: string }).name}`,
      });

      // Store PaymentIntent ID on appointment
      await supabase.from('appointments')
        .update({ stripe_payment_intent_id: paymentIntent.id } as never)
        .eq('id', appointmentId);

      paymentClientSecret = paymentIntent.client_secret;
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || (process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : 'https://app.balkina.ai');
      paymentUrl = `${baseUrl}/pay/${appointmentId}`;
      console.log('[chat/book] PaymentIntent created:', paymentIntent.id, 'for deposit:', depositAmount, requiresApproval ? '(manual capture)' : '(auto capture)');
    } catch (stripeErr) {
      console.error('[chat/book] Stripe PaymentIntent creation failed:', stripeErr);
      // Don't fail the booking — deposit payment can be collected later
    }
  }

  // Fire notifications — await so they complete before Vercel terminates the function
  const { notifyBookingConfirmed, notifyBookingSubmitted, notifyStaffNewBooking } = await import('@/lib/notifications/booking-events');
  try {
    if (needsApproval) {
      await Promise.allSettled([
        notifyBookingSubmitted(appointmentId),
        notifyStaffNewBooking(appointmentId),
      ]);
    } else {
      await Promise.allSettled([
        notifyBookingConfirmed(appointmentId),
        notifyStaffNewBooking(appointmentId),
      ]);
    }
  } catch (e) {
    console.error('[chat/book] notification error:', e);
  }

  // ── Phase 3: Parallel post-insert operations ────────────────────────────────
  // Run extras lookup, coupon validation, loyalty program fetch, package decrement,
  // chat session update, and business name fetch all in parallel where possible.

  const [extrasResult, couponResult, loyaltyProgram, packageResult, , tenantResult] = await Promise.all([
    // 8a. Fetch extra prices (if any)
    selectedExtras.length > 0
      ? supabase.from('service_extras').select('id, price').in('id', selectedExtras.map((e) => e.extra_id))
      : Promise.resolve({ data: [] }),

    // 8b. Fetch coupon (if provided)
    couponCode
      ? supabase.from('coupons').select('id, discount_type, discount_value, expires_at, usage_count, usage_limit')
          .eq('tenant_id', tenantId).eq('code', couponCode).limit(1).single()
      : Promise.resolve({ data: null }),

    // 8c+8d. Fetch loyalty program (single query for both redeem and earn)
    customerId && (loyaltyPointsToRedeem > 0 || true)
      ? supabase.from('loyalty_programs')
          .select('points_to_currency_rate, points_per_booking, points_per_dollar, is_active')
          .eq('tenant_id', tenantId).limit(1).single()
      : Promise.resolve({ data: null }),

    // 8e. Fetch package service entry (if using package)
    useCustomerPackage && customerId
      ? supabase.from('customer_package_services')
          .select('id, sessions_remaining, customer_package_id')
          .eq('service_id', serviceId).gt('sessions_remaining', 0).limit(1).single()
      : Promise.resolve({ data: null }),

    // 9. Link customer to chat session
    customerId
      ? supabase.from('chat_sessions').update({ customer_id: customerId } as never).eq('id', sessionInfo.chatSessionId)
      : Promise.resolve(),

    // Fetch business name for response
    supabase.from('tenants').select('name').eq('id', tenantId).single(),
  ]);

  // 8a. Process extras
  let extrasTotal = 0;
  if (selectedExtras.length > 0 && extrasResult.data) {
    const extraPriceMap = new Map<string, number>();
    for (const ex of (extrasResult.data as { id: string; price: number }[])) {
      extraPriceMap.set(ex.id, ex.price);
    }
    const extrasInserts = selectedExtras.map((e) => {
      const price = extraPriceMap.get(e.extra_id) ?? 0;
      const qty = e.quantity ?? 1;
      extrasTotal += price * qty;
      return { appointment_id: appointmentId, extra_id: e.extra_id, quantity: qty, price_at_booking: price };
    });
    await supabase.from('appointment_extras').insert(extrasInserts as never[]);
  }

  // 8b. Process coupon
  let couponDiscount = 0;
  if (couponCode && couponResult.data) {
    const c = couponResult.data as { id: string; discount_type: string; discount_value: number; expires_at: string | null; usage_count: number; usage_limit: number | null };
    const isValid = (!c.expires_at || new Date(c.expires_at) >= new Date()) &&
      (c.usage_limit === null || c.usage_count < c.usage_limit);
    if (isValid) {
      couponDiscount = c.discount_type === 'percentage'
        ? (eventBase * c.discount_value) / 100
        : c.discount_value;
      couponDiscount = Math.min(couponDiscount, eventBase);
      // Record usage, increment count, store on appointment — all in parallel
      await Promise.all([
        supabase.from('coupon_usage').insert({
          coupon_id: c.id, appointment_id: appointmentId, customer_id: customerId, discount_amount: couponDiscount,
        } as never),
        supabase.from('coupons').update({ usage_count: c.usage_count + 1 } as never).eq('id', c.id),
        supabase.from('appointments').update({ coupon_id: c.id } as never).eq('id', appointmentId),
      ]);
    }
  }

  // 8c. Handle loyalty points redemption
  let loyaltyDiscount = 0;
  if (loyaltyPointsToRedeem > 0 && customerId && loyaltyProgram.data) {
    const lp = loyaltyProgram.data as { points_to_currency_rate: number; is_active: boolean };
    if (lp.is_active) {
      loyaltyDiscount = Math.min(
        loyaltyPointsToRedeem * lp.points_to_currency_rate,
        eventBase + extrasTotal - couponDiscount,
      );
      // Insert redeem transaction + fetch current balance in parallel
      const [, { data: currentPts }] = await Promise.all([
        supabase.from('loyalty_transactions').insert({
          customer_id: customerId, tenant_id: tenantId, appointment_id: appointmentId,
          type: 'redeem', points: -loyaltyPointsToRedeem, description: 'Points redeemed for booking discount',
        } as never),
        supabase.from('customer_loyalty_points').select('points_balance')
          .eq('customer_id', customerId).eq('tenant_id', tenantId).limit(1).single(),
      ]);
      if (currentPts) {
        const newBalance = (currentPts as { points_balance: number }).points_balance - loyaltyPointsToRedeem;
        await supabase.from('customer_loyalty_points')
          .update({ points_balance: Math.max(0, newBalance) } as never)
          .eq('customer_id', customerId).eq('tenant_id', tenantId);
      }
    }
  }

  // 8d. Earn loyalty points
  let pointsEarned = 0;
  if (customerId && loyaltyProgram.data) {
    const lp = loyaltyProgram.data as { points_per_booking: number; points_per_dollar: number | null; is_active: boolean };
    if (lp.is_active) {
      pointsEarned = (lp.points_per_booking ?? 0) + Math.floor((lp.points_per_dollar ?? 0) * eventBase);
      if (pointsEarned > 0) {
        await supabase.from('loyalty_transactions').insert({
          customer_id: customerId, tenant_id: tenantId, appointment_id: appointmentId,
          type: 'earn', points: pointsEarned, description: 'Points earned from booking',
        } as never);
      }
    }
  }

  // 8e. Decrement package sessions
  if (useCustomerPackage && customerId && packageResult.data) {
    const entry = packageResult.data as { id: string; sessions_remaining: number; customer_package_id: string };
    const { data: cpCheck } = await supabase.from('customer_packages').select('id')
      .eq('id', entry.customer_package_id).eq('customer_id', customerId).eq('tenant_id', tenantId).limit(1).single();
    if (cpCheck) {
      await supabase.from('customer_package_services')
        .update({ sessions_remaining: entry.sessions_remaining - 1 } as never).eq('id', entry.id);
    }
  }

  // Update appointment total if adjustments were made
  const finalTotal = eventBase + extrasTotal - couponDiscount - loyaltyDiscount;
  // A percentage deposit is taken on the FULL total (incl. extras, less discounts),
  // not just the service base — recompute now that extras/discounts are known.
  if (paymentsEnabled && svc.deposit_enabled && svc.deposit_amount && svc.deposit_type === 'percentage') {
    depositAmount = Math.round((finalTotal * svc.deposit_amount) / 100 * 100) / 100;
  }
  if (extrasTotal > 0 || couponDiscount > 0 || loyaltyDiscount > 0) {
    await supabase.from('appointments').update({
      total_price: finalTotal, balance_due: finalTotal - (depositAmount ?? 0), deposit_amount_paid: depositAmount,
    } as never).eq('id', appointmentId);
  }

  const businessName = (tenantResult.data as { name: string } | null)?.name ?? null;

  // 10. Compute human-readable local times (timezone already fetched in parallel step 5)
  const localStartStr = start.toLocaleString('en-US', { timeZone: bookingTimezone, hour: 'numeric', minute: '2-digit', hour12: true });
  const localEndStr = end.toLocaleString('en-US', { timeZone: bookingTimezone, hour: 'numeric', minute: '2-digit', hour12: true });
  const localDateStr = start.toLocaleDateString('en-US', { timeZone: bookingTimezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  return {
    success: true,
    data: {
      appointment_id: appointmentId,
      service_name: (service as { name: string }).name,
      staff_name: staffName,
      business_name: businessName,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      local_start_time: localStartStr,
      local_end_time: localEndStr,
      local_date: localDateStr,
      location_address: locationAddress,
      subtotal: eventBase,
      extras_total: extrasTotal,
      coupon_discount: couponDiscount,
      coupon_code: couponCode,
      loyalty_discount: loyaltyDiscount,
      loyalty_points_redeemed: loyaltyPointsToRedeem,
      loyalty_points_earned: pointsEarned,
      total_price: finalTotal,
      deposit_amount: depositAmount,
      deposit_paid: false,
      balance_due: finalTotal - (depositAmount ?? 0),
      used_package: useCustomerPackage,
      status: finalStatus,
      requires_approval: needsApproval,
      booking_type: bookingType,
      party_size: partySize,
      payment_url: paymentUrl,
      payment_client_secret: paymentClientSecret,
      payment_required: !!(paymentsEnabled && depositAmount && depositAmount > 0),
    },
  };
}

// ── cancel_appointment ──────────────────────────────────────────────────────

export async function handleCancelAppointment(
  supabase: AdminClient,
  _tenantId: string,
  input: Record<string, unknown>,
  sessionInfo: { customerId: string | null; customerName: string | null; customerPhone: string | null; chatSessionId: string; userId: string | null },
): Promise<ToolResult> {
  const appointmentId = input.appointment_id as string;
  const customerId = input.customer_id as string | undefined;
  const customerPhone = input.customer_phone as string | undefined;
  const customerEmail = input.customer_email as string | undefined;

  // If an appointment_id is given, cancel it directly
  if (appointmentId) {
    const { data, error } = await supabase
      .from('appointments')
      .update({ status: 'cancelled' } as never)
      .eq('id', appointmentId)
      .in('status', ['pending', 'confirmed'])
      .select('id, status')
      .single();

    if (error) return { success: false, error: error.message };
    if (!data) return { success: false, error: 'Appointment not found or already cancelled/completed' };
    return { success: true, data };
  }

  // Otherwise, list all cancellable appointments for this customer
  let resolvedCustomerId = customerId ?? sessionInfo.customerId ?? undefined;

  // Try user_id lookup first (authenticated mobile user)
  if (!resolvedCustomerId && sessionInfo.userId) {
    const { data: byUserId } = await supabase
      .from('customers')
      .select('id')
      .eq('user_id', sessionInfo.userId)
      .limit(1)
      .maybeSingle();
    if (byUserId) resolvedCustomerId = (byUserId as { id: string }).id;
  }

  if (!resolvedCustomerId && (customerPhone || customerEmail || sessionInfo.customerPhone)) {
    let query = supabase.from('customers').select('id');
    if (customerEmail) query = query.eq('email', customerEmail);
    else if (customerPhone) query = query.eq('phone', customerPhone);
    else if (sessionInfo.customerPhone) query = query.eq('phone', sessionInfo.customerPhone);
    const { data: cust } = await query.limit(1).single();
    resolvedCustomerId = (cust as { id: string } | null)?.id;
  }

  if (!resolvedCustomerId) {
    return { success: false, error: 'Please provide appointment_id, customer_id, customer_email, or customer_phone to identify the appointment.' };
  }

  const { data: appointments, error } = await supabase
    .from('appointments')
    .select('id, start_time, end_time, status, services(name, price), staff(name), tenant_locations(name), tenants(name)')
    .eq('customer_id', resolvedCustomerId)
    .in('status', ['pending', 'confirmed'])
    .gte('start_time', new Date().toISOString())
    .order('start_time', { ascending: true });

  if (error) return { success: false, error: error.message };
  if (!appointments || appointments.length === 0) {
    return { success: true, data: { message: 'No upcoming cancellable appointments found.', appointments: [] } };
  }

  return {
    success: true,
    data: {
      message: `Found ${appointments.length} cancellable appointment(s). Ask the customer which one to cancel, then call cancel_appointment with the appointment_id.`,
      appointments,
    },
  };
}

// ── get_booking_details ─────────────────────────────────────────────────────

export async function handleGetBookingDetails(
  supabase: AdminClient,
  _tenantId: string,
  input: Record<string, unknown>,
  sessionInfo: { customerId: string | null; customerName: string | null; customerPhone: string | null; chatSessionId: string; userId: string | null },
): Promise<ToolResult> {
  const appointmentId = input.appointment_id as string | undefined;
  const customerId = input.customer_id as string | undefined;
  const customerPhone = input.customer_phone as string | undefined;
  const customerEmail = input.customer_email as string | undefined;

  // If an appointment_id is given, fetch that single appointment
  if (appointmentId) {
    const { data, error } = await supabase
      .from('appointments')
      .select('*, services(name, duration_minutes, price), staff(name), tenant_locations(name, address), tenants(name)')
      .eq('id', appointmentId)
      .single();

    if (error) return { success: false, error: error.message };
    return { success: true, data };
  }

  // Otherwise, fetch ALL upcoming appointments for the customer
  let resolvedCustomerId = customerId ?? sessionInfo.customerId ?? undefined;

  // Try user_id lookup first (authenticated mobile user)
  if (!resolvedCustomerId && sessionInfo.userId) {
    const { data: byUserId } = await supabase
      .from('customers')
      .select('id')
      .eq('user_id', sessionInfo.userId)
      .limit(1)
      .maybeSingle();
    if (byUserId) resolvedCustomerId = (byUserId as { id: string }).id;
  }

  if (!resolvedCustomerId && (customerPhone || customerEmail || sessionInfo.customerPhone)) {
    let query = supabase.from('customers').select('id');
    if (customerEmail) query = query.eq('email', customerEmail);
    else if (customerPhone) query = query.eq('phone', customerPhone);
    else if (sessionInfo.customerPhone) query = query.eq('phone', sessionInfo.customerPhone);
    const { data: cust } = await query.limit(1).single();
    resolvedCustomerId = (cust as { id: string } | null)?.id;
  }

  if (!resolvedCustomerId) {
    return { success: false, error: 'Please provide appointment_id, customer_id, customer_email, or customer_phone.' };
  }

  const { data: appointments, error } = await supabase
    .from('appointments')
    .select('id, start_time, end_time, status, total_price, services(name, duration_minutes, price), staff(name), tenant_locations(name, address), tenants(name)')
    .eq('customer_id', resolvedCustomerId)
    .gte('start_time', new Date().toISOString())
    .in('status', ['pending', 'confirmed'])
    .order('start_time', { ascending: true });

  if (error) return { success: false, error: error.message };
  if (!appointments || appointments.length === 0) {
    return { success: true, data: { message: 'No upcoming appointments found.', appointments: [] } };
  }

  return { success: true, data: { appointments } };
}

// ── get_packages ────────────────────────────────────────────────────────────

export async function handleGetPackages(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  // The model sometimes sends a name or a placeholder where an id belongs; such a value would
  // filter every package away, so only a real UUID counts.
  const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const customerId = isUuid(input.customer_id) ? input.customer_id : undefined;
  const serviceId = isUuid(input.service_id) ? input.service_id : undefined;
  console.log(`[get_packages] tenant ${tenantId} input ${JSON.stringify(input)}`);

  // Fetch available packages for this tenant
  const { data: packagesData, error } = await supabase
    .from('packages')
    .select('*, package_services(quantity, service_id, services(name, price, duration_minutes))')
    .eq('tenant_id', tenantId)
    .eq('is_active', true);
  if (error) return { success: false, error: error.message };

  let availablePackages = (packagesData ?? []) as { id: string; package_services: { service_id: string; quantity: number; services: { name: string } | null }[]; [key: string]: unknown }[];

  // If serviceId provided, filter to packages that include this service
  if (serviceId) {
    availablePackages = availablePackages.filter((pkg) =>
      pkg.package_services?.some((ps) => ps.service_id === serviceId)
    );
  }

  // If customerId provided, also fetch customer-owned packages
  let customerPackages: unknown[] = [];
  if (customerId) {
    const { data: custPkgs } = await supabase
      .from('customer_packages')
      .select('*, package:packages(name, price), sessions:customer_package_services(service_id, sessions_remaining, services(name))')
      .eq('customer_id', customerId)
      .eq('tenant_id', tenantId)
      .gt('expires_at', new Date().toISOString());

    let ownedPackages = (custPkgs ?? []) as { sessions: { service_id: string; sessions_remaining: number }[]; [key: string]: unknown }[];

    // If serviceId provided, filter to owned packages that cover this service with remaining sessions
    if (serviceId) {
      ownedPackages = ownedPackages.filter((cp) =>
        cp.sessions?.some((s) => s.service_id === serviceId && s.sessions_remaining > 0)
      );
    }

    customerPackages = ownedPackages;
  }

  return {
    success: true,
    data: {
      available_packages: availablePackages,
      customer_packages: customerPackages,
    },
  };
}

// ── get_loyalty_info ────────────────────────────────────────────────────────

export async function handleGetLoyaltyInfo(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const customerId = input.customer_id as string;
  const servicePrice = input.service_price as number | undefined;
  if (!customerId) return { success: false, error: 'customer_id is required' };

  // Fetch the loyalty program for this tenant
  const { data: program, error: programErr } = await supabase
    .from('loyalty_programs')
    .select('*')
    .eq('tenant_id', tenantId)
    .limit(1)
    .single();

  if (programErr || !program) {
    return { success: true, data: { loyalty_program_active: false } };
  }

  const loyaltyProgram = program as {
    id: string;
    is_active: boolean;
    points_per_booking: number;
    points_per_dollar: number | null;
    points_to_currency_rate: number;
    tiers: unknown;
    minimum_redemption_points: number;
  };

  if (!loyaltyProgram.is_active) {
    return { success: true, data: { loyalty_program_active: false } };
  }

  // Fetch the customer's loyalty points for this tenant
  const { data: customerPoints } = await supabase
    .from('customer_loyalty_points')
    .select('*')
    .eq('customer_id', customerId)
    .eq('tenant_id', tenantId)
    .limit(1)
    .single();

  const pointsData = customerPoints as {
    points_balance: number;
    tier: string;
    lifetime_points: number;
  } | null;

  const pointsBalance = pointsData?.points_balance ?? 0;
  const redeemableValue = pointsBalance * loyaltyProgram.points_to_currency_rate;

  // Calculate points the customer would earn for this service
  let pointsToEarn: number | null = null;
  if (servicePrice != null) {
    const perBooking = loyaltyProgram.points_per_booking ?? 0;
    const perDollar = loyaltyProgram.points_per_dollar ?? 0;
    pointsToEarn = perBooking + Math.floor(perDollar * servicePrice);
  }

  return {
    success: true,
    data: {
      loyalty_program_active: true,
      points_balance: pointsBalance,
      redeemable_value_usd: Math.round(redeemableValue * 100) / 100,
      tier: pointsData?.tier ?? null,
      points_to_earn_for_this_service: pointsToEarn,
      program: {
        points_per_booking: loyaltyProgram.points_per_booking,
        points_per_dollar: loyaltyProgram.points_per_dollar ?? 0,
        points_to_currency_rate: loyaltyProgram.points_to_currency_rate,
        minimum_redemption_points: loyaltyProgram.minimum_redemption_points,
      },
    },
  };
}

// ── apply_coupon ────────────────────────────────────────────────────────────

export async function handleApplyCoupon(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const couponCode = input.coupon_code as string;
  const serviceId = input.service_id as string;
  const totalPrice = input.total_price as number;

  if (!couponCode) return { success: false, error: 'coupon_code is required' };
  if (!serviceId) return { success: false, error: 'service_id is required' };
  if (totalPrice == null) return { success: false, error: 'total_price is required' };

  // Look up the coupon by code and tenant
  const { data: coupon, error: couponErr } = await supabase
    .from('coupons')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('code', couponCode)
    .limit(1)
    .single();

  if (couponErr || !coupon) {
    return { success: false, error: 'Coupon not found' };
  }

  const c = coupon as {
    id: string;
    discount_type: string;
    discount_value: number;
    expires_at: string | null;
    usage_count: number;
    usage_limit: number | null;
  };

  // Validate expiration
  if (c.expires_at && new Date(c.expires_at) < new Date()) {
    return { success: false, error: 'Coupon has expired' };
  }

  // Validate usage limit
  if (c.usage_limit !== null && c.usage_count >= c.usage_limit) {
    return { success: false, error: 'Coupon usage limit has been reached' };
  }

  // Calculate discount
  let discountAmount: number;
  if (c.discount_type === 'percentage') {
    discountAmount = (totalPrice * c.discount_value) / 100;
  } else {
    discountAmount = c.discount_value;
  }

  // Ensure discount does not exceed total price
  discountAmount = Math.min(discountAmount, totalPrice);
  const finalPrice = totalPrice - discountAmount;

  return {
    success: true,
    data: {
      valid: true,
      discount_amount: discountAmount,
      final_price: finalPrice,
      coupon_id: c.id,
    },
  };
}

// ── redeem_loyalty_points ───────────────────────────────────────────────────

export async function handleRedeemLoyaltyPoints(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const customerId = input.customer_id as string;
  const pointsToRedeem = input.points_to_redeem as number;
  const totalPrice = input.total_price as number;

  if (!customerId) return { success: false, error: 'customer_id is required' };
  if (pointsToRedeem == null) return { success: false, error: 'points_to_redeem is required' };
  if (totalPrice == null) return { success: false, error: 'total_price is required' };

  // Fetch the loyalty program for this tenant
  const { data: program, error: programErr } = await supabase
    .from('loyalty_programs')
    .select('*')
    .eq('tenant_id', tenantId)
    .limit(1)
    .single();

  if (programErr || !program) {
    return { success: false, error: 'No loyalty program found for this business' };
  }

  const loyaltyProgram = program as {
    points_to_currency_rate: number;
    minimum_redemption_points: number;
    is_active: boolean;
  };

  if (!loyaltyProgram.is_active) {
    return { success: false, error: 'Loyalty program is not active' };
  }

  // Fetch the customer's loyalty points
  const { data: customerPoints, error: pointsErr } = await supabase
    .from('customer_loyalty_points')
    .select('*')
    .eq('customer_id', customerId)
    .eq('tenant_id', tenantId)
    .limit(1)
    .single();

  if (pointsErr || !customerPoints) {
    return { success: false, error: 'No loyalty points found for this customer' };
  }

  const pointsData = customerPoints as { points_balance: number };

  // Validate enough points
  if (pointsData.points_balance < pointsToRedeem) {
    return {
      success: false,
      error: `Insufficient points. Available: ${pointsData.points_balance}, requested: ${pointsToRedeem}`,
    };
  }

  // Validate minimum redemption threshold
  if (pointsToRedeem < loyaltyProgram.minimum_redemption_points) {
    return {
      success: false,
      error: `Minimum redemption is ${loyaltyProgram.minimum_redemption_points} points`,
    };
  }

  // Calculate discount (DON'T actually deduct points — that happens when booking is confirmed)
  const discountAmount = Math.min(
    pointsToRedeem * loyaltyProgram.points_to_currency_rate,
    totalPrice,
  );
  const finalPrice = totalPrice - discountAmount;
  const remainingPoints = pointsData.points_balance - pointsToRedeem;

  return {
    success: true,
    data: {
      valid: true,
      points_used: pointsToRedeem,
      discount_amount: discountAmount,
      final_price: finalPrice,
      remaining_points: remainingPoints,
    },
  };
}

// ── get_inventory ───────────────────────────────────────────────────────────

export async function handleGetInventory(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  const serviceId = input.service_id as string | undefined;

  if (serviceId) {
    // Fetch products linked to this service via the junction table
    const { data, error } = await supabase
      .from('product_services')
      .select('products(id, name, sell_price, quantity_on_hand, display_in_booking)')
      .eq('service_id', serviceId)
      .eq('products.tenant_id', tenantId)
      .eq('products.is_active', true);

    if (error) return { success: false, error: error.message };

    // Extract products from the nested join
    const products = (data ?? [])
      .map((row) => (row as { products: unknown }).products)
      .filter(Boolean);

    return { success: true, data: products };
  }

  // Fetch all active products for the tenant
  const { data, error } = await supabase
    .from('products')
    .select('id, name, sell_price, quantity_on_hand, display_in_booking')
    .eq('tenant_id', tenantId)
    .eq('is_active', true);

  if (error) return { success: false, error: error.message };
  return { success: true, data: data ?? [] };
}

// ── get_custom_fields ───────────────────────────────────────────────────────

export async function handleGetCustomFields(
  supabase: AdminClient,
  tenantId: string,
  _input: Record<string, unknown>,
): Promise<ToolResult> {
  const { data, error } = await supabase
    .from('custom_fields')
    .select('id, name, field_type, options, is_required')
    .eq('tenant_id', tenantId)
    .eq('applies_to', 'appointment')
    .order('display_order');

  if (error) return { success: false, error: error.message };
  return { success: true, data: data ?? [] };
}

// ── reschedule_appointment ──────────────────────────────────────────────────

export async function handleRescheduleAppointment(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
  _sessionInfo: { customerId: string | null; customerName: string | null; customerPhone: string | null; chatSessionId: string; userId: string | null },
): Promise<ToolResult> {
  const appointmentId = input.appointment_id as string;
  const newStartTime = input.new_start_time as string;

  if (!appointmentId) return { success: false, error: 'appointment_id is required' };
  if (!newStartTime) return { success: false, error: 'new_start_time is required' };

  // 1. Fetch the existing appointment
  const { data: existing, error: fetchErr } = await supabase
    .from('appointments')
    .select('id, customer_id, tenant_id, service_id, staff_id, location_id, status, start_time, end_time, services(duration_minutes, name, price)')
    .eq('id', appointmentId)
    .in('status', ['pending', 'confirmed'])
    .single();

  if (fetchErr || !existing) {
    return { success: false, error: 'Appointment not found or cannot be rescheduled (already cancelled/completed).' };
  }

  const appt = existing as unknown as {
    id: string; customer_id: string; tenant_id: string;
    service_id: string; staff_id: string | null; location_id: string | null;
    status: string; start_time: string; end_time: string;
    services: { duration_minutes: number; name: string; price: number } | null;
  };

  const durationMinutes = appt.services?.duration_minutes ?? 30;
  const effectiveTenantId = appt.tenant_id || tenantId;

  // 2. Parse the new start time (handle timezone like booking handler)
  let newStart: Date;
  const hasTimezoneInfo = /Z$|[+-]\d{2}:\d{2}$/.test(newStartTime);
  if (hasTimezoneInfo) {
    newStart = new Date(newStartTime);
  } else {
    const timezone = await getTenantTimezone(supabase, effectiveTenantId);
    const [datePart, timePart] = newStartTime.split('T');
    if (datePart && timePart) {
      newStart = localTimeToUTC(datePart, timePart.slice(0, 5), timezone);
    } else {
      newStart = new Date(newStartTime);
    }
  }
  const newEnd = new Date(newStart.getTime() + durationMinutes * 60000);

  // 3. Check for conflicts at the new time (same staff)
  if (appt.staff_id) {
    const { data: conflicts } = await supabase
      .from('appointments')
      .select('id, start_time, end_time')
      .eq('staff_id', appt.staff_id)
      .neq('id', appointmentId)
      .in('status', ['pending', 'confirmed'])
      .lt('start_time', newEnd.toISOString())
      .gt('end_time', newStart.toISOString());

    if (conflicts && conflicts.length > 0) {
      return {
        success: false,
        error: `The new time slot conflicts with an existing appointment. Please choose a different time.`,
      };
    }
  }

  // 4. Atomically update the appointment
  const { data: updated, error: updateErr } = await supabase
    .from('appointments')
    .update({
      start_time: newStart.toISOString(),
      end_time: newEnd.toISOString(),
    } as never)
    .eq('id', appointmentId)
    .select('id, start_time, end_time, status, services(name, price), staff(name), tenant_locations(name, address), tenants(name)')
    .single();

  if (updateErr) return { success: false, error: updateErr.message };

  return {
    success: true,
    data: {
      message: 'Appointment rescheduled successfully.',
      appointment: updated,
      old_start_time: appt.start_time,
      new_start_time: newStart.toISOString(),
      new_end_time: newEnd.toISOString(),
    },
  };
}

// ── get_directions ──────────────────────────────────────────────────────────

export async function handleGetDirections(
  supabase: AdminClient,
  tenantId: string,
  input: Record<string, unknown>,
  userLocation?: { latitude: number; longitude: number } | null,
): Promise<ToolResult> {
  const locationId = input.location_id as string | undefined;
  const destinationAddress = input.destination_address as string | undefined;
  const originLat = (input.origin_latitude as number) ?? userLocation?.latitude;
  const originLng = (input.origin_longitude as number) ?? userLocation?.longitude;

  let destLat: number | null = null;
  let destLng: number | null = null;
  let destAddress: string | null = destinationAddress ?? null;
  let destName: string | null = null;

  // Resolve destination from location_id
  if (locationId) {
    const { data: loc } = await supabase
      .from('tenant_locations')
      .select('name, address, latitude, longitude')
      .eq('id', locationId)
      .single();

    if (loc) {
      const location = loc as { name: string; address: string; latitude: number | null; longitude: number | null };
      destLat = location.latitude;
      destLng = location.longitude;
      destAddress = location.address;
      destName = location.name;
    }
  }

  // If no location_id, try to find by tenant_id
  if (!destAddress && tenantId) {
    const { data: loc } = await supabase
      .from('tenant_locations')
      .select('name, address, latitude, longitude')
      .eq('tenant_id', tenantId)
      .limit(1)
      .single();

    if (loc) {
      const location = loc as { name: string; address: string; latitude: number | null; longitude: number | null };
      destLat = location.latitude;
      destLng = location.longitude;
      destAddress = location.address;
      destName = location.name;
    }
  }

  if (!destAddress && !destLat) {
    return { success: false, error: 'Could not determine destination. Please provide a location_id or destination_address.' };
  }

  // Build Google Maps directions URL
  const destination = destAddress
    ? encodeURIComponent(destAddress)
    : `${destLat},${destLng}`;
  const origin = originLat && originLng
    ? `&origin=${originLat},${originLng}`
    : '';

  const mapsUrl = `https://www.google.com/maps/dir/?api=1${origin}&destination=${destination}&travelmode=driving`;

  // Calculate straight-line distance if we have both coordinates
  let distanceInfo: { distance_km: number; distance_mi: number; estimated_drive_minutes: number } | null = null;
  if (originLat && originLng && destLat && destLng) {
    const distKm = haversineKm(originLat, originLng, destLat, destLng);
    const distMi = distKm * 0.621371;
    // Rough estimate: average 30 km/h in urban areas
    const estMinutes = Math.round((distKm / 30) * 60);
    distanceInfo = {
      distance_km: Math.round(distKm * 10) / 10,
      distance_mi: Math.round(distMi * 10) / 10,
      estimated_drive_minutes: Math.max(estMinutes, 1),
    };
  }

  return {
    success: true,
    data: {
      destination_name: destName,
      destination_address: destAddress,
      directions_url: mapsUrl,
      distance: distanceInfo,
    },
  };
}

// ── Tool dispatcher ─────────────────────────────────────────────────────────

export async function executeTool(
  toolName: string,
  toolInput: Record<string, unknown>,
  supabase: AdminClient,
  tenantId: string,
  sessionInfo: { customerId: string | null; customerName: string | null; customerPhone: string | null; customerEmail?: string | null; chatSessionId: string; userId: string | null; propertyTenantIds?: string[] | null; scopeName?: string | null },
  userLocation?: { latitude: number; longitude: number } | null,
): Promise<ToolResult> {
  try {
    switch (toolName) {
      case 'find_businesses':
        return await handleFindBusinesses(supabase, tenantId, toolInput, sessionInfo.propertyTenantIds, sessionInfo.scopeName);
      case 'search_services':
      case 'get_services':
        return await handleGetServices(supabase, tenantId, toolInput);
      case 'get_service_details':
        return await handleGetServiceDetails(supabase, tenantId, toolInput);
      case 'search_tenants':
      case 'get_staff':
        return await handleGetStaff(supabase, tenantId, toolInput, userLocation);
      case 'check_availability':
        return await handleCheckAvailability(supabase, tenantId, toolInput, sessionInfo, userLocation);
      case 'create_booking':
        return await handleBookAppointment(supabase, tenantId, toolInput, sessionInfo);
      case 'cancel_appointment':
        return await handleCancelAppointment(supabase, tenantId, toolInput, sessionInfo);
      case 'get_customer_appointments':
      case 'get_booking_details':
        return await handleGetBookingDetails(supabase, tenantId, toolInput, sessionInfo);
      case 'get_packages':
        return await handleGetPackages(supabase, tenantId, toolInput);
      case 'get_locations':
        return await handleGetLocations(supabase, tenantId, toolInput);
      case 'get_loyalty_info':
        return await handleGetLoyaltyInfo(supabase, tenantId, toolInput);
      case 'apply_coupon':
        return await handleApplyCoupon(supabase, tenantId, toolInput);
      case 'redeem_loyalty_points':
        return await handleRedeemLoyaltyPoints(supabase, tenantId, toolInput);
      case 'get_inventory':
        return await handleGetInventory(supabase, tenantId, toolInput);
      case 'get_custom_fields':
        return await handleGetCustomFields(supabase, tenantId, toolInput);
      case 'reschedule_appointment':
        return await handleRescheduleAppointment(supabase, tenantId, toolInput, sessionInfo);
      case 'get_directions':
        return await handleGetDirections(supabase, tenantId, toolInput, userLocation);
      default:
        return { success: false, error: `Unknown tool: ${toolName}` };
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Tool execution failed';
    console.error(`[chat] Tool "${toolName}" threw an error:`, err instanceof Error ? err.stack : err);
    return { success: false, error: `Tool "${toolName}" encountered an error: ${errorMessage}. Please try again.` };
  }
}
