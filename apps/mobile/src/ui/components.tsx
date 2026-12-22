import { createContext, useContext, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from './icons';
import { alpha, colors, fonts, radius, space } from './theme';

/**
 * True inside the signed-in shell (app/(tabs)/_layout.tsx), where the navy header has
 * already taken the top of the screen. A screen there draws the website's light sheet
 * with rounded top corners over the navy; outside it (sign-in, waiting for approval) a
 * screen keeps its own safe-area padding.
 */
export const InShell = createContext(false);

/** A full screen with, optionally, pull to refresh. */
export function Screen({
  children,
  onRefresh,
  refreshing = false,
}: {
  children: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const inShell = useContext(InShell);
  const scroll = (
    <ScrollView
      style={inShell ? styles.sheet : styles.plain}
      contentContainerStyle={[styles.scroll, inShell && styles.scrollInShell]}
      keyboardShouldPersistTaps="handled"
      {...(onRefresh
        ? {
            refreshControl: (
              <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.brand]} />
            ),
          }
        : {})}
    >
      {children}
    </ScrollView>
  );
  if (inShell) return <View style={styles.shellBack}>{scroll}</View>;
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      {scroll}
    </SafeAreaView>
  );
}

/** A screen's own heading, as the website sets one: condensed, upper case, brand ink. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.pageTitle}>{children}</Text>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function Body({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && styles.muted]}>{children}</Text>;
}

/** The small grey line under a heading or a figure. */
export function Small({ children, color }: { children: ReactNode; color?: string }) {
  return <Text style={[styles.small, color ? { color } : null]}>{children}</Text>;
}

/** "WORKING DAYS": the website's mono, upper-case label. */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <Text style={styles.eyebrow}>{children}</Text>;
}

/**
 * A card, as the website draws one: a pale panel with a thin edge. With a title, the
 * title is set in the display face, in capitals, with a rule beneath it.
 */
export function Card({
  children,
  title,
  style,
}: {
  children: ReactNode;
  title?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.card, style]}>
      {title ? (
        <View style={styles.cardHead}>
          <Text style={styles.cardTitle}>{title}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

type ButtonVariant = 'primary' | 'checkin' | 'checkout' | 'danger' | 'secondary';

const FILL: Record<ButtonVariant, { fill: string; ring: string; ink: string }> = {
  primary: { fill: colors.brand, ring: '#7599BF', ink: colors.onFill },
  checkin: { fill: colors.checkin, ring: '#5A7299', ink: colors.onFill },
  checkout: { fill: colors.checkout, ring: '#9A6461', ink: colors.onFill },
  danger: { fill: colors.danger, ring: '#D49A96', ink: colors.onFill },
  secondary: { fill: colors.raised, ring: colors.line, ink: colors.ink },
};

/**
 * The website's button: a pill with a lighter ring. At least 48 high, so it can be hit
 * with a thumb in a hurry.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  busy = false,
  tall = false,
  fit = false,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  tall?: boolean;
  /** As wide as its label, like the website's "Request leave", instead of full width. */
  fit?: boolean;
}) {
  const look = FILL[variant];
  const inert = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inert, busy }}
      onPress={inert ? undefined : onPress}
      style={({ pressed }) => [
        styles.button,
        fit && styles.buttonFit,
        {
          backgroundColor: look.fill,
          borderColor: look.ring,
          minHeight: tall ? 60 : 48,
          opacity: inert ? 0.5 : pressed ? 0.85 : 1,
        },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={look.ink} />
      ) : (
        <Text style={[styles.buttonLabel, { color: look.ink, fontSize: tall ? 18 : 16 }]}>{label}</Text>
      )}
    </Pressable>
  );
}

/** A plain link in brand ink. */
export function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="link" onPress={onPress} hitSlop={8}>
      <Text style={styles.link}>{label}</Text>
    </Pressable>
  );
}

/**
 * A coloured note, as the website writes one: a thick bar down the left and a pale wash
 * of the same colour behind the words.
 */
export function Banner({
  tone,
  children,
}: {
  tone: 'error' | 'success' | 'info' | 'warn';
  children: ReactNode;
}) {
  const tones: Record<typeof tone, [string, string]> = {
    error: [colors.absent, colors.absentSoft],
    success: [colors.present, colors.presentSoft],
    info: [colors.brandInk, colors.brand],
    warn: [colors.warn, colors.warnSoft],
  };
  const [ink, wash] = tones[tone];
  return (
    <View style={[styles.banner, { borderLeftColor: ink, backgroundColor: alpha(wash, 0.14) }]}>
      <Text style={[styles.body, { color: ink }]}>{children}</Text>
    </View>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Eyebrow>{label}</Eyebrow>
      <TextInput placeholderTextColor={colors.ink3} style={styles.input} {...input} />
    </View>
  );
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.body, styles.rowLabel]}>{label}</Text>
      <Text style={[styles.body, styles.rowValue]}>{value}</Text>
    </View>
  );
}

