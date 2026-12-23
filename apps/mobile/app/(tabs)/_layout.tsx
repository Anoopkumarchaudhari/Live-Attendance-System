import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { InShell } from '../../src/ui/components';
import { AppHeader, ShellProvider, VisionTabBar } from '../../src/ui/shell';
import { colors } from '../../src/ui/theme';

/**
 * The signed-in app, laid out as the website is on a phone: the navy header above,
 * the navy tab bar below (Dashboard, Attendance, Live raised in the middle, Payroll,
 * More), and every screen between them on the light sheet.
 *
 * Live is the first screen: the website's installed app opens there too, because
 * checking in is why staff open it. The screens after Payroll are not tabs; More opens
 * them as a menu, and the header's bell opens Notifications.
 */
export default function TabsLayout() {
  const router = useRouter();
  return (
    <ShellProvider>
      <InShell.Provider value>
        <View style={{ flex: 1, backgroundColor: colors.nav }}>
          <AppHeader onBell={() => router.navigate('/announcements')} />
          <Tabs
            backBehavior="history"
            tabBar={(props) => <VisionTabBar {...props} />}
            screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.nav } }}
          >
            <Tabs.Screen name="index" options={{ title: 'Live' }} />
            <Tabs.Screen name="dashboard" options={{ title: 'Dashboard' }} />
            <Tabs.Screen name="attendance" options={{ title: 'Attendance' }} />
            <Tabs.Screen name="payroll" options={{ title: 'Payroll' }} />
            <Tabs.Screen name="rules" options={{ title: 'Rules' }} />
            <Tabs.Screen name="holidays" options={{ title: 'Holidays' }} />
            <Tabs.Screen name="announcements" options={{ title: 'Notifications' }} />
            <Tabs.Screen name="leave" options={{ title: 'Leave' }} />
            <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
            <Tabs.Screen name="auto-checkin" options={{ title: 'Automatic check-in' }} />
            <Tabs.Screen name="password" options={{ title: 'Reset password' }} />
          </Tabs>
        </View>
      </InShell.Provider>
    </ShellProvider>
  );
}
