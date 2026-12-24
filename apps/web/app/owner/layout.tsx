import type { Viewport } from 'next';
import { ConsoleShell } from '../../components/console/ConsoleShell';
import { MotionProvider } from '../../components/motion/MotionProvider';
import { AlertProvider } from '../../components/ui/AlertDialog';
import { PermissionProvider } from '../../components/ui/PermissionDialog';

/** The phone's status bar matches the light gold header (`--bar`). */
export const viewport: Viewport = { themeColor: '#FAE2B0' };

/**
 * The signed-in owner console.
 *
 * A separate route group from (auth) and (marketing): those have their own chrome,
 * and the console's shell is the thing that must not appear on a login page.
 *
 * AlertProvider is OUTSIDE the shell so a failure can still be shown when the shell
 * itself is what failed to load, and so the window-level handlers for uncaught
 * rejections are installed for every page in the console rather than per screen.
 *
 * PermissionProvider is inside it for the reason given in the employee layout: a blocked
 * location or camera is recovered before it is ever reported as an error. The owner needs
 * it on more screens than their staff do — they punch from the same card, and they set the
 * geofence from their own position.
 */
export default function OwnerConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <AlertProvider>
      <PermissionProvider>
        <MotionProvider>
          <ConsoleShell>{children}</ConsoleShell>
        </MotionProvider>
      </PermissionProvider>
    </AlertProvider>
  );
}
