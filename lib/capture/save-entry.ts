import {
  type FieldLogDexieDb,
  type LocalEntryRow,
  type LocalEntryVersionRow,
  type LocalOutboxRow,
  type LocalPhotoRow,
  type LocalReferenceSite,
  type PhotoSource,
} from '@/lib/offline/db';
import {
  computeCaptureFlags,
  computeOccurredAt,
  resolveCaptureLocation,
  type Coordinates,
} from '@/lib/capture/location';
import { MAX_PHOTOS_PER_ENTRY, type ProcessedPhoto } from '@/lib/capture/photo';

export const MAX_NOTE_LENGTH = 500;

export interface SaveEntryInput {
  userId: string;
  organisationId: string;
  site: LocalReferenceSite;
  photoSource: PhotoSource;
  photos: ProcessedPhoto[];
  browserLocation: Coordinates | null;
  manualPinLocation: Coordinates | null;
  confirmedAtPlaceNow: boolean;
  activityTypeId: string;
  activityLabel: string;
  workStatusId: string;
  workStatusLabel: string;
  quantity: string;
  unitId: string;
  unitLabel: string;
  note: string;
  saveTime?: Date;
}

export function validateCaptureForm(input: {
  siteId: string;
  photosCount: number;
  activityTypeId: string;
  workStatusId: string;
  note: string;
}): string | null {
  if (!input.siteId) return 'Please select an assigned site.';
  if (input.photosCount < 1) return 'Add at least 1 site photo before saving.';
  if (input.photosCount > MAX_PHOTOS_PER_ENTRY) {
    return `You can attach up to ${MAX_PHOTOS_PER_ENTRY} photos per entry.`;
  }
  if (!input.activityTypeId) return 'Please choose an activity type.';
  if (!input.workStatusId) return 'Please choose a work status.';
  if (input.note.length > MAX_NOTE_LENGTH) {
    return `Field note cannot exceed ${MAX_NOTE_LENGTH} characters.`;
  }
  return null;
}

/**
 * FR-21 / US-14 / offline-and-sync.md:
 * Writes entry, entryVersion, photos, CREATE_ENTRY + ADD_PHOTO outbox operations,
 * gap-free deviceSeq counter, and remembered site/pick-list preferences in ONE Dexie transaction.
 */
