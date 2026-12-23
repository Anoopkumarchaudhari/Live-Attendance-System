#!/usr/bin/env node
/**
 * Regenerates the installed-app icon set from app/icon.png.
 *
 * An installable app is judged by its icon before it is judged by anything else: it is
 * what sits on a home screen, in a Windows Start menu and in a macOS dock, at a size the
 * browser will not resize for you. Chrome refuses to treat a manifest as installable
 * without a 192px icon, and shows a blank splash without a 512px one.
 *
 * WHY THIS IS HAND-ROLLED. The obvious tool is `sharp`, and it is not in this workspace —
 * pulling a ~30MB native, platform-gated binary into the web app's dependency tree to run
 * a resize FOUR TIMES, at build-authoring time, never at runtime, is a bad trade. The
 * source is a 256x256 8-bit RGBA non-interlaced PNG, which is the one case a decoder can
 * cover in a hundred lines: inflate, unfilter, resample, deflate. Node's zlib does the
 * only genuinely hard part.
 *
 * It is a SCRIPT, not a build step. The logo changes about once in the life of a product,
 * and the outputs are committed — so a broken `pnpm install` on a new machine cannot mean
 * an app with no icon. Run it when app/icon.png changes:
 *
 *   node apps/web/scripts/generate-pwa-icons.mjs
 */

import { deflateSync, inflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const WEB = join(here, '..');
const SOURCE = join(WEB, 'app', 'icon.png');
const OUT_DIR = join(WEB, 'public', 'icons');
/**
 * The Apple icon goes back into app/ AND OVERWRITES WHAT IS THERE.
 *
 * app/apple-icon.png is a Next file convention: its mere presence makes Next emit the
 * <link rel="apple-touch-icon"> that iOS reads, at the right URL, with a cache-busting
 * hash. Writing a second copy under public/ and pointing metadata at it would leave two
 * apple-touch-icon tags in the head and iOS picking whichever it liked.
 *
 * The file that was committed here was 47% TRANSPARENT, which is the specific bug this
 * regenerates away: iOS does not honour alpha on a home-screen icon, it composites onto
 * BLACK — and this mark is a black pupil inside a dark grey crescent. On an iPhone it came
 * out as a black tile with a faint blue smudge. The plated version below is opaque.
 */
const APPLE_ICON = join(WEB, 'app', 'apple-icon.png');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The maskable safe zone.
 *
 * Android does not draw a maskable icon as given — it CROPS it to whatever shape the
 * launcher uses, which on different devices is a circle, a squircle, a rounded square or
 * a teardrop. The spec guarantees only that a centred circle of 80% diameter survives, so
 * anything outside it may be cut off. Filling the frame edge to edge, as the plain icon
 * does, would clip the eye on a circular launcher.
 *
 * 0.62 keeps the mark comfortably inside that circle with room to spare, which is what
 * every platform's own icon does — the visible glyph is never the full tile.
 */
const MASKABLE_SCALE = 0.62;

/**
 * Maskable and Apple icons are painted onto WHITE, and that is not a style choice.
 *
 * Both are composited by the operating system onto a surface this app does not control.
 * iOS in particular does not honour transparency at all: it composites an alpha channel
 * onto BLACK, so a transparent home-screen icon comes out as the mark floating in a black
 * tile — and this mark has a black pupil and a dark grey crescent that would vanish into
 * it. An opaque tile is the only way the icon looks the same on every device.
 */
const PLATE = { r: 31, g: 23, b: 8, a: 255 }; // #1F1708, the bronze bar

// ── PNG decode ────────────────────────────────────────────────────────────────

/** Reads an 8-bit RGBA non-interlaced PNG into a flat Uint8ClampedArray. */
function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Not a PNG.');

  let offset = 8;
  let header = null;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }

    offset += 12 + length;
  }

  if (!header) throw new Error('PNG has no IHDR.');
  if (header.bitDepth !== 8 || header.colorType !== 6 || header.interlace !== 0) {
    throw new Error(
      `Only 8-bit RGBA non-interlaced PNGs are supported ` +
        `(got depth ${header.bitDepth}, colour type ${header.colorType}, ` +
        `interlace ${header.interlace}). Re-export app/icon.png as RGBA.`,
    );
  }

  const { width, height } = header;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const pixels = new Uint8ClampedArray(width * height * 4);

  /*
   * Undoing the row filters.
   *
   * PNG stores each row as one filter-type byte followed by bytes that are DIFFERENCES
   * against the pixel to the left, the row above, or both — that is what makes it
   * compress. Every row has to be reconstructed in order, because rows 2..n are expressed
   * in terms of the already-reconstructed row before them.
   */
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1;
    const to = y * stride;

    for (let x = 0; x < stride; x += 1) {
      const value = raw[from + x];
      // `a` is the byte of the same channel in the pixel to the left, `b` the one
      // directly above, `c` the one above-left. Off the edge of the image they are 0.
      const a = x >= 4 ? pixels[to + x - 4] : 0;
      const b = y > 0 ? pixels[to - stride + x] : 0;
      const c = x >= 4 && y > 0 ? pixels[to - stride + x - 4] : 0;

      let restored;
      switch (filter) {
        case 0:
          restored = value;
          break;
        case 1:
          restored = value + a;
          break;
        case 2:
          restored = value + b;
          break;
        case 3:
          restored = value + ((a + b) >> 1);
          break;
        case 4: {
          // Paeth: pick whichever neighbour the gradient a+b-c is closest to.
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          restored = value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          throw new Error(`Unknown PNG row filter ${filter}.`);
      }

      pixels[to + x] = restored & 0xff;
    }
  }

  return { width, height, pixels };
}

