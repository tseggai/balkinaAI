/**
 * Ask the server whether a message is a complete booking request ("Sunset charter at Lxry42 this
 * Friday"). When it is, the app goes straight to its own booking flow: availability in about a
 * second, with no chat model in between. Any failure or doubt returns null and the chat answers.
 */
export interface ResolvedBooking {
  business: { id: string; name: string; currency: string; closest_location_id: string | null };
  service: {
    id: string; name: string; price: number; duration_minutes: number;
    deposit_enabled: boolean; deposit_amount: number | null; deposit_type: 'fixed' | 'percentage' | null;
    pricing_type: string; service_type: string; capacity: number | null;
  };
  date: string | null;
  time: string | null;
  time_label: string | null;
  party_size: number | null;
}

const TIMEOUT_MS = 2500;

/** Only a message long enough to name a business and a service is worth the round trip. */
export function worthResolving(text: string): boolean {
  return text.length <= 200 && !text.includes('[') && text.trim().split(/\s+/).length >= 3;
}

export async function resolveBooking(opts: {
  apiBase: string;
  message: string;
  coords?: { latitude: number; longitude: number } | null;
  propertyId?: string | null;
  placeId?: string | null;
}): Promise<ResolvedBooking | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${opts.apiBase}/api/booking/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: opts.message,
        latitude: opts.coords?.latitude,
        longitude: opts.coords?.longitude,
        propertyId: opts.propertyId ?? undefined,
        placeId: opts.placeId ?? undefined,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as ({ resolved?: boolean } & Partial<ResolvedBooking>) | null;
    if (!data?.resolved || !data.business?.id || !data.service?.id) return null;
    return data as ResolvedBooking;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What the assistant is doing while the customer waits, from the server's progress events. */
export function progressLabel(tool: string | undefined): string {
  switch (tool) {
    case 'find_businesses': return 'Finding it…';
    case 'check_availability': return 'Checking the times…';
    case 'get_staff': return 'Checking who is free…';
    case 'get_services':
    case 'search_services':
    case 'get_service_details': return 'Looking at the services…';
    case 'create_booking':
    case 'book_appointment': return 'Booking…';
    case 'get_booking_details': return 'Looking up your bookings…';
    default: return 'Working on it…';
  }
}
