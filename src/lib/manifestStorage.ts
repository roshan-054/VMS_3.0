import { noteAction } from './stationActivity';
import { OrderManifest, ManifestItem, GtinCatalogProduct, PackVerificationLog, VideoRecord } from '../types';
import { hasStationServer } from './serverFeatures';
import { requestApi, normalizeOrderId, checkDuplicate, formatOrderId } from './api';

/** One key per order: '#OD-10063', 'OD-10063' and ' od-10063 ' are the same order. */
const mKey = (id: unknown): string => normalizeOrderId(String(id ?? ''));
import { dbGetAllQueue } from './storage';
import { getDirectImageUrl } from './branding';
import { isStationRecording } from './recordingState';
import { detectCatalogColumns, guessTagColumn, parseTagList, productHasTag, describeTagsFound, TagCount } from './catalogTags';

const STORAGE_KEY_MANIFESTS = 'vms_order_manifests_v1';
const STORAGE_KEY_GTIN_CATALOG = 'vms_gtin_catalog_v1';
const STORAGE_KEY_GTIN_CONFIG = 'vms_gtin_sheet_config_v1';
const STORAGE_KEY_VERIFICATION_LOGS = 'vms_pack_verification_logs_v1';
const STORAGE_KEY_VERIFICATION_SETTINGS = 'vms_pack_verification_settings_v1';
const STORAGE_KEY_DELETED_MANIFESTS = 'vms_deleted_manifest_ids_v1';
const STORAGE_KEY_DELETED_GTINS = 'vms_deleted_gtin_codes_v1';

export interface GtinSheetConfig {
  sheetIdOrUrl: string;
  tabName: string;
  autoSync: boolean;
  tagsFilter?: string; // Comma-separated list of tags e.g. "Active-online, retail"
  lastSyncTime?: string;
  totalSyncedItems?: number;
}

export interface VerificationSettings {
  enforceManifestCheck: boolean; // Must be in manifest before packing
  enforceGtinVerification: boolean; // Must scan all GTIN barcodes before video starts
  allowSupervisorOverride: boolean; // Allow supervisor PIN to bypass if barcode is missing/damaged
}

export const DEFAULT_VERIFICATION_SETTINGS: VerificationSettings = {
  enforceManifestCheck: true,
  enforceGtinVerification: true,
  allowSupervisorOverride: true,
};

// Legacy sample GTIN set to automatically purge
const SAMPLE_GTIN_SET = new Set([
  '8901030865412',
  '8901234567890',
  '8901234567891',
  '8909876543210',
  '8909876543211',
  '8904567890123',
  '0123456789012',
  '0890123456789',
  '8901122334455',
]);

// --- Deletion Tombstones Tracking (Prevents resurrecting deleted entries on background cloud polling) ---

export function getDeletedManifestIds(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DELETED_MANIFESTS);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map((x: string) => mKey(x)).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

export function recordDeletedManifestId(orderId: string): void {
  const clean = mKey(orderId);
  if (!clean) return;
  const set = getDeletedManifestIds();
  set.add(clean);
  try {
    localStorage.setItem(STORAGE_KEY_DELETED_MANIFESTS, JSON.stringify(Array.from(set)));
  } catch {}
}

export function getDeletedGtinCodes(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_DELETED_GTINS);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.map((x: string) => normalizeBarcode(x).toLowerCase()) : []);
  } catch {
    return new Set();
  }
}

export function recordDeletedGtinCode(gtin: string): void {
  const clean = normalizeBarcode(gtin).toLowerCase();
  if (!clean) return;
  const set = getDeletedGtinCodes();
  set.add(clean);
  try {
    localStorage.setItem(STORAGE_KEY_DELETED_GTINS, JSON.stringify(Array.from(set)));
  } catch {}
}

// --- Order Manifest Store ---

/** Same product in a manifest: same SKU, else same GTIN, else same name. Keep in step with manifestItemKey_ in Code.gs. */
function manifestItemKey(it: ManifestItem): string {
  const sku = String(it?.sku || '').trim().toLowerCase();
  if (sku) return 's:' + sku;
  const gtin = String(it?.gtin || '').trim().toLowerCase();
  if (gtin) return 'g:' + gtin;
  return 'n:' + String(it?.productName || it?.shortName || '').trim().toLowerCase();
}

/**
 * One order found twice (two Sheet rows, or "OD-1" and "#OD-1"): every product from both copies.
 * A product in both copies is the same line written twice, so it is kept once with the larger quantity.
 */
export function mergeManifestItems(a: ManifestItem[] | undefined, b: ManifestItem[] | undefined): ManifestItem[] {
  const out: ManifestItem[] = [];
  const at = new Map<string, number>();
  const ids = new Set<string>();
  for (const list of [a || [], b || []]) {
    for (const it of list) {
      if (!it) continue;
      const key = manifestItemKey(it);
      const idx = at.get(key);
      if (idx === undefined) {
        at.set(key, out.length);
        // Both copies number their lines item-1, item-2...: keep every line's id unique.
        const id = it.id && !ids.has(it.id) ? it.id : 'item-' + (out.length + 1) + '-' + key;
        ids.add(id);
        out.push({ ...it, id });
      } else if (Number(it.quantity || 1) > Number(out[idx].quantity || 1)) {
        out[idx] = { ...out[idx], quantity: Number(it.quantity || 1) };
      }
    }
  }
  return out;
}

export function enrichManifestItems(items: ManifestItem[]): ManifestItem[] {
  if (!Array.isArray(items)) return [];
  return items.map((it) => {
    // Look up strictly by exact GTIN or exact SKU - NEVER by vague product name
    const cleanGtin = it.gtin ? String(it.gtin).trim() : '';
    const cleanSku = it.sku ? String(it.sku).trim() : '';
    if (!cleanGtin && !cleanSku) return it;

    const found = (cleanGtin ? findProductInCatalog(cleanGtin) : null) || (cleanSku ? findProductInCatalog(cleanSku) : null);
    if (found) {
      return {
        ...it,
        // Preserve user's original values; never mutate user-entered GTIN, SKU or Product Name!
        gtin: cleanGtin || found.gtin || '',
        sku: cleanSku || found.sku || '',
        productName: it.productName?.trim() || found.productName || '',
        shortName: it.shortName?.trim() || found.shortName || it.productName || found.productName || '',
        imageUrl: it.imageUrl?.trim() || found.imageUrl || ''
      };
    }
    return it;
  });
}


let manifestCache: { raw: string | null; delRaw: string | null; catalog: unknown; value: OrderManifest[]; byId?: Map<string, OrderManifest> } | null = null;

// The order list outgrew localStorage (about 5 MB per site, shared with the catalog and logs) around
// 3,850 orders on 05-Dec-26: setItem failed quietly and every screen kept showing the last list that
// fitted, so new orders never appeared. When the list does not fit, it now lives in memory (this is
// what every screen reads) and is kept on disk in IndexedDB, which has no such small limit.
let bigManifestJson: string | null = null;
const MANIFEST_IDB = 'vms_manifest_cache';
const MANIFEST_IDB_STORE = 'kv';

function manifestIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(MANIFEST_IDB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(MANIFEST_IDB_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function manifestIdbPut(json: string | null): Promise<void> {
  const db = await manifestIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MANIFEST_IDB_STORE, 'readwrite');
      if (json === null) tx.objectStore(MANIFEST_IDB_STORE).delete('manifests');
      else tx.objectStore(MANIFEST_IDB_STORE).put({ json, savedAt: Date.now() }, 'manifests');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
  db.close();
}

/** On start: if the list was too big for localStorage last time, load the copy kept in IndexedDB. */
export const manifestStoreReady: Promise<void> = (async () => {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem(STORAGE_KEY_MANIFESTS)) return;
    const db = await manifestIdb();
    if (!db) return;
    const rec = await new Promise<any>((resolve) => {
      try {
        const req = db.transaction(MANIFEST_IDB_STORE, 'readonly').objectStore(MANIFEST_IDB_STORE).get('manifests');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
    db.close();
    if (rec && typeof rec.json === 'string' && bigManifestJson === null && !localStorage.getItem(STORAGE_KEY_MANIFESTS)) {
      bigManifestJson = rec.json;
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vms_manifests_updated', { detail: { count: -1 } }));
    }
  } catch {}
})();

function manifestRaw(): string | null {
  return bigManifestJson !== null ? bigManifestJson : localStorage.getItem(STORAGE_KEY_MANIFESTS);
}

function cachedManifests() {
  const raw = manifestRaw();
  const delRaw = localStorage.getItem(STORAGE_KEY_DELETED_MANIFESTS);
  const catalog = cachedCatalog();
  if (!manifestCache || manifestCache.raw !== raw || manifestCache.delRaw !== delRaw || manifestCache.catalog !== catalog) {
    manifestCache = { raw, delRaw, catalog, value: readStoredManifests() };
  }
  return manifestCache;
}

export function getStoredManifests(): OrderManifest[] {
  return cachedManifests().value.slice();
}

function readStoredManifests(): OrderManifest[] {
  try {
    const raw = manifestRaw();
    // No demo orders: a new station starts empty and fills from the Google Sheet.
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deletedSet = getDeletedManifestIds();
    const result = parsed
      .filter((m) => {
        const id = mKey(m.orderId);
        // Drop the demo orders older versions wrote on first start (OD-5035 etc.).
        return id && !deletedSet.has(id) && !String(m.id || '').startsWith('manifest-seed-');
      })
      .map((m) => ({
        ...m,
        items: enrichManifestItems(m.items || [])
      }));

    return result;
  } catch (e) {
    return [];
  }
}

const manifestBroadcastChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('vms_manifest_sync_channel') : null;

if (manifestBroadcastChannel) {
  manifestBroadcastChannel.onmessage = (event) => {
    if (event.data && (event.data.type === 'manifests_updated' || event.data.type === 'manifest_sync_trigger')) {
      window.dispatchEvent(new CustomEvent('vms_manifests_updated', { detail: event.data }));
    }
  };
}

export function saveStoredManifests(manifests: OrderManifest[]): void {
  try {
    const deletedSet = getDeletedManifestIds();
    const cleaned = manifests.filter((m) => {
      const id = mKey(m.orderId);
      return id && !deletedSet.has(id);
    });
    const json = JSON.stringify(cleaned);
    let fitted = false;
    try {
      localStorage.setItem(STORAGE_KEY_MANIFESTS, json);
      fitted = true;
    } catch (e) {
      // Too big for localStorage: drop the old (stale) copy there and keep the list in memory + IndexedDB.
      try { localStorage.removeItem(STORAGE_KEY_MANIFESTS); } catch {}
      if (bigManifestJson === null) console.warn('Order list is too big for localStorage; keeping it in IndexedDB instead.', e);
    }
    if (fitted) {
      if (bigManifestJson !== null) { bigManifestJson = null; void manifestIdbPut(null); }
    } else {
      bigManifestJson = json;
      void manifestIdbPut(json);
    }
    window.dispatchEvent(new CustomEvent('vms_manifests_updated', { detail: { count: cleaned.length } }));
    if (manifestBroadcastChannel) {
      try {
        manifestBroadcastChannel.postMessage({ type: 'manifests_updated', count: cleaned.length, timestamp: Date.now() });
      } catch (_) {}
    }
  } catch (e) {
    console.warn('Could not save manifests to localStorage:', e);
  }
}

export function getManifestByOrderId(orderId: string): OrderManifest | null {
  if (!orderId) return null;
  const clean = mKey(orderId);
  if (!clean) return null;
  const deletedSet = getDeletedManifestIds();
  if (deletedSet.has(clean)) return null;

  const c = cachedManifests();
  if (!c.byId) {
    c.byId = new Map();
    for (const m of c.value) {
      const id = mKey(m.orderId);
      if (!id) continue;
      const prev = c.byId.get(id);
      // The same order can sit in the list twice (e.g. "OD-10063" and "#OD-10063" from older
      // entries). Prefer the copy that carries the product items, and show the products of both.
      if (!prev || (!(prev.items && prev.items.length) && m.items && m.items.length)) c.byId.set(id, m);
      else if (m.items && m.items.length) c.byId.set(id, { ...prev, items: mergeManifestItems(prev.items, m.items) });
    }
  }
  return c.byId.get(clean) || null;
}

export async function saveOrderManifest(input: OrderManifest): Promise<void> {
  const { statusChanged, ...manifest } = input;
  const list = getStoredManifests();
  const cleanId = formatOrderId(manifest.orderId, manifest.platform);
  const key = mKey(cleanId);

  // Clear any past deletion tombstone for this orderId so new entry saves clean
  const deletedSet = getDeletedManifestIds();
  if (deletedSet.has(key)) {
    deletedSet.delete(key);
    try {
      localStorage.setItem(STORAGE_KEY_DELETED_MANIFESTS, JSON.stringify(Array.from(deletedSet)));
    } catch {}
  }

  const index = list.findIndex((m) => mKey(m.orderId) === key);

  if (index >= 0) {
    list[index] = { ...manifest, orderId: cleanId };
  } else {
    list.unshift({ ...manifest, orderId: cleanId });
  }
  // Drop any other copy of the same order written in a different format.
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].orderId !== cleanId && mKey(list[i].orderId) === key) list.splice(i, 1);
  }

  saveStoredManifests(list);

  // Sync to remote Apps Script backend
  try {
    requestApi('saveOrderManifest', { manifest: { ...manifest, orderId: cleanId, ...(statusChanged ? { statusChanged: true } : {}) } }).then(() => {
      // Trigger background sync to propagate to all workstations
      syncManifestsWithCloud().catch(() => {});
    }).catch((err) => {
      console.warn('Remote manifest sync warning:', err);
    });
  } catch (_) {}
}

export async function saveMultipleManifests(manifests: OrderManifest[]): Promise<number> {
  const list = getStoredManifests();
  const map = new Map<string, OrderManifest>();
  list.forEach((m) => map.set(mKey(m.orderId), m));

  const deletedSet = getDeletedManifestIds();
  let addedCount = 0;

  const cleanedBatch: OrderManifest[] = [];
  for (const item of manifests) {
    const cleanId = formatOrderId(item.orderId, item.platform);
    if (!cleanId) continue;
    const key = mKey(cleanId);
    deletedSet.delete(key);
    const cleaned = { ...item, orderId: cleanId };
    map.set(key, cleaned);
    cleanedBatch.push(cleaned);
    addedCount++;
  }

  try {
    localStorage.setItem(STORAGE_KEY_DELETED_MANIFESTS, JSON.stringify(Array.from(deletedSet)));
  } catch {}

  const updated = Array.from(map.values());
  saveStoredManifests(updated);

  // Sync batch
  try {
    requestApi('saveOrderManifestsBatch', { manifests: cleanedBatch }).then(() => {
      syncManifestsWithCloud().catch(() => {});
    }).catch(() => {});
  } catch (_) {}

  return addedCount;
}

export interface ReconciledVideoMatch {
  orderId: string;
  source: 'local_queue' | 'remote_logs' | 'verification_log' | 'manual';
  fileName?: string;
  videoDriveUrl?: string;
  timestamp?: string;
  packerEmail?: string;
  packerName?: string;
  fileId?: string;
}

export async function updateManifestStatus(
  orderId: string,
  status: OrderManifest['status'],
  items?: ManifestItem[],
  packerDetails?: { name?: string; email?: string; videoDriveUrl?: string; packedAt?: string }
): Promise<void> {
  const list = getStoredManifests();
  const key = mKey(orderId);
  const target = list.find((m) => mKey(m.orderId) === key);
  const cleanId = target ? target.orderId : orderId.trim();

  if (target) {
    target.status = status;
    if (items) target.items = items;
    if (packerDetails) {
      if (packerDetails.name) target.packedByName = packerDetails.name;
      if (packerDetails.email) target.packedByEmail = packerDetails.email;
      if (packerDetails.videoDriveUrl) {
        target.videoDriveUrl = packerDetails.videoDriveUrl;
      }
      if (status === 'Packed') {
        target.packedAt = packerDetails.packedAt || target.packedAt || new Date().toISOString();
      }
    } else if (status === 'Packed' && !target.packedAt) {
      target.packedAt = new Date().toISOString();
    }
    saveStoredManifests(list);

    // Sync to backend
    try {
      requestApi('updateManifestStatus', {
        orderId: cleanId,
        status,
        items,
        assignedPackerName: target.assignedPackerName,
        assignedPackerEmail: target.assignedPackerEmail,
        notes: target.notes,
        packerDetails,
      }).then(() => {
        syncManifestsWithCloud().catch(() => {});
      }).catch(() => {});
    } catch (_) {}
  }
}

/**
 * Searches local indexed upload queue, remote video logs, and verification logs
 * to find if a packing video was already recorded & uploaded for the given order ID.
 */
