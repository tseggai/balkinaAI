import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

const BALKINA = '#6B7FC4';

interface Props {
  /** Voice works in this build and for this user; without it the examples stand on their own. */
  canSpeak: boolean;
  examples: string[];
  disabled?: boolean;
  onMic: () => void;
  /** An example was tapped: the screen puts it in the text box. */
  onExample: (text: string) => void;
  onBrowse: () => void;
}

/**
 * The main action of the home screen: one large microphone, a line that says what to do, an example
 * request that changes every few seconds, and a quiet way into the categories.
 */
export default function VoiceHero({ canSpeak, examples, disabled, onMic, onExample, onBrowse }: Props) {
  const [index, setIndex] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;

  useEffect(() => { setIndex(0); }, [examples]);
  useEffect(() => {
    if (examples.length < 2) return;
    const timer = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => {
        setIndex((i) => (i + 1) % examples.length);
        Animated.timing(fade, { toValue: 1, duration: 260, useNativeDriver: true }).start();
      });
    }, 3800);
    return () => clearInterval(timer);
  }, [examples, fade]);

  const example = examples[index % Math.max(1, examples.length)] ?? '';

  return (
    <View style={styles.wrap}>
      {canSpeak ? (
        <TouchableOpacity style={styles.halo} onPress={onMic} disabled={disabled} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Speak your request">
          <View style={[styles.mic, disabled && styles.micDisabled]}>
            <Ionicons name="mic" size={38} color="#fff" />
          </View>
        </TouchableOpacity>
      ) : null}
      <Text style={styles.lead}>{canSpeak ? 'Tap and say what you need' : 'Ask for what you need'}</Text>
      {example ? (
        <TouchableOpacity onPress={() => onExample(example)} activeOpacity={0.7} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Use the example: ${example}`}>
          <Animated.Text style={[styles.example, { opacity: fade }]} numberOfLines={2}>{`“${example}”`}</Animated.Text>
        </TouchableOpacity>
      ) : null}
      <TouchableOpacity style={styles.browse} onPress={onBrowse} activeOpacity={0.7} hitSlop={8} accessibilityRole="button">
        <Text style={styles.browseText}>Browse categories</Text>
        <Ionicons name="chevron-forward" size={14} color={BALKINA} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', alignItems: 'center', paddingTop: 4 },
  halo: { width: 116, height: 116, borderRadius: 58, backgroundColor: 'rgba(107,127,196,0.13)', alignItems: 'center', justifyContent: 'center' },
  mic: { width: 88, height: 88, borderRadius: 44, backgroundColor: BALKINA, alignItems: 'center', justifyContent: 'center', shadowColor: '#4F5FA8', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  micDisabled: { opacity: 0.5 },
  lead: { marginTop: 14, fontSize: 16, fontWeight: '600', color: '#111827', textAlign: 'center' },
  example: { marginTop: 6, fontSize: 15, color: '#6b7280', textAlign: 'center', paddingHorizontal: 12, minHeight: 22 },
  browse: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 18, paddingVertical: 6 },
  browseText: { fontSize: 14, fontWeight: '600', color: BALKINA },
});
