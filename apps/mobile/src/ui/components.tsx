import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type HostInstance,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { Icon } from './icons';
import { PinDrop } from './Opening';
import { alpha, colors, fonts, space } from './theme';

/**
 * True inside the signed-in shell (app/(tabs)/_layout.tsx), where the gold header has
 * already taken the top of the screen. A screen there draws the website's light sheet
 * with rounded top corners over the gold; outside it (sign-in, waiting for approval) a
 * screen keeps its own safe-area padding.
 */
export const InShell = createContext(false);

/** The darker gold wave across the right of the header, filling whatever it is put in. */
export function BarWave() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Path d="M56 100C68 88 71 62 82 54S95 50 100 38V100Z" fill={colors.barWave} />
      </Svg>
    </View>
  );
}

/** The wave carried on behind the sheet's rounded right corner, so the header has no seam. */
function CornerWave() {
  return <View pointerEvents="none" style={styles.cornerWave} />;
}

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
  const back = useRef<HostInstance>(null);
  const [top, setTop] = useState(0);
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
  /*
   * Room for the keyboard. The app is drawn edge to edge (target SDK 36), where Android
   * no longer shrinks the window for it, so a field low on the page (Leave's reason) sat
   * under the keys. The padding shrinks the list and Android scrolls the field into view.
   * The view measures itself from its parent, so in the shell it needs the header's height
   * as an offset, or it pads too little and Send request stays under the keys.
   */
  const lifted = (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={styles.grow}>
      {scroll}
    </KeyboardAvoidingView>
  );
  if (inShell) {
    return (
      <View
        ref={back}
        style={styles.shellBack}
        onLayout={() => back.current?.measureInWindow((_x, y) => setTop(y))}
      >
        <CornerWave />
        {lifted}
      </View>
    );
  }
  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      {lifted}
    </SafeAreaView>
  );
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

/**
 * A card: an ivory panel with a thin gold-grey edge. With a title, the title is a small
 * gold label in capitals, as a grouped list's section heading is on an iPhone.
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

type ButtonVariant = 'primary' | 'secondary' | 'neutral' | 'danger';

/**
 * The Golden kit (canvas, "Buttons"): one filled gold button per screen, a gold-tinted one
 * for a second action, a neutral one to back out, and red words on a card for a risky one.
 */
const FILL: Record<ButtonVariant, { fill: string; ring: string; ink: string }> = {
  primary: { fill: colors.brand, ring: colors.brand, ink: colors.onBrand },
  secondary: { fill: colors.brandWash, ring: colors.brandWash, ink: colors.brandInk },
  neutral: { fill: colors.hairline, ring: colors.hairline, ink: colors.ink },
  danger: { fill: colors.surface, ring: colors.cardLine, ink: colors.absent },
};

/** A button, 50 high (60 tall): big enough to hit with a thumb in a hurry. */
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
        disabled
          ? { backgroundColor: colors.inert, borderColor: colors.inert }
          : { backgroundColor: look.fill, borderColor: look.ring, opacity: pressed ? 0.85 : 1 },
        { minHeight: tall ? 60 : 50 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={look.ink} />
      ) : (
        <Text style={[styles.buttonLabel, { color: disabled ? colors.ink2 : look.ink, fontSize: tall ? 18 : 17 }]}>{label}</Text>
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
 * A coloured note: a rounded box with a pale wash of its colour behind the words. It is a
 * live region, so TalkBack reads a punch result or an error out as soon as it appears.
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
  // Colour never alone: each kind of note has its own mark.
  const mark = ({ error: 'close', success: 'check', info: 'info', warn: 'alert' } as const)[tone];
  return (
    <View
      accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'}
      style={[styles.banner, { backgroundColor: alpha(wash, 0.2) }]}
    >
      <Icon name={mark} size={20} color={ink} strokeWidth={2} />
      <Text style={[styles.bannerText, { color: ink }]}>{children}</Text>
    </View>
  );
}

/** A labelled text box; a gold ring while you type in it. */
export function Field({ label, onFocus, onBlur, style, ...input }: { label: string } & TextInputProps) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.ink3}
        style={[styles.input, input.multiline && styles.inputMulti, focused && styles.inputFocused, style]}
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
        {...input}
      />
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

/** Who makes Vision: the company that owns it, then its developer. */
export function Credits() {
  return (
    <View style={styles.credits}>
      <Text style={styles.creditCompany}>JB Crownstone PVT LTD</Text>
      <Text style={styles.creditLine}>Developed by Anoop Kumar</Text>
    </View>
  );
}

/** A small capital heading above a group, as a grouped list's section heading. */
export function Section({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.section}>
      {children}
    </Text>
  );
}

/** Rows inside one card, divided by hairlines. */
export function Group({ children }: { children: ReactNode }) {
  return <View style={styles.group}>{children}</View>;
}