export async function findMatchingVideoForOrderId(orderId: string): Promise<ReconciledVideoMatch | null> {
  if (!orderId || !orderId.trim()) return null;
  const normTarget = normalizeOrderId(orderId);
  if (!normTarget) return null;

  // 1. Search local completed queue
  try {
    const queue = await dbGetAllQueue();
    const localMatch = queue.find(
      (item) =>
        normalizeOrderId(item.orderId) === normTarget &&
        (item.status === 'completed' || Boolean(item.fileId || item.webViewLink))
    );
    if (localMatch) {
      const url =
        localMatch.webViewLink ||
        (localMatch.fileId ? `https://drive.google.com/file/d/${localMatch.fileId}/preview` : '');
      return {
        orderId: localMatch.orderId,
        source: 'local_queue',
        fileName: localMatch.fileName,
        videoDriveUrl: url,
        timestamp: localMatch.createdAt ? new Date(localMatch.createdAt).toISOString() : new Date().toISOString(),
        packerEmail: localMatch.source || '',
        fileId: localMatch.fileId,
      };
    }
  } catch (e) {
    console.warn('Queue search check note:', e);
  }

  // 2. Search remote Google Sheet / Drive records via checkDuplicate
  try {
    const dup = await checkDuplicate({
      orderId: orderId,
      platform: '',
      recordingType: 'Forward',
    });
    if (dup && (dup.driveLink || dup.webViewLink || dup.playbackUrl || dup.fileId)) {
      const url =
        dup.webViewLink ||
        dup.driveLink ||
        dup.playbackUrl ||
        (dup.fileId ? `https://drive.google.com/file/d/${dup.fileId}/preview` : '');
      return {
        orderId: dup.orderId,
        source: 'remote_logs',
        fileName: dup.fileName,
        videoDriveUrl: url,
        timestamp: dup.timestamp,
        packerEmail: dup.packerEmail,
        fileId: dup.fileId,
      };
    }
  } catch (e) {}

  // 3. Fallback to advancedSearch query
  try {
    const res = await requestApi<{ results?: VideoRecord[] }>('advancedSearch', {
      orderId: orderId,
      limit: 5,
    });
    if (res && Array.isArray(res.results) && res.results.length > 0) {
      const match = res.results.find((r) => normalizeOrderId(r.orderId) === normTarget);
      if (match && (match.driveLink || match.webViewLink || match.playbackUrl || match.fileId)) {
        const url =
          match.webViewLink ||
          match.driveLink ||
          match.playbackUrl ||
          (match.fileId ? `https://drive.google.com/file/d/${match.fileId}/preview` : '');
        return {
          orderId: match.orderId,
          source: 'remote_logs',
          fileName: match.fileName,
          videoDriveUrl: url,
          timestamp: match.timestamp,
          packerEmail: match.packerEmail,
          fileId: match.fileId,
        };
      }
    }
  } catch (e) {}

  // 4. Check Pack Verification Logs
  try {
    const vLogs = getStoredVerificationLogs();
    const vMatch = vLogs.find((l) => normalizeOrderId(l.orderId) === normTarget && Boolean(l.videoDriveUrl));
    if (vMatch && vMatch.videoDriveUrl) {
      return {
        orderId: vMatch.orderId,
        source: 'verification_log',
        videoDriveUrl: vMatch.videoDriveUrl,
        timestamp: vMatch.timestamp,
        packerEmail: vMatch.packerEmail,
        packerName: vMatch.verifiedByPacker || vMatch.assignedPacker,
      };
    }
  } catch (e) {}

  return null;
}

/**
 * Batch-reconciles all pending manifests against recorded and uploaded videos.
 * Automatically marks matching manifests as 'Packed' and links their Google Drive video URL!
 */
export async function reconcilePendingManifests(): Promise<{
  reconciledCount: number;
  checkedCount: number;
  reconciledOrders: Array<{ orderId: string; videoDriveUrl: string }>;
}> {
  // One pass on the server over every uploaded video (fast, and covers every station's orders).
  try {
    const res: any = await requestApi('reconcileManifestVideos', {});
    if (res && res.success) {
      await syncManifestsWithCloud().catch(() => undefined);
      return {
        reconciledCount: Number(res.reconciledCount) || 0,
        checkedCount: Number(res.checkedCount) || 0,
        reconciledOrders: Array.isArray(res.reconciledOrders) ? res.reconciledOrders : [],
      };
    }
  } catch (e: any) {
    // An older backend without this action: check order by order below.
    if (!/unknown action/i.test(String(e?.message || ''))) console.warn('Server reconcile note:', e);
  }

  const manifests = getStoredManifests();
  const pending = manifests.filter((m) => m.status !== 'Packed' && !m.packedAt);
  const reconciledOrders: Array<{ orderId: string; videoDriveUrl: string }> = [];

  for (const item of pending) {
    try {
      const match = await findMatchingVideoForOrderId(item.orderId);
      if (match && (match.videoDriveUrl || match.fileId)) {
        const videoUrl =
          match.videoDriveUrl ||
          (match.fileId ? `https://drive.google.com/file/d/${match.fileId}/preview` : '');
        await updateManifestStatus(item.orderId, 'Packed', undefined, {
          name: match.packerName || match.packerEmail || item.assignedPackerName || 'Packer',
          email: match.packerEmail || item.assignedPackerEmail || '',
          videoDriveUrl: videoUrl,
          packedAt: match.timestamp || new Date().toISOString(),
        });
        reconciledOrders.push({ orderId: item.orderId, videoDriveUrl: videoUrl });
      }
    } catch (e) {
      console.warn(`Error auto-reconciling manifest order ${item.orderId}:`, e);
    }
  }

  return {
    reconciledCount: reconciledOrders.length,
    checkedCount: pending.length,
    reconciledOrders,
  };
}

export function deleteManifest(orderId: string): void {
  const cleanId = orderId.trim();
  if (!cleanId) return;

  recordDeletedManifestId(cleanId);
  const key = mKey(cleanId);
  const list = getStoredManifests().filter((m) => mKey(m.orderId) !== key);
  saveStoredManifests(list);

  try {
    requestApi('deleteOrderManifest', { orderId: cleanId }).catch(() => {});
  } catch (_) {}
}

// --- GTIN Product Catalog Store ---

/**
 * Robust Barcode / GTIN / GSIN Normalizer:
 * - Strips AIM symbology identifiers (e.g. "]C1", "]e0", "]d2", "]Q3", "]E0", "]A0", "]I0", "]G1")
 * - Strips GS1 parenthesized / raw application identifiers (e.g. "(01)08901234567890" or "0108901234567890")
 * - Fixes Excel scientific notation (e.g. "8.901234567890E+12" -> "8901234567890")
 * - Preserves leading zeros (e.g. "0123456789012")
 * - Strips quotes, whitespace, control characters, trailing ".0"
 */
