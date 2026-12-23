import { Alert } from 'react-native';
import { useSession, useUser } from '../../src/session/SessionContext';
import { Screen } from '../../src/ui/components';
import { PasswordReset } from '../../src/ui/PasswordReset';

/** Reset password from More: a code to the account's email, then the new password. */
export default function Password() {
  const user = useUser();
  const { signOut } = useSession();
  return (
    <Screen>
      <PasswordReset
        email={user.email}
        onDone={() => {
          // The server has ended every session, this phone's too.
          Alert.alert('Password changed', 'Sign in with your new password.', [
            { text: 'OK', onPress: () => void signOut() },
          ]);
        }}
      />
    </Screen>
  );
}
