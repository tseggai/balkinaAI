import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Image, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
/** The card in focus takes this share of the row, so the next one is cut by the edge. */
const BIG_SHARE = 0.8;
/** The other cards, as a share of the focused card's width. */
const SMALL_SHARE = 0.8;
/** Photo height of the card in focus, and of the others. The text block under it never changes. */
const BIG_IMAGE_H = 128;
const SMALL_IMAGE_H = 100;
/** Room around the cards for their shadow, which the scroll view would otherwise cut off. */
const PAD_X = 6;
const PAD_TOP = 4;
const PAD_BOTTOM = 12;
/** The card's border, top and bottom. */
const BORDERS = 2;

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

type Size = Animated.AnimatedInterpolation<number> | number;

/**
 * The row of place cards on the home screen, drawn like the business cards inside a place: photo on
 * top, then the name, a small-caps line and a status line. The card in focus is the big one and the
 * others sit smaller beside it; scrolling moves the focus, and the card that takes it grows while
 * the one that loses it shrinks. Only the card's width and the photo's height change: the text keeps
 * its size and its lines. The place the user is standing in comes first, starts in focus and says
 * "You're here"; the others give their distance. One place fills the row. Renders nothing when no
 * place is published nearby.
 */
export default function PlaceStrip({ places, loading, onSelect }: Props) {
  const [width, setWidth] = useState(0);
  const [bodyH, setBodyH] = useState(0);
  const [still, setStill] = useState(false);
  // Width and height cannot run on the native driver, so the scroll offset is followed in JS.
  const scrollX = useRef(new Animated.Value(0)).current;

  // People who turned on Reduce Motion get fixed sizes: the first card big, the rest small.
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (mounted) setStill(on); }).catch(() => undefined);
    const watch = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => setStill(on));
    return () => { mounted = false; watch.remove(); };
  }, []);

  const ordered = useMemo(() => [...places].sort((a, b) => Number(b.inside) - Number(a.inside)), [places]);
  const big = Math.round(width * BIG_SHARE);
  const small = Math.round(big * SMALL_SHARE);

  if (ordered.length === 0 && loading) {
    // Same measures as the real cards: the first big, the second small and cut by the edge.
    return (
      <View style={styles.wrap} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))} accessibilityLabel="Loading places">
        <View style={[styles.scroller, styles.row, styles.placeholderRow, width === 0 && styles.unseen]}>
          {[big, small].map((w, i) => (
            <View key={i} style={[styles.card, { width: w }]}>
              <Skeleton style={[styles.image, styles.placeholderImage, { height: i === 0 ? BIG_IMAGE_H : SMALL_IMAGE_H }]} />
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

  const count = ordered.length;
  const here = ordered.some((p) => p.inside);
  const located = ordered.some((p) => p.distance_km !== null);
  const focused = count === 1 ? width : big;
  // The cards together are wider than the row by `reach`. Scrolling through it moves the focus from
  // the first card, flush with the left edge, to the last, flush with the right edge. Between two
  // stops one card gives up exactly the width the next one gains, so the row keeps its length.
  const reach = Math.max(0, focused + (count - 1) * (small + GAP) - width);
  const step = count > 1 ? reach / (count - 1) : 0;
  const moving = !still && step > 0;

  /** `rest` away from focus, `inFocus` when the row has stopped on this card. */
  const between = (index: number, rest: number, inFocus: number): Size =>
    moving
      ? scrollX.interpolate({ inputRange: [(index - 1) * step, index * step, (index + 1) * step], outputRange: [rest, inFocus, rest], extrapolate: 'clamp' })
      : index === 0 ? inFocus : rest;
  /** Seen on the card in focus only, and not before the card is nearly full width. */
  const whenFocused = (index: number): Size =>
    moving
      ? scrollX.interpolate({ inputRange: [(index - 0.4) * step, index * step, (index + 0.4) * step], outputRange: [0, 1, 0], extrapolate: 'clamp' })
      : index === 0 ? 1 : 0;

  // The row is as tall as the big card at all times. Halfway between two stops no card is at full
  // height, and without this the row would dip and pull the screen below it up and down.
  const rowHeight = bodyH > 0 ? PAD_TOP + BORDERS + BIG_IMAGE_H + bodyH + PAD_BOTTOM : undefined;

  return (
    <View style={styles.wrap} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {here ? null : <Text style={styles.title}>{located ? 'Places near you' : 'Places to explore'}</Text>}
      {width === 0 ? <View style={{ height: BIG_IMAGE_H + 96 }} /> : (
        <Animated.ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          scrollEnabled={count > 1}
          snapToOffsets={moving ? ordered.map((_, i) => i * step) : undefined}
          decelerationRate="fast"
          scrollEventThrottle={16}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], { useNativeDriver: false })}
          style={styles.scroller}
          contentContainerStyle={[styles.row, { minHeight: rowHeight }]}
        >
          {ordered.map((p, i) => {
            const offer = offerText(p);
            return (
              <Animated.View key={p.id} style={[styles.card, { width: between(i, small, focused) }]}>
                <TouchableOpacity
                  activeOpacity={0.9}
                  onPress={() => onSelect(p)}
                  accessibilityRole="button"
                  accessibilityLabel={`Book anything in ${p.name}. ${countText(p.businesses)}`}
                >
                  <Animated.View style={[styles.image, { height: between(i, SMALL_IMAGE_H, BIG_IMAGE_H), backgroundColor: CARD_COLORS[i % CARD_COLORS.length] }]}>
                    {p.photo_url ? <Image source={{ uri: p.photo_url }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : <Ionicons name="location-outline" size={26} color="rgba(255,255,255,0.85)" />}
                  </Animated.View>
                  <View style={styles.body} onLayout={i === 0 ? (e) => setBodyH(e.nativeEvent.layout.height) : undefined}>
                    <Text style={styles.name} numberOfLines={1}>{p.name}</Text>
                    <Text style={styles.eyebrow} numberOfLines={1}>{(offer || countText(p.businesses)).toUpperCase()}</Text>
                    <View style={styles.footer}>
                      {p.inside ? (
                        <View style={styles.statusRow}>
                          <View style={styles.dot} />
                          <Text style={styles.hereText} numberOfLines={1}>You&apos;re here</Text>
                        </View>
                      ) : (
                        <Text style={styles.awayText} numberOfLines={1}>{p.distance_km !== null ? distanceText(p.distance_km) : ' '}</Text>
                      )}
                      {/* A small card has no room for the count beside the status, so it shows in focus only. */}
                      {offer ? <Animated.Text style={[styles.count, { opacity: whenFocused(i) }]} numberOfLines={1}>{countText(p.businesses)}</Animated.Text> : null}
                    </View>
                  </View>
                </TouchableOpacity>
              </Animated.View>
            );
          })}
        </Animated.ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', marginBottom: 22 },
  title: { fontSize: 13, fontWeight: '600', color: '#6b7280', marginBottom: 8 },
  // The negative margins give back the room the row's padding takes for the shadow.
  scroller: { marginHorizontal: -PAD_X, marginTop: 2 - PAD_TOP, marginBottom: 2 - PAD_BOTTOM },
  row: { gap: GAP, alignItems: 'flex-end', paddingHorizontal: PAD_X, paddingTop: PAD_TOP, paddingBottom: PAD_BOTTOM },
  // Nearly flat: a hairline edge carries the card on white, the shadow only lifts it a little.
  card: { backgroundColor: '#fff', borderRadius: 18, borderWidth: 1, borderColor: '#E9EBF0', shadowColor: '#000', shadowOpacity: 0.045, shadowRadius: 5, shadowOffset: { width: 0, height: 1.5 }, elevation: 1 },
  image: { width: '100%', height: BIG_IMAGE_H, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderTopLeftRadius: 17, borderTopRightRadius: 17 },
  body: { paddingHorizontal: 16, paddingTop: 13, paddingBottom: 14 },
  name: { fontSize: 17, fontWeight: '600', color: INK, fontFamily: DISPLAY, letterSpacing: 0.2 },
  eyebrow: { fontSize: 10.5, letterSpacing: 1.4, fontWeight: '600', color: MUTED, marginTop: 5 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: HERE_GREEN },
  hereText: { fontSize: 11.5, fontWeight: '600', color: HERE_GREEN },
  awayText: { fontSize: 11.5, fontWeight: '600', color: MUTED, flexShrink: 0 },
  count: { fontSize: 11.5, fontWeight: '600', color: MUTED, flexShrink: 1, marginLeft: 8 },
  placeholderRow: { flexDirection: 'row', overflow: 'hidden' },
  placeholderImage: { borderRadius: 0, borderTopLeftRadius: 17, borderTopRightRadius: 17 },
  unseen: { opacity: 0 },
});
