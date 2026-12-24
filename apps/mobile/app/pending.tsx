import { useState } from 'react';
import { messageOf } from '../src/api/errors';
import { useFormError } from '../src/api/recover';
import { useSession, useUser } from '../src/session/SessionContext';
import { Banner, Body, Button, Card, Screen, Title } from '../src/ui/components';

/**
 * Signed in, waiting for the owner to approve the account. The server refuses
 * everything else until then (requireApproved), so this screen only offers "check
 * again" and signing out.
 */
export default function Pending() {
  const { reload, signOut } = useSession();
  const user = useUser();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useFormError();

  async function checkAgain() {
    setBusy(true);
    setNote(null);
    try {
      await reload();
      // Still here means still pending. Approval moves the app on by itself.
      setNote('Not approved yet. Ask your manager to approve you in the owner console.');
    } catch (err) {
      setNote(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Card>
        <Title>Waiting for approval</Title>
        <Body>
          Hello {user.name}. {user.companyName} still has to approve your account. You can check
          in once they do.
        </Body>
        {note ? <Banner tone="info">{note}</Banner> : null}
        <Button label="Check again" onPress={() => void checkAgain()} busy={busy} />
        <Button label="Sign out" variant="danger" onPress={() => void signOut()} />
      </Card>
    </Screen>
  );
}
