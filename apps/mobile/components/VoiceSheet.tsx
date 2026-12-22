import React from 'react';
import { loadAudio } from '@/lib/voice';
import VoiceSheetBody, { type VoiceSheetProps } from './VoiceSheetBody';

/**
 * The voice overlay of the home screen: it listens as soon as it opens, shows what it heard and
 * sends it only when the user taps Send. Mounted only while open, so the recorder exists only then;
 * renders nothing when this build has no audio module.
 */
export default function VoiceSheet({ visible, ...rest }: VoiceSheetProps & { visible: boolean }) {
  const audio = loadAudio();
  if (!audio || !visible) return null;
  return <VoiceSheetBody audio={audio} {...rest} />;
}
