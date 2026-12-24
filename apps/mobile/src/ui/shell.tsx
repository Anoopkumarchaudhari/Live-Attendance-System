import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePathname, useRouter } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { api } from '../api/client';
import { useApiData } from '../api/useApiData';
import type { Notices } from '../notices/types';
import { useSession, useUser } from '../session/SessionContext';
import { onConnected } from '../wifi/currentWifi';
import { BarWave, Credits } from './components';
import { Icon, type IconName } from './icons';
import { colors, fonts, space } from './theme';

/**
 * THE SHELL (the Golden look, 1.0.3): a light gold header with the person's photo, name
 * and company on every screen; a light gold tab bar with the gold Live disc raised in the middle,
 * because punching is why staff open the app; and More, which opens the rest as a sheet.
 */

/**
 * Notices are read again every five minutes, give or take a fifth so 100,000 phones don't
 * arrive on the same second, and only while the app is on screen (VIS-004). Coming back
 * to the app reads them at once.
 */
const NOTICES_POLL_MS = 5 * 60_000;

type ShellData = { notices: Notices | null; reloadNotices: () => void; photo: string | null; reloadPhoto: () => void };
const ShellContext = createContext<ShellData>({ notices: null, reloadNotices: () => {}, photo: null, reloadPhoto: () => {} });

/** The bell's count, the Live screen's notices and the person's photo. */
export function useShellNotices(): ShellData {
  return useContext(ShellContext);
}

export function ShellProvider({ children }: { children: ReactNode }) {
  const notices = useApiData<Notices>('/me/notices');
  const { reload } = notices;
  const { photo, reloadPhoto } = useOwnPhoto();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          void reload();
          schedule();
        },
        NOTICES_POLL_MS * (0.8 + Math.random() * 0.4),
      );
    };
    if (AppState.currentState === 'active') schedule();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void reload();
        schedule();
      } else {
        clearTimeout(timer);
      }
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [reload]);
  const reloadNotices = useCallback(() => void reload(), [reload]);
  const value = useMemo(() => ({ notices: notices.data, reloadNotices, photo, reloadPhoto }), [notices.data, reloadNotices, photo, reloadPhoto]);
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

/**
 * The person's own photo beside their name (/me/profile, a signed link that expires), so
 * it is read each time the app opens, again for the full-size view, and once connected when
 * the app opened with no signal. No photo, or no signal: the initials stand in.
 */
function useOwnPhoto(): { photo: string | null; reloadPhoto: () => void } {
  const [url, setUrl] = useState<string | null>(null);
  const missed = useRef(false);
  const reloadPhoto = useCallback(() => {
    missed.current = false;
    api<{ user?: { photoUrl?: string | null } }>('/me/profile')
      .then((me) => setUrl(me.user?.photoUrl ?? null))
      .catch(() => {
        missed.current = true;
      });
  }, []);
  useEffect(() => {
    reloadPhoto();
    return onConnected(() => {
      if (missed.current) reloadPhoto();
    });
  }, [reloadPhoto]);
  return { photo: url, reloadPhoto };
}

/** Signing out always asks first, from More and from Profile. */
export function confirmSignOut(signOut: () => Promise<void>): void {
  Alert.alert('Sign out of Vision?', 'You will need your email and password to sign in again.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
  ]);
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

