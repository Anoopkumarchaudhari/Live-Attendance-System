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
          {/* Dark icons: every screen has the light gold band at the top (Opening sets its own). */}
          <StatusBar style="dark" />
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
  // Named, never left to the router: its own choice is the allowed screen with the shortest
  // name, which opened "join" instead of "sign-in" (1.0.9) with no way back.
  const home = !signedIn ? 'sign-in' : approved ? '(tabs)' : 'pending';

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!signedIn} redirectTo={home}>
        <Stack.Screen name="sign-in" />
        <Stack.Screen name="sign-up" />
        <Stack.Screen name="join" />
        <Stack.Screen name="new-company" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && !approved} redirectTo={home}>
        <Stack.Screen name="pending" />
      </Stack.Protected>
      <Stack.Protected guard={approved} redirectTo={home}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
    </Stack>
  );
}
