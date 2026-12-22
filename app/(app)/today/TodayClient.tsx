'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { ensureUserReferenceData, getFieldLogDb } from '@/lib/offline/db';

interface SessionUser {
  id: string;
  organisationId: string;
  name: string;
  email: string;
  isOrgAdmin: boolean;
}

type SessionState =
  | { status: 'loading' }
  | { status: 'authenticated'; user: SessionUser }
  | { status: 'offline' };

interface AssignedSite {
  id: string;
  code: string;
  name: string;
  projectCode: string;
  projectName: string;
  timeZone: string;
  isRecent: boolean;
  lastUsedLabel: string;
  todayEntriesCount: number;
  visitStatus: 'DRAFT' | 'SUBMITTED' | 'CHANGES_REQUESTED' | 'APPROVED' | 'NOT_STARTED';
}

interface TodayEntryItem {
  id: string;
  siteId: string;
  siteCode: string;
  occurredTime: string;
  activityType: string;
  workStatus: string;
  quantity?: string;
  note: string;
  photoCount: number;
  locationSource: 'BROWSER' | 'EXIF' | 'MANUAL_PIN' | 'NONE';
  flags: string[];
  syncState: 'SYNCED' | 'SAVED_LOCAL';
}

const SAMPLE_SITES: AssignedSite[] = [
  {
    id: 'site-01',
    code: 'SITE-01',
    name: 'Bodo Creek Remediation Lot 1',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    isRecent: true,
    lastUsedLabel: 'Used 25 mins ago',
    todayEntriesCount: 3,
    visitStatus: 'DRAFT',
  },
  {
    id: 'site-02',
    code: 'SITE-02',
    name: 'Bomu Oilfield Manifold Cell B',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    isRecent: true,
    lastUsedLabel: 'Used yesterday',
    todayEntriesCount: 1,
    visitStatus: 'DRAFT',
  },
  {
    id: 'site-03',
    code: 'SITE-03',
    name: 'Ebubu Bioremediation Treatment Pad',
    projectCode: 'HYP-2026-004',
    projectName: 'HYPREP Eleme & Tai Soil Restoration',
    timeZone: 'Africa/Lagos',
    isRecent: true,
    lastUsedLabel: 'Used 2 days ago',
    todayEntriesCount: 0,
    visitStatus: 'NOT_STARTED',
  },
  {
    id: 'site-04',
    code: 'SITE-04',
    name: 'K-Dere Monitoring Borehole Cluster',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    isRecent: true,
    lastUsedLabel: 'Used 3 days ago',
    todayEntriesCount: 1,
    visitStatus: 'DRAFT',
  },
  {
    id: 'site-05',
    code: 'SITE-05',
    name: 'Gio Groundwater Containment Trench',
    projectCode: 'HYP-2026-004',
    projectName: 'HYPREP Eleme & Tai Soil Restoration',
    timeZone: 'Africa/Lagos',
    isRecent: true,
    lastUsedLabel: 'Used 4 days ago',
    todayEntriesCount: 0,
    visitStatus: 'NOT_STARTED',
  },
];

const SAMPLE_ENTRIES: TodayEntryItem[] = [
  {
    id: 'entry-01',
    siteId: 'site-01',
    siteCode: 'SITE-01',
    occurredTime: '08:15',
    activityType: 'Excavation & Soil Removal',
    workStatus: 'In progress',
    quantity: '42 tonnes',
    note: 'Excavated hydrocarbon-impacted mangrove silt along Bodo Lot 1 grid C4; transferred to lined containment cell.',
    photoCount: 4,
    locationSource: 'BROWSER',
    flags: [],
    syncState: 'SYNCED',
  },
  {
    id: 'entry-02',
    siteId: 'site-01',
    siteCode: 'SITE-01',
    occurredTime: '10:40',
    activityType: 'Silt Fence & Containment Check',
    workStatus: 'Issue observed',
    note: 'Tidal seepage near south bund after morning rain; reinforced sandbag barrier and absorbent booms.',
    photoCount: 2,
    locationSource: 'EXIF',
    flags: ['Added from gallery later'],
    syncState: 'SAVED_LOCAL',
  },
  {
    id: 'entry-03',
    siteId: 'site-01',
    siteCode: 'SITE-01',
    occurredTime: '13:05',
    activityType: 'Groundwater Skimming & Pumping',
    workStatus: 'Completed',
    quantity: '18,500 L',
    note: 'Recovered free-phase hydrocarbon sheen from sump 2 into holding tank; sheen cleared before shift handover.',
    photoCount: 3,
    locationSource: 'BROWSER',
    flags: [],
    syncState: 'SYNCED',
  },
  {
    id: 'entry-04',
    siteId: 'site-02',
    siteCode: 'SITE-02',
    occurredTime: '09:30',
    activityType: 'HDPE Liner Seam Check',
    workStatus: 'Completed',
    note: 'Inspected Bomu Cell B HDPE liner welds along east berm; zero leaks or tears detected.',
    photoCount: 2,
    locationSource: 'MANUAL_PIN',
    flags: [],
    syncState: 'SYNCED',
  },
  {
    id: 'entry-05',
    siteId: 'site-04',
    siteCode: 'SITE-04',
    occurredTime: '11:20',
    activityType: 'Bioremediation Windrow Turning',
    workStatus: 'In progress',
    quantity: '120 m3',
    note: 'Turned nutrient-amended windrows 3 and 4 at K-Dere pad to maintain aeration ahead of TPH sampling.',
    photoCount: 3,
    locationSource: 'BROWSER',
    flags: [],
    syncState: 'SYNCED',
  },
];