export async function saveCapturedEntryLocally(
  db: FieldLogDexieDb,
  input: SaveEntryInput
): Promise<{ entryId: string; deviceSeq: number }> {
  const formErr = validateCaptureForm({
    siteId: input.site.id,
    photosCount: input.photos.length,
    activityTypeId: input.activityTypeId,
    workStatusId: input.workStatusId,
    note: input.note,
  });
  if (formErr) {
    throw new Error(formErr);
  }

  const saveTime = input.saveTime ?? new Date();
  const firstExif = input.photos.find((p) => p.exifTakenAt !== null)?.exifTakenAt ?? null;
  const firstExifCoords = input.photos.find((p) => p.exifLat !== null && p.exifLng !== null);
  const exifLocation: Coordinates | null =
    firstExifCoords && firstExifCoords.exifLat !== null && firstExifCoords.exifLng !== null
      ? { lat: firstExifCoords.exifLat, lng: firstExifCoords.exifLng }
      : null;

  const occurredAt = computeOccurredAt({
    photoSource: input.photoSource,
    firstPhotoExifTakenAt: firstExif,
    saveTime,
  });

  const resolvedLoc = resolveCaptureLocation({
    photoSource: input.photoSource,
    browserLocation: input.browserLocation,
    exifLocation,
    manualPinLocation: input.manualPinLocation,
    confirmedAtPlaceNow: input.confirmedAtPlaceNow,
  });

  const flags = computeCaptureFlags({
    locationSource: resolvedLoc.locationSource,
    lat: resolvedLoc.lat,
    lng: resolvedLoc.lng,
    siteCenterLat: input.site.centerLat,
    siteCenterLng: input.site.centerLng,
    siteRadiusMeters: input.site.radiusMeters,
    photoSource: input.photoSource,
    occurredAt,
    saveTime,
  });

  const entryId = crypto.randomUUID();
  const entryVersionId = crypto.randomUUID();
  const nowIso = saveTime.toISOString();
  const occurredIso = occurredAt.toISOString();

  let issuedDeviceSeq = 0;

  await db.transaction(
    'rw',
    [db.entries, db.entryVersions, db.photos, db.outbox, db.meta, db.reference],
    async () => {
      const deviceIdRow = await db.meta.get('deviceId');
      const deviceId =
        typeof deviceIdRow?.value === 'string' && deviceIdRow.value
          ? deviceIdRow.value
          : crypto.randomUUID();

      if (!deviceIdRow) {
        await db.meta.put({ key: 'deviceId', value: deviceId });
      }

      const seqRow = await db.meta.get('deviceSeq');
      const currentSeq = typeof seqRow?.value === 'number' ? seqRow.value : 0;
      issuedDeviceSeq = currentSeq + 1;
      await db.meta.put({ key: 'deviceSeq', value: issuedDeviceSeq });

      const entryRow: LocalEntryRow = {
        id: entryId,
        userId: input.userId,
        organisationId: input.organisationId,
        siteId: input.site.id,
        siteCode: input.site.code,
        projectId: input.site.projectId,
        occurredAt: occurredIso,
        deviceCapturedAt: nowIso,
        locationSource: resolvedLoc.locationSource,
        lat: resolvedLoc.lat,
        lng: resolvedLoc.lng,
        accuracyMeters: resolvedLoc.accuracyMeters,
        flags,
        deviceId,
        deviceSeq: issuedDeviceSeq,
        syncState: 'SAVED_LOCAL',
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };

      const versionRow: LocalEntryVersionRow = {
        id: entryVersionId,
        entryId,
        userId: input.userId,
        versionNumber: 1,
        activityTypeId: input.activityTypeId,
        activityLabel: input.activityLabel,
        workStatusId: input.workStatusId,
        workStatusLabel: input.workStatusLabel,
        quantity: input.quantity.trim() || null,
        unitId: input.unitId || null,
        unitLabel: input.unitLabel || null,
        note: input.note.trim(),
        occurredAt: occurredIso,
        createdAt: nowIso,
      };

      const photoRows: LocalPhotoRow[] = input.photos.map((p) => ({
        id: p.id,
        entryId,
        userId: input.userId,
        photoSource: input.photoSource,
        fileName: p.fileName,
        mimeType: p.mimeType,
        byteSize: p.byteSize,
        sha256Hex: p.sha256Hex,
        exifTakenAt: p.exifTakenAt ? p.exifTakenAt.toISOString() : null,
        exifOffset: p.exifOffset,
        exifLat: p.exifLat,
        exifLng: p.exifLng,
        blob: p.blob,
        status: 'PENDING_UPLOAD',
        createdAt: nowIso,
      }));

      const outboxOps: LocalOutboxRow[] = [
        {
          id: crypto.randomUUID(),
          userId: input.userId,
          operationType: 'CREATE_ENTRY',
          entityId: entryId,
          payload: {
            entryId,
            entryVersionId,
            siteId: input.site.id,
            occurredAt: occurredIso,
            deviceCapturedAt: nowIso,
            locationSource: resolvedLoc.locationSource,
            lat: resolvedLoc.lat,
            lng: resolvedLoc.lng,
            activityTypeId: input.activityTypeId,
            workStatusId: input.workStatusId,
            quantity: input.quantity.trim() || null,
            unitId: input.unitId || null,
            note: input.note.trim(),
          },
          deviceId,
          deviceSeq: issuedDeviceSeq,
          createdAt: nowIso,
          attempts: 0,
          lastError: null,
        },
        ...photoRows.map((photo) => ({
          id: crypto.randomUUID(),
          userId: input.userId,
          operationType: 'ADD_PHOTO' as const,
          entityId: photo.id,
          payload: {
            photoId: photo.id,
            entryId,
            photoSource: photo.photoSource,
            byteSize: photo.byteSize,
            sha256Hex: photo.sha256Hex,
            exifTakenAt: photo.exifTakenAt,
          },
          deviceId,
          deviceSeq: issuedDeviceSeq,
          createdAt: nowIso,
          attempts: 0,
          lastError: null,
        })),
      ];

      await db.entries.put(entryRow);
      await db.entryVersions.put(versionRow);
      await db.photos.bulkPut(photoRows);
      await db.outbox.bulkPut(outboxOps);

      // Update site's lastUsedAt + remembered activity & status (FR-09, FR-14)
      await db.reference.put({
        key: `${input.userId}:SITE:${input.site.id}`,
        userId: input.userId,
        kind: 'SITE',
        itemId: input.site.id,
        data: {
          ...input.site,
          lastUsedAt: saveTime.getTime(),
          lastActivityTypeId: input.activityTypeId,
          lastWorkStatusId: input.workStatusId,
        },
        updatedAt: saveTime.getTime(),
      });
    }
  );

  return { entryId, deviceSeq: issuedDeviceSeq };
}
