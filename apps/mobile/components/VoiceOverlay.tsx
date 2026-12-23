import React from 'react';
import { loadAudio } from '@/lib/voice';
import VoiceOverlayBody, { type VoiceOverlayProps } from './VoiceOverlayBody';

/**
 * The full-screen voice overlay of the home screen. It listens as soon as it opens and closes by
 * handing the heard text to the screen, which puts it in the chat field. Mounted only while open,
 * so the recorder exists only then; renders nothing when this build has no audio module.
 */
export default function VoiceOverlay({ visible, ...rest }: VoiceOverlayProps & { visible: boolean }) {
  const audio = loadAudio();
  if (!audio || !visible) return null;
  return <VoiceOverlayBody audio={audio} {...rest} />;
}