export function normalizeBarcode(input: any): string {
  if (input === null || input === undefined) return '';
  let str = String(input).trim().replace(/^["']|["']$/g, '');

  // Strip AIM symbology identifiers (e.g. "]C1", "]e0", "]d2", "]Q3", "]E0", "]A0", "]I0", "]G1")
  str = str.replace(/^\][A-Za-z0-9]{2}/, '');

  // Strip GS1 parenthesized application identifier e.g. "(01)08901234567890"
  const gs1ParenMatch = str.match(/^\(01\)(\d{12,14})/);
  if (gs1ParenMatch) {
    str = gs1ParenMatch[1];
  }

  // Strip GS1 raw "01" application identifier if 16 digits e.g. "0108901234567890" -> "08901234567890"
  if (/^01\d{14}$/.test(str)) {
    str = str.substring(2);
  }

  // Strip trailing .0 from float conversion
  if (/\.0+$/.test(str)) {
    str = str.replace(/\.0+$/, '');
  }

  // Handle scientific notation e.g. 8.90123456789E+12 or 8.90123456789e12
  if (/^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/.test(str)) {
    try {
      const num = Number(str);
      if (!isNaN(num) && isFinite(num)) {
        str = BigInt(Math.round(num)).toString();
      }
    } catch (_) {}
  }

  // Remove any spaces, carriage returns, tabs, or invisible characters
  return str.replace(/[\s\u200B-\u200D\uFEFF\r\n\t]/g, '').trim();
}

/**
 * Compare two barcodes or SKUs with ultra-high tolerance:
 * - Exact match (case-insensitive)
 * - Match without leading zeros (e.g. 08901234567890 vs 8901234567890)
 * - Match without punctuation / hyphens (e.g. SKU-123 vs SKU123)
 * - UPC-A to EAN-13 padding (12 digits vs 13 digits with leading zero)
 */
export function isBarcodeEqual(codeA: any, codeB: any): boolean {
  if (!codeA || !codeB) return false;
  const a = normalizeBarcode(codeA).toUpperCase();
  const b = normalizeBarcode(codeB).toUpperCase();
  if (!a || !b) return false;

  // 1. Direct match
  if (a === b) return true;

  // 2. Ignore leading zeros (e.g. 08901234567890 vs 8901234567890)
  const aNoZero = a.replace(/^0+/, '');
  const bNoZero = b.replace(/^0+/, '');
  if (aNoZero && bNoZero && aNoZero === bNoZero) return true;

  // 3. UPC-A (12 digits) padded to EAN-13 (13 digits)
  if (a.length === 12 && '0' + a === b) return true;
  if (b.length === 12 && '0' + b === a) return true;

  // 4. Strip hyphens, underscores, slashes, spaces
  const aCleanAlpha = a.replace(/[-_.\s/\\#]/g, '');
  const bCleanAlpha = b.replace(/[-_.\s/\\#]/g, '');
  if (aCleanAlpha && bCleanAlpha && aCleanAlpha === bCleanAlpha) return true;

  return false;
}

export function isOrderCatalogRecord(item: { gtin?: string; sku?: string; productName?: string }): boolean {
  if (!item) return false;
  const gtin = (item.gtin || '').trim();
  const sku = (item.sku || '').trim().toUpperCase();
  const name = (item.productName || '').trim().toUpperCase();
  if (gtin.startsWith('#OD-') || gtin.startsWith('#') || /^\d{3}-\d{7}-\d{7}$/.test(gtin)) return true;
  if (sku === 'AMAZON' || sku === 'D2C' || sku === 'JIOMART' || sku === 'CUSTOM') return true;
  if (name === 'AMAZON' || name === 'D2C' || name === 'JIOMART' || name === 'CUSTOM') return true;
  return false;
}

export function sanitizeImageUrl(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed || trimmed.toLowerCase() === 'general' || trimmed.toLowerCase() === 'packed' || trimmed.toLowerCase() === 'active-online') return '';
  return getDirectImageUrl(trimmed);
}

export function fixMisalignedProduct(p: GtinCatalogProduct): GtinCatalogProduct {
  if (!p) return p;
  let cleanCategory = p.category ? p.category.trim() : '';
  let cleanTag = p.tag || '';
  let cleanImage = p.imageUrl || '';
  let cleanQty = Number(p.defaultQuantity) || 1;
  let cleanNotes = p.notes || '';

  const rawImgStr = String(p.imageUrl || '').trim();
  const rawQtyStr = String(p.defaultQuantity || '').trim();
  const rawNotesStr = String(p.notes || '').trim();

  // Repair misaligned columns if imageUrl was populated with tag name 'Active-online'
  if (!rawImgStr.startsWith('http') && !rawImgStr.startsWith('data:') && !rawImgStr.startsWith('blob:')) {
    // Only for old rows whose tag landed in the image column: never overwrite a real tag.
    if (rawImgStr && rawImgStr !== 'General' && rawImgStr !== 'Packed' && !cleanTag) {
      cleanTag = rawImgStr;
      cleanCategory = cleanCategory || rawImgStr;
    }

    if (rawQtyStr.startsWith('http')) {
      cleanImage = rawQtyStr;
      if (rawNotesStr && !isNaN(Number(rawNotesStr))) {
        cleanQty = Number(rawNotesStr);
        cleanNotes = '';
      }
    } else if (rawNotesStr.startsWith('http')) {
      cleanImage = rawNotesStr;
      cleanNotes = '';
    } else {
      cleanImage = '';
    }
  }

  return {
    ...p,
    category: cleanCategory,
    tag: cleanTag,
    imageUrl: sanitizeImageUrl(cleanImage),
    defaultQuantity: cleanQty,
    notes: cleanNotes,
  };
}

// The catalog and the order list are parsed once and kept in memory until localStorage changes.
// Before, every keystroke in the Order ID box re-parsed the whole order list (1+ MB) and, for
// every item of every order, re-parsed the whole catalog.
let catalogCache: { raw: string | null; delRaw: string | null; value: GtinCatalogProduct[]; index?: CatalogIndex } | null = null;

function cachedCatalog() {
  const raw = localStorage.getItem(STORAGE_KEY_GTIN_CATALOG);
  const delRaw = localStorage.getItem(STORAGE_KEY_DELETED_GTINS);
  if (!catalogCache || catalogCache.raw !== raw || catalogCache.delRaw !== delRaw) {
    catalogCache = { raw, delRaw, value: readStoredGtinCatalog() };
  }
  return catalogCache;
}

/** Canonical barcode key: same rules as isBarcodeEqual (case, leading zeros, separators). */
function barcodeKey(code: any): string {
  return normalizeBarcode(code).toUpperCase().replace(/[-_.\s/\\#]/g, '').replace(/^0+/, '');
}

interface CatalogIndex {
  byGtin: Map<string, GtinCatalogProduct>;
  bySku: Map<string, GtinCatalogProduct>;
  byName: Map<string, GtinCatalogProduct>;
  byShort: Map<string, GtinCatalogProduct>;
}

function catalogIndex(): CatalogIndex {
  const c = cachedCatalog();
  if (!c.index) {
    const idx: CatalogIndex = { byGtin: new Map(), bySku: new Map(), byName: new Map(), byShort: new Map() };
    const put = (m: Map<string, GtinCatalogProduct>, k: string, p: GtinCatalogProduct) => { if (k && !m.has(k)) m.set(k, p); };
    for (const p of c.value) {
      put(idx.byGtin, barcodeKey(p.gtin), p);
      put(idx.bySku, barcodeKey(p.sku), p);
      put(idx.byName, (p.productName || '').trim().toUpperCase(), p);
      put(idx.byShort, (p.shortName || '').trim().toUpperCase(), p);
    }
    c.index = idx;
  }
  return c.index;
}

export function getStoredGtinCatalog(): GtinCatalogProduct[] {
  return cachedCatalog().value.slice();
}

function readStoredGtinCatalog(): GtinCatalogProduct[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GTIN_CATALOG);
    let parsed: GtinCatalogProduct[] = [];
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (e) {}
    }
    if (!Array.isArray(parsed)) parsed = [];

    const deletedSet = getDeletedGtinCodes();
    // Filter out any deleted items, legacy dummy sample data, and accidental order log entries
    const cleaned = parsed
      .filter((p) => {
        const gtin = normalizeBarcode(p.gtin || p.sku);
        return gtin && !SAMPLE_GTIN_SET.has(gtin) && !deletedSet.has(gtin.toLowerCase()) && !isOrderCatalogRecord(p);
      })
      .map(fixMisalignedProduct);

    // Ensure initial core products from user sheet are present
    const seedCatalog: GtinCatalogProduct[] = [
      {
        gtin: '890619169353',
        sku: 'SA-IT-SA-01',
        productName: 'Sandalwood Itra',
        shortName: 'Sandalwood Itra',
        category: 'Active-online',
        tag: 'Active-online',
        imageUrl:
          'https://lh3.googleusercontent.com/rd-d/ALs6j_FAhm5CdpUxFt7_rcUVFvGzlZPPhen1tZrfd5zBBQbFbmvJwLlD7lQv0YFuN864QhK2FkX_5k79xLlb2xGgQiOwg-59YjTwrEnDlNx9FFNtdOg4i-jRBhvoTF7tNpccqu7d5i2SxaEaCQ3AHORNS3D7XAS8rl954YFz3Tq0oQJmhwNYHEujW2ZypXyaUJlC_WZ27l1Vk_k22-prW8UsJTPCzOSHnPKlTW6XcPEz6N9Rhc_JqmHPQhM30a4OEK7tMDr_Ut5-6Cv_Tzm2uPNiCJw4SkfzuU_SmEwIwykfTxaxOYCWtuu2O1FMlBBFGFhKocldzCuPd7QzvxpAtKdT0ZrwSHWgFD9TIR2EtQNzxCR-pW0EaAGKQx3sUvOB9ZcoIDmYwUQClTn7hcF38JRrQtSrOx-iTrkZLYZT_-3Y7TWtfrnqbOUzqMTZL22bEDEBtb1kZTJtxRBqaym9sEObSttiWmXJWvcrEhnQMoIyAcBX8mesWdPo7KGtgeJSjTopDW4DFlOKJRDgDhgbV29NKm7G49HN6aUAMqZP5x3QIWLhD6bZQgdfwaikxPdkH_Y_-PKTemHtVTr2Ovf1kxH7j3DfK8vQA4wD8Bj1zCuLPdJGpHESCE1fDV4lrI9SKZg5feLFj50KaDrv_I_DOtnSEdVh2r0l6qqbN3oHDXQ5ijMAVFZ9OxMUFjCEZkHx4ETbpL0vfEBYsid6CxyrMxlzU4oBhpW05w0KNRMaUr41yQZCDpVZFK03TNYNjEW5OPb-qdy13PU4BkVfyR4DBSQ6XTjTKgO6yoxJm2bV6yEade-mZ9zIAnIa8jYb7kaBJUBa9cj6W7GBYfJEcUxr2heDJXt1NRkDYao1U-uBAvdsbItvEESiFqmrGJkH4xBOjr1Z1UyJHsihwR5Jc-Ae9z19IAeO8Z3ASotiGSQE79arQ_rTqoN_nCMX4A42iY7l9HuoL91f_hTDytcMpO0AAeb1qOuEvqLUj5ncyjUU_hz3xKsEo-xULwpWS_rJHYD9v0h2XDndAPBxwU2YRXRGEbHIHI2p0xuoq8QuiJvlbpABUbAIrUQUpaley0yqCkN04MFn36J5kh5Oj4uuQfL6wh87wKWNfTIOfahtprvd5SRFlpAVU9dj8YMzbNYN-c_o8b0wBNnqCtXtKbAnWzGXgxEdCfes5AscyKnORrKeWGo=s1600',
        defaultQuantity: 1,
        notes: '',
      },
      {
        gtin: '8906191690025',
        sku: 'UP-KUM-01',
        productName: 'Kumkumadi Tailam (Oil)',
        shortName: 'Kumkumadi Oil',
        category: 'Active-online',
        tag: 'Active-online',
        imageUrl: '',
        defaultQuantity: 1,
        notes: '',
      }
    ];

    // Starter products only on a fresh install; after a sheet sync the sheet decides.
    if (raw === null) seedCatalog.forEach((seed) => {
      const g = normalizeBarcode(seed.gtin);
      if (!cleaned.some((p) => p.sku === seed.sku || isBarcodeEqual(p.gtin, seed.gtin)) && !deletedSet.has(g.toLowerCase())) {
        cleaned.push(seed);
      }
    });

    // Return the full clean catalog. Tag and search filtering is done interactively in the UI,
    // preserving all catalog products in local storage without destructive overwrites.
    return cleaned;
  } catch (e) {
    return [];
  }
}

export function saveStoredGtinCatalog(catalog: GtinCatalogProduct[]): void {
  try {
    const deletedSet = getDeletedGtinCodes();
    const cleaned = catalog
      .filter((p) => {
        const gtin = normalizeBarcode(p.gtin || p.sku);
        return gtin && !SAMPLE_GTIN_SET.has(gtin) && !deletedSet.has(gtin.toLowerCase()) && !isOrderCatalogRecord(p);
      })
      .map(fixMisalignedProduct);

    localStorage.setItem(STORAGE_KEY_GTIN_CATALOG, JSON.stringify(cleaned));
    window.dispatchEvent(new CustomEvent('vms_gtin_catalog_updated', { detail: { count: cleaned.length } }));
  } catch (e) {
    console.warn('Could not save GTIN catalog:', e);
  }
}

export async function purgeOrderPollutionFromCatalog(): Promise<number> {
  let catalog: GtinCatalogProduct[] = [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GTIN_CATALOG);
    if (raw) catalog = JSON.parse(raw) || [];
  } catch (e) {}

  const validProducts = catalog.filter((p) => !isOrderCatalogRecord(p));
  const pollutedGtins = catalog.filter((p) => isOrderCatalogRecord(p)).map((p) => p.gtin).filter(Boolean);
  const removedCount = catalog.length - validProducts.length;

  saveStoredGtinCatalog(validProducts);

  if (pollutedGtins.length > 0) {
    try {
      await requestApi('deleteGtinProductsBatch', { gtins: pollutedGtins });
    } catch (_) {}
  }

  return removedCount;
}

export function findProductInCatalog(query: string): GtinCatalogProduct | null {
  if (!query || !query.trim()) return null;
  const clean = query.trim().toUpperCase();
  const idx = catalogIndex();
  // Same order as before: GTIN, then SKU (both tolerant of case, leading zeros and
  // separators, like isBarcodeEqual), then exact product name, then exact short name.
  // Exact matching only. For prefix/partial searching in autocomplete dropdowns, use searchCatalog().
  const key = barcodeKey(clean);
  return (key && (idx.byGtin.get(key) || idx.bySku.get(key))) || idx.byName.get(clean) || idx.byShort.get(clean) || null;
}

export function searchCatalog(query: string, maxResults = 500, tagFilter?: string): GtinCatalogProduct[] {
  const catalog = getStoredGtinCatalog();
  const cleanTag = tagFilter ? tagFilter.trim().toLowerCase() : '';
  const clean = query ? query.trim().toUpperCase() : '';

  return catalog
    .filter((p) => {
      // If tagFilter is provided (and not 'ALL'), check if product matches the tag
      if (cleanTag && cleanTag !== 'all') {
        const prodTag = (p.tag || '').toLowerCase();
        const prodCat = (p.category || '').toLowerCase();
        if (!prodTag.includes(cleanTag) && !prodCat.includes(cleanTag)) {
          return false;
        }
      }

      if (!clean) return true;

      const gtin = (p.gtin || '').toUpperCase();
      const sku = (p.sku || '').toUpperCase();
      const name = (p.productName || '').toUpperCase();
      const short = (p.shortName || '').toUpperCase();
      const tag = (p.tag || '').toUpperCase();
      const cat = (p.category || '').toUpperCase();

      return (
        isBarcodeEqual(gtin, clean) ||
        isBarcodeEqual(sku, clean) ||
        gtin.includes(clean) ||
        sku.includes(clean) ||
        name.includes(clean) ||
        short.includes(clean) ||
        tag.includes(clean) ||
        cat.includes(clean)
      );
    })
    .slice(0, maxResults);
}

export function findProductByGtin(gtinOrSkuOrName: string): GtinCatalogProduct | null {
  return findProductInCatalog(gtinOrSkuOrName);
}

export async function addOrUpdateGtinProduct(product: GtinCatalogProduct): Promise<void> {
  const catalog = getStoredGtinCatalog();
  const cleanGtin = normalizeBarcode(product.gtin);
  if (!cleanGtin) return;

  // Clear any past deletion tombstone for this GTIN
  const deletedSet = getDeletedGtinCodes();
  if (deletedSet.has(cleanGtin.toLowerCase())) {
    deletedSet.delete(cleanGtin.toLowerCase());
    try {
      localStorage.setItem(STORAGE_KEY_DELETED_GTINS, JSON.stringify(Array.from(deletedSet)));
    } catch {}
  }

  const normalizedProd: GtinCatalogProduct = {
    ...product,
    gtin: cleanGtin,
    sku: product.sku ? product.sku.trim() : cleanGtin,
    productName: product.productName ? product.productName.trim() : `Product ${cleanGtin}`,
    shortName: product.shortName ? product.shortName.trim() : product.productName || cleanGtin,
    category: product.category ? product.category.trim() : '',
    tag: product.tag ? product.tag.trim() : '',
    cogs: product.cogs,
    defaultQuantity: product.defaultQuantity || 1,
  };

  const index = catalog.findIndex((p) => isBarcodeEqual(p.gtin, cleanGtin));

  if (index >= 0) {
    catalog[index] = { ...catalog[index], ...normalizedProd };
  } else {
    catalog.unshift(normalizedProd);
  }

  saveStoredGtinCatalog(catalog);

  try {
    requestApi('saveGtinProduct', { product: normalizedProd }).catch(() => {});
  } catch (_) {}
}

export async function deleteGtinProduct(gtin: string): Promise<boolean> {
  const clean = normalizeBarcode(gtin);
  if (!clean) return false;

  recordDeletedGtinCode(clean);
  const catalog = getStoredGtinCatalog();
  const filtered = catalog.filter((p) => !isBarcodeEqual(p.gtin, clean));
  saveStoredGtinCatalog(filtered);

  try {
    requestApi('deleteGtinProduct', { gtin: clean }).catch(() => {});
  } catch (_) {}

  return true;
}

export async function deleteMultipleGtinProducts(gtins: string[]): Promise<number> {
  if (!Array.isArray(gtins) || gtins.length === 0) return 0;
  const cleanList = gtins.map((g) => normalizeBarcode(g)).filter(Boolean);
  if (cleanList.length === 0) return 0;

  cleanList.forEach((g) => recordDeletedGtinCode(g));
  const cleanSet = new Set(cleanList);

  const catalog = getStoredGtinCatalog();
  const filtered = catalog.filter((p) => {
    const normalized = normalizeBarcode(p.gtin);
    return !cleanSet.has(normalized);
  });
  const removedCount = catalog.length - filtered.length;
  saveStoredGtinCatalog(filtered);

  try {
    requestApi('deleteGtinProductsBatch', { gtins: Array.from(cleanSet) }).catch(() => {});
  } catch (_) {}

  return removedCount;
}

export async function importGtinCatalog(products: GtinCatalogProduct[]): Promise<number> {
  const catalog = getStoredGtinCatalog();
  let newCount = 0;
  const cleanedProducts: GtinCatalogProduct[] = [];
  const deletedSet = getDeletedGtinCodes();

  for (const item of products) {
    const rawCode = item.gtin || item.sku || '';
    const cleanGtin = normalizeBarcode(rawCode);
    if (!cleanGtin) continue;

    // If item was previously deleted, un-tombstone it on explicit import/sync
    deletedSet.delete(cleanGtin.toLowerCase());

    const cleanImg = item.imageUrl ? getDirectImageUrl(item.imageUrl) : '';

    const normalizedItem: GtinCatalogProduct = {
      ...item,
      gtin: cleanGtin,
      sku: item.sku ? item.sku.trim() : cleanGtin,
      productName: item.productName ? item.productName.trim() : `Product ${cleanGtin}`,
      shortName: item.shortName ? item.shortName.trim() : item.productName || cleanGtin,
      category: item.category ? item.category.trim() : (item.tag ? item.tag.trim() : ''),
      tag: item.tag ? item.tag.trim() : '',
      imageUrl: cleanImg,
      cogs: item.cogs,
      defaultQuantity: Number(item.defaultQuantity) || 1,
    };

    cleanedProducts.push(normalizedItem);

    const index = catalog.findIndex((p) => isBarcodeEqual(p.gtin, cleanGtin) || (p.sku && p.sku.toLowerCase() === (normalizedItem.sku || '').toLowerCase()));
    if (index >= 0) {
      catalog[index] = { ...catalog[index], ...normalizedItem };
    } else {
      catalog.push(normalizedItem);
      newCount++;
    }
  }

  try {
    localStorage.setItem(STORAGE_KEY_DELETED_GTINS, JSON.stringify(Array.from(deletedSet)));
  } catch {}

  saveStoredGtinCatalog(catalog);

  try {
    if (cleanedProducts.length > 0) {
      requestApi('saveGtinCatalogBatch', { products: cleanedProducts }).catch(() => {});
    }
  } catch (_) {}

  return newCount;
}

/**
 * Fetch and synchronize GTIN catalog from the master connected Google Sheet
 * Uses the Branding / master Google Sheet reference as the single source of truth.
 * Supports custom tab name (e.g. "UE", "Master UE", "GTINCatalog") and multi-tag filters.
 */
interface CatalogSheetResponse {
  success: boolean;
  error?: string;
  tabName?: string;
  totalRows?: number;
  tagsFound?: TagCount[];
  tagColumn?: string;
}

function normalizeSyncedProduct(p: GtinCatalogProduct): GtinCatalogProduct | null {
  const g = normalizeBarcode(p.gtin || p.sku || '');
  if (!g) return null;
  const cleanImg = p.imageUrl ? getDirectImageUrl(p.imageUrl) : '';
  return {
    ...p,
    gtin: g,
    sku: p.sku ? String(p.sku).trim() : g,
    productName: p.productName ? String(p.productName).trim() : g,
    shortName: p.shortName ? String(p.shortName).trim() : String(p.productName || g).trim(),
    tag: p.tag ? String(p.tag).trim() : '',
    category: p.category ? String(p.category).trim() : '',
    imageUrl: cleanImg || p.imageUrl || '',
    defaultQuantity: Number(p.defaultQuantity) || 1,
  };
}

/**
 * Makes the station's catalog exactly the products that came from the sheet (with the tag
 * filter applied). Products from earlier syncs with other tags are dropped, so the
 * catalog always matches the sheet and tag the admin chose.
 */
export function replaceCatalogFromSheet(products: GtinCatalogProduct[]): GtinCatalogProduct[] {
  const deletedSet = getDeletedGtinCodes();
  const map = new Map<string, GtinCatalogProduct>();
  for (const raw of products) {
    const p = normalizeSyncedProduct(raw);
    if (!p) continue;
    deletedSet.delete(p.gtin.toLowerCase());
    map.set(p.gtin, p);
  }
  try {
    localStorage.setItem(STORAGE_KEY_DELETED_GTINS, JSON.stringify(Array.from(deletedSet)));
  } catch {}
  const list = Array.from(map.values());
  saveStoredGtinCatalog(list);
  return list;
}

function syncMessage(count: number, tab: string, tags: string[], res: CatalogSheetResponse): string {
  if (tags.length === 0) return `Synced ${count} products from tab "${tab}" (no tag filter).`;
  const of = typeof res.totalRows === 'number' ? ` of ${res.totalRows}` : '';
  const col = res.tagColumn ? ` (column "${res.tagColumn}")` : '';
  if (count === 0) {
    return `No products in tab "${tab}" have the tag ${tags.map((t) => `"${t}"`).join(' or ')}${col}. Tags in this tab: ${describeTagsFound(res.tagsFound)}.`;
  }
  return `Synced ${count}${of} products from tab "${tab}" with tag ${tags.join(', ')}${col}.`;
}

/**
 * Fetch the GTIN catalog from a tab of the connected master Google Sheet (e.g. "UE"),
 * keeping only products whose tag exactly matches the filter.
 */
export async function syncGtinWithMasterSheet(
  tagsFilter?: string | string[],
  tabName?: string,
  opts: { fromSheet?: boolean } = {}
): Promise<{
  success: boolean;
  count: number;
  message: string;
  items?: GtinCatalogProduct[];
}> {
  try {
    const config = getGtinSheetConfig();
    const effectiveTab = tabName || config.tabName || 'GTINCatalog';
    const appliedTags = parseTagList(tagsFilter !== undefined ? tagsFilter : config.tagsFilter);

    type CatalogRes = CatalogSheetResponse & { catalog?: GtinCatalogProduct[]; count?: number; fromSheet?: boolean };
    let res: CatalogRes | null = null;
    let needsBackendUpdate = false;
    if (opts.fromSheet !== false && effectiveTab.trim().toLowerCase() === 'gtincatalog') {
      // Read the GTINCatalog tab from the Google Sheet itself (not the app's Supabase copy), so
      // products added or edited directly in the Sheet show up straight away.
      try {
        res = await requestApi<CatalogRes>('refreshGtinCatalogFromSheet', { tabName: effectiveTab, tags: appliedTags });
      } catch (err: any) {
        if (err?.code === 'AUTH_REQUIRED') throw err;
        // Older backend (unknown action) or a packer account (admins only): use the normal read below.
        needsBackendUpdate = /unknown action/i.test(String(err?.message || ''));
      }
    }
    if (!res) {
      res = await requestApi<CatalogRes>('getGtinCatalog', { tabName: effectiveTab, tags: appliedTags });
    }

    if (!res || !res.success || !Array.isArray(res.catalog)) {
      throw new Error((res && res.error) || 'Could not fetch GTIN catalog from Google Sheet.');
    }
    const activeTab = res.tabName || effectiveTab;

    if (res.catalog.length === 0 && appliedTags.length === 0 && activeTab === 'GTINCatalog') {
      // Master tab is empty: seed it from this station's catalog instead of wiping it.
      const local = getStoredGtinCatalog();
      if (local.length > 0) {
        await requestApi('saveGtinCatalogBatch', { products: local }).catch(() => {});
      }
      return { success: true, count: local.length, message: `Master tab "${activeTab}" was empty; uploaded ${local.length} products from this station.`, items: local };
    }

    // The server filters already; re-check here so an older backend can't let other tags through.
    const targetList = res.catalog.map(fixMisalignedProduct).filter((p) => productHasTag(p, appliedTags));
    if (targetList.length === 0 && appliedTags.length > 0) {
      // Keep the current catalog rather than emptying every station because of a typo.
      return { success: false, count: 0, message: syncMessage(0, activeTab, appliedTags, res) };
    }
    const items = replaceCatalogFromSheet(targetList);
    const note = needsBackendUpdate
      ? ' To read edits made directly in the Google Sheet, click Settings > Backend code > Update backend now.'
      : '';
    return { success: true, count: items.length, message: syncMessage(items.length, activeTab, appliedTags, res) + note, items };
  } catch (err: any) {
    console.warn('Master Sheet GTIN Sync notice:', err);
    return {
      success: false,
      count: 0,
      message: err.message || 'Failed to sync with master Google Sheet.',
    };
  }
}

/** Sync using the saved sheet, tab and tag settings (used by Refresh and auto-sync). */
export async function syncGtinCatalogFromSavedConfig(
  opts: { fromSheet?: boolean } = {}
): Promise<{ success: boolean; count: number; message: string }> {
  const cfg = getGtinSheetConfig();
  const tab = cfg.tabName?.trim() || 'GTINCatalog';
  const res = cfg.sheetIdOrUrl && cfg.sheetIdOrUrl.trim()
    ? await syncGtinFromGoogleSheet(cfg.sheetIdOrUrl.trim(), tab, cfg.tagsFilter || '')
    : await syncGtinWithMasterSheet(cfg.tagsFilter || '', tab, opts);
  if (res.success) saveGtinSheetConfig({ ...getGtinSheetConfig(), lastSyncTime: new Date().toISOString(), totalSyncedItems: res.count });
  return res;
}

// --- Separate GTIN Google Sheet Configuration ---

export function getGtinSheetConfig(): GtinSheetConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GTIN_CONFIG);
    if (raw) return JSON.parse(raw);
  } catch (e) {}

  return {
    sheetIdOrUrl: '',
    tabName: 'GTINCatalog',
    autoSync: true,
    tagsFilter: '',
  };
}

