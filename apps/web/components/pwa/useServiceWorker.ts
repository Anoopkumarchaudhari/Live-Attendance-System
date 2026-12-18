'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * Registering the service worker, and noticing when a new one is ready.
 *
 * WHY THE UPDATE HALF EXISTS AT ALL. An installed app is not reloaded the way a tab is.
 * Somebody opens it from their home screen every morning and the window is never actually
 * closed, so the running JavaScript can be weeks old — and a service worker makes that
 * WORSE, because it will happily keep serving from cache. Without a deliberate update
 * path, a fix shipped on Monday reaches a phone whenever that phone happens to be
 * restarted. The bar this drives is what turns that into "a fix reaches the device on the
 * next screen they look at".
 *
 * The registration is module-scope and guarded, for the same reason as useInstall's
 * listener: the layout may mount this once, but React strict mode runs effects twice in
 * development and a second `register()` on the same URL is wasted work.
 */

/**
 * The worker, and the `?dev` that changes what it does.
 *
 * IT IS REGISTERED IN DEVELOPMENT TOO, which it was not, and the reversal matters more than
 * it looks. Chrome will not fire `beforeinstallprompt` — will not offer to install a site at
 * all — unless a service worker with a fetch handler is controlling it. With none registered
 * on the dev server, the Install button had nothing to prompt with on localhost:3000 and
 * quietly degraded to "here is how to install it from your browser menu". The feature looked
 * broken to the only person who ever runs `next dev`: whoever is building it.
 *
 * The original reason for skipping dev was sound and has not gone away — the worker's
 * cache-first rule for `/_next/static/` is right for content-hashed production output and
 * ruinous for HMR chunks at stable URLs. `?dev` is how the worker is told which it is; see
 * the DEV constant in public/sw.js for what it switches off.
 */
const SW_URL = process.env.NODE_ENV === 'production' ? '/sw.js' : '/sw.js?dev';

/**
 * How often a long-lived window re-checks for a new worker.
 *
 * The browser checks on navigation, and an installed app whose user never leaves the punch
 * screen may not navigate for a day. Every six hours is frequent enough that a fix lands
 * the same working day and rare enough to be invisible on a metered connection — the check
 * is a conditional request for one small file.
 */
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;

let registration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let started = false;
/** Guards the reload below against looping if a controller change fires more than once. */
let reloading = false;

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/**
 * A worker is only an UPDATE if this page is already controlled by an older one.
 *
 * On a first-ever visit the freshly installed worker also reaches state 'installed', and
 * treating that as an update would show "a new version is ready" to somebody who has been
 * on the site for four seconds and has nothing to update from.
 */
function trackInstalling(worker: ServiceWorker | null) {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      waitingWorker = worker;
      notify();
    }
  });
}

function start() {
  if (started) return;
  started = true;

  /*
   * After `load`, not during it. Registration competes for the same connection pool as the
   * page's own scripts and images, and on a first visit the app shell matters more than a
   * cache that will not be read until the second visit.
   */
  const register = () => {
    void navigator.serviceWorker
      .register(SW_URL, { scope: '/' })
      .then((reg) => {
        registration = reg;

        // Already waiting when this page loaded — an update installed during a previous
        // visit that was never applied.
        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting;
          notify();
        }

        trackInstalling(reg.installing);
        reg.addEventListener('updatefound', () => trackInstalling(reg.installing));

        setInterval(() => void reg.update().catch(() => {}), UPDATE_CHECK_MS);
      })
      .catch(() => {
        /*
         * Swallowed. Registration fails on an insecure origin, in a private window, and
         * wherever a policy forbids workers — and in every one of those cases the app
         * works exactly as it did before this feature existed. It is an enhancement; it
         * does not get to surface an error over somebody's roster.
         */
      });
  };

  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });

  /*
   * The new worker taking control is the signal to reload — NOT the moment SKIP_WAITING is
   * posted. Reloading straight after posting races the activation, and a page that reloads
   * a millisecond early is served by the OLD worker and comes back on the old version,
   * which reads as the update button doing nothing.
   */
  /*
   * ONLY A CHANGE OF controller IS AN UPDATE. On a first-ever visit the page starts with
   * no controller at all, the freshly installed worker calls `clients.claim()`, and this
   * same event fires — for a page that has nothing to update from. Reloading there threw
   * away whatever somebody had typed into a sign-up form four seconds into their first
   * visit. The first claim is recorded and let through; the next one is a real update.
   */
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  /*
   * An installed app is suspended rather than closed when it goes to the background, so
   * coming back to the foreground is the closest thing it has to being opened. Checking
   * then is what makes "close it and open it again" — the thing everyone tries — actually
   * pick up a new version.
   */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void registration?.update().catch(() => {});
  });
}

export interface ServiceWorkerState {
  /** True when a newer version has installed and is waiting to take over. */
  updateReady: boolean;
  /** Hands over to the waiting worker and reloads. */
  applyUpdate: () => void;
}

export function useServiceWorker(): ServiceWorkerState {
  const [, forceRender] = useState(0);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    start();
    const listener = () => forceRender((n) => n + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const applyUpdate = useCallback(() => {
    // The reload is left to the controllerchange handler above; posting is all that
    // happens here. See the note there for why the two must not be done together.
    waitingWorker?.postMessage({ type: 'SKIP_WAITING' });
  }, []);

  return { updateReady: waitingWorker !== null, applyUpdate };
}
