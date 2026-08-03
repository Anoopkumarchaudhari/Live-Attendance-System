import { EmployeeShell } from '../../components/console/EmployeeShell';
import { MotionProvider } from '../../components/motion/MotionProvider';
import { AlertProvider } from '../../components/ui/AlertDialog';

/**
 * AlertProvider is OUTSIDE the shell so a failure can still be shown when the shell
 * itself is what failed to load, and so the window-level handlers for uncaught
 * rejections are installed for every page in the console rather than per screen.
 */
export default function EmployeeConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <AlertProvider>
      <MotionProvider>
        <EmployeeShell>{children}</EmployeeShell>
      </MotionProvider>
    </AlertProvider>
  );
}
