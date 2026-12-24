import { StyleSheet, Text, View } from 'react-native';
import { BarWave } from './components';
import { colors, fonts, space } from './theme';

/** The gold band of the shell's header, carried down behind the title, before signing in. */
export function AuthHero({ title }: { title: string }) {
  return (
    <View style={styles.hero}>
      <BarWave />
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    backgroundColor: colors.bar,
    marginHorizontal: -space.lg,
    marginTop: -space.lg,
    marginBottom: space.sm,
    minHeight: 168,
    justifyContent: 'flex-end',
    paddingHorizontal: 20,
    paddingBottom: space.xl,
  },
  title: { fontFamily: fonts.bodyBold, fontSize: 34, lineHeight: 40, letterSpacing: -0.6, color: colors.barInk },
});
