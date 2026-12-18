import { describe, expect, it } from 'vitest';
import { cropAroundFace, fitScale } from '../lib/facePhoto';

/**
 * The geometry of an uploaded profile photo. The rest of lib/facePhoto needs a real
 * browser (canvas, createImageBitmap, the face models); these two decide what part of
 * the picture the owner is shown and how big it is read, and they are pure.
 */

describe('cropAroundFace', () => {
  const image = { width: 1000, height: 800 };

  it('keeps a square with room around a face in the middle', () => {
    const crop = cropAroundFace([450, 350, 100, 100], image);
    expect(crop.size).toBe(220);
    // Centred horizontally, nudged up a little for the forehead.
    expect(crop.x).toBe(390);
    expect(crop.y).toBe(280);
  });

  it('slides the square back inside the picture for a face at a corner', () => {
    const crop = cropAroundFace([0, 0, 100, 100], image);
    expect(crop).toEqual({ x: 0, y: 0, size: 220 });

    const far = cropAroundFace([950, 750, 50, 50], image);
    expect(far.x + far.size).toBeLessThanOrEqual(image.width);
    expect(far.y + far.size).toBeLessThanOrEqual(image.height);
  });

  it('never asks for more than the picture has', () => {
    const crop = cropAroundFace([100, 100, 600, 600], image);
    expect(crop.size).toBe(800);
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.y).toBe(0);
    expect(crop.x + crop.size).toBeLessThanOrEqual(image.width);
  });
});

describe('fitScale', () => {
  it('shrinks the long side to the limit', () => {
    expect(fitScale(4000, 3000, 1280)).toBeCloseTo(0.32);
    expect(fitScale(3000, 4000, 1280)).toBeCloseTo(0.32);
  });

  it('never enlarges a small picture', () => {
    expect(fitScale(640, 480, 1280)).toBe(1);
  });
});
