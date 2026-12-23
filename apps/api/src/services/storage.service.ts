import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import type { Env } from '../env.js';

/**
 * Punch photos (§6.6).
 *
 * INVARIANT 9: image bytes NEVER traverse the API server. 2,000 punches × 80 KB is
 * 160 MB; routing that through Node means 16 MB/s in, 16 MB/s straight back out, and
 * 160 MB of buffers resident during the exact fifteen minutes the product has to
 * work. The client PUTs directly to R2 and sends only the key.
 *
 *   1. POST /api/attendance/upload-url  -> presigned PUT URL   (~200 bytes)
 *   2. PUT  https://<acct>.r2.cloudflarestorage.com/...        <- 80 KB DIRECT
 *   3. POST /api/attendance/check-in    -> { photoKey, ... }   (~400 bytes)
 */

export const PRESIGNED_UPLOAD_TTL_SECONDS = 300;
export const SIGNED_DOWNLOAD_TTL_SECONDS = 300;

/**
 * Download URLs are signed against the START of a 10-minute window, not "now".
 *
 * A URL signed at the current second is different on every API response, so the browser
 * re-downloaded every photo and logo on every screen (the company logo alone is often
 * hundreds of KB, at one full round trip to a distant server each time). Signed against
 * the window start, the same key gives a byte-identical URL for 10 minutes and the
 * browser cache answers it.
 *
 * Every URL is still valid for at least SIGNED_DOWNLOAD_TTL_SECONDS after it is handed
 * out; the cost is that it can live up to TTL + window (15 minutes) instead of 5.
 */
export const SIGNED_DOWNLOAD_WINDOW_SECONDS = 600;

export function downloadSigning(nowMs: number): { signingDate: Date; expiresIn: number } {
  const windowMs = SIGNED_DOWNLOAD_WINDOW_SECONDS * 1000;
  return {
    signingDate: new Date(Math.floor(nowMs / windowMs) * windowMs),
    expiresIn: SIGNED_DOWNLOAD_TTL_SECONDS + SIGNED_DOWNLOAD_WINDOW_SECONDS,
  };
}

/** A 400 px JPEG at quality 72 is ~40–80 KB. Anything past this is not that. */
export const MAX_PHOTO_BYTES = 512 * 1024;

/**
 * A company logo is a PNG, so it gets its own ceiling.
 *
 * PNG is lossless and keeps its alpha channel, which a logo needs: the console header
 * is a navy band and the payslip is white paper, and the same file has to sit on both
 * without a white box around it. That costs bytes a JPEG would not — a 512 px logo with
 * flat colour is 20–60 KB, a photographic one can reach 300 — so the ceiling is a
 * little higher than a punch photo's rather than the same number reused.
 */
export const MAX_LOGO_BYTES = 768 * 1024;

export interface Storage {
  createUploadUrl(input: {
    companyId: string;
    userId: string;
    workDate: string;
    contentLength: number;
    purpose: PhotoKind;
  }): Promise<{ url: string; photoKey: string; punchId: string; expiresAt: string }>;
  createDownloadUrl(photoKey: string): Promise<string>;
  headObject(photoKey: string): Promise<{ exists: boolean; contentLength: number }>;
  /**
   * Returns the keys that were ACTUALLY deleted, not a count.
   *
   * A count cannot say *which* ones succeeded, and the caller needs that: it nulls
   * the key only for objects that are genuinely gone. With a count it can only
   * assume the successes were a prefix of the input, which they are not when the
   * third of five fails — it would then blank a live object's key (orphaning it
   * forever) and leave a deleted object's key pointing at nothing.
   */
  deleteObjects(photoKeys: string[]): Promise<string[]>;
  /**
   * Every key under `prefix`, for the orphan sweep. Paged internally; the sweep asks for
   * one company-day at a time, so the answer is bounded by a day's punches.
   */
  listKeys(prefix: string): Promise<string[]>;
}

/**
 * THE SERVER GENERATES THE KEY. Never accept a client-chosen path.
 *
 * Format: punches/{company_id}/{yyyy-mm-dd}/{punch_id}.jpg
 *
 * The company_id prefix is what stops a guessed or leaked key from crossing
 * companies, and it only works if the client cannot choose the prefix. A flat key
 * namespace is one of the three bugs that appear only with multiple tenants (§12.5).
 */
