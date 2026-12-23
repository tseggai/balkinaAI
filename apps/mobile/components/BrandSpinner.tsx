import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';

const BALKINA = '#6B7FC4';

/** The app's loader: a ring in the brand colour with one darker arc going round. */
export default function BrandSpinner({ size = 28, stroke = 3 }: { size?: number; stroke?: number }) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [turn]);
  return (
    <Animated.View
      accessibilityLabel="Loading"
      style={[styles.ring, { width: size, height: size, borderRadius: size / 2, borderWidth: stroke, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}
    />
  );
}

const styles = StyleSheet.create({
  ring: { borderColor: 'rgba(107,127,196,0.2)', borderTopColor: BALKINA },
});