// ── Resampling ────────────────────────────────────────────────────────────────

/**
 * Area-average resampling, on PREMULTIPLIED colour.
 *
 * The premultiply is the part that is easy to skip and visibly wrong without. A fully
 * transparent pixel still carries RGB bytes, and in this logo they are whatever the
 * exporter left behind. Averaging those alongside opaque neighbours drags a halo of that
 * colour around every soft edge — the classic dark fringe on a downscaled transparent
 * logo. Weighting each colour by its own alpha first, then dividing back out, means an
 * invisible pixel contributes nothing to the colour it is averaged into.
 *
 * Area-average rather than bilinear because these are DOWNSCALES from 256px as well as
 * upscales: bilinear reads four samples regardless of how far apart the output pixels
 * are, so a 256 -> 192 pass would skip source pixels entirely and alias the fine grey
 * crescent into stair-steps.
 */
function resample(source, width, height, outWidth, outHeight) {
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  const scaleX = width / outWidth;
  const scaleY = height / outHeight;

  for (let y = 0; y < outHeight; y += 1) {
    // The source rectangle this output pixel covers. Clamped and floored to at least one
    // sample so an upscale (where the box is under a pixel wide) still reads something.
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil((y + 1) * scaleY)));

    for (let x = 0; x < outWidth; x += 1) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil((x + 1) * scaleX)));

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;

      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const i = (sy * width + sx) * 4;
          const alpha = source[i + 3] / 255;
          r += source[i] * alpha;
          g += source[i + 1] * alpha;
          b += source[i + 2] * alpha;
          a += source[i + 3];
          count += 1;
        }
      }

      const meanAlpha = a / count;
      const o = (y * outWidth + x) * 4;
      // Dividing the premultiplied sum back out. Guarded: a fully transparent box would
      // divide by zero, and its colour is meaningless anyway.
      const unpremultiply = meanAlpha > 0 ? 255 / meanAlpha : 0;
      out[o] = (r / count) * unpremultiply;
      out[o + 1] = (g / count) * unpremultiply;
      out[o + 2] = (b / count) * unpremultiply;
      out[o + 3] = meanAlpha;
    }
  }

  return out;
}

/** Source-over composite of `sprite` centred on an opaque `plate`-coloured tile. */
function onPlate(sprite, spriteSize, tileSize) {
  const out = new Uint8ClampedArray(tileSize * tileSize * 4);

  for (let i = 0; i < tileSize * tileSize; i += 1) {
    out[i * 4] = PLATE.r;
    out[i * 4 + 1] = PLATE.g;
    out[i * 4 + 2] = PLATE.b;
    out[i * 4 + 3] = PLATE.a;
  }

  const inset = Math.round((tileSize - spriteSize) / 2);

  for (let y = 0; y < spriteSize; y += 1) {
    for (let x = 0; x < spriteSize; x += 1) {
      const s = (y * spriteSize + x) * 4;
      const alpha = sprite[s + 3] / 255;
      if (alpha === 0) continue;

      const d = ((y + inset) * tileSize + (x + inset)) * 4;
      for (let c = 0; c < 3; c += 1) {
        out[d + c] = sprite[s + c] * alpha + out[d + c] * (1 - alpha);
      }
      out[d + 3] = 255;
    }
  }

  return out;
}

// ── PNG encode ────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encodes RGBA as an 8-bit PNG. Filter 0 throughout: zlib at level 9 does the work. */
function encodePng(pixels, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(pixels.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── The set ───────────────────────────────────────────────────────────────────

const source = decodePng(readFileSync(SOURCE));
mkdirSync(OUT_DIR, { recursive: true });

/**
 * WHAT EACH FILE IS FOR, because none of them is redundant:
 *
 *   icon-192          Chrome's installability floor, and the Android home-screen icon on
 *                     launchers that do not mask.
 *   icon-512          The Android splash screen and the Windows/macOS install dialog.
 *   maskable-*        Android adaptive icons. Declared with purpose "maskable" so the
 *                     launcher crops these instead of the transparent ones above.
 *   apple-icon        iOS ignores the manifest's icons entirely and reads the <link> Next
 *                     emits for this file. 180 is the size iOS asks for; it downscales for
 *                     smaller devices itself.
 */
const OUTPUTS = [
  { path: join(OUT_DIR, 'icon-192.png'), size: 192, plate: false },
  { path: join(OUT_DIR, 'icon-512.png'), size: 512, plate: false },
  { path: join(OUT_DIR, 'maskable-192.png'), size: 192, plate: true, inset: true },
  { path: join(OUT_DIR, 'maskable-512.png'), size: 512, plate: true, inset: true },
  /*
   * Plated but NOT inset. iOS applies its own rounded-rect mask, which clips the corners
   * and nothing else — insetting as well would leave the mark adrift in a field of white,
   * noticeably smaller than every other icon on the home screen.
   */
  { path: APPLE_ICON, size: 180, plate: true, inset: false },
];

for (const { path, size, plate, inset } of OUTPUTS) {
  const inner = inset ? Math.round(size * MASKABLE_SCALE) : size;
  const sprite = resample(source.pixels, source.width, source.height, inner, inner);
  const pixels = plate ? onPlate(sprite, inner, size) : sprite;

  const png = encodePng(pixels, size, size);
  writeFileSync(path, png);
  console.log(
    `  ${path.slice(WEB.length + 1).replace(/\\/g, '/').padEnd(32)} ${size}x${size}  ` +
      `${(png.length / 1024).toFixed(1)} KB`,
  );
}

console.log(`\nWrote ${OUTPUTS.length} icons from app/icon.png.`);
