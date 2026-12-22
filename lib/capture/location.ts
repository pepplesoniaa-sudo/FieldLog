import type { LocationSource, PhotoSource } from '@/lib/offline/db';

export const BROWSER_ACCURACY_THRESHOLD_METERS = 100;
export const OUTSIDE_SITE_BUFFER_METERS = 500;
export const GALLERY_LATER_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours (FR-11a)

export interface Coordinates {
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
}

export interface LocationChainInput {
  photoSource: PhotoSource;
  browserLocation: Coordinates | null;
  exifLocation: Coordinates | null;
  manualPinLocation: Coordinates | null;
  confirmedAtPlaceNow?: boolean;
}

export interface ResolvedLocation {
  locationSource: LocationSource;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
}

/**
 * FR-12 location priority chains:
 * - CAMERA: browser location (<= 100 m), then EXIF, then manual map pin, then NONE
 * - GALLERY: EXIF, then manual map pin, then browser location ONLY if user tapped "I am at this place now", then NONE
 */
export function resolveCaptureLocation(input: LocationChainInput): ResolvedLocation {
  const browserValid =
    input.browserLocation !== null &&
    (input.browserLocation.accuracyMeters == null ||
      input.browserLocation.accuracyMeters <= BROWSER_ACCURACY_THRESHOLD_METERS);

  if (input.photoSource === 'CAMERA') {
    if (browserValid && input.browserLocation) {
      return {
        locationSource: 'BROWSER',
        lat: input.browserLocation.lat,
        lng: input.browserLocation.lng,
        accuracyMeters: input.browserLocation.accuracyMeters ?? null,
      };
    }
    if (input.exifLocation) {
      return {
        locationSource: 'EXIF',
        lat: input.exifLocation.lat,
        lng: input.exifLocation.lng,
        accuracyMeters: null,
      };
    }
    if (input.manualPinLocation) {
      return {
        locationSource: 'MANUAL_PIN',
        lat: input.manualPinLocation.lat,
        lng: input.manualPinLocation.lng,
        accuracyMeters: null,
      };
    }
    return { locationSource: 'NONE', lat: null, lng: null, accuracyMeters: null };
  }

  // GALLERY chain
  if (input.exifLocation) {
    return {
      locationSource: 'EXIF',
      lat: input.exifLocation.lat,
      lng: input.exifLocation.lng,
      accuracyMeters: null,
    };
  }
  if (input.manualPinLocation) {
    return {
      locationSource: 'MANUAL_PIN',
      lat: input.manualPinLocation.lat,
      lng: input.manualPinLocation.lng,
      accuracyMeters: null,
    };
  }
  if (input.confirmedAtPlaceNow && browserValid && input.browserLocation) {
    return {
      locationSource: 'BROWSER',
      lat: input.browserLocation.lat,
      lng: input.browserLocation.lng,
      accuracyMeters: input.browserLocation.accuracyMeters ?? null,
    };
  }

  return { locationSource: 'NONE', lat: null, lng: null, accuracyMeters: null };
}

/**
 * FR-11a: For gallery entries, occurredAt is the first photo's EXIF DateTimeOriginal when available;
 * otherwise the device save time.
 */
export function computeOccurredAt(params: {
  photoSource: PhotoSource;
  firstPhotoExifTakenAt: Date | null;
  saveTime: Date;
}): Date {
  if (params.photoSource === 'GALLERY' && params.firstPhotoExifTakenAt) {
    return params.firstPhotoExifTakenAt;
  }
  return params.saveTime;
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const earthRadiusMeters = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

/**
 * Computes capture-time flags per FR-11a and FR-12:
 * - "No location" when locationSource === 'NONE'
 * - "Outside site" when distance from site centre > siteRadiusMeters + 500 m
 * - "Added from gallery later" when saved > 2 hours after occurredAt for a gallery entry
 */
export function computeCaptureFlags(params: {
  locationSource: LocationSource;
  lat: number | null;
  lng: number | null;
  siteCenterLat?: number;
  siteCenterLng?: number;
  siteRadiusMeters?: number;
  photoSource: PhotoSource;
  occurredAt: Date;
  saveTime: Date;
}): string[] {
  const flags: string[] = [];

  if (params.locationSource === 'NONE') {
    flags.push('No location');
  } else if (
    params.lat !== null &&
    params.lng !== null &&
    params.siteCenterLat !== undefined &&
    params.siteCenterLng !== undefined &&
    params.siteRadiusMeters !== undefined
  ) {
    const distance = haversineDistanceMeters(
      params.lat,
      params.lng,
      params.siteCenterLat,
      params.siteCenterLng
    );
    if (distance > params.siteRadiusMeters + OUTSIDE_SITE_BUFFER_METERS) {
      flags.push('Outside site');
    }
  }

  if (
    params.photoSource === 'GALLERY' &&
    params.saveTime.getTime() - params.occurredAt.getTime() > GALLERY_LATER_THRESHOLD_MS
  ) {
    flags.push('Added from gallery later');
  }

  return flags;
}
