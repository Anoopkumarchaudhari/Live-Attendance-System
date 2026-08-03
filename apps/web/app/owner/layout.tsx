import { ConsoleShell } from '../../components/console/ConsoleShell';
import { MotionProvider } from '../../components/motion/MotionProvider';
import { AlertProvider } from '../../components/ui/AlertDialog';

/**
 * The signed-in owner console.
 *
 * A separate route group from (auth) and (marketing): those have their own chrome,
 * and the console's shell is the thing that must not appear on a login page.
 *
 * AlertProvider is OUTSIDE the shell so a failure can still be shown when the shell
 * itself is what failed to load, and so the window-level handlers for uncaught
 * rejections are installed for every page in the console rather than per screen.
 */
export default function OwnerConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <AlertProvider>
      <MotionProvider>
        <ConsoleShell>{children}</ConsoleShell>
      </MotionProvider>
    </AlertProvider>
  );
}
