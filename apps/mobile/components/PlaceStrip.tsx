import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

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
  onSelect: (place: NearbyPlace) => void;
}

const CARD_COLORS = ['#6B7FC4', '#4F9D8E', '#C4826B', '#8A6BC4', '#5B8FC4', '#C46B9A'];
const GAP = 10;
const BIG_H = 152;
const SMALL_H = 124;
const DETAIL_H = 17;
/** The focused card takes this share of the row; the others are smaller and the next one is cut by the edge. */
const BIG_SHARE = 0.8;
const SMALL_SHARE = 0.46;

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
 * The row of place cards on the home screen. The card in focus is the big one and the others sit
 * smaller to its right (the big one takes four fifths of the row); scrolling moves the focus, and the card that takes it grows while the one
 * that loses it shrinks. Size means "in focus": the place the user is standing in carries a
 * "You're here" badge instead, and starts in focus. One place fills the row. Renders nothing when
 * no place is published nearby.
 */
export default function PlaceStrip({ places, onSelect }: Props) {
  const [width, setWidth] = useState(0);
  const [still, setStill] = useState(false);
  const scrollX = useRef(new Animated.Value(0)).current;

  // People who turned on Reduce Motion get fixed sizes: the first card big, the rest small.
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (mounted) setStill(on); }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  const ordered = useMemo(() => [...places].sort((a, b) => Number(b.inside) - Number(a.inside)), [places]);
  if (ordered.length === 0) return null;

  const count = ordered.length;
  const here = ordered.some((p) => p.inside);
  const located = ordered.some((p) => p.distance_km !== null);
  const big = count === 1 ? width : Math.round(width * BIG_SHARE);
  const small = Math.round(width * SMALL_SHARE);
  // The whole row is wider than the screen by `reach`; scrolling through it moves the focus from the
  // first card to the last, which ends flush with the right edge.
  const reach = Math.max(0, big + (count - 1) * (small + GAP) - width);
  const step = count > 1 ? reach / (count - 1) : 0;
  const moving = !still && step > 0;

  const between = (index: number, rest: number, focused: number): Animated.AnimatedInterpolation<number> | number =>
    moving
      ? scrollX.interpolate({ inputRange: [(index - 1) * step, index * step, (index + 1) * step], outputRange: [rest, focused, rest], extrapolate: 'clamp' })
      : index === 0 ? focused : rest;

  return (
    <View style={styles.wrap} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {here ? null : <Text style={styles.title}>{located ? 'Places near you' : 'Places to explore'}</Text>}
      {width === 0 ? <View style={{ height: BIG_H }} /> : (
        <Animated.ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEnabled={count > 1}
          snapToOffsets={moving ? ordered.map((_, i) => i * step) : undefined}
          decelerationRate="fast"
          scrollEventThrottle={16}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], { useNativeDriver: false })}
          style={{ height: BIG_H }}
          contentContainerStyle={styles.row}
        >
          {ordered.map((p, i) => {
            const offer = offerText(p);
            // Second line: where it is. Third line, on the focused card only: what is inside.
            const second = p.inside ? countText(p.businesses) : p.distance_km !== null ? distanceText(p.distance_km) : countText(p.businesses);
            const third = p.inside || p.distance_km === null ? offer : [countText(p.businesses), offer].filter(Boolean).join(' · ');
            return (
              <Animated.View
                key={p.id}
                style={[styles.card, { backgroundColor: CARD_COLORS[i % CARD_COLORS.length], width: between(i, small, big), height: between(i, SMALL_H, BIG_H) }]}
              >
                <TouchableOpacity style={styles.press} activeOpacity={0.88} onPress={() => onSelect(p)} accessibilityRole="button" accessibilityLabel={`Book anything in ${p.name}. ${second}`}>
                  {p.photo_url ? <Image source={{ uri: p.photo_url }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
                  {/* Three stacked shades stand in for a gradient: darkest where the text sits. */}
                  <View style={styles.shade} />
                  <View style={styles.shadeLow} />
                  <View style={styles.shadeFoot} />
                  {p.inside ? (
                    <View style={styles.badge}>
                      <Ionicons name="location" size={11} color="#4F5FA8" />
                      <Text style={styles.badgeText}>You&apos;re here</Text>
                    </View>
                  ) : null}
                  <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
                  <Text style={styles.meta} numberOfLines={1}>{second}</Text>
                  {third ? (
                    <Animated.View style={{ height: between(i, 0, DETAIL_H), opacity: between(i, 0, 1), overflow: 'hidden' }}>
                      <Text style={styles.detail} numberOfLines={1}>{third}</Text>
                    </Animated.View>
                  ) : null}
                </TouchableOpacity>
              </Animated.View>
            );
          })}
        </Animated.ScrollView>
      )}
    </View>
  );
}

const SHADOW = { textShadowColor: 'rgba(0,0,0,0.8)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 5 } as const;

const styles = StyleSheet.create({
  wrap: { width: '100%', marginBottom: 28 },
  title: { fontSize: 13, fontWeight: '600', color: '#6b7280', marginBottom: 8 },
  row: { gap: GAP, alignItems: 'center' },
  card: { borderRadius: 9, overflow: 'hidden' },
  press: { flex: 1, justifyContent: 'flex-end', padding: 12 },
  shade: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.26)' },
  shadeLow: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '62%', backgroundColor: 'rgba(0,0,0,0.2)' },
  shadeFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '36%', backgroundColor: 'rgba(0,0,0,0.24)' },
  badge: { position: 'absolute', top: 10, left: 10, flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: 'rgba(255,255,255,0.96)', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 4 },
  badgeText: { fontSize: 11, fontWeight: '700', color: '#4F5FA8' },
  name: { color: '#fff', fontSize: 18, fontWeight: '700', ...SHADOW },
  meta: { color: '#fff', fontSize: 12.5, fontWeight: '600', marginTop: 1, ...SHADOW },
  detail: { color: 'rgba(255,255,255,0.95)', fontSize: 12, fontWeight: '500', marginTop: 1, ...SHADOW },
});