export function saveGtinSheetConfig(cfg: GtinSheetConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY_GTIN_CONFIG, JSON.stringify(cfg));
    window.dispatchEvent(new CustomEvent('vms_gtin_config_updated', { detail: cfg }));
  } catch (e) {}
}

/**
 * Clean and extract a Google Sheet ID from either a raw ID or full Google Sheets link
 */
export function extractSpreadsheetId(input: string): string {
  if (!input) return '';
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  return trimmed;
}

/**
 * Direct Google Sheet CSV parser fallback if Apps Script backend endpoint is unreachable or permissions restricted.
 */
async function fetchAndParseDirectGoogleSheetCsv(sheetId: string, tabName: string, wantedTags: string[] = []): Promise<GtinCatalogProduct[]> {
  const encTab = encodeURIComponent(tabName || 'GTINCatalog');
  let text = '';

  // 1. Try local server-side proxy route first (bypasses browser CORS & iframe sandbox restrictions)
  if (await hasStationServer()) try {
    const proxyResp = await fetch(`/api/proxy/sheet-csv?sheetId=${sheetId}&tabName=${encTab}`);
    if (proxyResp.ok) {
      text = await proxyResp.text();
    }
  } catch (_) {}

  // 2. Direct browser fetch fallback (for static deployment)
  if (!text) {
    const url = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encTab}`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Direct CSV request returned HTTP ${resp.status}`);
    }
    text = await resp.text();
  }

  if (!text || text.trim().length === 0) return [];

  // Detect Google login HTML redirection indicating private/restricted sheet
  if (
    text.startsWith('<!DOCTYPE') ||
    text.startsWith('<html') ||
    text.includes('accounts.google.com') ||
    text.includes('login') ||
    text.includes('找不到網頁')
  ) {
    throw new Error(
      'Google Sheet is restricted or private. Please open the Google Sheet, click "Share" (top-right), and set General access to "Anyone with the link can view".'
    );
  }

  // Parse CSV rows handling quoted values
  const lines: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        currentField += '"';
        i++; // skip escaped quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      currentRow.push(currentField);
      currentField = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && nextChar === '\n') i++;
      currentRow.push(currentField);
      if (currentRow.some((f) => f.trim().length > 0)) {
        lines.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }
  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((f) => f.trim().length > 0)) {
      lines.push(currentRow);
    }
  }

  if (lines.length <= 1) return [];

  const col = detectCatalogColumns(lines[0]);
  if (col.gtin === undefined && col.sku === undefined) {
    throw new Error(`Could not find a GTIN/Barcode or SKU column. Headers found: ${lines[0].filter(Boolean).join(', ')}`);
  }
  if (col.tag === undefined) {
    col.tag = guessTagColumn(lines, lines[0], Object.values(col) as number[], wantedTags);
  }
  const cell = (row: string[], key: keyof typeof col) => {
    const i = col[key];
    return i !== undefined && row[i] ? String(row[i]).trim() : '';
  };

  const items: GtinCatalogProduct[] = [];
  for (let r = 1; r < lines.length; r++) {
    const row = lines[r];
    const rawGtin = cell(row, 'gtin');
    const rawSku = cell(row, 'sku');
    if (!rawGtin && !rawSku) continue;
    const finalGtin = rawGtin || rawSku;
    const finalSku = rawSku || rawGtin;
    const rawName = cell(row, 'name') || finalSku;
    const rawTag = col.tag !== undefined ? cell(row, 'tag') : cell(row, 'category');
    const img = cell(row, 'image');
    items.push({
      gtin: finalGtin,
      sku: finalSku,
      productName: rawName,
      shortName: cell(row, 'shortName') || rawName,
      category: cell(row, 'category') || rawTag,
      tag: rawTag,
      imageUrl: img ? getDirectImageUrl(img) : '',
      cogs: cell(row, 'cogs'),
      defaultQuantity: Number(cell(row, 'qty')) || 1,
      notes: cell(row, 'notes'),
    });
  }

  return items;
}

