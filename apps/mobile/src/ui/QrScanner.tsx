import { useRef, useState } from 'react';
import { Linking, Modal, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { joinTokenIn } from '../api/signUp';
import { Banner, Button } from './components';
import { colors, space } from './theme';

/** The camera, until it reads a company's join QR. Nothing it sees is saved or sent. */
export function QrScanner({ onToken, onClose }: { onToken: (token: string) => void; onClose: () => void }) {
  const [permission, ask] = useCameraPermissions();
  const [wrong, setWrong] = useState(false);
  const insets = useSafeAreaInsets();
  /** The camera reports the same code many times a second. */
  const found = useRef(false);

  function read(text: string) {
    if (found.current) return;
    const token = joinTokenIn(text);
    if (!token) return setWrong(true);
    found.current = true;
    onToken(token);
  }

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      <View style={styles.page}>
        {permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => read(data)}
          />
        ) : null}
        {permission?.granted ? <View pointerEvents="none" style={styles.frame} /> : null}
        <View style={[styles.foot, { paddingBottom: insets.bottom + space.lg }]}>
          {wrong ? <Banner tone="error">This is not a company joining code</Banner> : null}
          {permission && !permission.granted ? (
            <Button
              label={permission.canAskAgain ? 'Allow camera' : 'Open settings'}
              onPress={() => void (permission.canAskAgain ? ask() : Linking.openSettings())}
            />
          ) : null}
          <Button label="Cancel" variant="neutral" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.nav, alignItems: 'center', justifyContent: 'center' },
  frame: { width: 240, height: 240, borderRadius: 24, borderWidth: 3, borderColor: colors.navActive },
  foot: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 10,
    padding: space.lg,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
});
