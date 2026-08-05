"use client";

import { authedFetch } from "./useApi";

/**
 * Getting the punch photo into storage — the two-step upload, in one place.
 *
 * Both consoles punch, and both had their own copy of this. They had drifted in the way
 * duplicated network code always does: neither checked whether the upload actually
 * succeeded, and neither bounded how long it could take.
 *
 * INVARIANT 3 SHAPES THE WHOLE CONTRACT. A punch has to be recordable with the network
 * down, so this NEVER throws — a failure returns null and the caller punches without a
 * photo. What happens next is the server's decision, not this function's: when it can
 * reach the database (so the device is plainly online) it refuses a check-in with no
 * photograph, and when it cannot, the punch is accepted and marked unverified. That
 * split is what keeps a basement punch working while an online one still leaves
 * evidence behind.
 */

/**
 * How long the direct PUT may take before it is abandoned.
 *
 * The object is 40–80 KB, so this is not a bandwidth allowance — it is the point past
 * which waiting is worse than failing. Storage on an address the device cannot route to
 * (a LAN endpoint from a phone, most commonly) does not refuse the connection, it hangs
 * until the browser gives up minutes later. Without this, the punch button appeared
 * dead for that entire time and the person had no idea whether they had checked in.
 */
const UPLOAD_TIMEOUT_MS = 15_000;

export async function uploadPunchPhoto(photo: Blob): Promise<string | null> {
  try {
    const issued = await authedFetch<{ url: string; photoKey: string }>(
      "/attendance/upload-url",
      { method: "POST", body: { contentLength: photo.size } },
    );

    const response = await fetch(issued.url, {
      method: "PUT",
      body: photo,
      headers: { "Content-Type": "image/jpeg" },
      // AbortSignal.timeout is what stops an unroutable host from hanging the punch.
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });

    /*
     * CHECKED, because fetch does not do it for you.
     *
     * fetch only rejects on a network failure — a 403 from an expired signature or a
     * 500 from storage resolves perfectly happily. The old code took that as success
     * and handed the server a key for an object that was never written, so the punch
     * carried a reference to nothing and the eye showed a broken photo with no
     * explanation. Returning null is the honest answer: there is no photo.
     */
    if (!response.ok) {
      console.warn(
        `punch photo upload rejected by storage (${response.status}); recording without it`,
      );
      return null;
    }

    return issued.photoKey;
  } catch (err) {
    /*
     * Logged, not swallowed silently. This catch was once completely quiet, and it hid
     * a validation error that rejected EVERY upload for the life of the feature —
     * punch photos were never stored and nothing anywhere said so. Hiding the failure
     * from the user is right; hiding it from the developer is how a feature stays
     * broken without anyone finding out.
     */
    console.warn("punch photo upload failed; recording without it", err);
    return null;
  }
}
