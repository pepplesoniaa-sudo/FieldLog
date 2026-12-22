'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ensurePersistentStorage,
  ensureUserReferenceData,
  getFieldLogDb,
  type LocalPickListItem,
  type LocalReferenceSite,
  type PhotoSource,
} from '@/lib/offline/db';
import {
  MAX_PHOTOS_PER_ENTRY,
  processCapturedPhoto,
  type ProcessedPhoto,
} from '@/lib/capture/photo';
import {
  computeCaptureFlags,
  computeOccurredAt,
  resolveCaptureLocation,
  type Coordinates,
} from '@/lib/capture/location';
import { MAX_NOTE_LENGTH, saveCapturedEntryLocally } from '@/lib/capture/save-entry';

interface SessionUser {
  id: string;
  organisationId: string;
  name: string;
  email: string;
}

const LOCATION_LABELS: Record<string, string> = {
  BROWSER: 'Browser location',
  EXIF: 'Photo EXIF GPS',
  MANUAL_PIN: 'Manual map pin',
  NONE: 'None (flagged as No location)',
};

export default function CaptureClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedSite = searchParams.get('siteId') ?? '';

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const [user, setUser] = useState<SessionUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);

  const [sites, setSites] = useState<LocalReferenceSite[]>([]);
  const [pickLists, setPickLists] = useState<LocalPickListItem[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState('');

  const [photoSource, setPhotoSource] = useState<PhotoSource>('CAMERA');
  const [photos, setPhotos] = useState<ProcessedPhoto[]>([]);
  const [isProcessingPhotos, setIsProcessingPhotos] = useState(false);

  const [browserLocation, setBrowserLocation] = useState<Coordinates | null>(null);
  const [locationStatusText, setLocationStatusText] = useState<string>('Location not requested yet.');
  const [manualPinLocation, setManualPinLocation] = useState<Coordinates | null>(null);
  const [showMapPinPicker, setShowMapPinPicker] = useState(false);
  const [confirmedAtPlaceNow, setConfirmedAtPlaceNow] = useState(false);

  const [activityTypeId, setActivityTypeId] = useState('');
  const [workStatusId, setWorkStatusId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unitId, setUnitId] = useState('');
  const [note, setNote] = useState('');

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      for (const p of photos) {
        URL.revokeObjectURL(p.previewUrl);
      }
    };
  }, [photos]);

  // 1. Check active session (or cached offline supervisor identity per FR-04 / FR-20)
  useEffect(() => {
    let active = true;

    async function loadUserAndStore() {
      const db = getFieldLogDb();
      let resolvedUser: SessionUser | null = null;

      try {
        const res = await fetch('/api/auth/session', { cache: 'no-store' });
        if (res.ok) {
          const data = (await res.json()) as { user?: SessionUser } | null;
          if (data?.user?.id) {
            resolvedUser = data.user;
            try {
              await db.meta.put({ key: 'lastSignedInUser', value: JSON.stringify(data.user) });
            } catch {
              // Ignore meta storage error; handled below
            }
          } else {
            if (active) router.replace('/sign-in?mode=sign-in');
            return;
          }
        }
      } catch {
        // Offline: read cached supervisor identity from IndexedDB meta
        try {
          const cached = await db.meta.get('lastSignedInUser');
          if (typeof cached?.value === 'string') {
            resolvedUser = JSON.parse(cached.value) as SessionUser;
          }
        } catch {
          resolvedUser = null;
        }
      }

      if (!active) return;
      if (!resolvedUser) {
        router.replace('/sign-in?mode=sign-in');
        return;
      }

      setUser(resolvedUser);

      try {
        await db.open();
        await ensurePersistentStorage(db);
        const ref = await ensureUserReferenceData(db, resolvedUser.id);
        if (!active) return;

        setSites(ref.sites);
        setPickLists(ref.pickLists);

        const matchedSite =
          ref.sites.find(
            (s) =>
              s.id.toLowerCase() === requestedSite.toLowerCase() ||
              s.code.toLowerCase() === requestedSite.toLowerCase()
          ) ?? ref.sites[0];

        if (matchedSite) {
          setSelectedSiteId(matchedSite.id);
          const acts = ref.pickLists.filter((p) => p.kind === 'ACTIVITY_TYPE');
          const stats = ref.pickLists.filter((p) => p.kind === 'WORK_STATUS');
          setActivityTypeId(matchedSite.lastActivityTypeId || acts[0]?.id || '');
          setWorkStatusId(matchedSite.lastWorkStatusId || stats[0]?.id || '');
        }
      } catch {
        if (active) setStorageUnavailable(true);
      } finally {
        if (active) setAuthChecked(true);
      }
    }

    loadUserAndStore();
    return () => {
      active = false;
    };
  }, [router, requestedSite]);

  const activeSite = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) ?? sites[0] ?? null,
    [sites, selectedSiteId]
  );

  // Preselect site's remembered activity & status when supervisor switches sites (FR-14)
  const handleSiteChange = (nextSiteId: string) => {
    setSelectedSiteId(nextSiteId);
    const nextSite = sites.find((s) => s.id === nextSiteId);
    if (nextSite) {
      if (nextSite.lastActivityTypeId) setActivityTypeId(nextSite.lastActivityTypeId);
      if (nextSite.lastWorkStatusId) setWorkStatusId(nextSite.lastWorkStatusId);
    }
  };

  const activityOptions = useMemo(
    () => pickLists.filter((p) => p.kind === 'ACTIVITY_TYPE'),
    [pickLists]
  );
  const statusOptions = useMemo(
    () => pickLists.filter((p) => p.kind === 'WORK_STATUS'),
    [pickLists]
  );
  const unitOptions = useMemo(
    () => pickLists.filter((p) => p.kind === 'UNIT'),
    [pickLists]
  );

  // P3 / NFR-20: Single getCurrentPosition request (10s timeout, never watchPosition)
  const requestBrowserLocationOnce = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationStatusText('Device GPS unavailable; falling back to EXIF or manual map pin.');
      return;
    }

    setLocationStatusText('Checking device location...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords: Coordinates = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy,
        };
        setBrowserLocation(coords);
        if (pos.coords.accuracy <= 100) {
          setLocationStatusText(`GPS locked (±${Math.round(pos.coords.accuracy)} m).`);
        } else {
          setLocationStatusText(
            `GPS accuracy is low (±${Math.round(pos.coords.accuracy)} m); using EXIF or manual pin if available.`
          );
        }
      },
      () => {
        setLocationStatusText('Location permission denied or timed out; EXIF or manual map pin can be used.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const handleOpenCamera = () => {
    setPhotoSource('CAMERA');
    setConfirmedAtPlaceNow(false);
    // Start location request when camera opens so save stays under 2 seconds (photo-pipeline.md)
    if (!browserLocation) {
      requestBrowserLocationOnce();
    }
    cameraInputRef.current?.click();
  };

  const handleOpenGallery = () => {
    setPhotoSource('GALLERY');
    galleryInputRef.current?.click();
  };

  const handleFilesSelected = async (
    fileList: FileList | null,
    source: PhotoSource
  ) => {
    if (!fileList || fileList.length === 0) return;
    setErrorBanner(null);
    setSavedBanner(null);

    if (photos.length >= MAX_PHOTOS_PER_ENTRY) {
      setErrorBanner(`You can attach up to ${MAX_PHOTOS_PER_ENTRY} photos per entry.`);
      return;
    }

    const remainingSlots = MAX_PHOTOS_PER_ENTRY - photos.length;
    const filesToProcess = Array.from(fileList).slice(0, remainingSlots);

    setPhotoSource(source);
    setIsProcessingPhotos(true);

    const nextProcessed: ProcessedPhoto[] = [];
    const errors: string[] = [];

    for (const file of filesToProcess) {
      try {
        const processed = await processCapturedPhoto(file);
        nextProcessed.push(processed);
      } catch (err: unknown) {
        errors.push(err instanceof Error ? err.message : `Could not process "${file.name}".`);
      }
    }

    if (nextProcessed.length > 0) {
      setPhotos((prev) => [...prev, ...nextProcessed]);
    }
    if (errors.length > 0) {
      setErrorBanner(errors[0]);
    }
    setIsProcessingPhotos(false);
  };

  const handleRemovePhoto = (photoId: string) => {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === photoId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== photoId);
    });
  };

  const firstExifLocation = useMemo(() => {
    const found = photos.find((p) => p.exifLat !== null && p.exifLng !== null);
    if (!found || found.exifLat === null || found.exifLng === null) return null;
    return { lat: found.exifLat, lng: found.exifLng };
  }, [photos]);

  const resolvedLocation = useMemo(
    () =>
      resolveCaptureLocation({
        photoSource,
        browserLocation,
        exifLocation: firstExifLocation,
        manualPinLocation,
        confirmedAtPlaceNow,
      }),
    [photoSource, browserLocation, firstExifLocation, manualPinLocation, confirmedAtPlaceNow]
  );

  const previewFlags = useMemo(() => {
    const now = new Date();
    const firstExifTime = photos.find((p) => p.exifTakenAt !== null)?.exifTakenAt ?? null;
    const occurredAt = computeOccurredAt({
      photoSource,
      firstPhotoExifTakenAt: firstExifTime,
      saveTime: now,
    });
    return computeCaptureFlags({
      locationSource: resolvedLocation.locationSource,
      lat: resolvedLocation.lat,
      lng: resolvedLocation.lng,
      siteCenterLat: activeSite?.centerLat,
      siteCenterLng: activeSite?.centerLng,
      siteRadiusMeters: activeSite?.radiusMeters,
      photoSource,
      occurredAt,
      saveTime: now,
    });
  }, [photos, photoSource, resolvedLocation, activeSite]);

  const handlePinGridClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width - 0.5;
    const relY = 0.5 - (e.clientY - rect.top) / rect.height;

    const baseLat = activeSite?.centerLat ?? 4.6564;
    const baseLng = activeSite?.centerLng ?? 7.2618;

    setManualPinLocation({
      lat: Number((baseLat + relY * 0.008).toFixed(6)),
      lng: Number((baseLng + relX * 0.012).toFixed(6)),
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeSite || isSaving || storageUnavailable) return;

    setErrorBanner(null);
    setSavedBanner(null);
    setIsSaving(true);

    const activity = activityOptions.find((a) => a.id === activityTypeId);
    const status = statusOptions.find((s) => s.id === workStatusId);
    const unit = unitOptions.find((u) => u.id === unitId);

    try {
      const db = getFieldLogDb();
      await saveCapturedEntryLocally(db, {
        userId: user.id,
        organisationId: user.organisationId,
        site: activeSite,
        photoSource,
        photos,
        browserLocation,
        manualPinLocation,
        confirmedAtPlaceNow,
        activityTypeId,
        activityLabel: activity?.label ?? '',
        workStatusId,
        workStatusLabel: status?.label ?? '',
        quantity,
        unitId,
        unitLabel: unit?.label ?? '',
        note,
      });

      // Clear entry fields for the next capture while remembering site & pick-lists
      for (const p of photos) {
        URL.revokeObjectURL(p.previewUrl);
      }
      setPhotos([]);
      setQuantity('');
      setNote('');
      setManualPinLocation(null);
      setShowMapPinPicker(false);
      setConfirmedAtPlaceNow(false);

      // Refresh reference order in state
      const refreshed = await ensureUserReferenceData(db, user.id);
      setSites(refreshed.sites);

      setSavedBanner('Saved on this phone');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('Select') ||
        msg.includes('photo') ||
        msg.includes('activity') ||
        msg.includes('status') ||
        msg.includes('character')
      ) {
        setErrorBanner(msg);
      } else {
        setErrorBanner('Not saved. Try again.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  if (!authChecked) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'var(--color-surface)',
          color: 'var(--color-primary)',
          fontWeight: 600,
        }}
      >
        Preparing site capture...
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: 'var(--color-surface)',
        color: 'var(--color-on-surface)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          backgroundColor: '#ffffff',
          borderBottom: '1px solid var(--color-outline-variant)',
          padding: '0.75rem 1.25rem',
        }}
      >
        <div
          style={{
            maxWidth: '760px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
          }}
        >
          <Link
            href="/today"
            style={{
              minHeight: '44px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              color: 'var(--color-primary)',
              textDecoration: 'none',
              fontWeight: 600,
              fontSize: '0.9375rem',
            }}
          >
            <span>← Back to Today</span>
          </Link>

          <Link
            href="/"
            aria-label="FieldLog home"
            style={{
              minHeight: '44px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              textDecoration: 'none',
              color: 'var(--color-primary)',
              fontWeight: 700,
            }}
          >
            <span>FieldLog</span>
          </Link>
        </div>
      </header>

      <main
        style={{
          maxWidth: '760px',
          width: '100%',
          margin: '0 auto',
          padding: '1.5rem 1.25rem 3rem',
          flex: 1,
        }}
      >
        <h1 className="type-headline-medium" style={{ margin: '0 0 0.35rem 0' }}>
          New Site Entry
        </h1>
        <p className="type-body-small" style={{ margin: '0 0 1.25rem 0', color: 'var(--color-on-surface-variant)' }}>
          Capture site photos and notes once. Entries save directly to this phone and sync automatically when online.
        </p>

        {storageUnavailable && (
          <div
            role="alert"
            style={{
              padding: '1rem',
              borderRadius: '10px',
              backgroundColor: 'var(--color-error-container)',
              color: 'var(--color-on-error-container)',
              fontWeight: 600,
              marginBottom: '1.25rem',
            }}
          >
            Offline capture is not available because local device storage could not be opened in this browser mode.
          </div>
        )}

        {savedBanner && (
          <div
            role="status"
            style={{
              padding: '0.875rem 1rem',
              borderRadius: '10px',
              backgroundColor: 'var(--color-success-container)',
              color: 'var(--color-on-success-container)',
              fontWeight: 600,
              marginBottom: '1.25rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.75rem',
            }}
          >
            <span>✅ {savedBanner}</span>
            <Link
              href="/today"
              style={{
                color: 'var(--color-on-success-container)',
                fontWeight: 700,
                textDecoration: 'underline',
              }}
            >
              View on Today Dashboard
            </Link>
          </div>
        )}

        {errorBanner && (
          <div
            role="alert"
            style={{
              padding: '0.875rem 1rem',
              borderRadius: '10px',
              backgroundColor: 'var(--color-error-container)',
              color: 'var(--color-on-error-container)',
              fontWeight: 600,
              marginBottom: '1.25rem',
            }}
          >
            ⚠️ {errorBanner}
          </div>
        )}

        {!storageUnavailable && (
          <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* 1. Site Picker */}
            <section
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid var(--color-outline-variant)',
                borderRadius: '12px',
                padding: '1.25rem',
              }}
            >
              <label
                htmlFor="capture-site"
                style={{ display: 'block', fontSize: '0.875rem', fontWeight: 700, marginBottom: '0.5rem' }}
              >
                Site *
              </label>
              <select
                id="capture-site"
                value={selectedSiteId}
                onChange={(e) => handleSiteChange(e.target.value)}
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0.625rem 0.75rem',
                  borderRadius: '8px',
                  border: '1px solid var(--color-outline)',
                  fontSize: '0.9375rem',
                  backgroundColor: '#ffffff',
                }}
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name} ({s.projectCode})
                  </option>
                ))}
              </select>
            </section>

            {/* 2. Photos */}
            <section
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid var(--color-outline-variant)',
                borderRadius: '12px',
                padding: '1.25rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                <span style={{ fontSize: '0.875rem', fontWeight: 700 }}>
                  Site Photos * ({photos.length} / {MAX_PHOTOS_PER_ENTRY})
                </span>
                <span style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                  JPEG, PNG, or HEIC (compressed on device)
                </span>
              </div>

              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleFilesSelected(e.target.files, 'CAMERA');
                  e.target.value = '';
                }}
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/heic,image/heif"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleFilesSelected(e.target.files, 'GALLERY');
                  e.target.value = '';
                }}
              />

              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: photos.length > 0 ? '1rem' : 0 }}>
                <button
                  type="button"
                  onClick={handleOpenCamera}
                  disabled={isProcessingPhotos || photos.length >= MAX_PHOTOS_PER_ENTRY}
                  style={{
                    flex: 1,
                    minWidth: '150px',
                    minHeight: '44px',
                    padding: '0.625rem 1rem',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: 'var(--color-primary)',
                    color: 'var(--color-on-primary)',
                    fontWeight: 600,
                    fontSize: '0.9375rem',
                    cursor: 'pointer',
                  }}
                >
                  📷 Take photo
                </button>

                <button
                  type="button"
                  onClick={handleOpenGallery}
                  disabled={isProcessingPhotos || photos.length >= MAX_PHOTOS_PER_ENTRY}
                  style={{
                    flex: 1,
                    minWidth: '150px',
                    minHeight: '44px',
                    padding: '0.625rem 1rem',
                    borderRadius: '8px',
                    border: '1px solid var(--color-outline)',
                    backgroundColor: '#ffffff',
                    color: 'var(--color-on-surface)',
                    fontWeight: 600,
                    fontSize: '0.9375rem',
                    cursor: 'pointer',
                  }}
                >
                  🖼️ From gallery
                </button>
              </div>

              {isProcessingPhotos && (
                <p style={{ fontSize: '0.8125rem', color: 'var(--color-primary)', margin: '0.75rem 0 0 0' }}>
                  Reading photo metadata and optimizing size...
                </p>
              )}

              {photos.length > 0 && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                    gap: '0.75rem',
                  }}
                >
                  {photos.map((photo) => (
                    <div
                      key={photo.id}
                      style={{
                        border: '1px solid var(--color-outline-variant)',
                        borderRadius: '8px',
                        overflow: 'hidden',
                        backgroundColor: 'var(--color-surface)',
                      }}
                    >
                      <img
                        src={photo.previewUrl}
                        alt={photo.fileName}
                        style={{ width: '100%', height: '110px', objectFit: 'cover', display: 'block' }}
                      />
                      <div style={{ padding: '0.5rem', fontSize: '0.75rem' }}>
                        <div style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {photo.fileName}
                        </div>
                        <div style={{ color: 'var(--color-on-surface-variant)', marginBottom: '0.35rem' }}>
                          {Math.round(photo.byteSize / 1024)} KB
                          {photo.exifTakenAt ? ' · EXIF time' : ''}
                          {photo.exifLat !== null ? ' · EXIF GPS' : ''}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemovePhoto(photo.id)}
                          style={{
                            width: '100%',
                            minHeight: '36px',
                            borderRadius: '6px',
                            border: '1px solid var(--color-outline-variant)',
                            backgroundColor: '#ffffff',
                            color: 'var(--color-error)',
                            fontSize: '0.75rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 3. Location */}
            <section
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid var(--color-outline-variant)',
                borderRadius: '12px',
                padding: '1.25rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.875rem', fontWeight: 700 }}>Location</span>
                <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-primary)' }}>
                  {LOCATION_LABELS[resolvedLocation.locationSource]}
                </span>
              </div>

              <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.8125rem', color: 'var(--color-on-surface-variant)' }}>
                {resolvedLocation.lat !== null && resolvedLocation.lng !== null
                  ? `Coordinates: ${resolvedLocation.lat.toFixed(5)}, ${resolvedLocation.lng.toFixed(5)}`
                  : locationStatusText}
              </p>

              <div style={{ display: 'flex', gap: '0.625rem', flexWrap: 'wrap' }}>
                {photoSource === 'GALLERY' && !firstExifLocation && !manualPinLocation && (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmedAtPlaceNow(true);
                      requestBrowserLocationOnce();
                    }}
                    style={{
                      minHeight: '44px',
                      padding: '0.5rem 0.875rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-primary)',
                      backgroundColor: confirmedAtPlaceNow ? 'var(--color-primary-container)' : '#ffffff',
                      color: 'var(--color-primary)',
                      fontSize: '0.8125rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    I am at this place now
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowMapPinPicker(!showMapPinPicker)}
                  style={{
                    minHeight: '44px',
                    padding: '0.5rem 0.875rem',
                    borderRadius: '8px',
                    border: '1px solid var(--color-outline-variant)',
                    backgroundColor: '#ffffff',
                    color: 'var(--color-on-surface)',
                    fontSize: '0.8125rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {showMapPinPicker ? 'Hide map pin picker' : 'Set manual map pin'}
                </button>

                {manualPinLocation && (
                  <button
                    type="button"
                    onClick={() => setManualPinLocation(null)}
                    style={{
                      minHeight: '44px',
                      padding: '0.5rem 0.875rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-outline-variant)',
                      backgroundColor: '#ffffff',
                      color: 'var(--color-error)',
                      fontSize: '0.8125rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Clear pin
                  </button>
                )}
              </div>

              {showMapPinPicker && (
                <div style={{ marginTop: '0.875rem' }}>
                  <p style={{ margin: '0 0 0.4rem 0', fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                    Tap inside the site area box to drop a manual location pin (works offline):
                  </p>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label="Site area pin picker"
                    onClick={handlePinGridClick}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setManualPinLocation({
                          lat: activeSite?.centerLat ?? 4.6564,
                          lng: activeSite?.centerLng ?? 7.2618,
                        });
                      }
                    }}
                    style={{
                      position: 'relative',
                      height: '140px',
                      borderRadius: '10px',
                      border: '1px dashed var(--color-primary)',
                      background:
                        'linear-gradient(to right, rgba(27,94,173,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(27,94,173,0.06) 1px, transparent 1px)',
                      backgroundSize: '24px 24px',
                      backgroundColor: 'var(--color-surface)',
                      cursor: 'crosshair',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '0.75rem',
                      color: 'var(--color-on-surface-variant)',
                    }}
                  >
                    {manualPinLocation
                      ? `📌 Pin set at ${manualPinLocation.lat.toFixed(5)}, ${manualPinLocation.lng.toFixed(5)}`
                      : `Site centre (${activeSite?.code ?? 'Site'}) — tap to place pin`}
                  </div>
                </div>
              )}

              {previewFlags.length > 0 && (
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
                  {previewFlags.map((flag) => (
                    <span
                      key={flag}
                      style={{
                        padding: '0.2rem 0.5rem',
                        borderRadius: '4px',
                        backgroundColor: 'var(--color-warning-container)',
                        color: 'var(--color-on-warning-container)',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                      }}
                    >
                      ⚑ {flag}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* 4. Structured Note */}
            <section
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid var(--color-outline-variant)',
                borderRadius: '12px',
                padding: '1.25rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '1rem',
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
                <div>
                  <label htmlFor="capture-activity" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                    Activity Type *
                  </label>
                  <select
                    id="capture-activity"
                    value={activityTypeId}
                    onChange={(e) => setActivityTypeId(e.target.value)}
                    required
                    style={{
                      width: '100%',
                      minHeight: '44px',
                      padding: '0.625rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-outline)',
                      fontSize: '0.9375rem',
                      backgroundColor: '#ffffff',
                    }}
                  >
                    {activityOptions.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="capture-status" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                    Work Status *
                  </label>
                  <select
                    id="capture-status"
                    value={workStatusId}
                    onChange={(e) => setWorkStatusId(e.target.value)}
                    required
                    style={{
                      width: '100%',
                      minHeight: '44px',
                      padding: '0.625rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-outline)',
                      fontSize: '0.9375rem',
                      backgroundColor: '#ffffff',
                    }}
                  >
                    {statusOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div>
                  <label htmlFor="capture-quantity" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                    Quantity (optional)
                  </label>
                  <input
                    id="capture-quantity"
                    type="text"
                    inputMode="decimal"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    placeholder="e.g. 42"
                    style={{
                      width: '100%',
                      minHeight: '44px',
                      padding: '0.625rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-outline)',
                      fontSize: '0.9375rem',
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="capture-unit" style={{ display: 'block', fontSize: '0.875rem', fontWeight: 700, marginBottom: '0.4rem' }}>
                    Unit (optional)
                  </label>
                  <select
                    id="capture-unit"
                    value={unitId}
                    onChange={(e) => setUnitId(e.target.value)}
                    style={{
                      width: '100%',
                      minHeight: '44px',
                      padding: '0.625rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--color-outline)',
                      fontSize: '0.9375rem',
                      backgroundColor: '#ffffff',
                    }}
                  >
                    <option value="">None</option>
                    {unitOptions.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                  <label htmlFor="capture-note" style={{ fontSize: '0.875rem', fontWeight: 700 }}>
                    Field Note (optional)
                  </label>
                  <span style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                    {note.length} / {MAX_NOTE_LENGTH}
                  </span>
                </div>
                <textarea
                  id="capture-note"
                  rows={3}
                  maxLength={MAX_NOTE_LENGTH}
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, MAX_NOTE_LENGTH))}
                  placeholder="Describe work completed, observations, or site conditions..."
                  style={{
                    width: '100%',
                    padding: '0.625rem 0.75rem',
                    borderRadius: '8px',
                    border: '1px solid var(--color-outline)',
                    fontSize: '0.9375rem',
                    resize: 'vertical',
                    fontFamily: 'inherit',
                  }}
                />
              </div>
            </section>

            {/* Save Button */}
            <button
              type="submit"
              disabled={isSaving || isProcessingPhotos}
              style={{
                width: '100%',
                minHeight: '48px',
                padding: '0.875rem 1.5rem',
                borderRadius: '10px',
                border: 'none',
                backgroundColor:
                  isSaving || isProcessingPhotos
                    ? 'var(--color-surface-container-highest)'
                    : 'var(--color-primary)',
                color:
                  isSaving || isProcessingPhotos
                    ? 'var(--color-outline)'
                    : 'var(--color-on-primary)',
                fontSize: '1rem',
                fontWeight: 700,
                cursor: isSaving || isProcessingPhotos ? 'not-allowed' : 'pointer',
                boxShadow: 'var(--shadow-soft)',
              }}
            >
              {isSaving ? 'Saving to this phone...' : 'Save Site Entry'}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
