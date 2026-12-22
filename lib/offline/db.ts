import Dexie, { type Table } from 'dexie';

export type LocationSource = 'BROWSER' | 'EXIF' | 'MANUAL_PIN' | 'NONE';
export type PhotoSource = 'CAMERA' | 'GALLERY';
export type SyncState = 'SAVED_LOCAL' | 'PENDING_UPLOAD' | 'SYNCED';

export interface LocalReferenceSite {
  id: string;
  code: string;
  name: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  timeZone: string;
  centerLat?: number;
  centerLng?: number;
  radiusMeters?: number;
  lastUsedAt?: number;
  lastActivityTypeId?: string;
  lastWorkStatusId?: string;
}

export interface LocalPickListItem {
  id: string;
  kind: 'ACTIVITY_TYPE' | 'WORK_STATUS' | 'UNIT';
  label: string;
  isIssue?: boolean;
  archived?: boolean;
}

export interface LocalReferenceRow {
  key: string; // `${userId}:${kind}:${id}`
  userId: string;
  kind: 'SITE' | 'PICKLIST';
  itemId: string;
  data: LocalReferenceSite | LocalPickListItem;
  updatedAt: number;
}

export interface LocalEntryRow {
  id: string;
  userId: string;
  organisationId: string;
  siteId: string;
  siteCode: string;
  projectId: string;
  occurredAt: string; // ISO string
  deviceCapturedAt: string; // ISO string
  locationSource: LocationSource;
  lat: number | null;
  lng: number | null;
  accuracyMeters: number | null;
  flags: string[];
  deviceId: string;
  deviceSeq: number;
  syncState: SyncState;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface LocalEntryVersionRow {
  id: string;
  entryId: string;
  userId: string;
  versionNumber: number;
  activityTypeId: string;
  activityLabel: string;
  workStatusId: string;
  workStatusLabel: string;
  quantity: string | null;
  unitId: string | null;
  unitLabel: string | null;
  note: string;
  occurredAt: string;
  createdAt: string;
}

export interface LocalPhotoRow {
  id: string;
  entryId: string;
  userId: string;
  photoSource: PhotoSource;
  fileName: string;
  mimeType: string;
  byteSize: number;
  sha256Hex: string;
  exifTakenAt: string | null;
  exifOffset: string | null;
  exifLat: number | null;
  exifLng: number | null;
  blob: Blob;
  status: 'PENDING_UPLOAD' | 'UPLOADED' | 'VERIFIED' | 'FAILED';
  createdAt: string;
}

export interface LocalOutboxRow {
  id: string; // client UUID
  userId: string;
  operationType: 'CREATE_ENTRY' | 'ADD_VERSION' | 'DELETE_ENTRY' | 'ADD_PHOTO' | 'REMOVE_PHOTO';
  entityId: string;
  payload: Record<string, unknown>;
  deviceId: string;
  deviceSeq: number;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

export interface LocalMetaRow {
  key: string;
  value: string | number | boolean | null;
}

/**
 * FieldLog IndexedDB local store (PRD 7.3 & .agents/rules/offline-and-sync.md).
 * Exact 6 tables: reference, entries, entryVersions, photos, outbox, meta.
 */
export class FieldLogDexieDb extends Dexie {
  reference!: Table<LocalReferenceRow, string>;
  entries!: Table<LocalEntryRow, string>;
  entryVersions!: Table<LocalEntryVersionRow, string>;
  photos!: Table<LocalPhotoRow, string>;
  outbox!: Table<LocalOutboxRow, string>;
  meta!: Table<LocalMetaRow, string>;

  constructor(name = 'FieldLogLocalStore') {
    super(name);
    this.version(1).stores({
      reference: '&key, userId, kind, itemId',
      entries: '&id, userId, siteId, occurredAt, deviceSeq, syncState, deletedAt',
      entryVersions: '&id, entryId, userId, versionNumber',
      photos: '&id, entryId, userId, status',
      outbox: '&id, userId, operationType, deviceSeq, createdAt',
      meta: '&key',
    });
  }
}

let dbInstance: FieldLogDexieDb | null = null;

export function getFieldLogDb(): FieldLogDexieDb {
  if (!dbInstance) {
    dbInstance = new FieldLogDexieDb();
  }
  return dbInstance;
}

export async function ensurePersistentStorage(db: FieldLogDexieDb): Promise<boolean> {
  let persisted = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      persisted = await navigator.storage.persist();
    }
  } catch {
    persisted = false;
  }

  try {
    await db.meta.put({ key: 'storagePersisted', value: persisted });
  } catch {
    // Ignore storage quota metadata write errors; refusal is not an error (offline-and-sync.md)
  }

  return persisted;
}