/**
 * Fetch and synchronize GTIN catalog from the user's separate or master Google Sheet
 * Supports multiple tags condition e.g. "Active-online, summer"
 */
export async function syncGtinFromGoogleSheet(
  sheetIdOrUrl?: string,
  tabName?: string,
  tagsFilter?: string | string[]
): Promise<{ success: boolean; count: number; message: string; items?: GtinCatalogProduct[] }> {
  const config = getGtinSheetConfig();
  const rawTarget = sheetIdOrUrl || config.sheetIdOrUrl;
  const targetId = extractSpreadsheetId(rawTarget);
  const targetTab = tabName || config.tabName || 'GTINCatalog';

  if (!targetId) {
    return {
      success: false,
      count: 0,
      message: 'Please provide a valid Google Sheet ID or URL.',
    };
  }

  const tagList = parseTagList(tagsFilter !== undefined ? tagsFilter : config.tagsFilter);
  const tagString = tagList.join(', ');

  let items: GtinCatalogProduct[] = [];
  let info: CatalogSheetResponse = { success: true };
  let reachedServer = false;

  try {
    const res = await requestApi<CatalogSheetResponse & { items: GtinCatalogProduct[]; count: number }>('syncExternalGtinSheet', {
      gtinSheetId: targetId,
      tabName: targetTab,
      tags: tagList,
      tag: tagString,
    });
    reachedServer = true;
    if (!res || !res.success) {
      // A real answer (wrong tab, no access, no tag column): show it, don't guess from another source.
      return { success: false, count: 0, message: (res && res.error) || 'Google Sheet sync failed.' };
    }
    info = res;
    items = Array.isArray(res.items) ? res.items : [];
  } catch (err: any) {
    if (err?.serverError || err?.code === 'AUTH_REQUIRED') {
      return { success: false, count: 0, message: err.message || 'Google Sheet sync failed.' };
    }
    console.warn('Apps Script syncExternalGtinSheet not reachable, trying the public CSV export:', err);
  }

  // Fallback only when Apps Script could not be reached: read the public CSV export directly.
  if (!reachedServer) {
    try {
      items = await fetchAndParseDirectGoogleSheetCsv(targetId, targetTab, tagList);
      info = { success: true, totalRows: items.length };
    } catch (csvErr: any) {
      return { success: false, count: 0, message: csvErr?.message || 'Could not read the Google Sheet.' };
    }
  }

  items = items.map(fixMisalignedProduct).filter((it) => productHasTag(it, tagList));
  if (items.length === 0) {
    return {
      success: false,
      count: 0,
      message: tagList.length > 0
        ? syncMessage(0, info.tabName || targetTab, tagList, info)
        : `No products found in tab "${info.tabName || targetTab}". Check that it has a GTIN/Barcode or SKU column.`,
    };
  }

  const synced = replaceCatalogFromSheet(items);
  if (!reachedServer) {
    // The server mirrors into the master GTINCatalog itself; do it here only for the CSV path.
    requestApi('saveGtinCatalogBatch', { products: synced }).catch(() => {});
  }
  saveGtinSheetConfig({
    sheetIdOrUrl: targetId,
    tabName: targetTab,
    autoSync: config.autoSync,
    tagsFilter: tagString,
    lastSyncTime: new Date().toISOString(),
    totalSyncedItems: synced.length,
  });

  return {
    success: true,
    count: synced.length,
    message: syncMessage(synced.length, info.tabName || targetTab, tagList, info),
    items: synced,
  };
}

