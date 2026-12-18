import type { Human, Config } from "@vladmandic/human";

/**
 * The face engine.
 *
 * ON THE DEVICE, NOT THE SERVER. Every model runs in the browser, and that is a
 * consequence of invariant 3 rather than a preference: a punch has to be recordable
 * with the database unreachable, so anything the punch depends on has to work offline
 * too. A server-side matcher would make face attendance the one thing that stops
 * working exactly when the network does.
 *
 * WHAT THAT COSTS, STATED PLAINLY. Verification on the client means the scores the
 * server receives are a CLAIM. Somebody who can craft HTTP requests can post
 * `similarity: 1`. The controls that remain real are the ones the server can see: the
 * photo stored beside the punch, the geofence, and the fact that a check was required
 * to have happened at all. Face matching here raises the effort of buddy-punching from
 * "hand your phone over" to "tamper with the app", and produces evidence an owner can
 * look at. It is not an unforgeable authentication factor and is not presented as one.
 *
 * THE MODELS ARE SELF-HOSTED under /models. Not a CDN: a third-party origin would be
 * blocked by the app's CSP, would break in an offline factory, and would hand a
 * stranger the ability to change what runs on every employee's camera.
 */

/**
 * Cosine similarity at or above this counts as the same person.
 *
 * MUST MATCH VERIFY_THRESHOLD on the server (apps/api/src/services/face.service.ts).
 * The server's answer is the one that decides whether attendance is recorded; this one
 * only decides what the scanner says while it is running. When this was the looser of
 * the two, a face scoring 0.65 was told "Matched — hold still" and then refused as
 * "Face does not match", which reads as the app being broken rather than as a refusal.
 */
export const FACE_MATCH_THRESHOLD = 0.7;

/** Below this the frame is treated as a photo-of-a-photo or a screen. */
export const FACE_LIVENESS_THRESHOLD = 0.6;
export const FACE_ANTISPOOF_THRESHOLD = 0.6;

export interface FaceReading {
  /**
   * Empty when the frame was read without the description model — see `readFace`.
   *
   * Callers that compare faces must check for that rather than assuming a reading
   * carries an embedding; `verify` scores an empty descriptor as 0, which fails closed.
   */
  descriptor: number[];
  liveness: number;
  antispoof: number;
  /** Detector confidence for the face box itself. */
  confidence: number;
  /**
   * The mesh, in SOURCE PIXELS — the video's own intrinsic coordinates, not CSS ones.
   *
   * Kept unscaled because the element it is drawn over is `object-cover`: the browser
   * crops and scales the video to fill the box, and only the drawing code knows what
   * that box currently measures. Converting here would bake in a size that is wrong
   * the moment anything reflows.
   */
  mesh: [number, number][];
  /** [x, y, width, height], same source-pixel space as the mesh. */
  box: [number, number, number, number];
  /** The intrinsic frame size the two above are expressed in. */
  source: { width: number; height: number };
}

export interface FaceVerdict extends FaceReading {
  similarity: number;
  matched: boolean;
  live: boolean;
}

/**
 * One instance per tab, created lazily.
 *
 * Loading ~10 MB of weights takes seconds and a lot of memory; doing it per component
 * mount would re-download on every navigation and leak a WebGL context each time.
 */
let engine: Human | null = null;
let loading: Promise<Human> | null = null;

const CONFIG: Partial<Config> = {
  modelBasePath: "/models/",
  /**
   * NO FRAME CACHING, and this one is not negotiable for speed.
   *
   * Human's cache reuses the previous frame's RESULT when the new frame looks similar
   * enough. On a face scanner that is the wrong trade at any price: the thing being
   * measured — is a live person moving in front of this lens — is precisely what "the
   * frame barely changed" would let it skip, and a held-up photograph is the most
   * cache-friendly input there is.
   */
  cacheSensitivity: 0,
  /**
   * The filter pipeline is OFF.
   *
   * It was enabled with every filter set to its no-op value, so each frame paid for a
   * full canvas draw and pixel read-back to produce an image identical to the one that
   * went in. Turning it off removes that copy from every frame of every scan; nothing
   * downstream changes, because nothing was being filtered.
   */
  filter: { enabled: false },
  face: {
    enabled: true,
    detector: { rotation: false, maxDetected: 1, minConfidence: 0.4 },
    // Mesh feeds the alignment that the descriptor is computed from — without it the
    // embedding drifts with head pose and the same person stops matching themselves.
    mesh: { enabled: true },
    iris: { enabled: false },
    description: { enabled: true },
    emotion: { enabled: false },
    // The two that answer "is this a live human in front of the lens".
    antispoof: { enabled: true },
    liveness: { enabled: true },
  },
  // Everything else off: each is another model to download and another few hundred
  // milliseconds per frame, for a question attendance never asks.
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
};

