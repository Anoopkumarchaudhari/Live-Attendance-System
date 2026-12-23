import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider, useSession } from '../src/session/SessionContext';
import { UpdateProvider, useUpdate } from '../src/update/UpdateContext';
import { UpdateRequired } from '../src/update/UpdateViews';
import { Body, Button, Screen, Title } from '../src/ui/components';
import { Opening } from '../src/ui/Opening';

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <UpdateProvider>
        <SessionProvider>
          {/* White icons: every screen has the navy band at the top. */}
          <StatusBar style="light" />
          <RootNavigator />
        </SessionProvider>
      </UpdateProvider>
    </SafeAreaProvider>
  );
}

/**
 * WHICH SCREENS EXIST is decided by the session, not by navigation calls. When the
 * session changes (signed in, approved, signed out), the guards change and the router
 * moves to the one screen that is now allowed. No screen can be reached in the wrong
 * state, and the server checks again on every request anyway.
 */
function RootNavigator() {
  const { state, reload } = useSession();
  const update = useUpdate();

  // Before everything else, signed in or not: a build the API no longer accepts can't
  // be used for anything, and saying so beats a string of refusals.
  if (update.state.kind === 'required') return <UpdateRequired />;

  if (state.kind === 'loading') return <Opening />;

  if (state.kind === 'unreachable') {
    return (
      <Screen>
        <Title>No connection</Title>
        <Body>Vision could not reach the server. Check your internet connection.</Body>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const signedIn = state.kind === 'signedIn';
  const approved = signedIn && state.user.status === 'approved';

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && !approved}>
        <Stack.Screen name="pending" />
      </Stack.Protected>
      <Stack.Protected guard={approved}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
  );
}