export function buildPhotoKey(companyId: string, workDate: string, punchId: string): string {
  return `punches/${companyId}/${workDate}/${punchId}.jpg`;
}

/**
 * A profile photo's key.
 *
 * SEPARATE PREFIX, and that is about retention rather than tidiness. Punch photos are
 * deleted at the end of the day they belong to; a profile photo is the face every
 * punch is matched against and must survive until it is replaced. Sharing the
 * `punches/` prefix would mean the obvious bucket lifecycle rule — expire everything
 * under punches/ after a day — silently deletes everybody's enrolment photo, and the
 * failure would show up as attendance quietly refusing to recognise anyone.
 *
 * The random suffix rather than a bare user id: a replaced photo gets a new key, so
 * no signed URL, cache or CDN can hand back the old face after it was changed.
 */
export function buildProfilePhotoKey(companyId: string, userId: string, id: string): string {
  return `profiles/${companyId}/${userId}/${id}.jpg`;
}

/**
 * The company's logo.
 *
 * A THIRD PREFIX, for the same retention reason as `profiles/`: a punch photo is purged
 * at the end of the day it documents, and a logo has to outlive that by years. Under
 * `punches/` the obvious lifecycle rule would quietly strip every company's branding.
 *
 * PNG, not JPEG, and it is the only kind here that is not. A logo is usually flat colour
 * with a transparent background — JPEG has no alpha, so it would come back with a white
 * rectangle, which is invisible on the white payslip and glaring on the navy header.
 *
 * The random suffix rather than a bare company id: a replaced logo gets a new key, so no
 * signed URL, browser cache or CDN can serve the old mark after it was changed.
 */
export function buildCompanyLogoKey(companyId: string, id: string): string {
  return `logos/${companyId}/${id}.png`;
}

/**
 * The owner's signature, or the company stamp — the two images printed on a letter.
 *
 * A FOURTH PREFIX rather than a second use of `logos/`, and the reason is the claim
 * check below rather than retention: `assertKeyBelongsToCompany` is asked for a KIND, and
 * a key that could be presented as either a logo or a signature would let one be saved as
 * the other. A signature on the console header is a mistake nobody should be able to make
 * by sending the wrong key.
 *
 * PNG for the reason a logo is: a stamp is printed OVER the page, half on the signature
 * and half on the paper, and it only reads as a stamp if the paper shows through it.
 */
export function buildLetterImageKey(companyId: string, id: string): string {
  return `letters/${companyId}/${id}.png`;
}

const PUNCH_KEY_PATTERN =
  /^punches\/([0-9a-f-]{36})\/(\d{4}-\d{2}-\d{2})\/([0-9a-f-]{36})\.jpg$/;

const PROFILE_KEY_PATTERN =
  /^profiles\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.jpg$/;

const LOGO_KEY_PATTERN = /^logos\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.png$/;

const LETTER_KEY_PATTERN = /^letters\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.png$/;

export type PhotoKind = 'punch' | 'profile' | 'logo' | 'letter';

const KEY_PATTERNS: Record<PhotoKind, RegExp> = {
  punch: PUNCH_KEY_PATTERN,
  profile: PROFILE_KEY_PATTERN,
  logo: LOGO_KEY_PATTERN,
  letter: LETTER_KEY_PATTERN,
};

/**
 * Rejects any key that is not this company's, and not of the kind expected here.
 *
 * Called against the key the client sends back. Without it, the last step of the
 * pipeline is a hole: a client could present a key from another company's prefix and
 * attach that photo to their own record. The presigned URL constrains what a client
 * can WRITE; this constrains what they can CLAIM.
 *
 * The KIND is required rather than defaulted, because the two are not
 * interchangeable: a profile photo presented as a punch photo would make the punch's
 * evidence a picture taken on some other day. Making the caller say which one it
 * expects is the difference between a check and a formality.
 */
export function assertKeyBelongsToCompany(
  photoKey: string,
  companyId: string,
  kind: PhotoKind,
): void {
  const match = KEY_PATTERNS[kind].exec(photoKey);
  if (!match) {
    throw new PhotoKeyError('That photo reference is not in a form we issued.');
  }
  if (match[1] !== companyId) {
    throw new PhotoKeyError('That photo reference does not belong to this company.');
  }
}