/**
 * Start loading now, so the camera does not have to wait later.
 *
 * THE SLOWEST PART OF A SCAN IS NOT THE SCAN. Roughly ten megabytes of weights are
 * fetched, decoded and warmed up the first time the engine is touched, and until this
 * existed all of it happened between the person tapping Check In and the camera
 * appearing — several seconds of a dialog saying "Loading the face models…" at the one
 * moment they are in a hurry. Called from the pages that own a punch button, it moves
 * that work into the time somebody spends reading the screen.
 *
 * Fire-and-forget by design: the result is memoised in `engine`, so whoever opens the
 * scanner either finds it ready or awaits the same in-flight promise. A failure here is
 * swallowed because there is nothing to tell anybody yet — the scanner will hit the
 * same failure and report it in the place where it matters.
 */
export function prefetchFaceEngine(): void {
  if (engine || loading) return;
  void loadFaceEngine().catch(() => {});
}

export async function loadFaceEngine(): Promise<Human> {
  if (engine) return engine;
  if (loading) return loading;

  loading = (async () => {
    /**
     * Dynamic, for two reasons.
     *
     * Size: the library and its TFJS runtime are megabytes, and nobody who never opens
     * the Live page should download them.
     *
     * And it must never be resolved during the SERVER build. The package's exports map
     * offers `node` and `import` as CONDITIONS rather than subpaths, so there is no way
     * to name the browser file directly — asking for it server-side selects
     * `human.node.js`, which requires the native `@tensorflow/tfjs-node` addon and
     * fails the build. Everything reaching this module is loaded client-only (see
     * FaceScanner's dynamic import), so the browser condition is the one that applies.
     */
    const module = (await import("@vladmandic/human")) as unknown as {
      Human: new (config: Partial<Config>) => Human;
    };

    const instance = new module.Human(CONFIG);
    await instance.load();
    await instance.warmup();
    engine = instance;
    return instance;
  })();

  return loading;
}

/**
 * Read one frame.
 *
 * Returns null when there is no usable face — no face at all, or more than one. Two
 * people in frame is ambiguous about who is punching, and guessing is how somebody
 * else's face marks your attendance. The caller keeps sampling; a person moving in
 * front of a camera produces plenty of frames.
 *
 * `descriptor: false` SKIPS THE EMBEDDING MODEL for this frame, which is most of what
 * makes a scan feel slow. Every frame used to run it, including the many at the start
 * where the person is still turning towards the camera and the answer is thrown away
 * unread — the liveness gate has not passed yet, so nothing is compared. The models are
 * already loaded either way; this only decides which of them run on THIS frame, and the
 * caller turns it back on the moment an embedding could actually be used.
 */
