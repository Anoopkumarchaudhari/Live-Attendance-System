import { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { autoStatus } from '../../src/auto/setup';
import { APP_VERSION } from '../../src/config';
import { useSession, useUser } from '../../src/session/SessionContext';
import { Banner, Button, Card, Credits, PageTitle, Row, Screen } from '../../src/ui/components';
import { BUILD } from '../../src/update/build';
import { useUpdate } from '../../src/update/UpdateContext';
import { UpdateCard } from '../../src/update/UpdateViews';

export default function Profile() {
  const user = useUser();
  const { signOut } = useSession();
  const update = useUpdate();
  const [checking, setChecking] = useState(false);
  const [upToDate, setUpToDate] = useState(false);
  const router = useRouter();
  const [autoOn, setAutoOn] = useState<boolean | null>(null);

  // Read again each time the tab is shown: the setup screen may have just changed it.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void autoStatus(user.id).then((status) => {
        if (alive) setAutoOn(status.on && status.backgroundLocation);
      });
      return () => {
        alive = false;
      };
    }, [user.id]),
  );

  async function checkNow() {
    setChecking(true);
    setUpToDate(false);
    const result = await update.check(true);
    setUpToDate(result.kind === 'none');
    setChecking(false);
  }

  function confirmSignOut() {
    Alert.alert('Sign out of Vision?', 'You will need your email and password to sign in again.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ]);
  }

  return (
    <Screen>
      <PageTitle>Profile</PageTitle>
      <Card title="Your details">
        <Row label="Name" value={user.name} />
        <Row label="Email" value={user.email} />
        {user.employeeCode ? <Row label="Employee ID" value={user.employeeCode} /> : null}
        <Row label="Company" value={user.companyName} />
        <Row label="Company code" value={user.companyCode} />
      </Card>
      <Card title="This app">
        <Row label="App version" value={`${APP_VERSION} (build ${BUILD})`} />
        <Button label="Check for updates" variant="secondary" busy={checking} onPress={() => void checkNow()} />
        {upToDate ? <Banner tone="success">Vision is up to date.</Banner> : null}
      </Card>
      <Card title="Automatic check-in">
        <Row
          label="Automatic check-in"
          value={autoOn === null ? '…' : autoOn ? 'On' : 'Off'}
        />
        <Button
          label={autoOn ? 'Change automatic check-in' : 'Set up automatic check-in'}
          variant="secondary"
          onPress={() => router.push('/auto-checkin')}
        />
      </Card>
      <UpdateCard />
      <Button label="Sign out" variant="danger" onPress={confirmSignOut} />
      <Credits />
    </Screen>
  );
}
