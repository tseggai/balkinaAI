import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Linking, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MAX_VOICE_SECONDS, transcribeRecording, type ExpoAudio } from '@/lib/voice';
import { LANDING_FIELD, type Frame } from '@/lib/landingField';
import BrandSpinner from './BrandSpinner';
import SoftBackdrop from './SoftBackdrop';

const BALKINA = '#6B7FC4';
const RED = '#EF4444';
const HALO = 116;
const MIC = 88;

export interface VoiceOverlayProps {
  /** Where the home screen's microphone sits, so this one covers it exactly. */
  micFrame: Frame | null;
  /** Where the home screen's chat field sits: Done and the waiting field take its place and size. */
  fieldFrame: Frame | null;
  /** Phrases shown while listening, as a hint of what to say. */
  examples: string[];
  /** Leave without a transcript. */
  onClose: () => void;
  /** The recording was transcribed: the screen puts the text in its chat field. */
  onTranscript: (text: string) => void;
}

type Phase = 'starting' | 'recording' | 'transcribing' | 'error';

/**
 * The open voice overlay. The home screen blurs behind it; the microphone and the bottom control
 * stay exactly where the home screen has its microphone and chat field, so nothing jumps when it
 * opens or closes.
 */
export default function VoiceOverlayBody({ audio, micFrame, fieldFrame, examples, onClose, onTranscript }: VoiceOverlayProps & { audio: ExpoAudio }) {
  // Speech does not need stereo or a high bitrate; this keeps a one-minute message near half a megabyte.
  const recorder = audio.useAudioRecorder({ ...audio.RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, bitRate: 64000 });
  const state = audio.useAudioRecorderState(recorder, 250);
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('starting');
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const working = useRef(false);
  const recording = useRef(false);
  const opened = useRef(false);
  const pulse = useRef(new Animated.Value(0)).current;
  const seconds = Math.min(Math.floor((state.durationMillis ?? 0) / 1000), MAX_VOICE_SECONDS);
  recording.current = state.isRecording;

  const screen = Dimensions.get('window');
  const mic: Frame = micFrame ?? { x: (screen.width - HALO) / 2, y: screen.height * 0.4, width: HALO, height: HALO };
  const field: Frame = fieldFrame ?? { x: 12, y: screen.height - 170, width: screen.width - 24, height: LANDING_FIELD.minHeight };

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
      onTranscript(result.text);
    } catch {
      setError('Could not finish the recording. Please try again.');
      setPhase('error');
    } finally {
      working.current = false;
    }
  }, [audio, recorder, onTranscript]);

  /** Leave without a transcript: a recording in progress is thrown away. */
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
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1500, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [phase, pulse]);

  const status = phase === 'recording' ? 'Listening…' : phase === 'transcribing' ? 'Transcribing…' : phase === 'starting' ? 'Getting ready…' : '';
  const onMic = phase === 'recording' ? () => { void finish(); } : phase === 'error' && !denied ? () => { void begin(); } : undefined;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={styles.fill}>
        <SoftBackdrop />

        <TouchableOpacity style={[styles.close, { top: insets.top + 6 }]} onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
          <Ionicons name="close" size={22} color="#374151" />
        </TouchableOpacity>

        {/* The microphone, on top of the home screen's own */}
        <View style={[styles.micBox, { left: mic.x, top: mic.y, width: mic.width, height: mic.height }]}>
          {phase === 'recording' ? (
            <Animated.View
              style={[styles.pulse, { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.4, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.75] }) }] }]}
            />
          ) : null}
          {phase === 'transcribing' || phase === 'starting' ? <View style={styles.spinner}><BrandSpinner size={HALO - 6} stroke={3} /></View> : <View style={styles.halo} />}
          <TouchableOpacity
            style={[styles.mic, (phase === 'transcribing' || phase === 'starting') && styles.micWaiting]}
            onPress={onMic}
            disabled={!onMic}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={phase === 'recording' ? 'Stop recording' : phase === 'error' ? 'Try again' : 'Microphone'}
          >
            <Ionicons name="mic" size={38} color="#fff" />
          </TouchableOpacity>
        </View>

        {/* What is happening, right under the microphone */}
        <View style={[styles.under, { top: mic.y + mic.height + 12 }]} pointerEvents="none">
          {status ? <Text style={styles.status}>{status}</Text> : null}
          {phase === 'recording' ? (
            <View style={styles.timerRow}>
              <View style={styles.dot} />
              <Text style={styles.timer}>{`0:${String(seconds).padStart(2, '0')}`}</Text>
            </View>
          ) : null}
          {phase === 'recording' && examples.length > 0 ? (
            <View style={styles.hints}>
              <Text style={styles.hintLead}>Try saying</Text>
              {examples.slice(0, 2).map((e) => <Text key={e} style={styles.hint}>{`“${e}”`}</Text>)}
            </View>
          ) : null}
          {phase === 'error' ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        {/* The bottom control, in the chat field's place and size */}
        <View style={[styles.bottom, { left: field.x, top: field.y, width: field.width, height: field.height }]}>
          {phase === 'recording' ? (
            <TouchableOpacity style={[styles.slot, styles.done]} onPress={() => { void finish(); }} activeOpacity={0.85} accessibilityRole="button">
              <Ionicons name="checkmark" size={20} color="#fff" />
              <Text style={styles.doneText}>Done</Text>
            </TouchableOpacity>
          ) : null}
          {phase === 'transcribing' || phase === 'starting' ? (
            <View style={[styles.slot, styles.field]} accessibilityLabel={phase === 'transcribing' ? 'Your words will appear here' : undefined}>
              <Text style={styles.placeholder} numberOfLines={1}>{phase === 'transcribing' ? 'Your words will appear here…' : ''}</Text>
              <View style={styles.send}><Ionicons name="send" size={18} color="#fff" /></View>
            </View>
          ) : null}
          {phase === 'error' ? (
            <View style={styles.choices}>
              <TouchableOpacity style={[styles.slot, styles.choice, styles.outline]} onPress={close} activeOpacity={0.8} accessibilityRole="button">
                <Text style={styles.outlineText}>Type instead</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.slot, styles.choice, styles.done]}
                onPress={denied ? () => { void Linking.openSettings(); } : () => { void begin(); }}
                activeOpacity={0.85}
                accessibilityRole="button"
              >
                <Text style={styles.doneText}>{denied ? 'Open Settings' : 'Try again'}</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  close: { position: 'absolute', right: 16, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.9)', borderWidth: 1, borderColor: '#e5e7eb', zIndex: 2 },
  micBox: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  halo: { position: 'absolute', width: HALO, height: HALO, borderRadius: HALO / 2, backgroundColor: 'rgba(107,127,196,0.13)' },
  pulse: { position: 'absolute', width: MIC, height: MIC, borderRadius: MIC / 2, backgroundColor: BALKINA },
  spinner: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  mic: { width: MIC, height: MIC, borderRadius: MIC / 2, backgroundColor: BALKINA, alignItems: 'center', justifyContent: 'center', shadowColor: '#4F5FA8', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  micWaiting: { opacity: 0.55, shadowOpacity: 0 },
  under: { position: 'absolute', left: 24, right: 24, alignItems: 'center' },
  status: { fontSize: 12, fontWeight: '500', color: '#6b7280', letterSpacing: 1.6, textTransform: 'uppercase' },
  timerRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: RED },
  timer: { fontSize: 17, fontWeight: '600', color: '#111827', fontVariant: ['tabular-nums'] },
  hints: { alignItems: 'center', marginTop: 22 },
  hintLead: { fontSize: 11, fontWeight: '600', color: '#9ca3af', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 6 },
  hint: { fontSize: 15, color: '#4b5563', textAlign: 'center', marginTop: 2 },
  error: { fontSize: 15, lineHeight: 22, color: '#374151', textAlign: 'center', marginTop: 4 },
  bottom: { position: 'absolute' },
  slot: { flex: 1, borderRadius: LANDING_FIELD.radius, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  done: { backgroundColor: BALKINA, gap: 8 },
  doneText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  field: { backgroundColor: LANDING_FIELD.background, justifyContent: 'flex-start', paddingLeft: LANDING_FIELD.paddingHorizontal },
  placeholder: { flex: 1, fontSize: LANDING_FIELD.fontSize, color: '#9ca3af' },
  send: { width: LANDING_FIELD.send, height: LANDING_FIELD.send, borderRadius: LANDING_FIELD.send / 2, marginRight: LANDING_FIELD.sendInset, backgroundColor: BALKINA, opacity: 0.5, alignItems: 'center', justifyContent: 'center' },
  choices: { flex: 1, flexDirection: 'row', gap: 10 },
  choice: { flex: 1 },
  outline: { backgroundColor: '#fff', borderWidth: 1.5, borderColor: '#d6dcf2' },
  outlineText: { color: BALKINA, fontSize: 16, fontWeight: '700' },
});
