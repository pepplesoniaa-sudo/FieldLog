import { describe, expect, it } from 'vitest';
import {
  computeCaptureFlags,
  computeOccurredAt,
  resolveCaptureLocation,
} from '@/lib/capture/location';
import { MAX_PHOTO_INPUT_BYTES, MAX_PHOTOS_PER_ENTRY, validatePhotoFileMeta } from '@/lib/capture/photo';
import { MAX_NOTE_LENGTH, validateCaptureForm } from '@/lib/capture/save-entry';

describe('FR-10 to FR-15: Site Capture validation, location chains, and flags', () => {
  it('US-07: accepts JPEG/PNG/HEIC under 25 MB and rejects non-images or oversized files', () => {
    expect(validatePhotoFileMeta({ name: 'site.jpg', type: 'image/jpeg', size: 1024 * 500 })).toBeNull();
    expect(validatePhotoFileMeta({ name: 'trench.png', type: 'image/png', size: 1024 * 100 })).toBeNull();
    expect(validatePhotoFileMeta({ name: 'iphone.heic', type: 'image/heic', size: 1024 * 800 })).toBeNull();

    const nonImage = validatePhotoFileMeta({ name: 'report.pdf', type: 'application/pdf', size: 5000 });
    expect(nonImage).toContain('not a supported image');

    const tooBig = validatePhotoFileMeta({
      name: 'huge.jpg',
      type: 'image/jpeg',
      size: MAX_PHOTO_INPUT_BYTES + 1,
    });
    expect(tooBig).toContain('25 MB');
  });

  it('FR-12: CAMERA prefers browser GPS (<= 100m), then EXIF, then manual pin, then NONE', () => {
    const camBrowser = resolveCaptureLocation({
      photoSource: 'CAMERA',
      browserLocation: { lat: 54.9783, lng: -1.6178, accuracyMeters: 25 },
      exifLocation: { lat: 51.0, lng: -2.0 },
      manualPinLocation: { lat: 52.0, lng: -1.0 },
    });
    expect(camBrowser.locationSource).toBe('BROWSER');

    // Accuracy > 100m falls through to EXIF
    const camFallbackExif = resolveCaptureLocation({
      photoSource: 'CAMERA',
      browserLocation: { lat: 54.9783, lng: -1.6178, accuracyMeters: 150 },
      exifLocation: { lat: 54.979, lng: -1.618 },
      manualPinLocation: null,
    });
    expect(camFallbackExif.locationSource).toBe('EXIF');

    const camManual = resolveCaptureLocation({
      photoSource: 'CAMERA',
      browserLocation: null,
      exifLocation: null,
      manualPinLocation: { lat: 54.978, lng: -1.617 },
    });
    expect(camManual.locationSource).toBe('MANUAL_PIN');

    const camNone = resolveCaptureLocation({
      photoSource: 'CAMERA',
      browserLocation: null,
      exifLocation: null,
      manualPinLocation: null,
    });
    expect(camNone.locationSource).toBe('NONE');
  });

  it('FR-12: GALLERY prefers EXIF, then manual pin, then browser GPS only if confirmed at place now', () => {
    const galIgnoredBrowser = resolveCaptureLocation({
      photoSource: 'GALLERY',
      browserLocation: { lat: 54.9783, lng: -1.6178, accuracyMeters: 15 },
      exifLocation: null,
      manualPinLocation: null,
      confirmedAtPlaceNow: false,
    });
    expect(galIgnoredBrowser.locationSource).toBe('NONE');

    const galConfirmedBrowser = resolveCaptureLocation({
      photoSource: 'GALLERY',
      browserLocation: { lat: 54.9783, lng: -1.6178, accuracyMeters: 15 },
      exifLocation: null,
      manualPinLocation: null,
      confirmedAtPlaceNow: true,
    });
    expect(galConfirmedBrowser.locationSource).toBe('BROWSER');

    const galExif = resolveCaptureLocation({
      photoSource: 'GALLERY',
      browserLocation: { lat: 54.9783, lng: -1.6178, accuracyMeters: 15 },
      exifLocation: { lat: 54.9785, lng: -1.6179 },
      manualPinLocation: { lat: 54.97, lng: -1.61 },
      confirmedAtPlaceNow: true,
    });
    expect(galExif.locationSource).toBe('EXIF');
  });

  it('FR-11a & FR-12: computes occurredAt and flags (No location, Outside site, Added from gallery later)', () => {
    const exifTime = new Date('2026-12-04T09:00:00Z');
    const saveTime = new Date('2026-12-04T12:30:00Z'); // 3.5 hours later

    const occurredAt = computeOccurredAt({
      photoSource: 'GALLERY',
      firstPhotoExifTakenAt: exifTime,
      saveTime,
    });
    expect(occurredAt).toEqual(exifTime);

    const flagsNoLoc = computeCaptureFlags({
      locationSource: 'NONE',
      lat: null,
      lng: null,
      siteCenterLat: 54.9783,
      siteCenterLng: -1.6178,
      siteRadiusMeters: 350,
      photoSource: 'GALLERY',
      occurredAt,
      saveTime,
    });
    expect(flagsNoLoc).toContain('No location');
    expect(flagsNoLoc).toContain('Added from gallery later');

    // ~2 km away from site centre (350m radius + 500m buffer = 850m) -> Outside site
    const flagsOutside = computeCaptureFlags({
      locationSource: 'BROWSER',
      lat: 55.0,
      lng: -1.6178,
      siteCenterLat: 54.9783,
      siteCenterLng: -1.6178,
      siteRadiusMeters: 350,
      photoSource: 'CAMERA',
      occurredAt: saveTime,
      saveTime,
    });
    expect(flagsOutside).toEqual(['Outside site']);
  });

  it('FR-14 & FR-15: requires >= 1 photo, allows up to 10 photos, and enforces 500-char note limit', () => {
    expect(
      validateCaptureForm({
        siteId: 'site-01',
        photosCount: 0,
        activityTypeId: 'act-1',
        workStatusId: 'stat-1',
        note: 'Cleared silt',
      })
    ).toContain('at least 1');

    expect(
      validateCaptureForm({
        siteId: 'site-01',
        photosCount: MAX_PHOTOS_PER_ENTRY + 1,
        activityTypeId: 'act-1',
        workStatusId: 'stat-1',
        note: 'Too many photos',
      })
    ).toContain('10');

    expect(
      validateCaptureForm({
        siteId: 'site-01',
        photosCount: 2,
        activityTypeId: 'act-1',
        workStatusId: 'stat-1',
        note: 'x'.repeat(MAX_NOTE_LENGTH + 1),
      })
    ).toContain('500');

    expect(
      validateCaptureForm({
        siteId: 'site-01',
        photosCount: 2,
        activityTypeId: 'act-1',
        workStatusId: 'stat-1',
        note: 'Excavation bay 3 clear.',
      })
    ).toBeNull();
  });
});