// --- Pack Verification Logs Store ---

// The browser keeps only the newest 500 audit events in localStorage. The full list from the sheet
// is kept in memory here so the Audit Logs tab (and its search) can cover every event.
let allVerificationLogs: PackVerificationLog[] | null = null;

/** Every pack verification event known this session: the full cloud list when synced, else the stored 500. */
export function getAllVerificationLogs(): PackVerificationLog[] {
  const stored = getStoredVerificationLogs();
  if (!allVerificationLogs || allVerificationLogs.length <= stored.length) return stored;
  // Fold in anything newer that was saved locally since the last cloud sync.
  const seen = new Set(allVerificationLogs.map((l) => `${l.orderId}_${l.timestamp}`));
  const fresh = stored.filter((l) => !seen.has(`${l.orderId}_${l.timestamp}`));
  if (fresh.length === 0) return allVerificationLogs;
  return [...fresh, ...allVerificationLogs].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

export function getStoredVerificationLogs(): PackVerificationLog[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_VERIFICATION_LOGS);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch (e) {
    return [];
  }
}

export function saveStoredVerificationLogs(logs: PackVerificationLog[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_VERIFICATION_LOGS, JSON.stringify(logs.slice(0, 500)));
    window.dispatchEvent(new CustomEvent('vms_verification_logs_updated'));
  } catch (e) {}
}

