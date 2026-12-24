import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Svg, { Circle, Path } from 'react-native-svg';
import { colors } from './theme';

const CYCLE_MS = 1800;

/** While the app opens (the session is read back). Option A of the opening animation. */
export function Opening() {
  return (
    <View style={styles.page} accessible accessibilityRole="progressbar" accessibilityLabel="Opening">
      <StatusBar style="light" />
      <PinDrop />
    </View>
  );
}

/**
 * A gold pin drops onto its spot and the office area ripples out from it: the opening, and
 * every page while it loads. A still pin when the phone asks for less motion.
 */
export function PinDrop() {
  const t = useRef(new Animated.Value(0)).current;
  const [still, setStill] = useState(false);

  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null;
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!alive) return;
      if (reduce) return setStill(true);
      loop = Animated.loop(Animated.timing(t, { toValue: 1, duration: CYCLE_MS, easing: Easing.linear, useNativeDriver: true }));
      loop.start();
    });
    return () => {
      alive = false;
      loop?.stop();
    };
  }, [t]);

  const drop = still
    ? {}
    : {
        opacity: t.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 1, 1] }),
        transform: [{ translateY: t.interpolate({ inputRange: [0, 0.28, 0.36, 0.44, 1], outputRange: [-44, 0, -7, 0, 0] }) }],
      };
  const ripple = (start: number, end: number) => ({
    opacity: t.interpolate({ inputRange: [0, start, start + 0.04, 1], outputRange: [0, 0, 0.8, 0] }),
    transform: [{ scale: t.interpolate({ inputRange: [0, start, start + 0.04, 1], outputRange: [0.3, 0.3, 0.4, end] }) }],
  });

  return (
    <View style={styles.box}>
      {still ? null : (
        <>
          <Animated.View style={[styles.ring, { borderColor: colors.brand }, ripple(0.26, 2.4)]} />
          <Animated.View style={[styles.ring, { borderColor: colors.navActive }, ripple(0.4, 2)]} />
        </>
      )}
      <Animated.View style={[styles.pin, drop]}>
        <Svg width={56} height={72} viewBox="0 0 24 31">
          <Path d="M12 0C5.4 0 0 5.2 0 11.7 0 20.5 12 31 12 31s12-10.5 12-19.3C24 5.2 18.6 0 12 0z" fill={colors.brand} />
          <Circle cx={12} cy={11.5} r={4.5} fill={colors.nav} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.nav, alignItems: 'center', justifyContent: 'center' },
  box: { width: 120, height: 120 },
  ring: { position: 'absolute', left: 36, top: 84, width: 48, height: 16, borderRadius: 8, borderWidth: 2 },
  pin: { position: 'absolute', left: 32, top: 20 },
});
