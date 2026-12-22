import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, radius, space } from './theme';

/** A full screen with safe-area padding and, optionally, pull to refresh. */
export function Screen({
  children,
  onRefresh,
  refreshing = false,
}: {
  children: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        {...(onRefresh
          ? { refreshControl: <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> }
          : {})}
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Body({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && styles.muted]}>{children}</Text>;
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

type ButtonVariant = 'primary' | 'checkin' | 'checkout' | 'secondary';

/**
 * A button big enough to hit with a thumb in a hurry. The punch buttons are 64 high,
 * like the website's (punchState.ts, §3.3).
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  busy = false,
  tall = false,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  tall?: boolean;
}) {
  const fill = {
    primary: colors.brand,
    checkin: colors.checkin,
    checkout: colors.checkout,
    secondary: colors.surface,
  }[variant];
  const ink = variant === 'secondary' ? colors.ink : colors.onFill;
  const inert = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inert, busy }}
      onPress={inert ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: fill, minHeight: tall ? 64 : 48, opacity: inert ? 0.5 : pressed ? 0.85 : 1 },
        variant === 'secondary' && styles.buttonOutline,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={ink} />
      ) : (
        <Text style={[styles.buttonLabel, { color: ink, fontSize: tall ? 20 : 16 }]}>{label}</Text>
      )}
    </Pressable>
  );
}

/** A coloured note: what went wrong, or what just happened. */
export function Banner({
  tone,
  children,
}: {
  tone: 'error' | 'success' | 'info' | 'warn';
  children: ReactNode;
}) {
  const ink = { error: colors.absent, success: colors.present, info: colors.brand, warn: colors.warn }[
    tone
  ];
  return (
    <View style={[styles.banner, { borderColor: ink }]}>
      <Text style={[styles.body, { color: ink }]}>{children}</Text>
    </View>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.ink3} style={styles.input} {...input} />
    </View>
  );
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.body, styles.muted]}>{label}</Text>
      <Text style={[styles.body, styles.rowValue]}>{value}</Text>
    </View>
  );
}

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color={colors.brand} />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.canvas },
  scroll: { padding: space.lg, gap: space.lg, flexGrow: 1 },
  title: { fontSize: 24, fontWeight: '700', color: colors.ink },
  body: { fontSize: 16, lineHeight: 22, color: colors.ink },
  muted: { color: colors.ink2 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  button: {
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.lg,
  },
  buttonOutline: { borderWidth: 1, borderColor: colors.line },
  buttonLabel: { fontWeight: '700', letterSpacing: 0.5 },
  banner: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    backgroundColor: colors.surface,
  },
  field: { gap: space.xs },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink2 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  rowValue: { flexShrink: 1, textAlign: 'right', fontWeight: '600' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.canvas },
});
