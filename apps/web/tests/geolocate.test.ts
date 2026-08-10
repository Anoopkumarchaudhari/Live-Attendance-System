import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentPosition, geolocationMessage } from '../lib/geolocate';

/**
 * The failure this file exists for.
 *
 * `getCurrentPosition` rejects with a `GeolocationPositionError`, which is NOT an
 * `Error` — and `describeError` branches on `err instanceof Error`. So a denied
 * permission, a dead GPS and a timeout all reached the user as the same sentence,
 * "An unexpected error occurred", with no code and no way forward, on the one screen
 * whose entire job is one button.
 *
 * That is invisible to types (the callback's parameter is correctly typed; the problem
 * is what the object IS at runtime) and invisible to a passing punch, so it is asserted
 * here by name.
 */

const original = globalThis.navigator;

/** A navigator whose geolocation fails the way a browser's does — with a plain object. */
function withGeolocation(impl: Partial<Geolocation>) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { geolocation: impl },
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    value: original,
    configurable: true,
    writable: true,
  });
});

describe('geolocationMessage', () => {
  it('says something different, and actionable, for each of the three', () => {
    const denied = geolocationMessage(1);
    const unavailable = geolocationMessage(2);
    const timeout = geolocationMessage(3);

    expect(denied).toMatch(/allow location/i);
    expect(unavailable).toMatch(/location is switched on/i);
    expect(timeout).toMatch(/try again/i);

    // Three problems, three answers. Collapsing any two is how somebody is sent to
    // change a browser setting that was never the reason their punch failed.
    expect(new Set([denied, unavailable, timeout]).size).toBe(3);
  });

  it('still says something usable for a code it has never seen', () => {
    expect(geolocationMessage(99)).toMatch(/try again/i);
    expect(geolocationMessage(99)).not.toMatch(/unexpected/i);
  });
});

describe('currentPosition', () => {
  it('rejects with a real Error, so the dialog can read it', async () => {
    withGeolocation({
      // Exactly what a browser passes: a plain object with a numeric code, not an Error.
      getCurrentPosition: (_ok, fail) =>
        fail?.({ code: 1, message: '', PERMISSION_DENIED: 1 } as GeolocationPositionError),
    });

    await expect(currentPosition()).rejects.toBeInstanceOf(Error);
    await expect(currentPosition()).rejects.toThrow(/allow location/i);
  });

  it('keeps which failure it was on the error name', async () => {
    withGeolocation({
      getCurrentPosition: (_ok, fail) =>
        fail?.({ code: 3, message: '' } as GeolocationPositionError),
    });

    await currentPosition().catch((err: Error) => {
      expect(err.name).toBe('Geolocation(3)');
    });
    expect.assertions(1);
  });

  it('accepts a recent fix rather than demanding a fresh one', async () => {
    /*
     * The other half of the bug. `maximumAge` defaults to 0, which forbids the browser
     * from answering with the position it already has — so every punch waited on new
     * hardware output inside the timeout, and on a laptop positioning by wifi that is
     * the request that fails. The Live screens already watch with a 30-second age and
     * print what it says; the punch now agrees with the number on screen.
     */
    const options = vi.fn();
    withGeolocation({
      getCurrentPosition: (ok, _fail, opts) => {
        options(opts);
        ok({ coords: { latitude: 1, longitude: 2, accuracy: 9 } } as GeolocationPosition);
      },
    });

    await currentPosition();
    expect(options).toHaveBeenCalledWith(
      expect.objectContaining({ enableHighAccuracy: true, maximumAge: 30_000 }),
    );
  });

  it('rejects readably on a device with no geolocation at all', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
      writable: true,
    });
    await expect(currentPosition()).rejects.toThrow(/cannot report its location/i);
  });
});
