import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { Alert, Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { EmployeeSelfUpdateRequest } from '@liveattendance/shared';
import { api } from '../../src/api/client';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { autoStatus } from '../../src/auto/setup';
import { APP_VERSION, WEB_URL } from '../../src/config';
import { useSession, useUser } from '../../src/session/SessionContext';
import { Banner, Button, Credits, Field, Group, ListRow, Screen, Section } from '../../src/ui/components';
import { formatWorkDate } from '../../src/ui/format';
import { colors, fonts } from '../../src/ui/theme';
import { BUILD } from '../../src/update/build';
import { useUpdate } from '../../src/update/UpdateContext';
import { UpdateCard } from '../../src/update/UpdateViews';

interface ProfilePayload {
  user: {
    name: string;
    email: string;
    phone: string | null;
    employeeCode: string | null;
    department: string | null;
    joiningDate: string | null;
    addressState: string | null;
    addressDistrict: string | null;
    addressFull: string | null;
    photoUrl: string | null;
  };
  company: { name: string; companyCode: string; timezone: string };
}

interface FaceState {
  hasPhoto: boolean;
  needsApprovalToChange: boolean;
  photoRequest: { status: 'pending' | 'approved' } | null;
}

export default function Profile() {
  const user = useUser();
  const { signOut } = useSession();
  const update = useUpdate();
  const router = useRouter();
  const profile = useApiData<ProfilePayload>('/me/profile');
  const face = useApiData<FaceState>('/me/face');
  const [checking, setChecking] = useState(false);
  const [upToDate, setUpToDate] = useState(false);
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

  const me = profile.data?.user;
  const company = profile.data?.company;
  const initials = user.name
    .split(/\s+/)
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <Screen onRefresh={() => void Promise.all([profile.reload(), face.reload()])} refreshing={profile.loading}>
      <View style={styles.head}>
        {me?.photoUrl ? (
          <Image source={{ uri: me.photoUrl }} style={styles.photo} accessibilityLabel="Your photo" />
        ) : (
          <View style={[styles.photo, styles.initials]}>
            <Text style={styles.initialsText}>{initials}</Text>
          </View>
        )}
        <View style={styles.headText}>
          <Text style={styles.name} numberOfLines={2}>
            {user.name}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {[me?.employeeCode ?? user.employeeCode, me?.department].filter(Boolean).join(' · ')}
          </Text>
        </View>
      </View>
      {profile.error ? <Banner tone="error">{messageOf(profile.error)}</Banner> : null}

      <PhotoRows face={face.data} onSent={() => void face.reload()} />

      {me ? <MyDetails me={me} onSaved={() => void profile.reload()} /> : null}

      <Section>Company</Section>
      <Group>
        <ListRow label="Name" value={company?.name ?? user.companyName} />
        <ListRow label="Code" value={company?.companyCode ?? user.companyCode} />
        <ListRow label="Time zone" value={company?.timezone ?? '…'} last />
      </Group>

      <Section>App</Section>
      <Group>
        <ListRow label="Version" value={`${APP_VERSION} (build ${BUILD})`} />
        <ListRow
          label={checking ? 'Checking…' : 'Check for updates'}
          onPress={checking ? () => {} : () => void checkNow()}
        />
        <ListRow
          label="Automatic check-in"
          value={autoOn === null ? '…' : autoOn ? 'On' : 'Off'}
          onPress={() => router.push('/auto-checkin')}
          last
        />
      </Group>
      {upToDate ? <Banner tone="success">Up to date</Banner> : null}
      <UpdateCard />

      <Pressable
        accessibilityRole="button"
        onPress={confirmSignOut}
        style={({ pressed }) => [styles.signOut, pressed && { backgroundColor: colors.hairline }]}
      >
        <Text style={styles.signOutText}>Sign out</Text>
      </Pressable>
      <Credits />
    </Screen>
  );
}

/**
 * Choosing the photo itself stays on the website: it needs the face check only the
 * browser build can run. Here an employee sees where they stand and can ask to change it.
 */
