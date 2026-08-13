import { apiFetch } from './api';
import { authedFetch } from './useApi';

/**
 * Turning a browser into a device this app can notify.
 *
 * WHAT THE BROWSER ACTUALLY GIVES US, because the shape of everything below follows from
 * it: `pushManager.subscribe()` returns an opaque endpoint URL belonging to Google, Apple
 * or Mozilla, plus two public keys the payload must be encrypted to. It is bound to the
 * ORIGIN and the service worker registration — NOT to a session. So the same browser
 * yields the same subscription whoever is signed in, which is why the server keys the row
 * by endpoint and why a shared device needs the collision path in `register` below.
 *
 * THE MODULE IS DELIBERATELY NOT A HOOK. Every function here is callable from a plain
 * event handler and from the shell's mount effect alike, and none of it touches React —
 * the hook (components/pwa/usePushNotifications.ts) is a thin layer of state over these.
 */

/** What the UI needs to know, and the only thing it branches on. */
export type PushState =
  /** This browser has no Push API — every iOS Safari TAB, and Firefox with it disabled. */
  | 'unsupported'
  /** The API has no VAPID keypair configured, so there is nothing to subscribe against. */
  | 'unavailable'
  /** Supported and available; nobody has been asked yet. */
  | 'off'
  /** Registered with the server. Notifications will arrive. */
  | 'on'
  /** The person said no. The browser will not ask again — see the note in `enable`. */
  | 'blocked';

/**
 * Is there a Push API here at all?
 *
 * `PushManager` is the check that matters and the one that quietly excludes iOS Safari in
 * a normal tab: Apple ships push only to a web app that has been ADDED TO THE HOME SCREEN,
 * and in a tab the constructor simply does not exist. That is why this is a capability
 * test rather than a user-agent test — the same iPhone answers differently depending on
 * how the app was opened, which no UA string can express.
 */
export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * The server's VAPID public key, or null when push is switched off for this deployment.
 *
 * FETCHED, NOT BUILT IN. See push.routes.ts for the reasoning; the short version is that
 * a NEXT_PUBLIC_ copy can drift from the private half it is paired with, and the drift is
 * invisible until sends start failing weeks later.
 *
 * Cached for the page's lifetime: it is asked for on every console mount and it changes
 * only when somebody rotates the keypair and restarts the API, at which point every
 * client reloads anyway.
 */
let keyPromise: Promise<string | null> | null = null;

export function serverKey(): Promise<string | null> {
  keyPromise ??= apiFetch<{ key: string | null }>('/push/key')
    .then((result) => result.key)
    // A key we could not fetch is indistinguishable from one that is not configured, as
    // far as what the UI can do about it. Retried on the next mount, since the failed
    // promise is cleared rather than cached.
    .catch(() => {
      keyPromise = null;
      return null;
    });
  return keyPromise;
}

/**
 * base64url -> bytes, for `applicationServerKey`.
 *
 * The API sends the key the way the VAPID spec writes it — base64URL, unpadded — and
 * `subscribe()` takes raw bytes. `atob` understands neither the URL alphabet nor missing
 * padding, so both are restored before decoding. Getting this wrong does not throw; it
 * produces a subscription bound to the wrong key, which fails at SEND time.
 *
 * RETURNS THE ArrayBuffer RATHER THAN THE VIEW OVER IT, which is a TypeScript detail and
 * not a runtime one: since TS 5.7 `Uint8Array` is generic over its backing buffer, and
 * the default `Uint8Array<ArrayBufferLike>` admits a SharedArrayBuffer, which
 * `BufferSource` does not. Handing over the buffer sidesteps the variance entirely and is
 * equally valid for `applicationServerKey`.
 */
function decodeKey(base64Url: string): ArrayBuffer {
  const padded = base64Url.padEnd(base64Url.length + ((4 - (base64Url.length % 4)) % 4), '=');
  const binary = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return buffer;
}

/** The subscription this browser already holds, or null. Never throws. */
async function existingSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.ready;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/**
 * Hand a subscription to the server, taking a FRESH one if this device is spoken for.
 *
 * THE 409 PATH IS THE SHARED-DEVICE CASE and it is worth reading twice, because it is the
 * one place a notification could otherwise reach the wrong person. A subscription belongs
 * to the browser, not the session — so a phone at a reception desk where one person signed
 * out and another signed in still holds the FIRST person's subscription, and the server
 * refuses to move a row it cannot see across a tenant boundary (see 0021).
 *
 * `unsubscribe()` is what resolves it: it invalidates the endpoint at the push service, so
 * the following `subscribe()` mints a genuinely NEW one with no row against it. The old
 * row is left where it is and dies on its own — the next send to it gets a 410 and the
 * server prunes it.
 *
 * Retried ONCE. A second collision would mean the fresh endpoint was also taken, which
 * cannot happen; looping on it would be a way to hammer a push service forever.
 */