/** A row in a Group: a name and its value, or a tappable row with a chevron. */
export function ListRow({
  label,
  value,
  valueColor,
  color,
  icon,
  onPress,
  last = false,
}: {
  label: string;
  value?: string;
  valueColor?: string;
  color?: string;
  icon?: Parameters<typeof Icon>[0]['name'];
  onPress?: () => void;
  last?: boolean;
}) {
  const body = (
    <>
      {icon ? (
        <View style={styles.listIcon}>
          <Icon name={icon} size={17} color={colors.navActive} strokeWidth={1.9} />
        </View>
      ) : null}
      <Text style={[styles.listLabel, color ? { color } : null]}>{label}</Text>
      {value !== undefined ? (
        <Text style={[onPress ? styles.listTrail : styles.listValue, valueColor ? { color: valueColor } : null]}>{value}</Text>
      ) : null}
      {onPress ? <Icon name="chevronRight" size={16} color={colors.ink2} /> : null}
      {/* Inset: the line starts where the words start. */}
      {last ? null : <View style={[styles.listSep, { left: icon ? 58 : 16 }]} />}
    </>
  );
  const style = [styles.listRow];
  if (!onPress) return <View style={style}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [...style, pressed && { backgroundColor: colors.hairline }]}
    >
      {body}
    </Pressable>
  );
}

/** Two choices in one control: List / Calendar. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <View accessibilityRole="tablist" style={styles.segments}>
      {options.map((option) => {
        const on = option.key === value;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(option.key)}
            hitSlop={{ top: 8, bottom: 8 }}
            style={[styles.segment, on && styles.segmentOn]}
          >
            <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Loading() {
  const inShell = useContext(InShell);
  return (
    <View style={inShell ? styles.shellBack : styles.centerPlain}>
      {inShell ? <CornerWave /> : null}
      <View
        style={[styles.center, inShell && styles.sheet]}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Loading"
      >
        <PinDrop />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Gold behind the status bar, as in the shell, so its dark icons read on every screen.
  safe: { flex: 1, backgroundColor: colors.bar },
  plain: { flex: 1, backgroundColor: colors.canvas },
  shellBack: { flex: 1, backgroundColor: colors.bar },
  cornerWave: { position: 'absolute', top: 0, right: 0, width: 24, height: 24, backgroundColor: colors.barWave },
  sheet: {
    flex: 1,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  scroll: { padding: space.lg, gap: space.md, flexGrow: 1 },
  // Room under the last card for the Live disc, which rises out of the tab bar.
  scrollInShell: { paddingTop: space.md, paddingHorizontal: space.md, paddingBottom: 40, gap: 10 },
  title: { fontFamily: fonts.displayBold, fontSize: 26, letterSpacing: -0.4, color: colors.ink },
  body: { fontFamily: fonts.body, fontSize: 16, lineHeight: 22, color: colors.ink },
  muted: { color: colors.ink2 },
  small: { fontFamily: fonts.body, fontSize: 14, lineHeight: 19, color: colors.ink3 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    padding: 16,
    gap: 10,
    borderWidth: 1,
    borderColor: colors.cardLine,
  },
  cardHead: { marginBottom: -space.xs },
  cardTitle: {
    fontFamily: fonts.bodySemi,
    fontSize: 13,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
  },
  button: {
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  buttonFit: { alignSelf: 'flex-start' },
  buttonLabel: { fontFamily: fonts.bodySemi, letterSpacing: -0.1 },
  link: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.brandInk, paddingVertical: space.xs },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: { flex: 1, fontFamily: fonts.bodySemi, fontSize: 15, lineHeight: 20 },
  field: { gap: 6 },
  fieldLabel: { fontFamily: fonts.bodySemi, fontSize: 13, lineHeight: 18, color: colors.ink2, marginHorizontal: 4 },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    fontFamily: fonts.body,
    fontSize: 17,
    color: colors.ink,
    backgroundColor: colors.raised,
  },
  inputMulti: { minHeight: 88, paddingTop: 12, textAlignVertical: 'top' },
  // Two-point ring, one point less padding: the words don't move.
  inputFocused: { borderWidth: 2, borderColor: colors.brand, paddingHorizontal: 13 },
  monthBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  monthNav: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.cardLine,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthNavOff: { opacity: 0.4 },
  monthLabelBox: { flex: 1, alignItems: 'center' },
  monthLabel: { fontFamily: fonts.bodyBold, fontSize: 17, letterSpacing: -0.2, color: colors.ink },
  credits: { alignItems: 'center', gap: 2, paddingVertical: space.sm },
  creditCompany: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.ink2 },
  creditLine: { fontFamily: fonts.body, fontSize: 12, color: colors.ink3 },
  section: {
    fontFamily: fonts.bodySemi,
    fontSize: 13,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.ink2,
    marginHorizontal: 16,
    marginBottom: -4,
  },
  group: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingLeft: 16, paddingRight: 14 },
  listSep: { position: 'absolute', right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.cardLine },
  listIcon: { width: 30, height: 30, borderRadius: 8, backgroundColor: colors.nav, alignItems: 'center', justifyContent: 'center' },
  // Never squeezed below a third of the row: a long value wraps instead.
  listLabel: { flexGrow: 1, flexShrink: 1, minWidth: '35%', fontFamily: fonts.body, fontSize: 17, color: colors.ink, paddingVertical: 12 },
  listValue: { flexShrink: 1, textAlign: 'right', fontFamily: fonts.body, fontSize: 17, color: colors.ink2 },
  listTrail: { fontFamily: fonts.body, fontSize: 17, color: colors.ink2 },
  segments: { flexDirection: 'row', gap: 2, padding: 2, borderRadius: 9, backgroundColor: colors.hairline },
  segment: { flex: 1, minHeight: 28, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: colors.raised, elevation: 2 },
  segmentText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.ink2 },
  segmentTextOn: { fontFamily: fonts.bodySemi, color: colors.ink },
  grow: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  centerPlain: { flex: 1, backgroundColor: colors.canvas },
});
