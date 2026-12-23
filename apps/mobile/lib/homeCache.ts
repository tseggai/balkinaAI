import { deviceStore } from './supabase';
import type { NearbyPlace } from '@/components/PlaceStrip';

/**
 * What the home screen showed last time (places and example requests), kept on the device so the
 * next launch can draw it at once instead of leaving a gap that fills in a moment later.
 */
export interface HomeData { places: NearbyPlace[]; examples: string[] }

const KEY = 'balkina-home-v1';

export async function loadHome(): Promise<HomeData | null> {
  try {
    const raw = await deviceStore.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<HomeData>;
    return Array.isArray(data.places) && Array.isArray(data.examples) ? { places: data.places, examples: data.examples } : null;
  } catch {
    return null;
  }
}

export function saveHome(data: HomeData): void {
  void deviceStore.setItem(KEY, JSON.stringify({ places: data.places.slice(0, 6), examples: data.examples.slice(0, 6) })).catch(() => {});
}