async function register(subscription: PushSubscription, key: string): Promise<PushSubscription> {
  const send = (target: PushSubscription) => {
    const json = target.toJSON();
    return authedFetch('/me/push/subscription', {
      method: 'POST',
      body: {
        endpoint: target.endpoint,
        keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
        userAgent: navigator.userAgent.slice(0, 300),
      },
    });
  };

  try {
    await send(subscription);
    return subscription;
  } catch (err) {
    if ((err as { code?: string }).code !== 'SUBSCRIPTION_TAKEN') throw err;

    await subscription.unsubscribe().catch(() => {});
    const registration = await navigator.serviceWorker.ready;
    const fresh = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeKey(key),
    });
    await send(fresh);
    return fresh;
  }
}

/**
 * Where this browser stands, without asking anybody anything.
 *
 * ORDER MATTERS. Capability first (nothing else is meaningful without it), then whether
 * the server can send at all, then the browser's permission, and only then whether a
 * subscription actually exists. Reversing the last two would report 'off' for somebody
 * who has granted permission but whose subscription was dropped — which is the state
 * `sync` exists to repair, and it cannot repair a state it is never told about.
 */
export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (!(await serverKey())) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission !== 'granted') return 'off';
  return (await existingSubscription()) ? 'on' : 'off';
}

/**
 * Ask for permission and register this device.
 *
 * CALL THIS FROM A DELIBERATE TAP AND NOWHERE ELSE. `requestPermission()` may be shown
 * once per origin, in effect: a person who dismisses or refuses it can only undo that
 * through browser settings most people never open, and Chrome hardens the block after a
 * refusal. So the cost of asking at the wrong moment is not a lost prompt, it is the
 * feature being permanently unavailable to that person. Nothing in this app asks on load.
 */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';

  const key = await serverKey();
  if (!key) return 'unavailable';

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'blocked' : 'off';

  const registration = await navigator.serviceWorker.ready;
  /*
   * An existing subscription is REUSED rather than replaced. Re-subscribing on a browser
   * that already has one is not free — it can mint a new endpoint, which orphans the row
   * the server is currently sending to and costs one delivery cycle to discover.
   */
  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      // Every browser requires this; a content-free push is not something the platforms
      // will deliver, and the server has nothing to send that is not worth showing.
      applicationServerKey: decodeKey(key),
    }));

  await register(subscription, key);
  return 'on';
}

/**
 * Stop notifying this device.
 *
 * BOTH HALVES, AND THE SERVER FIRST. `unsubscribe()` invalidates the endpoint at the push
 * service, after which the row on our side can never be reached — so dropping it first
 * would leave a row nothing can clear except a failed send. Doing the server first means
 * the worst case is a browser subscription with no row behind it, which is inert.
 *
 * The permission is NOT revoked, because a page cannot revoke it. Turning notifications
 * back on later therefore needs no second prompt, which is the behaviour somebody
 * toggling a switch expects.
 */
export async function disablePush(): Promise<PushState> {
  const subscription = await existingSubscription();
  if (!subscription) return (await pushState()) === 'blocked' ? 'blocked' : 'off';

  await authedFetch('/me/push/subscription', {
    method: 'DELETE',
    body: { endpoint: subscription.endpoint },
  }).catch(() => {
    // The local unsubscribe below still runs. A row we failed to delete stops working the
    // moment the endpoint is invalidated, and the next send prunes it.
  });

  await subscription.unsubscribe().catch(() => {});
  return 'off';
}

/**
 * Reconcile, silently, on every console load. NEVER asks for permission.
 *
 * FOUR THINGS DRIFT, and all four are invisible until a notification fails to arrive:
 *
 *   - a subscription EXPIRES; browsers rotate them, and `pushsubscriptionchange` is not
 *     implemented everywhere, so the reliable repair is to re-post what we hold;
 *   - the row was PRUNED after a run of failed sends while the device was offline;
 *   - somebody signed in as a DIFFERENT USER on this device, and the row still points at
 *     the previous one — the 409 path in `register` is what moves it;
 *   - the VAPID key was ROTATED, so the held subscription is bound to a dead key.
 *
 * Cheap enough to run every time: one small POST for a browser that has already granted
 * permission, and an immediate return for every browser that has not.
 */
export async function syncPushSubscription(): Promise<void> {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return;

    const key = await serverKey();
    if (!key) return;

    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    // No subscription despite permission being granted is the expired/cleared case. Safe
    // to subscribe without a prompt: permission is already held, so nothing is shown.
    const target =
      subscription ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeKey(key),
      }));

    await register(target, key);
  } catch {
    /*
     * Swallowed entirely, and this is the one place that is unambiguously right. This
     * runs on every console mount for its side effect alone; nothing on screen is waiting
     * for it, and a person opening their dashboard must never be shown a dialog about a
     * push service. A failure costs one reconciliation and the next mount retries.
     */
  }
}

/**
 * Called on the way out, before the session is revoked.
 *
 * SHARED DEVICES ARE THE WHOLE REASON. These are shop-floor phones and reception tablets:
 * without this, the person who signs out keeps receiving their own leave decisions on a
 * handset now in somebody else's hands. It also spares the next person the 409 path in
 * `register`, since the endpoint is invalidated here.
 *
 * Never throws and never blocks — see SignOutButton for why a person who has decided to
 * leave must always be able to.
 */
export async function forgetPushOnSignOut(): Promise<void> {
  try {
    await disablePush();
  } catch {
    // Signing out matters more than tidying up. A row left behind stops working as soon
    // as the endpoint dies, and a send to it is pruned on the 410.
  }
}
