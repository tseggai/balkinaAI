import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Skeleton from './Skeleton';

const BALKINA = '#6B7FC4';

interface Props {
  /** Voice works in this build and for this user; without it the examples stand on their own. */
  canSpeak: boolean;
  /** The line under the microphone ("Tap and say what you need", or "Tap to re-record"). */
  lead: string;
  examples: string[];
  /** The examples are still on their way: hold the button's space. */
  loading?: boolean;
  disabled?: boolean;
  /** Put on the microphone, so the voice overlay can cover it exactly. */
  micRef?: React.RefObject<View | null>;
  onMic: () => void;
  /** An example was tapped: the screen puts it in the chat field. */
  onExample: (text: string) => void;
  onBrowse: () => void;
}

/**
 * The main action of the home screen: one large microphone, a line that says what to do, one
 * example request as a light button that changes every few seconds, and a quiet way into the
 * categories. The examples are real: each names a business nearby and one of its services.
 */
export default function VoiceHero({ canSpeak, lead, examples, loading, disabled, micRef, onMic, onExample, onBrowse }: Props) {
  const [index, setIndex] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;
  const key = examples.join('|');

  useEffect(() => { setIndex(0); fade.setValue(1); }, [key, fade]);
  useEffect(() => {
    if (examples.length < 2) return;
    const timer = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => {
        setIndex((i) => (i + 1) % examples.length);
        Animated.timing(fade, { toValue: 1, duration: 260, useNativeDriver: true }).start();
      });
    }, 4200);
    return () => clearInterval(timer);
    // `key` stands for the list: the timer restarts only when the examples themselves change.
  }, [key, fade]);

  const example = examples.length > 0 ? examples[index % examples.length] ?? '' : '';

  return (
    <View style={styles.wrap}>
      {canSpeak ? (
        <View ref={micRef} collapsable={false}>
          <TouchableOpacity style={styles.halo} onPress={onMic} disabled={disabled} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel={lead}>
            <View style={[styles.mic, disabled && styles.micDisabled]}>
              <Ionicons name="mic" size={38} color="#fff" />
            </View>
          </TouchableOpacity>
        </View>
      ) : null}
      <Text style={styles.lead}>{lead}</Text>
      {example ? (
        <Animated.View style={[styles.exampleSlot, { opacity: fade }]}>
          <TouchableOpacity style={styles.example} onPress={() => onExample(example)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`Use the example: ${example}`}>
            <Text style={styles.exampleText} numberOfLines={2}>{example}</Text>
          </TouchableOpacity>
        </Animated.View>
      ) : loading ? (
        <View style={styles.exampleSlot}><Skeleton style={styles.examplePlaceholder} /></View>
      ) : null}
      <TouchableOpacity style={styles.browse} onPress={onBrowse} activeOpacity={0.7} hitSlop={8} accessibilityRole="button">
        <Text style={styles.browseText}>Browse categories</Text>
        <Ionicons name="chevron-forward" size={14} color={BALKINA} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', alignItems: 'center' },
  halo: { width: 116, height: 116, borderRadius: 58, backgroundColor: 'rgba(107,127,196,0.13)', alignItems: 'center', justifyContent: 'center' },
  mic: { width: 88, height: 88, borderRadius: 44, backgroundColor: BALKINA, alignItems: 'center', justifyContent: 'center', shadowColor: '#4F5FA8', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  micDisabled: { opacity: 0.5 },
  lead: { marginTop: 12, fontSize: 16, fontWeight: '600', color: '#111827', textAlign: 'center' },
  // Two lines of room, so a long example does not move what is below it.
  exampleSlot: { marginTop: 16, minHeight: 56, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  example: { maxWidth: '100%', backgroundColor: '#F4F6FC', borderWidth: 1, borderColor: '#E3E8F6', borderRadius: 20, paddingHorizontal: 18, paddingVertical: 9 },
  examplePlaceholder: { width: '72%', height: 38, borderRadius: 20 },
  exampleText: { fontSize: 14, lineHeight: 19, fontWeight: '500', color: '#4b5563', textAlign: 'center' },
  browse: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 14, paddingVertical: 6 },
  browseText: { fontSize: 14, fontWeight: '600', color: BALKINA },
});