export async function readFace(
  human: Human,
  /** A camera frame, or a still photo drawn onto a canvas (an uploaded profile photo). */
  source: HTMLVideoElement | HTMLCanvasElement,
  options: { descriptor?: boolean } = {},
): Promise<FaceReading | null> {
  const wantDescriptor = options.descriptor ?? true;

  /**
   * THE FLAG IS ALWAYS SENT EXPLICITLY, both true and false. This is not defensive
   * style — it is the only correct way to call this library.
   *
   * `detect(input, userConfig)` does `this.config = mergeDeep(this.config, userConfig)`.
   * The override is NOT scoped to the call: it is written into the shared engine and
   * persists. So sending `{ description: { enabled: false } }` once and then `{}` on
   * later frames leaves the model disabled forever — `{}` merges nothing, and there is
   * nothing left to turn it back on.
   *
   * That mistake cost a working scanner: after the first frame no embedding was ever
   * produced, so no frame could match, the loop ran until the person gave up, and the
   * same dead engine broke profile enrolment in that tab too. Passing the flag both
   * ways means every call re-states the truth and the mutation is always corrected.
   *
   * Mesh stays on regardless: the overlay is drawn from it, the blink check reads its
   * eyelid landmarks, and the embedding is computed from the alignment it provides.
   */
  const result = await human.detect(source, {
    face: { description: { enabled: wantDescriptor } },
  });
  const face = result.face?.[0];

  if (!face || result.face.length !== 1) return null;
  // Only when one was asked for. A frame read without the description model has no
  // embedding by construction, and treating that as "no usable face" would discard
  // every frame of the alignment phase — including the liveness scores it exists for.
  if (wantDescriptor && (!face.embedding || face.embedding.length === 0)) return null;

  const box: [number, number, number, number] = face.box ?? [0, 0, 0, 0];

  return {
    descriptor: face.embedding ? Array.from(face.embedding) : [],
    // Human reports these as 0..1 confidences; absent means the model did not run on
    // this frame, which is treated as "not proven live" rather than as a pass.
    liveness: typeof face.live === "number" ? face.live : 0,
    antispoof: typeof face.real === "number" ? face.real : 0,
    confidence: face.faceScore ?? face.score ?? 0,
    // Mesh is what the overlay draws. It is already computed for the alignment the
    // descriptor depends on, so carrying it costs nothing beyond the array copy.
    mesh: (face.mesh ?? []).map((point) => [point[0], point[1]] as [number, number]),
    box: [box[0], box[1], box[2], box[3]],
    // By shape, not `instanceof`: a video has `videoWidth`, a canvas does not — and the
    // DOM classes do not exist where the unit tests run.
    source:
      "videoWidth" in source
        ? { width: source.videoWidth, height: source.videoHeight }
        : { width: source.width, height: source.height },
  };
}

/**
 * The triangle list that turns 468 loose points into a mesh.
 *
 * Read off the engine rather than hard-coded: it is the same table the face model was
 * trained against, and a copied one would silently disagree if the model version ever
 * moved. Returns an empty list rather than throwing — a missing triangulation costs
 * the wireframe, which is decoration, not the check.
 */
export function faceTriangulation(human: Human): readonly number[] {
  const table = (human as unknown as { faceTriangulation?: number[] }).faceTriangulation;
  return Array.isArray(table) ? table : [];
}

/**
 * Cosine similarity, computed here rather than taken from the library.
 *
 * The enrolled descriptor arrives from the database as a plain array, so both sides of
 * the comparison are ordinary numbers and the arithmetic is inspectable. Guards on
 * length and magnitude: mismatched lengths mean the enrolment predates a model change
 * and must not silently compare as a partial match, and a zero vector would divide by
 * zero into NaN.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }

  if (normA === 0 || normB === 0) return 0;
  const similarity = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  // Clamped: floating point can hand back 1.0000000000000002, which then fails a
  // schema that says "at most 1".
  return Math.min(1, Math.max(0, similarity));
}

/**
 * Eye openness, as a ratio of eyelid gap to eye width.
 *
 * Read off the MESH, so no extra model is downloaded for it — the landmarks are
 * already computed for the alignment the descriptor depends on. Dividing by the eye's
 * own width is what makes it comparable between a face filling the frame and one
 * standing back: both distances scale together, the ratio does not.
 *
 * Indices are MediaPipe FaceMesh's canonical numbering, which is what the model this
 * app loads emits. Returns null when the mesh is too short to contain them rather
 * than indexing into nothing and reporting a confident zero — a false "eyes closed"
 * would read as a blink that never happened.
 */
const LEFT_EYE = { top: 159, bottom: 145, inner: 133, outer: 33 };
const RIGHT_EYE = { top: 386, bottom: 374, inner: 362, outer: 263 };