function Avatar({ size }: { size: number }) {
  const user = useUser();
  const { photo } = useShellNotices();
  const round = { width: size, height: size, borderRadius: size / 2 };
  if (photo) return <Image source={{ uri: photo }} style={[styles.avatar, round]} resizeMode="cover" />;
  return (
    <View style={[styles.avatar, styles.avatarInitials, round]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={[styles.avatarText, { fontSize: size * 0.36 }]}>{initials(user.name)}</Text>
    </View>
  );
}

/** All of the person's photo, on the whole screen. A tap or Back closes it. */
function FullPhoto({ uri, onClose }: { uri: string; onClose: () => void }) {
  return (
    <Modal animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close photo" onPress={onClose} style={styles.full}>
        <Image source={{ uri }} style={styles.fullPhoto} resizeMode="contain" />
        <View style={styles.fullClose}>
          <Icon name="close" size={24} color={colors.navActive} />
        </View>
      </Pressable>
    </Modal>
  );
}

/** The person, on every screen: a tap opens Profile, and on Profile the photo itself. */
export function AppHeader({ onBell }: { onBell: () => void }) {
  const user = useUser();
  const { notices, photo, reloadPhoto } = useShellNotices();
  const [photoOpen, setPhotoOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const unread = notices?.unread ?? 0;
  const router = useRouter();
  const screen = usePathname().replace(/^\//, '');
  const back = IN_MORE.has(screen);
  const onProfile = screen === 'profile';

  return (
    <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
      <BarWave />
      <View style={styles.who}>
        {back ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => (router.canGoBack() ? router.back() : router.navigate('/'))}
            style={styles.back}
            hitSlop={4}
          >
            <Icon name="chevronLeft" size={24} strokeWidth={2.2} color={colors.barInk} />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${user.name}, ${user.companyName}. ${onProfile ? 'View photo' : 'Profile'}`}
          disabled={onProfile && !photo}
          onPress={() => {
            if (!onProfile) return router.navigate('/profile');
            // Its link lasts minutes: a new one, in case the app has been open longer.
            reloadPhoto();
            setPhotoOpen(true);
          }}
          style={({ pressed }) => [styles.me, pressed && styles.mePressed]}
          hitSlop={4}
        >
          <Avatar size={40} />
          <View style={styles.titleBlock}>
            <Text style={styles.name} numberOfLines={1}>
              {user.name}
            </Text>
            <Text style={styles.company} numberOfLines={1}>
              {user.companyName}
            </Text>
          </View>
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        onPress={onBell}
        style={({ pressed }) => [styles.bell, pressed && styles.bellPressed]}
      >
        <Icon name="bell" size={22} strokeWidth={1.8} color={colors.barInk} />
        {unread > 0 ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{unread > 9 ? '9+' : unread}</Text>
          </View>
        ) : null}
      </Pressable>
      {photoOpen && photo ? <FullPhoto uri={photo} onClose={() => setPhotoOpen(false)} /> : null}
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
const IN_MORE = new Set(['rules', 'holidays', 'announcements', 'profile', 'leave', 'auto-checkin', 'password']);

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
        <Icon name={item.icon} strokeWidth={active ? 2.2 : 1.8} color={active ? colors.barInk : colors.barIdle} />
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]} numberOfLines={1}>
          {item.label}
        </Text>
      </Pressable>
    );
  };

  const liveActive = current === 'index';
  const moreActive = IN_MORE.has(current);

  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom + 6 }]}>
      {LEFT.map(tab)}
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: liveActive }}
        accessibilityLabel="Live: check in and out"
        onPress={() => go('index')}
        style={styles.discSlot}
      >
        {({ pressed }) => (
          <>
            <View style={[styles.disc, pressed && styles.discPressed]}>
              <Icon name="live" size={26} strokeWidth={2.1} color={colors.barInk} />
            </View>
            <Text style={[styles.tabLabel, liveActive && styles.tabLabelActive]}>Live</Text>
          </>
        )}
      </Pressable>
      {RIGHT.map(tab)}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="More"
        onPress={() => setMoreOpen(true)}
        style={styles.tab}
      >
        <Icon name="more" strokeWidth={moreActive ? 2.2 : 1.8} color={moreActive ? colors.barInk : colors.barIdle} />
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

const GROUPS: { route: string; label: string; icon: IconName }[][] = [
  [
    { route: 'rules', label: 'Rules', icon: 'rules' },
    { route: 'holidays', label: 'Holidays', icon: 'holidays' },
    { route: 'announcements', label: 'Notifications', icon: 'bell' },
    { route: 'leave', label: 'Leave', icon: 'leave' },
  ],
  [{ route: 'auto-checkin', label: 'Automatic check-in', icon: 'wifi' }],
];

/**
 * The rest of the app as a sheet, grouped the way an iPhone's Settings are. Sign out
 * is last and asks first: a second tap on More used to land on it (VIS-023).
 */
function MoreSheet({
  open,
  onClose,
  go,
}: {
  open: boolean;
  onClose: () => void;
  go: (route: string) => void;
}) {
  const user = useUser();
  const { signOut } = useSession();
  const { notices } = useShellNotices();
  const insets = useSafeAreaInsets();
  const unread = notices?.unread ?? 0;

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close the menu" />
      <View style={[styles.menu, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={styles.grabber} />
        <View style={styles.menuHead}>
          <Text accessibilityRole="header" style={styles.menuTitle}>
            More
          </Text>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.done}>
            <Text style={styles.doneText}>Done</Text>
          </Pressable>
        </View>

        <ScrollView style={styles.menuScroll} contentContainerStyle={styles.menuRows} bounces={false}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${user.name}. Profile`}
            onPress={() => go('profile')}
            style={({ pressed }) => [styles.group, styles.profileRow, pressed && styles.rowPressed]}
          >
            <Avatar size={42} />
            <View style={styles.profileText}>
              <Text style={styles.profileName} numberOfLines={1}>
                {user.name}
              </Text>
              <Text style={styles.profileHint}>Profile</Text>
            </View>
            <Icon name="chevronRight" size={18} color={colors.ink3} />
          </Pressable>

          {GROUPS.map((group, g) => (
            <View key={g} style={styles.group}>
              {group.map((item, i) => (
                <MenuRow
                  key={item.route}
                  icon={item.icon}
                  label={item.label}
                  badge={item.route === 'announcements' && unread > 0 ? unread : 0}
                  last={i === group.length - 1 && g !== GROUPS.length - 1}
                  onPress={() => go(item.route)}
                />
              ))}
              {g === GROUPS.length - 1 ? (
                <MenuRow
                  icon="key"
                  label="Reset password"
                  badge={0}
                  last
                  onPress={() => go('password')}
                />
              ) : null}
            </View>
          ))}

          <View style={styles.group}>
            <MenuRow icon="signout" label="Sign out" badge={0} danger last onPress={() => confirmSignOut(signOut)} />
          </View>

          <Credits />
        </ScrollView>
      </View>
    </Modal>
  );
}

function MenuRow({
  icon,
  label,
  badge,
  last,
  danger = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  badge: number;
  last: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label}, ${badge} unread` : label}
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, pressed && styles.rowPressed]}
    >
      <View style={styles.menuIcon}>
        <Icon name={icon} size={18} strokeWidth={2} color={colors.navActive} />
      </View>
      <View style={[styles.menuRowBody, !last && styles.menuRowLine]}>
        <Text style={[styles.menuLabel, danger && styles.menuDanger]}>{label}</Text>
        {badge > 0 ? (
          <View style={styles.rowBadge}>
            <Text style={styles.badgeText}>{badge > 9 ? '9+' : badge}</Text>
          </View>
        ) : null}
        {danger ? null : <Icon name="chevronRight" size={18} color={colors.ink3} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: colors.bar,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
  },
  who: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexShrink: 1 },
  me: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexShrink: 1 },
  full: { flex: 1, backgroundColor: colors.nav },
  fullPhoto: { flex: 1 },
  fullClose: { position: 'absolute', top: 48, right: 16, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  mePressed: { opacity: 0.6 },
  titleBlock: { gap: 2, flexShrink: 1 },
  back: { width: 44, height: 44, marginLeft: -12, marginRight: -space.md, alignItems: 'center', justifyContent: 'center' },
  name: { fontFamily: fonts.bodyBold, fontSize: 20, lineHeight: 25, letterSpacing: -0.2, color: colors.barInk },
  company: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16, color: colors.barIdle },
  avatar: { backgroundColor: colors.barWave },
  avatarInitials: { backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fonts.bodyBold, color: colors.onBrand },
  bell: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.barLine,
    backgroundColor: colors.barButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellPressed: { backgroundColor: colors.barWave },
  badge: {
    position: 'absolute',
    right: -4,
    top: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: colors.badge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontFamily: fonts.bodyBold, fontSize: 12, color: colors.onFill },
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    backgroundColor: colors.bar,
    borderTopWidth: 1,
    borderTopColor: colors.barLine,
    paddingTop: 6,
    paddingHorizontal: 4,
  },
  tab: { flex: 1, minHeight: 50, alignItems: 'center', justifyContent: 'flex-end', gap: 3 },
  tabLabel: { fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.barIdle },
  tabLabelActive: { fontFamily: fonts.bodyBold, color: colors.barInk },
  discSlot: { width: 72, alignItems: 'center', justifyContent: 'flex-end', gap: 3 },
  disc: {
    width: 54,
    height: 54,
    marginTop: -28,
    borderRadius: 27,
    borderWidth: 2,
    borderColor: colors.barDiscEdge,
    backgroundColor: colors.barDisc,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  discPressed: { backgroundColor: colors.barWave },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,10,2,0.55)' },
  menu: {
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: space.md,
    paddingTop: space.sm,
    gap: space.md,
    maxHeight: '92%',
  },
  menuScroll: { flexShrink: 1 },
  menuRows: { gap: space.md },
  grabber: { alignSelf: 'center', width: 40, height: 5, borderRadius: 3, backgroundColor: colors.cardLine },
  menuHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, paddingLeft: 4 },
  menuTitle: { fontFamily: fonts.bodyBold, fontSize: 28, letterSpacing: -0.5, color: colors.ink },
  done: { minHeight: 48, minWidth: 48, paddingHorizontal: space.md, alignItems: 'center', justifyContent: 'center' },
  doneText: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.brandInk },
  group: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingHorizontal: 12 },
  profileText: { flex: 1, gap: 2 },
  profileName: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.ink },
  profileHint: { fontFamily: fonts.body, fontSize: 13, color: colors.ink3 },
  rowPressed: { backgroundColor: colors.brandWash },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 12, minHeight: 48 },
  menuIcon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: colors.nav,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuRowBody: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingRight: 12,
  },
  menuRowLine: { borderBottomWidth: 1, borderBottomColor: colors.hairline },
  menuLabel: { flex: 1, fontFamily: fonts.body, fontSize: 16, color: colors.ink },
  menuDanger: { color: colors.absent },
  rowBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    backgroundColor: colors.badge,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