export async function logPackVerification(log: PackVerificationLog): Promise<void> {
  noteAction((String(log.status).toUpperCase() === 'MATCHED' ? 'Packed ' : 'Pack check ' + String(log.status || '').toLowerCase() + ' ') + log.orderId);
  const logs = getStoredVerificationLogs();
  logs.unshift(log);
  saveStoredVerificationLogs(logs);

  // Send to Apps Script backend for Google Sheet logging into PackVerificationLog tab
  try {
    requestApi('logPackVerification', { log }).catch((e) => {
      console.warn('Pack verification sheet logging notice:', e);
    });
  } catch (_) {}
}

/**
 * Real-Time Cloud Sync: Fetch live manifest orders from Google Sheet ("Manifest_Orders" tab)
 * Allows Admin and Packers to see real-time order creation, status changes, and completion.
 */
let globalSyncTimer: any = null;
let isGlobalSyncing = false;

/**
 * Real-Time Cloud Sync: Fetch live manifest orders from Google Sheet ("Manifest_Orders" tab)
 * Allows Admin and Packers to see real-time order creation, status changes, and completion.
 */
// Change stamp of the last full manifest read (see getOrderManifests_ in Code.gs).
let lastManifestVersion = '';
let lastFullManifestReadAt = 0;
const FULL_MANIFEST_READ_EVERY_MS = 120000;

export async function syncManifestsWithCloud(
  opts: { force?: boolean } = {}
): Promise<{ success: boolean; manifests?: OrderManifest[]; error?: string; unchanged?: boolean }> {
  try {
    const askIfChanged = !opts.force && lastManifestVersion && Date.now() - lastFullManifestReadAt < FULL_MANIFEST_READ_EVERY_MS;
    const res = await requestApi<{ success: boolean; manifests?: OrderManifest[]; error?: string; unchanged?: boolean; version?: string }>(
      'getOrderManifests',
      askIfChanged ? { sinceVersion: lastManifestVersion } : {}
    );
    if (res && res.success && res.unchanged) {
      // Nothing changed on the server: skip the download, merge and re-render.
      return { success: true, manifests: getStoredManifests(), unchanged: true };
    }
    if (res && res.success && Array.isArray(res.manifests)) {
      lastManifestVersion = res.version || '';
      lastFullManifestReadAt = Date.now();
      const deletedSet = getDeletedManifestIds();
      
      // One entry per order: if the Sheet holds the same order twice ("OD-10063" and "#OD-10063"),
      // keep the copy with product items and merge the rest into it.
      const cloudByKey = new Map<string, OrderManifest>();
      res.manifests.forEach((m) => {
        const k = mKey(m.orderId);
        if (!k || deletedSet.has(k)) return;
        const prev = cloudByKey.get(k);
        if (!prev) { cloudByKey.set(k, m); return; }
        const withItems = prev.items && prev.items.length ? prev : m;
        const other = withItems === prev ? m : prev;
        cloudByKey.set(k, {
          ...other,
          ...withItems,
          items: mergeManifestItems(withItems.items, other.items),
          status: prev.status === 'Packed' || m.status === 'Packed' ? 'Packed' : withItems.status,
          packedAt: withItems.packedAt || other.packedAt,
          packedByName: withItems.packedByName || other.packedByName,
          videoDriveUrl: withItems.videoDriveUrl || other.videoDriveUrl,
          assignedPackerName: withItems.assignedPackerName || other.assignedPackerName,
          assignedPackerEmail: withItems.assignedPackerEmail || other.assignedPackerEmail,
        });
      });
      const cloudManifests = Array.from(cloudByKey.values());
      
      const local = getStoredManifests();
      const localMap = new Map<string, OrderManifest>();
      local.forEach((m) => {
        const k = mKey(m.orderId);
        const prev = localMap.get(k);
        if (!prev || (!(prev.items && prev.items.length) && m.items && m.items.length)) localMap.set(k, m);
      });

      const map = new Map<string, OrderManifest>();

      // Merge Cloud manifests with Local overrides if local has unsynced updates (e.g. status Packed or assigned packer)
      cloudManifests.forEach((cloudItem) => {
        const id = mKey(cloudItem.orderId);
        const localItem = localMap.get(id);

        if (localItem) {
          const isLocalPacked = localItem.status === 'Packed';
          const isCloudPacked = cloudItem.status === 'Packed';

          const mergedItem: OrderManifest = {
            ...cloudItem,
            // Preserve Packed status & video url if local is already packed but cloud hasn't updated yet
            status: isLocalPacked && !isCloudPacked ? 'Packed' : cloudItem.status,
            packedAt: localItem.packedAt || cloudItem.packedAt,
            packedByName: localItem.packedByName || cloudItem.packedByName,
            packedByEmail: localItem.packedByEmail || cloudItem.packedByEmail,
            videoDriveUrl: localItem.videoDriveUrl || cloudItem.videoDriveUrl,
            // Preserve local assignment if cloud is missing it
            assignedPackerName: cloudItem.assignedPackerName || localItem.assignedPackerName,
            assignedPackerEmail: cloudItem.assignedPackerEmail || localItem.assignedPackerEmail,
            notes: cloudItem.notes || localItem.notes,
            items: (cloudItem.items && cloudItem.items.length > 0) ? cloudItem.items : localItem.items,
          };
          map.set(id, mergedItem);
        } else {
          map.set(id, cloudItem);
        }
      });

      // Keep brand-new local entries added in the last 5 minutes that haven't landed in cloud yet
      const fiveMinsAgo = Date.now() - 5 * 60 * 1000;
      local.forEach((m) => {
        const id = mKey(m.orderId);
        if (!map.has(id) && !deletedSet.has(id)) {
          const createdAt = m.processedAt ? new Date(m.processedAt).getTime() : 0;
          if (createdAt > fiveMinsAgo) {
            map.set(id, m);
          }
        }
      });

      const merged = Array.from(map.values());
      saveStoredManifests(merged);
      return { success: true, manifests: merged };
    }
    return { success: true, manifests: getStoredManifests() };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Manifest cloud sync error' };
  }
}

/**
 * Global Real-Time Background Manifest Sync Loop:
 * Polls Google Sheets in the background; most polls are a tiny "unchanged?" check.
 */
export function startGlobalManifestSyncLoop(intervalMs = 15000): () => void {
  if (globalSyncTimer) return () => {};

  const doSync = async () => {
    // Never parse/merge the full manifest list while a packing video is being recorded,
    // and don't poll from a hidden/minimised tab (it syncs again as soon as it is shown).
    if (isGlobalSyncing || isStationRecording()) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    isGlobalSyncing = true;
    try {
      await syncManifestsWithCloud();
    } catch (_) {
    } finally {
      isGlobalSyncing = false;
    }
  };

  // Immediate sync on load
  doSync();

  globalSyncTimer = setInterval(doSync, intervalMs);

  const handleFocus = () => {
    if (document.visibilityState === 'visible') {
      doSync();
    }
  };

  window.addEventListener('visibilitychange', handleFocus);
  window.addEventListener('focus', handleFocus);
  window.addEventListener('online', doSync);

  return () => {
    if (globalSyncTimer) clearInterval(globalSyncTimer);
    globalSyncTimer = null;
    window.removeEventListener('visibilitychange', handleFocus);
    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('online', doSync);
  };
}

/**
 * Real-Time Cloud Sync: Fetch live pack verification logs from Google Sheet ("PackVerificationLog" tab)
 */
export async function syncVerificationLogsWithCloud(): Promise<{ success: boolean; logs?: PackVerificationLog[]; error?: string }> {
  try {
    const res = await requestApi<{ success: boolean; logs?: PackVerificationLog[]; error?: string }>('getPackVerificationLogs', {});
    if (res && res.success && Array.isArray(res.logs)) {
      if (res.logs.length > 0) {
        const local = getStoredVerificationLogs();
        const map = new Map<string, PackVerificationLog>();
        local.forEach((l) => map.set(`${l.orderId}_${l.timestamp}`, l));
        res.logs.forEach((l) => {
          if (l.orderId) {
            map.set(`${l.orderId}_${l.timestamp}`, l);
          }
        });
        const merged = Array.from(map.values()).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        allVerificationLogs = merged;
        saveStoredVerificationLogs(merged);
        return { success: true, logs: merged };
      }
    }
    return { success: true, logs: getAllVerificationLogs() };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Verification logs cloud sync error' };
  }
}

// --- Verification Station Settings ---

export function getVerificationSettings(): VerificationSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_VERIFICATION_SETTINGS);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return DEFAULT_VERIFICATION_SETTINGS;
}

export function saveVerificationSettings(settings: VerificationSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY_VERIFICATION_SETTINGS, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('vms_verification_settings_updated', { detail: settings }));
  } catch (e) {}
}
