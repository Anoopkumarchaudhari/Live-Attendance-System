import type { Viewport } from 'next';
import { EmployeeShell } from '../../components/console/EmployeeShell';
import { MotionProvider } from '../../components/motion/MotionProvider';
import { AlertProvider } from '../../components/ui/AlertDialog';
import { PermissionProvider } from '../../components/ui/PermissionDialog';

/** The phone's status bar matches the light gold header (`--bar`). */
export const viewport: Viewport = { themeColor: '#FAE2B0' };

/**
 * AlertProvider is OUTSIDE the shell so a failure can still be shown when the shell
 * itself is what failed to load, and so the window-level handlers for uncaught
 * rejections are installed for every page in the console rather than per screen.
 *
 * PermissionProvider sits INSIDE it, and the nesting is the right way round: a blocked
 * permission is recovered first, and only a recovery the person declined becomes an error
 * for the alert dialog to report. Its own dialog paints above the alert's — see the
 * z-index note there — so the order here is about which one owns the failure, not which
 * one is on top.
 */
export default function EmployeeConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <AlertProvider>
      <PermissionProvider>
        <MotionProvider>
          <EmployeeShell>{children}</EmployeeShell>
        </MotionProvider>
      </PermissionProvider>
    </AlertProvider>
  );
}
