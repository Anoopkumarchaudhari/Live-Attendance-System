import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Image, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { api } from '../api/client';
import { useApiData } from '../api/useApiData';
import { WEB_URL } from '../config';
import type { Notices } from '../notices/types';
import { useSession, useUser } from '../session/SessionContext';
import logoMark from '../../assets/logo.png';
import { Credits } from './components';
import { Icon, type IconName } from './icons';
import { colors, fonts, radius, space } from './theme';

/**
 * THE SHELL: the website's phone layout (apps/web/components/console/AppShell.tsx).
 * A navy header with the VISION mark, the bell, and whose record this is; a navy tab
 * bar with Live raised in the middle, because punching is why staff open the app; and
 * More, which opens the rest as a menu sheet, as the website's does.
 */

const NOTICES_POLL_MS = 60_000;

type ShellData = { notices: Notices | null; reloadNotices: () => void; logo: string | null };
const ShellContext = createContext<ShellData>({ notices: null, reloadNotices: () => {}, logo: null });

/** The bell's count and the Live screen's notices, from one read. */
export function useShellNotices(): ShellData {
  return useContext(ShellContext);
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const notices = useApiData<Notices>('/me/notices');
  const { reload } = notices;
  const logo = useCompanyLogo();
  useEffect(() => {
    const timer = setInterval(() => void reload(), NOTICES_POLL_MS);
    return () => clearInterval(timer);
  }, [reload]);
  const reloadNotices = useCallback(() => void reload(), [reload]);
  const value = useMemo(() => ({ notices: notices.data, reloadNotices, logo }), [notices.data, reloadNotices, logo]);
  return (
    <ShellContext.Provider value={value}>
      {children}
    </ShellContext.Provider>
  );
}

/**
 * The company's own mark beside the person's name. It travels with the website's
 * session (/auth/me, a signed link that expires), so it is read once each time the app
 * opens. No mark, or no signal: the name stands alone, as on the website.
 */
function useCompanyLogo(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ user?: { companyLogoUrl?: string | null } }>('/auth/me')
      .then((me) => {
        if (alive) setUrl(me.user?.companyLogoUrl ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return url;
}

export function AppHeader({ onBell }: { onBell: () => void }) {
  const user = useUser();
  const { notices, logo } = useShellNotices();
  const insets = useSafeAreaInsets();
  const unread = notices?.unread ?? 0;

  return (
    <View style={[styles.header, { paddingTop: insets.top + 14 }]}>
      <View style={styles.headerTop}>
        <View style={styles.brandRow}>
          <Image source={logoMark} style={styles.mark} resizeMode="contain" />
          <Text style={styles.wordmark}>VISION</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
          onPress={onBell}
          hitSlop={6}
          style={({ pressed }) => [styles.bell, pressed && styles.bellPressed]}
        >
          <Icon name="bell" size={18} color={colors.onFill} />
          {unread > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{unread > 9 ? '9+' : unread}</Text>
            </View>
          ) : null}
        </Pressable>
      </View>

      <View style={styles.who}>
        <View style={styles.nameRow}>
          {logo ? <Image source={{ uri: logo }} style={styles.companyLogo} resizeMode="contain" /> : null}
          <Text style={styles.name} numberOfLines={1}>
            {user.name}
          </Text>
        </View>
        <Text style={styles.company} numberOfLines={1}>
          {user.companyName}
        </Text>
      </View>
    </View>
  );
}

/** The tabs in the bar, left to right, around the raised Live disc. */
const LEFT: { route: string; label: string; icon: IconName }[] = [
  { route: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { route: 'attendance', label: 'Attendance', icon: 'attendance' },
];
const RIGHT: { route: string; label: string; icon: IconName }[] = [
  { route: 'payroll', label: 'Payroll', icon: 'salary' },
];
/** Screens reached from More: the More tab reads as current on any of them. */
const IN_MORE = new Set(['rules', 'holidays', 'announcements', 'profile', 'leave', 'auto-checkin']);

export function VisionTabBar({ state, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const [moreOpen, setMoreOpen] = useState(false);
  const current = state.routes[state.index]?.name ?? 'index';
  const go = (name: string) => {
    const route = state.routes.find((item) => item.name === name);
    if (route) navigateToTab(route.key);
  };

  const tab = (item: { route: string; label: string; icon: IconName }) => {
    const active = current === item.route;
    return (
      <Pressable
        key={item.route}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={item.label}
        onPress={() => go(item.route)}
        style={styles.tab}
      >
        <Icon name={item.icon} color={active ? colors.onFill : colors.navIdle} />
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]} numberOfLines={1}>
          {item.label}
        </Text>
      </Pressable>
    );
  };

  const liveActive = current === 'index';
  const moreActive = IN_MORE.has(current);

  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom + 8 }]}>
      {LEFT.map(tab)}
      <View style={styles.discSlot}>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: liveActive }}
          accessibilityLabel="Live: check in and out"
          onPress={() => go('index')}
          style={({ pressed }) => [styles.disc, pressed && styles.discPressed]}
        >
          <View style={styles.discShine} />
          <Icon name="live" size={20} color={colors.onFill} />
          <Text style={styles.discLabel}>Live</Text>
        </Pressable>
      </View>
      {RIGHT.map(tab)}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="More"
        onPress={() => setMoreOpen(true)}
        style={styles.tab}
      >
        <Icon name="more" color={moreActive ? colors.onFill : colors.navIdle} />
        <Text style={[styles.tabLabel, moreActive && styles.tabLabelActive]}>More</Text>
      </Pressable>

      <MoreSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        go={(route) => {
          setMoreOpen(false);
          go(route);
        }}
      />
    </View>
  );
}

