/**
 * POST /api/booking/resolve
 * Recognises a complete booking request ("Sunset charter at Lxry42 this Friday at 2") without the
 * chat model, so the app can go straight to its own booking flow. No booking is made here.
 *
 * Body: { message, latitude?, longitude?, propertyId?, placeId? }
 * Returns { resolved: false } or { resolved: true, business, service, date, time, time_label, party_size }.
 */
import { z } from 'zod';
import { placeMembers, visiblePlaces } from '@/lib/places';
import { resolveRequest } from '@/lib/resolve-request';
import { createAdminClient } from '@/lib/supabase/server';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const Body = z.object({
  message: z.string().min(1).max(500),
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  propertyId: z.string().uuid().optional().nullable(),
  placeId: z.string().uuid().optional().nullable(),
});

const unresolved = () => Response.json({ resolved: false }, { headers: CORS_HEADERS });

export async function OPTIONS() {
  return new Response(null, { headers: CORS_HEADERS });
}

export async function POST(request: Request) {
  try {
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: 'Invalid request' }, { status: 400, headers: CORS_HEADERS });
    const { message, latitude, longitude, propertyId, placeId } = parsed.data;
    const supabase = createAdminClient();

    // A portal or a place only ever books its own businesses.
    let tenantIds: string[] | null = null;
    if (propertyId) {
      const { data: links } = await supabase.from('property_tenants').select('tenant_id').eq('property_id', propertyId);
      tenantIds = ((links ?? []) as { tenant_id: string }[]).map((l) => l.tenant_id);
      if (tenantIds.length === 0) return unresolved();
    } else if (placeId) {
      const place = (await visiblePlaces(supabase)).find((p) => p.id === placeId);
      if (!place) return unresolved();
      tenantIds = (await placeMembers(supabase, place)).map((m) => m.id);
      if (tenantIds.length === 0) return unresolved();
    }

    const found = await resolveRequest(supabase, message, {
      tenantIds,
      at: latitude != null && longitude != null ? { lat: latitude, lng: longitude } : null,
    });
    if (!found) return unresolved();
    return Response.json({ resolved: true, ...found }, { headers: CORS_HEADERS });
  } catch (err) {
    console.error('[booking/resolve]', err instanceof Error ? err.message : err);
    // Never an obstacle: the app falls back to the chat.
    return unresolved();
  }
}
