import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MAX_VOICE_SECONDS, transcribeRecording, type ExpoAudio } from '@/lib/voice';

const BALKINA = '#6B7FC4';
const RED = '#EF4444';

export interface VoiceSheetProps {
  /** Phrases shown while listening, as a hint of what to say. */
  examples: string[];
  onClose: () => void;
  /** The user checked the text and tapped Send. */
  onSend: (text: string) => void;
}

type Phase = 'starting' | 'recording' | 'transcribing' | 'review' | 'error';

/** The open voice overlay: listening, then the heard text to check, edit, re-record or send. */
export default function VoiceSheetBody({ audio, examples, onClose, onSend }: VoiceSheetProps & { audio: ExpoAudio }) {
  // Speech does not need stereo or a high bitrate; this keeps a one-minute message near half a megabyte.
  const recorder = audio.useAudioRecorder({ ...audio.RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64000 });
  const state = audio.useAudioRecorderState(recorder, 250);
  const [phase, setPhase] = useState<Phase>('starting');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const working = useRef(false);
  const recording = useRef(false);
  const opened = useRef(false);
  const pulse = useRef(new Animated.Value(0)).current;
  const seconds = Math.min(Math.floor((state.durationMillis ?? 0) / 1000), MAX_VOICE_SECONDS);
  recording.current = state.isRecording;

  const begin = useCallback(async () => {
    setError('');
    setDenied(false);
    setPhase('starting');
    try {
      const permission = await audio.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setDenied(true);
        setError('Microphone access is off for Balkina. Allow it in Settings to speak your request.');
        setPhase('error');
        return;
      }
      await audio.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setPhase('recording');
    } catch {
      setError('Could not start recording. Please try again.');
      setPhase('error');
    }
  }, [audio, recorder]);

  const finish = useCallback(async () => {
    if (working.current) return;
    working.current = true;
    setPhase('transcribing');
    try {
      await recorder.stop();
      await audio.setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
      const uri = recorder.uri;
      if (!uri) { setError('Nothing was recorded. Please try again.'); setPhase('error'); return; }
      const result = await transcribeRecording(uri);
      if ('error' in result) { setError(result.error); setPhase('error'); return; }
      setText(result.text);
      setPhase('review');
    } catch {
      setError('Could not finish the recording. Please try again.');
      setPhase('error');
    } finally {
      working.current = false;
    }
  }, [audio, recorder]);

  /** Leave without sending: a recording in progress is thrown away. */
  const close = useCallback(() => {
    if (recording.current) { void Promise.resolve().then(() => recorder.stop()).catch(() => undefined); }
    void audio.setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    onClose();
  }, [audio, recorder, onClose]);

  // Listen as soon as the overlay opens (once: a re-render must not restart the recording).
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void begin();
  }, [begin]);

  // Closed from outside while still recording: stop the microphone.
  useEffect(() => () => {
    if (recording.current) { void Promise.resolve().then(() => recorder.stop()).catch(() => undefined); }
  }, [recorder]);

  // A voice message is a sentence or two: stop on our own at the limit.
  useEffect(() => {
    if (phase === 'recording' && state.isRecording && seconds >= MAX_VOICE_SECONDS) void finish();
  }, [phase, state.isRecording, seconds, finish]);

  useEffect(() => {
    if (phase !== 'recording') return;
    pulse.setValue(0);
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1400, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [phase, pulse]);

  const send = () => {
    const message = text.trim();
    if (!message) return;
    onSend(message);
  };

  const title = phase === 'recording' ? 'Listening…' : phase === 'transcribing' ? 'Writing it down…' : phase === 'review' ? 'Here’s what I heard' : phase === 'error' ? 'Voice input' : 'Getting ready…';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* A stray tap beside the sheet must not throw away a message that is ready to send. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={phase === 'review' ? undefined : close} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <View style={styles.head}>
            <Text style={styles.title}>{title}</Text>
            <TouchableOpacity onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={22} color="#6b7280" />
            </TouchableOpacity>
          </View>

          {phase === 'starting' ? <ActivityIndicator size="small" color={BALKINA} style={styles.wait} /> : null}

          {phase === 'recording' ? (
            <View style={styles.center}>
              <TouchableOpacity style={styles.stage} onPress={() => { void finish(); }} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Stop recording">
                <Animated.View
                  style={[styles.ring, { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.7] }) }] }]}
                />
                <View style={styles.live}>
                  <Ionicons name="mic" size={34} color="#fff" />
                </View>
              </TouchableOpacity>
              <View style={styles.timerRow}>
                <View style={styles.dot} />
                <Text style={styles.timer}>{`0:${String(seconds).padStart(2, '0')}`}</Text>
              </View>
              {examples.length > 0 ? (
                <View style={styles.hints}>
                  <Text style={styles.hintLead}>Try saying</Text>
                  {examples.slice(0, 2).map((e) => <Text key={e} style={styles.hint}>{`“${e}”`}</Text>)}
                </View>
              ) : null}
              <TouchableOpacity style={[styles.primary, styles.wide]} onPress={() => { void finish(); }} activeOpacity={0.85} accessibilityRole="button">
                <Ionicons name="checkmark" size={18} color="#fff" />
                <Text style={styles.primaryText}>Done</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {phase === 'transcribing' ? <ActivityIndicator size="small" color={BALKINA} style={styles.wait} /> : null}

          {phase === 'review' ? (
            <View>
              <TextInput
                style={styles.heard}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={2000}
                placeholder="Type your request"
                placeholderTextColor="#9ca3af"
                accessibilityLabel="What was heard. You can edit it."
              />
              <View style={styles.actions}>
                <TouchableOpacity style={styles.secondary} onPress={() => { setText(''); void begin(); }} activeOpacity={0.8} accessibilityRole="button">
                  <Ionicons name="mic-outline" size={18} color={BALKINA} />
                  <Text style={styles.secondaryText}>Re-record</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.primary, styles.grow, !text.trim() && styles.off]} onPress={send} disabled={!text.trim()} activeOpacity={0.85} accessibilityRole="button">
                  <Text style={styles.primaryText}>Send</Text>
                  <Ionicons name="send" size={16} color="#fff" />
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          {phase === 'error' ? (
            <View>
              <Text style={styles.error}>{error}</Text>
              <View style={styles.actions}>
                <TouchableOpacity style={styles.secondary} onPress={close} activeOpacity={0.8} accessibilityRole="button">
                  <Text style={styles.secondaryText}>Type instead</Text>
                </TouchableOpacity>
                {denied ? (
                  <TouchableOpacity style={[styles.primary, styles.grow]} onPress={() => { void Linking.openSettings(); }} activeOpacity={0.85} accessibilityRole="button">
                    <Text style={styles.primaryText}>Open Settings</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity style={[styles.primary, styles.grow]} onPress={() => { void begin(); }} activeOpacity={0.85} accessibilityRole="button">
                    <Ionicons name="mic" size={17} color="#fff" />
                    <Text style={styles.primaryText}>Try again</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 34 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  title: { fontSize: 18, fontWeight: '700', color: '#111827' },
  wait: { marginVertical: 44 },
  center: { alignItems: 'center' },
  stage: { width: 150, height: 150, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 92, height: 92, borderRadius: 46, backgroundColor: RED },
  live: { width: 92, height: 92, borderRadius: 46, backgroundColor: RED, alignItems: 'center', justifyContent: 'center' },
  timerRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: RED },
  timer: { fontSize: 16, fontWeight: '600', color: '#111827', fontVariant: ['tabular-nums'] },
  hints: { alignItems: 'center', marginTop: 18, paddingHorizontal: 8 },
  hintLead: { fontSize: 12, fontWeight: '600', color: '#9ca3af', letterSpacing: 0.4, textTransform: 'uppercase', marginBottom: 6 },
  hint: { fontSize: 15, color: '#4b5563', textAlign: 'center', marginTop: 2 },
  heard: { minHeight: 96, maxHeight: 180, borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 16, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12, fontSize: 17, lineHeight: 24, color: '#111827', textAlignVertical: 'top', backgroundColor: '#f9fafb' },
  error: { fontSize: 15, lineHeight: 22, color: '#374151', marginBottom: 4 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  primary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, backgroundColor: BALKINA, borderRadius: 14, paddingVertical: 14, paddingHorizontal: 20 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  wide: { alignSelf: 'stretch', marginTop: 22 },
  grow: { flex: 1 },
  off: { opacity: 0.45 },
  secondary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1.5, borderColor: '#d6dcf2', borderRadius: 14, paddingVertical: 13, paddingHorizontal: 16 },
  secondaryText: { color: BALKINA, fontSize: 15, fontWeight: '700' },
});
