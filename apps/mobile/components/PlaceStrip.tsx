import React, { useMemo, useState } from 'react';
import { Image, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Skeleton from './Skeleton';

/** A published place near the user, from GET /api/places. */
export interface NearbyPlace {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  photo_url: string | null;
  distance_km: number | null;
  inside: boolean;
  businesses: number;
  /** What the place offers: top-level categories, most common first. */
  categories?: string[];
}

interface Props {
  places: NearbyPlace[];
  /** The list is still on its way: hold its space with a placeholder card so the screen does not jump. */
  loading?: boolean;
  onSelect: (place: NearbyPlace) => void;
}

// The same card as a business inside a place (PropertyStorefront), so the two screens read as one.
const INK = '#171513';
const MUTED = '#8A837A';
const HERE_GREEN = '#1E9E63';
const DISPLAY = Platform.select({ ios: 'Avenir Next', default: undefined });
const CARD_COLORS = ['#6B7FC4', '#4F9D8E', '#C4826B', '#8A6BC4', '#5B8FC4', '#C46B9A'];
const GAP = 14;
const IMAGE_H = 128;
/** A card takes this share of the row, so the next one shows at the edge. */
const CARD_SHARE = 0.8;

/** One word per category, so three fit on a card. */
const SHORT: Record<string, string> = {
  'Beauty & Personal Care': 'Beauty', 'Health & Wellness': 'Wellness', 'Fitness & Sports': 'Fitness',
  'Rentals & Tours': 'Rentals', 'Pet Services': 'Pets', 'Food & Nutrition': 'Food', Hospitality: 'Dining',
  'Home Services': 'Home', Automotive: 'Auto', 'Education & Tutoring': 'Tutoring',
  'Professional Services': 'Professional', 'Events & Entertainment': 'Events',
};

const countText = (n: number): string => `${n} ${n === 1 ? 'place' : 'places'} to book`;
const distanceText = (km: number): string => `${km < 10 ? km.toFixed(1) : Math.round(km)} km away`;
const offerText = (p: NearbyPlace): string => (p.categories ?? []).slice(0, 3).map((c) => SHORT[c] ?? c).join(' · ');

/**
 * The row of place cards on the home screen, drawn like the business cards inside a place: photo on
 * top, then the name, a small-caps line and a status line. The place the user is standing in comes
 * first and says "You're here"; the others give their distance. One place fills the row. Renders
 * nothing when no place is published nearby.
 */
export default function PlaceStrip({ places, loading, onSelect }: Props) {
  const [width, setWidth] = useState(0);
  const ordered = useMemo(() => [...places].sort((a, b) => Number(b.inside) - Number(a.inside)), [places]);
  if (ordered.length === 0 && loading) {
    // Same measures as a real card, with the next one showing at the edge.
    return (
      <View style={styles.wrap} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} accessibilityLabel="Loading places">
        <View style={[styles.scroller, styles.row, styles.placeholderRow]}>
          {[0, 1].map((i) => (
            <View key={i} style={[styles.card, { width: Math.round(width * CARD_SHARE) }]}>
              <Skeleton style={[styles.image, styles.placeholderImage]} />
              <View style={styles.body}>
                <Skeleton style={{ width: '46%', height: 16, marginTop: 3, marginBottom: 3 }} />
                <Skeleton style={{ width: '70%', height: 9, marginTop: 8 }} />
                <Skeleton style={{ width: '34%', height: 10, marginTop: 14, marginBottom: 2 }} />
              </View>
            </View>
          ))}
        </View>
      </View>
    );
  }
  if (ordered.length === 0) return null;

  const single = ordered.length === 1;
  const here = ordered.some((p) => p.inside);
  const located = ordered.some((p) => p.distance_km !== null);
  const cardWidth = single ? width : Math.round(width * CARD_SHARE);

  return (
    <View style={styles.wrap} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {here ? null : <Text style={styles.title}>{located ? 'Places near you' : 'Places to explore'}</Text>}
      {width === 0 ? <View style={{ height: IMAGE_H + 96 }} /> : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEnabled={!single}
          snapToInterval={cardWidth + GAP}
          decelerationRate="fast"
          style={styles.scroller}
          contentContainerStyle={styles.row}
        >
          {ordered.map((p, i) => {
            const offer = offerText(p);
            return (
              <TouchableOpacity
                key={p.id}
                style={[styles.card, { width: cardWidth }]}
                activeOpacity={0.9}
                onPress={() => onSelect(p)}
                accessibilityRole="button"
                accessibilityLabel={`Book anything in ${p.name}. ${countText(p.businesses)}`}
              >
                <View style={[styles.image, { backgroundColor: CARD_COLORS[i % CARD_COLORS.length] }]}>
                  {p.photo_url ? <Image source={{ uri: p.photo_url }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Ionicons name="location-outline" size={26} color="rgba(255,255,255,0.85)" />}
                </View>
                <View style={styles.body}>
                  <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
                  <Text style={styles.eyebrow} numberOfLines={1}>{(offer || countText(p.businesses)).toUpperCase()}</Text>
                  <View style={styles.footer}>
                    {p.inside ? (
                      <View style={styles.statusRow}>
                        <View style={styles.dot} />
                        <Text style={styles.hereText}>You&apos;re here</Text>
                      </View>
                    ) : (
                      <Text style={styles.awayText}>{p.distance_km !== null ? distanceText(p.distance_km) : ' '}</Text>
                    )}
                    {offer ? <Text style={styles.count}>{countText(p.businesses)}</Text> : null}
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', marginBottom: 22 },
  title: { fontSize: 13, fontWeight: '600', color: '#6b7280', marginBottom: 8 },
  // Room for the cards' shadow, which the scroll view would otherwise cut off.
  scroller: { marginHorizontal: -6, marginBottom: -10 },
  row: { gap: GAP, paddingHorizontal: 6, paddingTop: 2, paddingBottom: 12 },
  card: { backgroundColor: '#fff', borderRadius: 18, borderWidth: 1, borderColor: '#EEF0F4', shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
  image: { width: '100%', height: IMAGE_H, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderTopLeftRadius: 17, borderTopRightRadius: 17 },
  body: { paddingHorizontal: 16, paddingTop: 13, paddingBottom: 14 },
  name: { fontSize: 17, fontWeight: '600', color: INK, fontFamily: DISPLAY, letterSpacing: 0.2 },
  eyebrow: { fontSize: 10.5, letterSpacing: 1.4, fontWeight: '600', color: MUTED, marginTop: 5 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: HERE_GREEN },
  hereText: { fontSize: 11.5, fontWeight: '600', color: HERE_GREEN },
  awayText: { fontSize: 11.5, fontWeight: '600', color: MUTED },
  count: { fontSize: 11.5, fontWeight: '600', color: MUTED },
  placeholderRow: { flexDirection: 'row', overflow: 'hidden' },
  placeholderImage: { borderRadius: 0, borderTopLeftRadius: 17, borderTopRightRadius: 17 },
});
