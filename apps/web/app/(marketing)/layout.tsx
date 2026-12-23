import { Footer } from '../../components/marketing/Footer';
import { SiteHeader } from '../../components/marketing/SiteHeader';
import { MotionProvider } from '../../components/motion/MotionProvider';
import { PageTransition } from '../../components/motion/PageTransition';

/**
 * The marketing shell: header, main landmark, footer. Applies to the landing page and
 * the three legal pages, so the footer's Terms/Privacy/Refund links are reachable
 * from every one of them.
 */
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      {/* First focusable element on the page, visible only when focused. Without it
          a keyboard user tabs through the whole header on every page. */}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-20 focus:rounded-ctl focus:bg-brand focus:px-4 focus:py-2 focus:text-on-brand"
      >
        Skip to content
      </a>
      <MotionProvider>
        <SiteHeader />
        <main id="main" className="flex-1">
          <PageTransition>{children}</PageTransition>
        </main>
        <Footer />
      </MotionProvider>
    </div>
  );
}