export function eyeOpenness(mesh: readonly [number, number][]): number | null {
  const need = Math.max(RIGHT_EYE.outer, LEFT_EYE.outer, RIGHT_EYE.top, LEFT_EYE.top);
  if (mesh.length <= need) return null;

  const ratio = (eye: typeof LEFT_EYE): number | null => {
    const top = mesh[eye.top];
    const bottom = mesh[eye.bottom];
    const inner = mesh[eye.inner];
    const outer = mesh[eye.outer];
    if (!top || !bottom || !inner || !outer) return null;

    const lid = Math.hypot(top[0] - bottom[0], top[1] - bottom[1]);
    const span = Math.hypot(inner[0] - outer[0], inner[1] - outer[1]);
    // A zero-width eye means the landmarks collapsed; dividing would be Infinity.
    return span > 0 ? lid / span : null;
  };

  const left = ratio(LEFT_EYE);
  const right = ratio(RIGHT_EYE);
  if (left === null || right === null) return null;
  // Averaged: winking is not blinking, and one eye occluded by a hand or a hair
  // should not read as a blink on its own.
  return (left + right) / 2;
}

/**
 * A blink, watched for over successive frames.
 *
 * RELATIVE TO THE PERSON, not to a fixed number. Resting eye openness varies enormously
 * between faces — narrow eyes, glasses, camera angle — so a global "closed below 0.18"
 * either never fires for some people or fires constantly for others. This learns the
 * open baseline from the frames it has seen and then looks for a genuine dip away from
 * it, so the same code works on every face it meets.
 *
 * A blink is a dip AND a recovery. Requiring the eyes to open again is what stops a
 * photograph of somebody with their eyes shut from registering as one.
 */
export function createBlinkDetector(): {
  feed: (openness: number | null) => boolean;
  reset: () => void;
} {
  /** Highest openness seen — the person's own "eyes open". */
  let baseline = 0;
  let closed = false;
  let framesSeen = 0;

  return {
    feed(openness) {
      if (openness === null) return false;
      framesSeen += 1;

      // Decays slightly each frame so a single bad landmark spike does not set an
      // unreachable baseline and jam the detector for the rest of the session.
      baseline = Math.max(openness, baseline * 0.995);

      // A few frames of settling first. The very first frame would otherwise BE the
      // baseline, and any natural variation below it would read as a blink.
      if (framesSeen < 4 || baseline <= 0) return false;

      const ratio = openness / baseline;
      if (!closed && ratio < 0.62) {
        closed = true;
        return false;
      }
      if (closed && ratio > 0.82) {
        closed = false;
        return true;
      }
      return false;
    },
    reset() {
      baseline = 0;
      closed = false;
      framesSeen = 0;
    },
  };
}

/**
 * How confident the two anti-spoof models are, and what that means for this frame.
 *
 * THREE OUTCOMES, not two. A single threshold has to choose between waving through
 * borderline frames and refusing people whose lighting is merely poor; neither is
 * right, and the middle band is where most real scans of real people land. So a
 * confident score passes, a hopeless one is refused, and the band between them asks
 * for something a photograph cannot do — a blink.
 *
 * Both models must clear the bar, never either: anti-spoof catches a printed photo or
 * a screen, liveness catches a still frame of a real face. They fail differently, and
 * that is the whole reason two of them are shipped.
 */
export type LivenessVerdict = "pass" | "blink" | "reject";

export const LIVENESS_CONFIDENT = 0.82;

export function judgeLiveness(reading: FaceReading): LivenessVerdict {
  const weakest = Math.min(reading.liveness, reading.antispoof);
  if (weakest >= LIVENESS_CONFIDENT) return "pass";
  if (
    reading.liveness >= FACE_LIVENESS_THRESHOLD &&
    reading.antispoof >= FACE_ANTISPOOF_THRESHOLD
  ) {
    return "blink";
  }
  return "reject";
}

export function verify(reading: FaceReading, enrolled: readonly number[]): FaceVerdict {
  const similarity = cosineSimilarity(reading.descriptor, enrolled);
  return {
    ...reading,
    similarity,
    matched: similarity >= FACE_MATCH_THRESHOLD,
    // BOTH checks, not either. Anti-spoof catches a printed photo or a screen;
    // liveness catches a still frame of a real face. They fail differently.
    live:
      reading.liveness >= FACE_LIVENESS_THRESHOLD &&
      reading.antispoof >= FACE_ANTISPOOF_THRESHOLD,
  };
}