export const DEFAULT_REFERENCE_SITES: LocalReferenceSite[] = [
  {
    id: 'site-01',
    code: 'SITE-01',
    name: 'Bodo Creek Remediation Lot 1',
    projectId: 'proj-01',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    centerLat: 4.6231,
    centerLng: 7.2692,
    radiusMeters: 400,
  },
  {
    id: 'site-02',
    code: 'SITE-02',
    name: 'Bomu Oilfield Manifold Cell B',
    projectId: 'proj-01',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    centerLat: 4.6564,
    centerLng: 7.2618,
    radiusMeters: 350,
  },
  {
    id: 'site-03',
    code: 'SITE-03',
    name: 'Ebubu Bioremediation Treatment Pad',
    projectId: 'proj-02',
    projectCode: 'HYP-2026-004',
    projectName: 'HYPREP Eleme & Tai Soil Restoration',
    timeZone: 'Africa/Lagos',
    centerLat: 4.7775,
    centerLng: 7.1520,
    radiusMeters: 300,
  },
  {
    id: 'site-04',
    code: 'SITE-04',
    name: 'K-Dere Monitoring Borehole Cluster',
    projectId: 'proj-01',
    projectCode: 'HYP-2026-001',
    projectName: 'HYPREP Ogoni Hydrocarbon Remediation (Gokana)',
    timeZone: 'Africa/Lagos',
    centerLat: 4.6682,
    centerLng: 7.2514,
    radiusMeters: 300,
  },
  {
    id: 'site-05',
    code: 'SITE-05',
    name: 'Gio Groundwater Containment Trench',
    projectId: 'proj-02',
    projectCode: 'HYP-2026-004',
    projectName: 'HYPREP Eleme & Tai Soil Restoration',
    timeZone: 'Africa/Lagos',
    centerLat: 4.7126,
    centerLng: 7.2345,
    radiusMeters: 350,
  },
];

export const DEFAULT_PICK_LISTS: LocalPickListItem[] = [
  { id: 'act-excavation', kind: 'ACTIVITY_TYPE', label: 'Excavation & Soil Removal' },
  { id: 'act-bioremediation', kind: 'ACTIVITY_TYPE', label: 'Bioremediation Windrow Turning' },
  { id: 'act-silt-fence', kind: 'ACTIVITY_TYPE', label: 'Silt Fence & Containment Check' },
  { id: 'act-pumping', kind: 'ACTIVITY_TYPE', label: 'Groundwater Skimming & Pumping' },
  { id: 'act-liner-check', kind: 'ACTIVITY_TYPE', label: 'HDPE Liner Seam Check' },
  { id: 'act-reinstatement', kind: 'ACTIVITY_TYPE', label: 'Topsoil Reinstatement' },

  { id: 'stat-in-progress', kind: 'WORK_STATUS', label: 'In progress', isIssue: false },
  { id: 'stat-completed', kind: 'WORK_STATUS', label: 'Completed', isIssue: false },
  { id: 'stat-issue', kind: 'WORK_STATUS', label: 'Issue observed', isIssue: true },
  { id: 'stat-paused', kind: 'WORK_STATUS', label: 'Paused / Weather hold', isIssue: true },

  { id: 'unit-tonnes', kind: 'UNIT', label: 'tonnes' },
  { id: 'unit-litres', kind: 'UNIT', label: 'L' },
  { id: 'unit-m3', kind: 'UNIT', label: 'm3' },
  { id: 'unit-m', kind: 'UNIT', label: 'm' },
];

export async function ensureUserReferenceData(
  db: FieldLogDexieDb,
  userId: string
): Promise<{ sites: LocalReferenceSite[]; pickLists: LocalPickListItem[] }> {
  const existing = await db.reference.where('userId').equals(userId).toArray();
  const hasLegacySampleSites = existing.some(
    (row) =>
      row.kind === 'SITE' &&
      ((row.data as LocalReferenceSite).projectCode === 'RMD-2026-014' ||
        (row.data as LocalReferenceSite).projectCode === 'RMD-2026-019')
  );

  if (existing.length === 0 || hasLegacySampleSites) {
    const now = Date.now();
    const initialRows: LocalReferenceRow[] = [
      ...DEFAULT_REFERENCE_SITES.map((site, idx) => ({
        key: `${userId}:SITE:${site.id}`,
        userId,
        kind: 'SITE' as const,
        itemId: site.id,
        data: { ...site, lastUsedAt: now - idx * 60_000 },
        updatedAt: now,
      })),
      ...DEFAULT_PICK_LISTS.map((item) => ({
        key: `${userId}:PICKLIST:${item.id}`,
        userId,
        kind: 'PICKLIST' as const,
        itemId: item.id,
        data: item,
        updatedAt: now,
      })),
    ];

    await db.reference.bulkPut(initialRows);
  }

  const all = await db.reference.where('userId').equals(userId).toArray();
  const sites = all
    .filter((row) => row.kind === 'SITE')
    .map((row) => row.data as LocalReferenceSite)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));

  const pickLists = all
    .filter((row) => row.kind === 'PICKLIST')
    .map((row) => row.data as LocalPickListItem)
    .filter((item) => !item.archived);

  return { sites, pickLists };
}
