import { useRouter } from 'expo-router';
import { AuthHero } from '../src/ui/AuthHero';
import { Credits, Group, ListRow, Screen, Section } from '../src/ui/components';

/** Who is signing up: staff joining a company, or an owner starting one. */
export default function SignUp() {
  const router = useRouter();
  return (
    <Screen>
      <AuthHero title="Sign up" />
      <Section>Staff</Section>
      <Group>
        <ListRow label="Scan company QR" icon="live" onPress={() => router.push('/join?scan=1')} />
        <ListRow label="Enter company code" icon="profile" onPress={() => router.push('/join')} last />
      </Group>
      <Section>Owner</Section>
      <Group>
        <ListRow label="Register a company" icon="dashboard" onPress={() => router.push('/new-company')} last />
      </Group>
      <Group>
        <ListRow label="Back to sign in" icon="chevronLeft" onPress={() => router.dismissTo('/sign-in')} last />
      </Group>
      <Credits />
    </Screen>
  );
}
