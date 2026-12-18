import { loadFaceEngine, readFace } from "./face";

/**
 * Turning a photo from the gallery into a profile photo the owner can approve (0043).
 *
 * The browser does all of it — decode, find the face, read its template, crop, compress
 * — so what travels is a 400 px JPEG and a list of numbers, never the original file.
 * A phone photo is often 4–12 MB with the location it was taken at in its metadata;
 * re-drawing it onto a canvas drops both.
 *
 * NOTHING HERE DECIDES WHETHER THE PHOTO IS USED. It only refuses what could never be
 * matched against (no face, a face too small to read). Whether this is really the
 * person is the owner's call, made by looking at it.
 */

/** Long side the photo is read at. Big enough for a face across a room, small enough
 *  that a 48-megapixel original does not exhaust a cheap phone's memory. */
const READ_AT = 1280;
/** The stored photo: square, the size a live capture is stored at. */
const STORED = 400;
/** A face narrower than this (at READ_AT) gives a template that matches nobody. */
const MIN_FACE_PX = 64;

export class FacePhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FacePhotoError";
  }
}

export interface PreparedFacePhoto {
  photo: Blob;
  /** An object URL for the preview. The caller revokes it. */
  previewUrl: string;
  descriptor: number[];
}

/**
 * The square to keep: the face with room around it, as a passport photo would.
 *
 * Pure so it can be tested — the rest of this file needs a real browser. The square is
 * shrunk to fit inside the image and then slid back inside it, so a face near an edge
 * keeps a whole square rather than a strip of black.
 */
export function cropAroundFace(
  box: readonly [number, number, number, number],
  image: { width: number; height: number },
): { x: number; y: number; size: number } {
  const [bx, by, bw, bh] = box;
  const size = Math.round(Math.min(Math.max(bw, bh) * 2.2, image.width, image.height));
  // A little above centre: the forehead and hair are part of a recognisable face, the
  // chest is not.
  const cx = bx + bw / 2;
  const cy = by + bh / 2 - bh * 0.1;
  const x = Math.round(Math.min(Math.max(cx - size / 2, 0), image.width - size));
  const y = Math.round(Math.min(Math.max(cy - size / 2, 0), image.height - size));
  return { x, y, size };
}

/** The scale that fits the long side into `limit`, never enlarging. */
export function fitScale(width: number, height: number, limit: number): number {
  const long = Math.max(width, height);
  return long > limit ? limit / long : 1;
}

async function decode(file: File): Promise<ImageBitmap> {
  if (!file.type.startsWith("image/")) {
    throw new FacePhotoError("That file is not a photo. Choose a JPG or PNG picture.");
  }
  try {
    // "from-image" applies the EXIF rotation, so a photo taken with the phone held
    // upright is not read lying on its side — the face detector would miss it.
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new FacePhotoError(
      "This photo could not be opened. Choose a JPG or PNG picture, or take one with the camera instead.",
    );
  }
}

function toJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new FacePhotoError("The photo could not be prepared.")),
      "image/jpeg",
      0.8,
    ),
  );
}

export async function prepareFacePhoto(file: File): Promise<PreparedFacePhoto> {
  const bitmap = await decode(file);
  try {
    const scale = fitScale(bitmap.width, bitmap.height, READ_AT);
    const full = document.createElement("canvas");
    full.width = Math.max(1, Math.round(bitmap.width * scale));
    full.height = Math.max(1, Math.round(bitmap.height * scale));
    full.getContext("2d")?.drawImage(bitmap, 0, 0, full.width, full.height);

    const human = await loadFaceEngine();
    const reading = await readFace(human, full, { descriptor: true });
    if (!reading) {
      throw new FacePhotoError(
        "No face was found in this photo. Choose a clear photo of just you, facing the camera.",
      );
    }
    if (reading.box[2] < MIN_FACE_PX) {
      throw new FacePhotoError(
        "Your face is too small in this photo. Choose a closer photo, like a passport photo.",
      );
    }

    const crop = cropAroundFace(reading.box, full);
    const out = document.createElement("canvas");
    out.width = STORED;
    out.height = STORED;
    out
      .getContext("2d")
      ?.drawImage(full, crop.x, crop.y, crop.size, crop.size, 0, 0, STORED, STORED);

    const photo = await toJpeg(out);
    return { photo, previewUrl: URL.createObjectURL(photo), descriptor: reading.descriptor };
  } finally {
    bitmap.close();
  }
}