const MENU: { route: string; label: string; icon: IconName }[] = [
  { route: 'rules', label: 'Rules', icon: 'rules' },
  { route: 'holidays', label: 'Holidays', icon: 'holidays' },
  { route: 'announcements', label: 'Notifications', icon: 'bell' },
  { route: 'leave', label: 'Leave', icon: 'leave' },
  { route: 'profile', label: 'Profile', icon: 'profile' },
  { route: 'auto-checkin', label: 'Automatic check-in', icon: 'wifi' },
];

/** The website's Menu drawer: the screens that are not tabs, then sign out. */
function MoreSheet({
  open,
  onClose,
  go,
}: {
  open: boolean;
  onClose: () => void;
  go: (route: string) => void;
}) {
  const { signOut } = useSession();
  const insets = useSafeAreaInsets();

  function confirmSignOut() {
    Alert.alert('Sign out of Vision?', 'You will need your email and password to sign in again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () => {
          onClose();
          void signOut();
        },
      },
    ]);
  }

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close the menu" />
      <View style={[styles.menu, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={styles.menuHead}>
          <Text style={styles.menuTitle}>Menu</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={10}>
            <Icon name="close" size={24} color={colors.brandInk} />
          </Pressable>
        </View>

        {MENU.map((item) => (
          <MenuRow key={item.route} icon={item.icon} label={item.label} onPress={() => go(item.route)} />
        ))}
        <MenuRow
          icon="key"
          label="Reset password"
          onPress={() => {
            onClose();
            void Linking.openURL(`${WEB_URL}/forgot-password`);
          }}
        />

        <View style={styles.menuFoot}>
          <Credits />
          <Pressable
            accessibilityRole="button"
            onPress={confirmSignOut}
            style={({ pressed }) => [styles.signOut, pressed && { opacity: 0.85 }]}
          >
            <Text style={styles.signOutText}>SIGN OUT</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function MenuRow({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: colors.brandWash }]}
    >
      <Icon name={icon} size={22} color={colors.ink2} />
      <Text style={styles.menuLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: colors.nav, paddingHorizontal: 18, paddingBottom: 18, gap: 14 },
  headerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  mark: { width: 30, height: 22 },
  wordmark: {
    fontFamily: fonts.displaySemi,
    fontSize: 20,
    letterSpacing: 4.4,
    color: colors.onFill,
  },
  bell: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellPressed: { backgroundColor: 'rgba(255,255,255,0.08)' },
  badge: {
    position: 'absolute',
    right: -6,
    top: -6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: colors.badge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontFamily: fonts.bodyBold, fontSize: 11, color: colors.onFill },
  who: { gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  companyLogo: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.1)' },
  name: {
    flexShrink: 1,
    fontFamily: fonts.displaySemi,
    fontSize: 28,
    letterSpacing: 1.6,
    textTransform: 'uppercase',
    color: colors.onFill,
  },
  company: {
    fontFamily: fonts.body,
    fontSize: 12,
    letterSpacing: 3.4,
    textTransform: 'uppercase',
    color: colors.navMuted,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    backgroundColor: colors.nav,
    paddingTop: 10,
    paddingHorizontal: 6,
  },
  tab: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  tabLabel: { fontFamily: fonts.body, fontSize: 11, letterSpacing: 0.6, color: colors.navIdle },
  tabLabelActive: { fontFamily: fonts.bodyBold, color: colors.onFill },
  discSlot: { width: 76, alignItems: 'center' },
  disc: {
    width: 66,
    height: 66,
    marginTop: -40,
    marginBottom: 4,
    borderRadius: 33,
    borderWidth: 4,
    borderColor: colors.nav,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
    overflow: 'hidden',
    elevation: 8,
  },
  discPressed: { backgroundColor: colors.accentDeep },
  // The website's gloss: a pale wash over the top of the disc.
  discShine: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '45%',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  discLabel: { fontFamily: fonts.bodySemi, fontSize: 10, color: colors.onFill },
  backdrop: { flex: 1, backgroundColor: 'rgba(5,14,37,0.55)' },
  menu: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: space.xl,
    paddingTop: space.xl,
  },
  menuHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: space.lg,
    marginBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    marginHorizontal: -space.xl,
    paddingHorizontal: space.xl,
  },
  menuTitle: { fontFamily: fonts.displayBold, fontSize: 28, color: colors.brandInk },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
    minHeight: 58,
    borderBottomWidth: 1,
    borderBottomColor: colors.cardLine,
    paddingHorizontal: space.xs,
  },
  menuLabel: { fontFamily: fonts.body, fontSize: 17, color: colors.ink },
  menuFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: space.lg,
    gap: space.md,
  },
  signOut: {
    backgroundColor: colors.danger,
    borderColor: '#D49A96',
    borderWidth: 2,
    borderRadius: radius.pill,
    paddingHorizontal: 22,
    minHeight: 48,
    justifyContent: 'center',
  },
  signOutText: { fontFamily: fonts.mono, fontSize: 15, letterSpacing: 2, color: colors.onFill },
});
