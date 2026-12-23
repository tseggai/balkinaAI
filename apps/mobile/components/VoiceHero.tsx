import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

const BALKINA = '#6B7FC4';

interface Props {
  /** Voice works in this build and for this user; without it the examples stand on their own. */
  canSpeak: boolean;
  /** The line under the microphone ("Tap and say what you need", or "Tap to re-record"). */
  lead: string;
  examples: string[];
  disabled?: boolean;
  /** Put on the microphone, so the voice overlay can cover it exactly. */
  micRef?: React.RefObject<View | null>;
  onMic: () => void;
  /** An example was tapped: the screen puts it in the chat field. */
  onExample: (text: string) => void;
  onBrowse: () => void;
}

/**
 * The main action of the home screen: one large microphone, a line that says what to do, two
 * example requests as light buttons, and a quiet way into the categories.
 */
export default function VoiceHero({ canSpeak, lead, examples, disabled, micRef, onMic, onExample, onBrowse }: Props) {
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
      <View style={styles.examples}>
        {examples.slice(0, 2).map((example) => (
          <TouchableOpacity key={example} style={styles.example} onPress={() => onExample(example)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`Use the example: ${example}`}>
            <Text style={styles.exampleText} numberOfLines={1}>{example}</Text>
          </TouchableOpacity>
        ))}
      </View>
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
  examples: { marginTop: 16, alignItems: 'center', gap: 8, alignSelf: 'stretch' },
  example: { maxWidth: '100%', backgroundColor: '#F4F6FC', borderWidth: 1, borderColor: '#E3E8F6', borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8 },
  exampleText: { fontSize: 14, fontWeight: '500', color: '#4b5563' },
  browse: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 16, paddingVertical: 6 },
  browseText: { fontSize: 14, fontWeight: '600', color: BALKINA },
});
