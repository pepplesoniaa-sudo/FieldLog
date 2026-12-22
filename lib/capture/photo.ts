import exifr from 'exifr';

export const MAX_PHOTO_INPUT_BYTES = 25 * 1024 * 1024; // 25 MB (P1)
export const MAX_PHOTO_OUTPUT_BYTES = 450 * 1024; // 450 KB (P5)
export const PRIMARY_LONG_EDGE_PX = 1600; // P5
export const FALLBACK_LONG_EDGE_PX = 1280; // OOM & size fallback
export const MAX_PHOTOS_PER_ENTRY = 10; // FR-15 (approved Should)

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/heic',
  'image/heif',
]);

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.heic', '.heif'];

export interface ExifMetadata {
  exifTakenAt: Date | null;
  exifOffset: string | null;
  exifLat: number | null;
  exifLng: number | null;
  orientation: number | null;
}

export interface ProcessedPhoto {
  id: string;
  fileName: string;
  mimeType: 'image/jpeg';
  byteSize: number;
  sha256Hex: string;
  exifTakenAt: Date | null;
  exifOffset: string | null;
  exifLat: number | null;
  exifLng: number | null;
  blob: Blob;
  previewUrl: string;
}

export function validatePhotoFileMeta(file: { name: string; type: string; size: number }): string | null {
  const lowerName = file.name.toLowerCase();
  const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const hasAllowedMime = file.type ? ALLOWED_MIME_TYPES.has(file.type.toLowerCase()) : false;

  if (!hasAllowedMime && !hasAllowedExt) {
    return `"${file.name}" is not a supported image (JPEG, PNG, or HEIC only).`;
  }

  if (file.size <= 0) {
    return `"${file.name}" is empty.`;
  }

  if (file.size > MAX_PHOTO_INPUT_BYTES) {
    return `"${file.name}" exceeds the 25 MB upload limit.`;
  }

  return null;
}

/**
 * Step P2: Read DateTimeOriginal, OffsetTimeOriginal, GPS, and Orientation via exifr BEFORE compression.
 */
export async function extractExifFromFile(file: File | Blob): Promise<ExifMetadata> {
  try {
    const parsed = (await exifr.parse(file, {
      pick: ['DateTimeOriginal', 'OffsetTimeOriginal', 'GPSLatitude', 'GPSLongitude', 'Orientation'],
    })) as
      | {
          DateTimeOriginal?: Date | string;
          OffsetTimeOriginal?: string;
          latitude?: number;
          longitude?: number;
          Orientation?: number;
        }
      | undefined;

    if (!parsed) {
      return { exifTakenAt: null, exifOffset: null, exifLat: null, exifLng: null, orientation: null };
    }

    let exifTakenAt: Date | null = null;
    if (parsed.DateTimeOriginal instanceof Date && !Number.isNaN(parsed.DateTimeOriginal.getTime())) {
      exifTakenAt = parsed.DateTimeOriginal;
    } else if (typeof parsed.DateTimeOriginal === 'string') {
      const d = new Date(parsed.DateTimeOriginal);
      if (!Number.isNaN(d.getTime())) exifTakenAt = d;
    }

    return {
      exifTakenAt,
      exifOffset: typeof parsed.OffsetTimeOriginal === 'string' ? parsed.OffsetTimeOriginal : null,
      exifLat: typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude) ? parsed.latitude : null,
      exifLng: typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude) ? parsed.longitude : null,
      orientation: typeof parsed.Orientation === 'number' ? parsed.Orientation : null,
    };
  } catch {
    return { exifTakenAt: null, exifOffset: null, exifLat: null, exifLng: null, orientation: null };
  }
}

export async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable (requires HTTPS or localhost).');
  }
  const buffer = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function decodeImageForCanvas(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, targetW: number, targetH: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, targetW, targetH) => ctx.drawImage(bitmap, 0, 0, targetW, targetH),
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Browser could not decode this image file.'));
    el.src = objectUrl;
  });

  return {
    width: img.naturalWidth,
    height: img.naturalHeight,
    draw: (ctx, targetW, targetH) => ctx.drawImage(img, 0, 0, targetW, targetH),
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

function renderToJpegBlob(
  decoded: {
    width: number;
    height: number;
    draw: (ctx: CanvasRenderingContext2D, targetW: number, targetH: number) => void;
  },
  maxLongEdge: number,
  quality: number
): Promise<Blob> {
  const longEdge = Math.max(decoded.width, decoded.height);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const targetW = Math.max(1, Math.round(decoded.width * scale));
  const targetH = Math.max(1, Math.round(decoded.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable.');
  }

  decoded.draw(ctx, targetW, targetH);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode compressed JPEG.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      quality
    );
  });
}

/**
 * Full device-side photo pipeline (P1, P2, P5, P6):
 * 1. Validate file size/type
 * 2. Read EXIF before compression
 * 3. Decode & resize to <= 1600 px (stripping EXIF) across JPEG 0.8 -> 0.7 -> 0.6 -> 0.5
 * 4. If > 450 KB or OOM, retry at 1280 px down to quality 0.4; reject if still > 450 KB (per Rox)
 * 5. Compute SHA-256 hex digest over compressed bytes
 */
export async function processCapturedPhoto(file: File): Promise<ProcessedPhoto> {
  const validationError = validatePhotoFileMeta(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const exif = await extractExifFromFile(file);

  const decoded = await decodeImageForCanvas(file).catch(() => {
    throw new Error(`Could not decode "${file.name}". Choose a readable JPEG, PNG, or HEIC photo.`);
  });

  try {
    let chosenBlob: Blob | null = null;

    // Primary pass: 1600 px long edge at 0.8, 0.7, 0.6, 0.5
    try {
      for (const quality of [0.8, 0.7, 0.6, 0.5]) {
        const candidate = await renderToJpegBlob(decoded, PRIMARY_LONG_EDGE_PX, quality);
        if (candidate.size <= MAX_PHOTO_OUTPUT_BYTES) {
          chosenBlob = candidate;
          break;
        }
      }
    } catch {
      // OOM retry at 1280 px below
      chosenBlob = null;
    }

    // Fallback pass (OOM or > 450 KB at 0.5): 1280 px at 0.6, 0.5, 0.4
    if (!chosenBlob) {
      for (const quality of [0.6, 0.5, 0.4]) {
        const candidate = await renderToJpegBlob(decoded, FALLBACK_LONG_EDGE_PX, quality);
        if (candidate.size <= MAX_PHOTO_OUTPUT_BYTES) {
          chosenBlob = candidate;
          break;
        }
      }
    }

    if (!chosenBlob) {
      throw new Error(
        `"${file.name}" could not be compressed to 450 KB or less. Please retake or pick a smaller photo.`
      );
    }

    const sha256Hex = await computeBlobSha256Hex(chosenBlob);
    const id = crypto.randomUUID();
    const previewUrl = URL.createObjectURL(chosenBlob);

    return {
      id,
      fileName: file.name,
      mimeType: 'image/jpeg',
      byteSize: chosenBlob.size,
      sha256Hex,
      exifTakenAt: exif.exifTakenAt,
      exifOffset: exif.exifOffset,
      exifLat: exif.exifLat,
      exifLng: exif.exifLng,
      blob: chosenBlob,
      previewUrl,
    };
  } finally {
    decoded.cleanup();
  }
}
