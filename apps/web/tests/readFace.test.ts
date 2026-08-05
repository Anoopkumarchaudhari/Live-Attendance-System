import { describe, expect, it } from "vitest";
import type { Human } from "@vladmandic/human";
import { readFace } from "../lib/face";

/**
 * THE BUG THIS FILE EXISTS FOR.
 *
 * `readFace` can skip the embedding model on frames where nothing will be compared,
 * which is most of what makes a scan feel fast. It asked for that with a per-call
 * config override, on the reasonable assumption that a config passed to one call
 * applies to one call.
 *
 * It does not. Human's detect does:
 *
 *     this.config = mergeDeep(this.config, userConfig)
 *
 * The override is written into the SHARED ENGINE and persists. There is one engine per
 * tab, created once and reused, so disabling the description model for a single frame
 * disabled it for every frame after it — and `{}` on the next call merges nothing, so
 * nothing turned it back on.
 *
 * The result was a scanner that never finished. No embedding meant no match, no match
 * meant no streak, and the camera sat on "Hold still" until the person gave up. It also
 * poisoned profile enrolment, which shares the engine.
 *
 * So these tests are about the CALL, not about faces: whatever readFace asks for has to
 * be stated explicitly every time, because the thing it is talking to remembers.
 */

/** Enough of a face for readFace to build a reading from. */
function detectedFace(withEmbedding: boolean) {
  return {
    box: [0, 0, 10, 10] as [number, number, number, number],
    mesh: [[1, 2]] as [number, number][],
    live: 0.9,
    real: 0.9,
    faceScore: 0.9,
    ...(withEmbedding ? { embedding: [0.1, 0.2, 0.3] } : {}),
  };
}

/**
 * A stand-in for Human that reproduces the one behaviour that matters: it MERGES each
 * call's config into persistent state, and honours whatever that state currently says.
 *
 * A stub that treated the override as per-call would pass against the broken code,
 * which is precisely how this shipped.
 */
function stubHuman() {
  const config = { face: { description: { enabled: true } } };
  const calls: boolean[] = [];

  const human = {
    async detect(_input: unknown, userConfig?: { face?: { description?: { enabled?: boolean } } }) {
      const asked = userConfig?.face?.description?.enabled;
      if (asked !== undefined) config.face.description.enabled = asked;

      // What the engine would actually do this frame, given its CURRENT state.
      const enabled = config.face.description.enabled;
      calls.push(enabled);
      return { face: [detectedFace(enabled)] };
    },
  } as unknown as Human;

  return { human, calls, config };
}

const video = { videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;

describe("readFace and the engine's persistent config", () => {
  it("computes an embedding when one is asked for", async () => {
    const { human } = stubHuman();
    const reading = await readFace(human, video, { descriptor: true });

    expect(reading?.descriptor).toHaveLength(3);
  });

  it("skips the embedding when one is not — that is the whole optimisation", async () => {
    const { human, calls } = stubHuman();
    const reading = await readFace(human, video, { descriptor: false });

    expect(calls).toEqual([false]);
    // A reading, not null: the liveness scores on this frame are still real and the
    // caller needs them. Only the embedding is absent.
    expect(reading).not.toBeNull();
    expect(reading?.descriptor).toEqual([]);
    expect(reading?.liveness).toBe(0.9);
  });

  it("TURNS THE MODEL BACK ON after a frame that skipped it", async () => {
    // The regression. Frame one skips, frame two asks for an embedding, and frame two
    // must actually get one — the engine is still carrying frame one's instruction.
    const { human, calls } = stubHuman();

    await readFace(human, video, { descriptor: false });
    const reading = await readFace(human, video, { descriptor: true });

    expect(calls).toEqual([false, true]);
    expect(reading?.descriptor).toHaveLength(3);
  });

  it("leaves the shared engine enabled, so the next scan is not poisoned", async () => {
    // The engine outlives the scanner. A dialog that closed with description disabled
    // broke the NEXT thing to open a camera in that tab — most damagingly profile
    // enrolment, where the failure looks like the photo simply never saving.
    const { human, config } = stubHuman();

    await readFace(human, video, { descriptor: false });
    await readFace(human, video, { descriptor: true });

    expect(config.face.description.enabled).toBe(true);
  });

  it("defaults to asking for an embedding", async () => {
    // Callers that never opt in — the enrolment dialog — must be unaffected by the
    // optimisation existing at all.
    const { human, calls } = stubHuman();
    await readFace(human, video, { descriptor: false });
    await readFace(human, video);

    expect(calls).toEqual([false, true]);
  });
});

describe("what readFace refuses", () => {
  it("returns null when more than one face is in frame", async () => {
    // Two people is ambiguous about who is punching, and guessing is how somebody
    // else's face marks your attendance.
    const human = {
      async detect() {
        return { face: [detectedFace(true), detectedFace(true)] };
      },
    } as unknown as Human;

    expect(await readFace(human, video)).toBeNull();
  });

  it("returns null when an embedding was asked for and none came back", async () => {
    // Fails closed: a frame that was supposed to produce a descriptor and did not is
    // unusable, and must not reach the comparison as an empty vector.
    const human = {
      async detect() {
        return { face: [detectedFace(false)] };
      },
    } as unknown as Human;

    expect(await readFace(human, video, { descriptor: true })).toBeNull();
  });
});