function PhotoRows({ face, onSent }: { face: FaceState | null; onSent: () => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openWeb = () => void Linking.openURL(`${WEB_URL}/employee/profile`);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await api('/me/photo-request', { method: 'POST', body: reason.trim() ? { reason: reason.trim() } : {} });
      setAsking(false);
      setReason('');
      onSent();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (!face) return null;
  let row;
  if (!face.hasPhoto || !face.needsApprovalToChange) {
    row = <ListRow label={face.hasPhoto ? 'Change photo' : 'Add a photo'} value="Website" onPress={openWeb} last />;
  } else if (face.photoRequest?.status === 'pending') {
    row = <ListRow label="Photo update requested" value="Waiting" last />;
  } else if (face.photoRequest?.status === 'approved') {
    row = <ListRow label="Photo update approved" value="Add on website" onPress={openWeb} last />;
  } else {
    row = <ListRow label="Request a photo update" onPress={() => setAsking((open) => !open)} last />;
  }

  return (
    <>
      <Section>Photo</Section>
      <Group>{row}</Group>
      {asking ? (
        <>
          <Field label="Reason (optional)" value={reason} onChangeText={setReason} maxLength={300} />
          {error ? <Banner tone="error">{error}</Banner> : null}
          <Button label="Send request" busy={busy} onPress={() => void send()} />
        </>
      ) : null}
    </>
  );
}

function MyDetails({ me, onSaved }: { me: ProfilePayload['user']; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState(me.phone ?? '');
  const [state, setState] = useState(me.addressState ?? '');
  const [district, setDistrict] = useState(me.addressDistrict ?? '');
  const [address, setAddress] = useState(me.addressFull ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function startEdit() {
    setPhone(me.phone ?? '');
    setState(me.addressState ?? '');
    setDistrict(me.addressDistrict ?? '');
    setAddress(me.addressFull ?? '');
    setError(null);
    setEditing(true);
  }

  async function save() {
    // The server's own rules, checked first so a mistake is explained here.
    const parsed = EmployeeSelfUpdateRequest.safeParse({
      phone,
      addressState: state,
      addressDistrict: district,
      addressFull: address,
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the form.');
    setBusy(true);
    setError(null);
    try {
      await api('/me/profile', { method: 'PATCH', body: parsed.data });
      setEditing(false);
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const dash = (value: string | null) => (value && value.trim() ? value : '—');

  return (
    <>
      <Section>My details</Section>
      {editing ? (
        <>
          <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={20} />
          <Field label="State" value={state} onChangeText={setState} maxLength={100} />
          <Field label="District" value={district} onChangeText={setDistrict} maxLength={100} />
          <Field label="Address" value={address} onChangeText={setAddress} maxLength={500} multiline />
          {error ? <Banner tone="error">{error}</Banner> : null}
          <Button label="Save" busy={busy} onPress={() => void save()} />
          <Button label="Cancel" variant="neutral" disabled={busy} onPress={() => setEditing(false)} />
        </>
      ) : (
        <Group>
          <ListRow label="Email" value={me.email} />
          <ListRow label="Phone" value={dash(me.phone)} />
          <ListRow label="State" value={dash(me.addressState)} />
          <ListRow label="District" value={dash(me.addressDistrict)} />
          <ListRow label="Address" value={dash(me.addressFull)} />
          {me.joiningDate ? <ListRow label="Joined" value={formatWorkDate(me.joiningDate)} /> : null}
          <ListRow label="Edit details" onPress={startEdit} last />
        </Group>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  photo: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.raised },
  initials: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand },
  initialsText: { fontFamily: fonts.bodyBold, fontSize: 26, color: colors.onBrand },
  headText: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.bodyBold, fontSize: 22, color: colors.ink },
  sub: { fontFamily: fonts.body, fontSize: 15, color: colors.ink2 },
  signOut: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
  },
  signOutText: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.absent },
});