/** "● P Present": a day's status, in its own colour. */
export function StatusChip({ letter, label, ink, wash }: { letter?: string; label: string; ink: string; wash: string }) {
  return (
    <View style={[styles.chip, { backgroundColor: alpha(wash, 0.16), borderColor: alpha(wash, 0.5) }]}>
      <View style={[styles.chipDot, { backgroundColor: ink }]} />
      <Text style={[styles.chipText, { color: ink }]}>
        {letter ? `${letter}  ` : ''}
        {label}
      </Text>
    </View>
  );
}

/** ‹ December 2026 ›, with a way back to this month. */
export function MonthSwitcher({
  month,
  current,
  onChange,
}: {
  /** 'YYYY-MM' shown. */
  month: string;
  /** 'YYYY-MM' today. */
  current: string;
  onChange: (month: string) => void;
}) {
  return (
    <View style={styles.monthBar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous month"
        onPress={() => onChange(shiftMonth(month, -1))}
        style={styles.monthNav}
      >
        <Icon name="chevronLeft" color={colors.ink} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to this month"
        onPress={() => onChange(current)}
        style={styles.monthLabelBox}
      >
        <Text style={styles.monthLabel}>{monthName(month)}</Text>
        {month !== current ? <Text style={styles.monthBack}>Back to this month</Text> : null}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next month"
        disabled={month >= current}
        onPress={() => onChange(shiftMonth(month, 1))}
        style={[styles.monthNav, month >= current && styles.monthNavOff]}
      >
        <Icon name="chevronRight" color={colors.ink} />
      </Pressable>
    </View>
  );
}

/** 'YYYY-MM' → 'December 2026'. */
export function monthName(month: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

export function shiftMonth(month: string, by: number): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 7);
}

/** Who made Vision: on the sign-in screen and at the foot of the menu. */
export function Credits({ onDark = false }: { onDark?: boolean }) {
  const ink = onDark ? colors.navMuted : colors.ink3;
  return (
    <View style={styles.credits}>
      <Text style={[styles.creditLine, { color: ink }]}>By Anoop Kumar</Text>
      <Text style={[styles.creditLine, { color: ink }]}>By JB Crownstone PVT LTD</Text>
    </View>
  );
}

export function Loading() {
  const inShell = useContext(InShell);
  return (
    <View style={inShell ? styles.shellBack : styles.centerPlain}>
      <View style={[styles.center, inShell && styles.sheet]}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Navy behind the status bar, as in the shell, so its white icons read on every screen.
  safe: { flex: 1, backgroundColor: colors.nav },
  plain: { flex: 1, backgroundColor: colors.canvas },
  shellBack: { flex: 1, backgroundColor: colors.nav },
  sheet: {
    flex: 1,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  scroll: { padding: space.lg, gap: space.lg, flexGrow: 1 },
  // Room under the last card for the Live disc, which rises out of the tab bar.
  scrollInShell: { paddingTop: space.xl, paddingHorizontal: 18, paddingBottom: 56 },
  pageTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 28,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
  },
  title: { fontFamily: fonts.displaySemi, fontSize: 26, color: colors.brandInk },
  body: { fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: colors.ink },
  muted: { color: colors.ink2 },
  small: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19, color: colors.ink3 },
  eyebrow: {
    fontFamily: fonts.mono,
    fontSize: 12,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: colors.ink3,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 20,
    gap: space.md,
    borderWidth: 1,
    borderColor: colors.cardLine,
  },
  cardHead: {
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    paddingBottom: space.md,
    marginBottom: space.xs,
  },
  cardTitle: {
    fontFamily: fonts.displaySemi,
    fontSize: 18,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
  },
  button: {
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  buttonFit: { alignSelf: 'flex-start' },
  buttonLabel: { fontFamily: fonts.bodyBold, letterSpacing: 0.2 },
  link: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.brandInk, paddingVertical: space.xs },
  banner: {
    borderLeftWidth: 4,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  field: { gap: 6 },
  input: {
    minHeight: 50,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontFamily: fonts.body,
    fontSize: 17,
    color: colors.ink,
    backgroundColor: colors.raised,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md },
  rowLabel: { color: colors.ink3 },
  rowValue: { flexShrink: 1, textAlign: 'right', fontFamily: fonts.bodyMedium },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { fontFamily: fonts.bodyMedium, fontSize: 14 },
  monthBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  monthNav: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthNavOff: { opacity: 0.4 },
  monthLabelBox: { flex: 1, alignItems: 'center' },
  monthLabel: { fontFamily: fonts.displayBold, fontSize: 24, color: colors.brandInk, textTransform: 'uppercase' },
  monthBack: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.brandInk },
  credits: { alignItems: 'center', gap: 2, paddingVertical: space.sm },
  creditLine: { fontFamily: fonts.bodyMedium, fontSize: 13, letterSpacing: 0.3 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centerPlain: { flex: 1, backgroundColor: colors.canvas },
});