/**
 * Whose profile photo a key is — the user id written into it when the upload URL was
 * issued, or null when it is not a profile key at all.
 *
 * `assertKeyBelongsToCompany` stops a key from another company. This stops one from a
 * COLLEAGUE: where a key the client sends back will be shown to the owner as "the photo
 * this person wants", and deleted if the owner says no, it must be one that person
 * uploaded — not the key of somebody else's current photo, which would put that face up
 * for approval and then delete it on a rejection.
 */
export function profileKeyOwner(photoKey: string): string | null {
  return PROFILE_KEY_PATTERN.exec(photoKey)?.[2] ?? null;
}

export class PhotoKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhotoKeyError';
  }
}

export function createStorage(env: Env): Storage {
  const client = new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    // R2 and MinIO both need path-style; virtual-host style assumes an AWS domain.
    forcePathStyle: true,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });

  return {
    async createUploadUrl({ companyId, userId, workDate, contentLength, purpose }) {
      /*
       * The ceiling and the content type both follow the PURPOSE, and both are signed
       * into the URL below. A logo is a PNG with a larger budget, and so is a letter's
       * signature or stamp; everything else is a JPEG under the photo budget. Getting
       * the content type wrong is not cosmetic — S3 signs it, so a mismatched PUT is
       * rejected outright.
       */
      const png = purpose === 'logo' || purpose === 'letter';
      const limit = png ? MAX_LOGO_BYTES : MAX_PHOTO_BYTES;

      if (contentLength <= 0 || contentLength > limit) {
        throw new PhotoKeyError(
          png
            ? `${purpose === 'logo' ? 'A logo' : 'A signature or stamp'} must be under ` +
              `${Math.floor(limit / 1024)} KB. ` +
              `Use a smaller image, or export it at a lower resolution.`
            : `Photos must be under ${Math.floor(limit / 1024)} KB. ` +
              `Compress the image on the device before uploading.`,
        );
      }

      const punchId = randomUUID();
      const photoKey =
        purpose === 'logo'
          ? buildCompanyLogoKey(companyId, punchId)
          : purpose === 'letter'
            ? buildLetterImageKey(companyId, punchId)
            : purpose === 'profile'
              ? buildProfilePhotoKey(companyId, userId, punchId)
              : buildPhotoKey(companyId, workDate, punchId);

      const url = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: photoKey,
          ContentType: png ? 'image/png' : 'image/jpeg',
          // Signed into the URL, so a client cannot upload more than it declared.
          ContentLength: contentLength,
        }),
        { expiresIn: PRESIGNED_UPLOAD_TTL_SECONDS },
      );

      return {
        url,
        photoKey,
        punchId,
        expiresAt: new Date(Date.now() + PRESIGNED_UPLOAD_TTL_SECONDS * 1000).toISOString(),
      };
    },

    /** The bucket is private; photos are only ever served through a short-lived URL. */
    async createDownloadUrl(photoKey) {
      const signing = downloadSigning(Date.now());
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: photoKey,
          // Keys are never reused (a UUID each), so a copy can be kept as long as its URL lives.
          ResponseCacheControl: `private, max-age=${signing.expiresIn}, immutable`,
        }),
        signing,
      );
    },

    async headObject(photoKey) {
      try {
        const result = await client.send(
          new HeadObjectCommand({ Bucket: env.S3_BUCKET, Key: photoKey }),
        );
        return { exists: true, contentLength: result.ContentLength ?? 0 };
      } catch {
        return { exists: false, contentLength: 0 };
      }
    },

    async deleteObjects(photoKeys) {
      const deleted: string[] = [];
      for (const key of photoKeys) {
        try {
          await client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
          deleted.push(key);
        } catch {
          // Omitted from the result so purgePhotos leaves that row untouched for the
          // next run, rather than nulling a key whose object is still there.
        }
      }
      return deleted;
    },

    async listKeys(prefix) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: env.S3_BUCKET,
            Prefix: prefix,
            ContinuationToken: token,
          }),
        );
        for (const item of page.Contents ?? []) if (item.Key) keys.push(item.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return keys;
    },
  };
}
