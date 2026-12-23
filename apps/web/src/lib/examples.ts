/**
 * Example requests for the app's home screen ("Kayak at Black Mountain Outfitters tomorrow").
 * Every example names a real, claimed business and one of its public services, so tapping or
 * saying it leads to something that can be booked. Inside a place the examples come from that
 * place; otherwise from the businesses nearest the user.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { assignToPlaces, distanceKm, loadClaimedBusinesses, PLACES_NEARBY_KM, type PlaceBusiness, type PlaceRow } from '@balkina/shared';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AdminClient = SupabaseClient<any, any, any>;

const MAX_EXAMPLES = 6;
const MAX_BUSINESSES = 12;
const WHEN = ['tomorrow', 'this Friday', 'tomorrow afternoon', 'on Saturday morning', 'tomorrow at ten', 'next Monday'];

type Service = { id: string; tenant_id: string; name: string; service_type: string | null };

const nearest = (b: PlaceBusiness, at: { lat: number; lng: number }): number =>
  Math.min(...b.points.map((p) => distanceKm(at.lat, at.lng, p.lat, p.lng)));

function phrase(service: Service, business: string, index: number): string {
  if (service.service_type === 'table') return `A table for two at ${business} tonight`;
  if (service.service_type === 'event') return `${service.name} at ${business} for two`;
  return `${service.name} at ${business} ${WHEN[index % WHEN.length]}`;
}

export async function bookingExamples(supabase: AdminClient, places: PlaceRow[], at: { lat: number; lng: number } | null): Promise<string[]> {
  const businesses = await loadClaimedBusinesses(supabase);
  if (businesses.length === 0) return [];

  // Which businesses to draw from: the place the user stands in, else the nearest ones.
  let pool: PlaceBusiness[] = businesses;
  const here = at
    ? places.filter((p) => distanceKm(at.lat, at.lng, p.lat, p.lng) <= Number(p.radius_km)).sort((a, b) => Number(a.radius_km) - Number(b.radius_km))[0] ?? null
    : null;
  if (here) {
    const { data: all } = await supabase.from('places').select('id, lat, lng, radius_km').neq('status', 'draft');
    const boundaries = (all ?? []) as Pick<PlaceRow, 'id' | 'lat' | 'lng' | 'radius_km'>[];
    pool = assignToPlaces(boundaries, businesses).get(here.id) ?? [];
  } else if (at) {
    pool = businesses
      .map((b) => ({ b, km: nearest(b, at) }))
      .filter((x) => x.km <= PLACES_NEARBY_KM)
      .sort((x, y) => x.km - y.km)
      .map((x) => x.b);
  }
  pool = pool.slice(0, MAX_BUSINESSES);
  if (pool.length === 0) return [];

  const { data: rows } = await supabase
    .from('services')
    .select('id, tenant_id, name, service_type')
    .in('tenant_id', pool.map((b) => b.id))
    .eq('visibility', 'public')
    .order('created_at', { ascending: true })
    .limit(300);
  const services = ((rows ?? []) as Service[]).filter((s) => s.name && s.name.trim().length > 1 && s.name.length <= 34);
  if (services.length === 0) return [];

  // A standard service is bookable only when someone is assigned to it; tables and events need no staff.
  const standard = services.filter((s) => s.service_type !== 'table' && s.service_type !== 'event').map((s) => s.id);
  const staffed = new Set<string>();
  if (standard.length > 0) {
    const { data: links } = await supabase.from('service_staff').select('service_id').in('service_id', standard);
    for (const l of (links ?? []) as { service_id: string }[]) staffed.add(l.service_id);
  }
  const byBusiness = new Map<string, Service[]>();
  for (const s of services) {
    if (s.service_type !== 'table' && s.service_type !== 'event' && !staffed.has(s.id)) continue;
    const list = byBusiness.get(s.tenant_id) ?? [];
    list.push(s);
    byBusiness.set(s.tenant_id, list);
  }

  // One service per business first, then second services, so the examples show different businesses.
  const out: string[] = [];
  for (let round = 0; round < 3 && out.length < MAX_EXAMPLES; round++) {
    for (const b of pool) {
      const service = byBusiness.get(b.id)?.[round];
      if (!service) continue;
      out.push(phrase({ ...service, name: service.name.trim() }, b.name.trim(), out.length));
      if (out.length >= MAX_EXAMPLES) break;
    }
  }
  return out;
}
