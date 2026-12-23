import React from 'react';
import { StyleSheet, View } from 'react-native';
import type * as ExpoBlur from 'expo-blur';

let blur: typeof ExpoBlur | null | undefined;

/** expo-blur when this build has it; older builds fall back to a plain veil. */
function loadBlur(): typeof ExpoBlur | null {
  if (blur !== undefined) return blur;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo-blur') as typeof ExpoBlur;
    blur = mod.BlurView ? mod : null;
  } catch {
    blur = null;
  }
  return blur;
}

/** The screen behind a full-screen overlay: blurred and washed out, so the overlay's few elements stand alone. */
export default function SoftBackdrop() {
  const mod = loadBlur();
  if (!mod) return <View style={[StyleSheet.absoluteFill, styles.plain]} />;
  const { BlurView } = mod;
  return (
    <>
      <BlurView style={StyleSheet.absoluteFill} intensity={38} tint="light" />
      <View style={[StyleSheet.absoluteFill, styles.veil]} />
    </>
  );
}

const styles = StyleSheet.create({
  veil: { backgroundColor: 'rgba(255,255,255,0.66)' },
  plain: { backgroundColor: 'rgba(255,255,255,0.94)' },
});