function getVisitBadgeColors(status: AssignedSite['visitStatus']) {
  switch (status) {
    case 'SUBMITTED':
      return {
        bg: 'var(--color-status-submitted-bg)',
        text: 'var(--color-status-submitted-text)',
        label: 'Submitted',
      };
    case 'CHANGES_REQUESTED':
      return {
        bg: 'var(--color-status-changes-requested-bg)',
        text: 'var(--color-status-changes-requested-text)',
        label: 'Changes requested',
      };
    case 'APPROVED':
      return {
        bg: 'var(--color-status-approved-bg)',
        text: 'var(--color-status-approved-text)',
        label: 'Approved',
      };
    case 'DRAFT':
      return {
        bg: 'var(--color-status-draft-bg)',
        text: 'var(--color-status-draft-text)',
        label: 'Draft',
      };
    default:
      return {
        bg: 'var(--color-surface-container)',
        text: 'var(--color-on-surface-variant)',
        label: 'No entries today',
      };
  }
}

export default function TodayClient() {
  const router = useRouter();
  const [sessionState, setSessionState] = useState<SessionState>({ status: 'loading' });
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [siteQuery, setSiteQuery] = useState('');
  const [selectedSiteId, setSelectedSiteId] = useState<string>('site-01');
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [localEntries, setLocalEntries] = useState<TodayEntryItem[]>([]);
  const [localSites, setLocalSites] = useState<AssignedSite[] | null>(null);

  useEffect(() => {
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;

    async function loadLocalDataForUser(userId: string) {
      try {
        const db = getFieldLogDb();
        await db.open();
        const ref = await ensureUserReferenceData(db, userId);
        const rawEntries = await db.entries
          .where('userId')
          .equals(userId)
          .filter((row) => row.deletedAt === null)
          .toArray();
        const rawVersions = await db.entryVersions.where('userId').equals(userId).toArray();
        const rawPhotos = await db.photos.where('userId').equals(userId).toArray();

        if (!active) return;

        const mappedEntries: TodayEntryItem[] = rawEntries
          .map((entry): TodayEntryItem => {
            const versions = rawVersions
              .filter((v) => v.entryId === entry.id)
              .sort((a, b) => b.versionNumber - a.versionNumber);
            const latest = versions[0];
            const photoCount = rawPhotos.filter((p) => p.entryId === entry.id).length;
            const timeStr = new Date(entry.occurredAt).toLocaleTimeString('en-GB', {
              hour: '2-digit',
              minute: '2-digit',
            });

            return {
              id: entry.id,
              siteId: entry.siteId,
              siteCode: entry.siteCode,
              occurredTime: timeStr,
              activityType: latest?.activityLabel ?? 'Site Activity',
              workStatus: latest?.workStatusLabel ?? 'In progress',
              quantity:
                latest?.quantity
                  ? `${latest.quantity}${latest.unitLabel ? ` ${latest.unitLabel}` : ''}`
                  : undefined,
              note: latest?.note || '(No field note added)',
              photoCount,
              locationSource: entry.locationSource,
              flags: entry.flags,
              syncState: entry.syncState === 'SYNCED' ? 'SYNCED' : 'SAVED_LOCAL',
            };
          })
          .reverse();

        setLocalEntries(mappedEntries);

        const mappedSites: AssignedSite[] = ref.sites.map((s) => {
          const siteSavedCount = mappedEntries.filter((e) => e.siteId === s.id).length;
          const sampleMatch = SAMPLE_SITES.find((ss) => ss.id === s.id);
          return {
            id: s.id,
            code: s.code,
            name: s.name,
            projectCode: s.projectCode,
            projectName: s.projectName,
            timeZone: s.timeZone,
            isRecent: true,
            lastUsedLabel: siteSavedCount > 0 ? 'Updated just now' : sampleMatch?.lastUsedLabel ?? 'Assigned',
            todayEntriesCount: (sampleMatch?.todayEntriesCount ?? 0) + siteSavedCount,
            visitStatus:
              siteSavedCount > 0
                ? 'DRAFT'
                : sampleMatch?.visitStatus ?? 'NOT_STARTED',
          };
        });
        setLocalSites(mappedSites);
      } catch {
        // Ignore IndexedDB unavailability and fall back to existing view
      }
    }

    async function checkSession() {
      const db = getFieldLogDb();
      try {
        const res = await fetch('/api/auth/session', { cache: 'no-store' });
        if (!res.ok) {
          if (active) router.replace('/sign-in?mode=sign-in');
          return;
        }
        const data = (await res.json()) as { user?: SessionUser } | null;
        if (!active) return;

        if (data?.user?.id) {
          setSessionState({ status: 'authenticated', user: data.user });
          try {
            await db.meta.put({ key: 'lastSignedInUser', value: JSON.stringify(data.user) });
          } catch {
            // Ignore meta write errors
          }
          await loadLocalDataForUser(data.user.id);
        } else {
          router.replace('/sign-in?mode=sign-in');
        }
      } catch {
        // FR-04: Offline or unreachable server never clears local data
        if (active) setSessionState({ status: 'offline' });
        try {
          const cached = await db.meta.get('lastSignedInUser');
          if (typeof cached?.value === 'string') {
            const parsed = JSON.parse(cached.value) as SessionUser;
            if (parsed?.id) {
              await loadLocalDataForUser(parsed.id);
            }
          }
        } catch {
          // Ignore offline cache errors
        }
      }
    }

    checkSession();
    return () => {
      active = false;
    };
  }, [router]);

  const sites = localSites ?? SAMPLE_SITES;
  const entries = useMemo(() => [...localEntries, ...SAMPLE_ENTRIES], [localEntries]);

  const filteredSites = useMemo(() => {
    const q = siteQuery.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter(
      (s) =>
        s.code.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.projectCode.toLowerCase().includes(q) ||
        s.projectName.toLowerCase().includes(q)
    );
  }, [sites, siteQuery]);

  const activeSite = useMemo(
    () => sites.find((s) => s.id === selectedSiteId) ?? sites[0] ?? null,
    [sites, selectedSiteId]
  );

  const visibleEntries = useMemo(() => {
    if (!activeSite) return [];
    return entries.filter((entry) => entry.siteId === activeSite.id);
  }, [entries, activeSite]);

  const pendingSyncCount = entries.filter((e) => e.syncState === 'SAVED_LOCAL').length;

  const todayFormatted = useMemo(() => {
    return new Date().toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }, []);

  const handleSignOut = async () => {
    setIsSigningOut(true);
    await signOut({ callbackUrl: '/sign-in?mode=sign-in' });
  };

  if (sessionState.status === 'loading') {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'var(--color-surface)',
          color: 'var(--color-primary)',
          fontFamily: 'var(--font-family-base)',
          fontWeight: 600,
        }}
      >
        Loading supervisor dashboard...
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
      {/* Top Navigation */}
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          backgroundColor: '#ffffff',
          borderBottom: '1px solid var(--color-outline-variant)',
          padding: '0.75rem 1.5rem',
        }}
      >
        <div
          style={{
            maxWidth: '1120px',
            margin: '0 auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem' }}>
            <Link
              href="/"
              aria-label="FieldLog home"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.625rem',
                textDecoration: 'none',
                color: 'inherit',
                minHeight: '44px',
              }}
            >
              <div
                style={{
                  width: '34px',
                  height: '34px',
                  borderRadius: '8px',
                  backgroundColor: 'var(--color-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                  <rect x="6" y="6" width="4.5" height="20" rx="2" fill="#FFFFFF" />
                  <rect x="10.5" y="6" width="15" height="4.5" rx="2" fill="#FFFFFF" />
                  <rect x="10.5" y="13.5" width="10.5" height="4" rx="2" fill="#D6E3FF" />
                  <circle cx="23" cy="22.5" r="3" fill="#10B981" />
                </svg>
              </div>
              <div>
                <span className="type-title-medium" style={{ fontWeight: 700, color: 'var(--color-primary)', display: 'block', lineHeight: 1.1 }}>
                  FieldLog
                </span>
                <span style={{ fontSize: '0.6875rem', color: 'var(--color-on-surface-variant)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Supervisor Today
                </span>
              </div>
            </Link>

            <span
              role="status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.35rem 0.75rem',
                borderRadius: '9999px',
                fontSize: '0.75rem',
                fontWeight: 600,
                backgroundColor:
                  isOnline && sessionState.status === 'authenticated'
                    ? 'var(--color-success-container)'
                    : 'var(--color-warning-container)',
                color:
                  isOnline && sessionState.status === 'authenticated'
                    ? 'var(--color-on-success-container)'
                    : 'var(--color-on-warning-container)',
              }}
            >
              <span
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '50%',
                  backgroundColor:
                    isOnline && sessionState.status === 'authenticated'
                      ? 'var(--color-success)'
                      : 'var(--color-warning)',
                }}
              />
              {isOnline && sessionState.status === 'authenticated'
                ? 'Online • Auto-sync every 60s'
                : 'Offline • Local capture safe'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            {sessionState.status === 'authenticated' && (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-on-surface)' }}>
                  {sessionState.user.name || sessionState.user.email}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                  {sessionState.user.isOrgAdmin ? 'Org Admin & Supervisor' : 'Field Supervisor'}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              disabled={isSigningOut}
              style={{
                padding: '0.5rem 1rem',
                minHeight: '44px',
                borderRadius: '8px',
                border: '1px solid var(--color-outline-variant)',
                backgroundColor: '#ffffff',
                color: 'var(--color-on-surface)',
                fontSize: '0.875rem',
                fontWeight: 600,
                cursor: isSigningOut ? 'not-allowed' : 'pointer',
              }}
            >
              {isSigningOut ? 'Signing out...' : 'Sign out'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        style={{
          maxWidth: '1120px',
          width: '100%',
          margin: '0 auto',
          padding: '1.75rem 1.5rem 3rem',
          flex: 1,
        }}
      >
        {sessionState.status === 'offline' && (
          <div
            role="status"
            style={{
              marginBottom: '1.25rem',
              padding: '0.875rem 1rem',
              borderRadius: '10px',
              backgroundColor: 'var(--color-warning-container)',
              color: 'var(--color-on-warning-container)',
              fontSize: '0.875rem',
              fontWeight: 500,
            }}
          >
            Working offline — local entries stay on this phone for at least 14 days and upload once you sign in with signal.
          </div>
        )}

        {/* Page Title & Primary Action */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '1rem',
            marginBottom: '1.5rem',
          }}
        >
          <div>
            <p style={{ margin: '0 0 0.25rem 0', fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-primary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              {todayFormatted}
            </p>
            <h1 className="type-headline-medium" style={{ margin: 0, color: 'var(--color-on-surface)' }}>
              Today&apos;s Field Shift
            </h1>
          </div>

          <Link
            href={activeSite ? `/capture?siteId=${encodeURIComponent(activeSite.code)}` : '/capture'}
            style={{
              minHeight: '44px',
              padding: '0.75rem 1.25rem',
              borderRadius: '10px',
              border: 'none',
              backgroundColor: 'var(--color-primary)',
              color: 'var(--color-on-primary)',
              fontSize: '0.9375rem',
              fontWeight: 600,
              textDecoration: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            + New Site Entry
          </Link>
        </div>

        {actionNotice && (
          <div
            role="status"
            style={{
              marginBottom: '1.25rem',
              padding: '0.75rem 1rem',
              borderRadius: '8px',
              backgroundColor: 'var(--color-secondary-container)',
              color: 'var(--color-on-secondary-container)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              fontSize: '0.875rem',
            }}
          >
            <span>{actionNotice}</span>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              style={{
                border: 'none',
                background: 'none',
                color: 'inherit',
                fontWeight: 700,
                cursor: 'pointer',
                minWidth: '44px',
                minHeight: '36px',
              }}
              aria-label="Dismiss notice"
            >
              ✕
            </button>
          </div>
        )}

        {/* Shift Overview KPIs */}
        <section
          aria-label="Shift summary"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: '1rem',
            marginBottom: '1.75rem',
          }}
        >
          <div
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '12px',
              padding: '1.125rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-on-surface-variant)', textTransform: 'uppercase' }}>
              Assigned Sites
            </div>
            <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-on-surface)', margin: '0.25rem 0' }}>
              {sites.length}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
              Most recent sites shown first
            </div>
          </div>

          <div
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '12px',
              padding: '1.125rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-on-surface-variant)', textTransform: 'uppercase' }}>
              Entries Logged Today
            </div>
            <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-on-surface)', margin: '0.25rem 0' }}>
              {entries.length}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
              Added automatically to today&apos;s draft report
            </div>
          </div>

          <div
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '12px',
              padding: '1.125rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-on-surface-variant)', textTransform: 'uppercase' }}>
              Outbox Queue
            </div>
            <div style={{ fontSize: '1.75rem', fontWeight: 700, color: pendingSyncCount > 0 ? 'var(--color-warning)' : 'var(--color-success)', margin: '0.25rem 0' }}>
              {pendingSyncCount} pending
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
              Kept safely offline for up to 14 days
            </div>
          </div>

          <div
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '12px',
              padding: '1.125rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-on-surface-variant)', textTransform: 'uppercase' }}>
              Selected Site Visit
            </div>
            <div style={{ margin: '0.45rem 0' }}>
              {(() => {
                const badge = getVisitBadgeColors(activeSite?.visitStatus ?? 'NOT_STARTED');
                return (
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '0.25rem 0.625rem',
                      borderRadius: '9999px',
                      fontSize: '0.8125rem',
                      fontWeight: 700,
                      backgroundColor: badge.bg,
                      color: badge.text,
                    }}
                  >
                    {badge.label}
                  </span>
                );
              })()}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
              {activeSite ? `${activeSite.code} (${activeSite.timeZone})` : 'No site selected'}
            </div>
          </div>
        </section>

        {/* Two-Column Main Workspace */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: '1.5rem',
            alignItems: 'start',
          }}
        >
          {/* Left Panel: Recent & Assigned Sites */}
          <section
            aria-label="Recent and assigned sites"
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '14px',
              padding: '1.25rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.875rem' }}>
              <h2 className="type-title-medium" style={{ margin: 0 }}>
                Recent &amp; Assigned Sites
              </h2>
              <span style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                {filteredSites.length} shown
              </span>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <label htmlFor="site-search" className="type-label-small" style={{ display: 'block', marginBottom: '0.35rem', color: 'var(--color-on-surface-variant)' }}>
                Filter your assigned sites
              </label>
              <input
                id="site-search"
                type="search"
                value={siteQuery}
                onChange={(e) => setSiteQuery(e.target.value)}
                placeholder="Search by site code or project..."
                style={{
                  width: '100%',
                  minHeight: '44px',
                  padding: '0.625rem 0.875rem',
                  borderRadius: '8px',
                  border: '1px solid var(--color-outline)',
                  fontSize: '0.875rem',
                  backgroundColor: 'var(--color-surface)',
                }}
              />
            </div>

            {filteredSites.length === 0 ? (
              <div
                style={{
                  padding: '2rem 1rem',
                  textAlign: 'center',
                  borderRadius: '10px',
                  backgroundColor: 'var(--color-surface)',
                  color: 'var(--color-on-surface-variant)',
                  fontSize: '0.875rem',
                }}
              >
                {sites.length === 0
                  ? 'No assigned sites synced to this device yet.'
                  : 'No assigned sites match that filter.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {filteredSites.map((site) => {
                  const selected = activeSite?.id === site.id;
                  const visitBadge = getVisitBadgeColors(site.visitStatus);
                  return (
                    <button
                      key={site.id}
                      type="button"
                      onClick={() => setSelectedSiteId(site.id)}
                      aria-pressed={selected}
                      style={{
                        textAlign: 'left',
                        width: '100%',
                        minHeight: '44px',
                        padding: '0.875rem 1rem',
                        borderRadius: '10px',
                        border: selected
                          ? '2px solid var(--color-primary)'
                          : '1px solid var(--color-outline-variant)',
                        backgroundColor: selected ? 'var(--color-primary-container)' : 'var(--color-surface)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.35rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', width: '100%' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                          {site.code} · {site.projectCode}
                        </span>
                        <span
                          style={{
                            padding: '0.15rem 0.5rem',
                            borderRadius: '9999px',
                            fontSize: '0.6875rem',
                            fontWeight: 700,
                            backgroundColor: visitBadge.bg,
                            color: visitBadge.text,
                          }}
                        >
                          {visitBadge.label}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.9375rem', fontWeight: 600, color: 'var(--color-on-surface)' }}>
                        {site.name}
                      </div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                        {site.projectName} · {site.lastUsedLabel} · {site.todayEntriesCount} {site.todayEntriesCount === 1 ? 'entry' : 'entries'} today
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right Panel: Today's Entries for Selected Site */}
          <section
            aria-label="Today's site entries"
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid var(--color-outline-variant)',
              borderRadius: '14px',
              padding: '1.25rem',
              boxShadow: 'var(--shadow-soft)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <h2 className="type-title-medium" style={{ margin: '0 0 0.2rem 0' }}>
                  {activeSite ? `${activeSite.code} — Today's Entries` : "Today's Entries"}
                </h2>
                <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                  Sorted by time recorded ({activeSite?.timeZone ?? 'site local time'})
                </p>
              </div>

              {activeSite && (
                <button
                  type="button"
                  onClick={() =>
                    setActionNotice(`Daily visit report preview for ${activeSite.code} is coming soon.`)
                  }
                  style={{
                    minHeight: '44px',
                    padding: '0.5rem 0.875rem',
                    borderRadius: '8px',
                    border: '1px solid var(--color-outline-variant)',
                    backgroundColor: '#ffffff',
                    color: 'var(--color-primary)',
                    fontSize: '0.8125rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Preview Visit Report
                </button>
              )}
            </div>

            {visibleEntries.length === 0 ? (
              <div
                style={{
                  padding: '2.25rem 1rem',
                  textAlign: 'center',
                  borderRadius: '10px',
                  backgroundColor: 'var(--color-surface)',
                  color: 'var(--color-on-surface-variant)',
                  fontSize: '0.875rem',
                }}
              >
                {activeSite
                  ? `No entries recorded at ${activeSite.code} today yet. Tap "+ New Site Entry" to capture photos and field notes.`
                  : 'Select an assigned site to view today’s captured entries.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
                {visibleEntries.map((entry) => (
                  <article
                    key={entry.id}
                    style={{
                      padding: '1rem',
                      borderRadius: '10px',
                      border: '1px solid var(--color-outline-variant)',
                      backgroundColor: 'var(--color-surface)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.45rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'var(--font-family-mono)', fontSize: '0.8125rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                          {entry.occurredTime}
                        </span>
                        <span style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--color-on-surface)' }}>
                          {entry.activityType}
                        </span>
                        <span
                          style={{
                            padding: '0.15rem 0.5rem',
                            borderRadius: '9999px',
                            fontSize: '0.6875rem',
                            fontWeight: 600,
                            backgroundColor:
                              entry.workStatus === 'Issue observed'
                                ? 'var(--color-warning-container)'
                                : 'var(--color-secondary-container)',
                            color:
                              entry.workStatus === 'Issue observed'
                                ? 'var(--color-on-warning-container)'
                                : 'var(--color-on-secondary-container)',
                          }}
                        >
                          {entry.workStatus}
                        </span>
                      </div>

                      <span
                        style={{
                          fontSize: '0.6875rem',
                          fontWeight: 700,
                          padding: '0.15rem 0.5rem',
                          borderRadius: '9999px',
                          backgroundColor:
                            entry.syncState === 'SYNCED'
                              ? 'var(--color-success-container)'
                              : 'var(--color-warning-container)',
                          color:
                            entry.syncState === 'SYNCED'
                              ? 'var(--color-on-success-container)'
                              : 'var(--color-on-warning-container)',
                        }}
                      >
                        {entry.syncState === 'SYNCED' ? 'Synced' : 'Saved on this phone'}
                      </span>
                    </div>

                    <p style={{ margin: '0 0 0.6rem 0', fontSize: '0.875rem', lineHeight: 1.45, color: 'var(--color-on-surface)' }}>
                      {entry.note}
                    </p>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.75rem', color: 'var(--color-on-surface-variant)' }}>
                      <span>📷 {entry.photoCount} photos</span>
                      <span>·</span>
                      <span>📍 Location: {entry.locationSource}</span>
                      {entry.quantity && (
                        <>
                          <span>·</span>
                          <span>⚖️ {entry.quantity}</span>
                        </>
                      )}
                      {entry.flags.map((flag) => (
                        <span
                          key={flag}
                          style={{
                            padding: '0.1rem 0.45rem',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-warning-container)',
                            color: 'var(--color-on-warning-container)',
                            fontWeight: 600,
                          }}
                        >
                          ⚑ {flag}
                        </span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
