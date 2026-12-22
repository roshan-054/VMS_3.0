import { QueueItem } from '../types';

export const manualFileCache = new Map<string, File>();

const DB_NAME = 'OrderPackingVideoSystemCleanDB';
const DB_VERSION = 1;
const STORE_NAME = 'queue';

export function getStoredApiUrl(): string {
  let url = (
    localStorage.getItem('ops_api_url') ||
    'https://script.google.com/macros/s/AKfycbwZFm2t3o2vLFC7blM1AOzmgDMxB0UiZ_scWkLYasPGn7iB9XPoCCIi3mggjObpaMP_/exec'
  ).trim();

  // Automatically clean and normalize any Google Apps Script URL (removing version numbers like /1, /2, /exec/1)
  if (url.includes('/macros/s/')) {
    const [baseUrl, query] = url.split('?');
    let cleanedBase = baseUrl
      .replace(/\/exec\/\d+\/?$/, '/exec')
      .replace(/\/\d+\/?$/, '/exec');
    
    if (!cleanedBase.endsWith('/exec')) {
      cleanedBase = cleanedBase.replace(/\/+$/, '') + '/exec';
    }
    
    url = query ? `${cleanedBase}?${query}` : cleanedBase;
    localStorage.setItem('ops_api_url', url);
  }
  return url;
}

export function setStoredApiUrl(url: string): void {
  let cleaned = url.trim();
  if (cleaned.includes('/macros/s/')) {
    const [baseUrl, query] = cleaned.split('?');
    let cleanedBase = baseUrl
      .replace(/\/exec\/\d+\/?$/, '/exec')
      .replace(/\/\d+\/?$/, '/exec');
    
    if (!cleanedBase.endsWith('/exec')) {
      cleanedBase = cleanedBase.replace(/\/+$/, '') + '/exec';
    }
    
    cleaned = query ? `${cleanedBase}?${query}` : cleanedBase;
  }
  localStorage.setItem('ops_api_url', cleaned);
}

export function getStoredDriveFolderId(): string {
  return localStorage.getItem('ops_drive_folder_id') || '1DonGlWoJtRc30fsSi7zHjE5G5xlDPiLA';
}

export function setStoredDriveFolderId(folderId: string): void {
  localStorage.setItem('ops_drive_folder_id', folderId.trim());
}

export const DEFAULT_CHUNK_SIZE_MB = 4;
export const DEFAULT_CHUNK_SIZE_BYTES = DEFAULT_CHUNK_SIZE_MB * 1024 * 1024;

export function getCustomStoredChunkSizeMb(): number | null {
  const stored = localStorage.getItem('ops_upload_chunk_size_mb');
  if (stored !== null && stored !== '') {
    const parsedMb = parseFloat(stored);
    if (!isNaN(parsedMb) && parsedMb > 0) {
      return parsedMb;
    }
  }
  return null;
}

export function getStoredChunkSize(): number {
  const custom = getCustomStoredChunkSizeMb();
  if (custom !== null) {
    return custom * 1024 * 1024;
  }
  return DEFAULT_CHUNK_SIZE_BYTES;
}

export function getStoredChunkSizeMb(): number {
  const custom = getCustomStoredChunkSizeMb();
  if (custom !== null) {
    return custom;
  }
  return DEFAULT_CHUNK_SIZE_MB;
}

export function setStoredChunkSizeMb(sizeMb: number): void {
  localStorage.setItem('ops_upload_chunk_size_mb', String(sizeMb));
  window.dispatchEvent(new CustomEvent('ops_config_updated', { detail: { chunkSizeMb: sizeMb } }));
  window.dispatchEvent(new CustomEvent('ops_queue_updated'));
}

export function getStoredAutoUpload(): boolean {
  const val = localStorage.getItem('ops_auto_upload');
  return val === null ? true : val === 'true';
}

export function setStoredAutoUpload(enabled: boolean): void {
  localStorage.setItem('ops_auto_upload', String(enabled));
}

export function getStoredAutoResume(): boolean {
  const val = localStorage.getItem('ops_auto_resume');
  return val === null ? true : val === 'true';
}

export function setStoredAutoResume(enabled: boolean): void {
  localStorage.setItem('ops_auto_resume', String(enabled));
}

export function getStoredAutoRefreshInterval(): number {
  const stored = localStorage.getItem('ops_auto_refresh_sec');
  if (stored) {
    const parsed = parseInt(stored, 10);
    if (!isNaN(parsed) && parsed >= 2 && parsed <= 300) {
      return parsed;
    }
  }
  return 6; // Default 6 seconds auto-refresh interval
}

export function setStoredAutoRefreshInterval(seconds: number): void {
  const clean = Math.max(2, Math.min(300, Math.round(seconds || 6)));
  localStorage.setItem('ops_auto_refresh_sec', String(clean));
}

export type VideoQualityProfile = 'max' | 'fast' | 'balanced' | 'high' | 'ultra';

export interface VideoQualityConfig {
  profile: VideoQualityProfile;
  label: string;
  bitrateBps: number;
  description: string;
  estimatedMbPerMin: number;
}

export const VIDEO_QUALITY_PROFILES: Record<VideoQualityProfile, VideoQualityConfig> = {
  max: {
    profile: 'max',
    label: 'Highest quality [Default]',
    bitrateBps: 0, // 0 = chosen from the recording size (about 7.5 Mbps at 1080p, up to 25 Mbps at 4K)
    description: "Records at the camera's best resolution (up to 4K when the computer can encode it smoothly) with a bitrate matched to that size.",
    estimatedMbPerMin: 56,
  },
  fast: {
    profile: 'fast',
    label: 'Fast Cloud (1.5 Mbps)',
    bitrateBps: 1500000,
    description: 'Blazing fast uploads (1-2s). Recommended for cellular 4G dongles and high-volume packing stations.',
    estimatedMbPerMin: 11,
  },
  balanced: {
    profile: 'balanced',
    label: 'Balanced HD (2.2 Mbps) [Recommended]',
    bitrateBps: 2200000,
    description: 'Crisp barcodes, AWB shipping labels & invoice text with 4x faster uploads than original 8 Mbps.',
    estimatedMbPerMin: 16,
  },
  high: {
    profile: 'high',
    label: 'High Detail (3.5 Mbps)',
    bitrateBps: 3500000,
    description: 'Fine text clarity for micro-print packaging inspection.',
    estimatedMbPerMin: 26,
  },
  ultra: {
    profile: 'ultra',
    label: 'Studio Ultra (6.0 Mbps)',
    bitrateBps: 6000000,
    description: 'Maximum resolution recording for large desktop monitors.',
    estimatedMbPerMin: 45,
  },
};

export function getStoredVideoQualityProfile(): VideoQualityProfile {
  const stored = localStorage.getItem('ops_video_quality_profile');
  if (stored && stored in VIDEO_QUALITY_PROFILES) {
    return stored as VideoQualityProfile;
  }
  return 'max'; // highest quality the camera and computer can record smoothly
}

export function setStoredVideoQualityProfile(profile: VideoQualityProfile): void {
  localStorage.setItem('ops_video_quality_profile', profile);
  window.dispatchEvent(new CustomEvent('ops_config_updated', { detail: { videoQuality: profile } }));
}

export function getStoredVideoBitrate(): number {
  const profileKey = getStoredVideoQualityProfile();
  return VIDEO_QUALITY_PROFILES[profileKey].bitrateBps;
}

export type DuplicatePolicy = 'strict_block' | 'admin_override' | 'warn_only';

export function getStoredDuplicatePolicy(): DuplicatePolicy {
  const p = localStorage.getItem('ops_duplicate_policy');
  if (p === 'admin_override' || p === 'warn_only' || p === 'strict_block') {
    return p;
  }
  return 'strict_block';
}

export function setStoredDuplicatePolicy(policy: DuplicatePolicy): void {
  localStorage.setItem('ops_duplicate_policy', policy);
}

export function getStoredToken(): string {
  return localStorage.getItem('ops_token') || '';
}

export function setStoredToken(token: string): void {
  if (token) {
    localStorage.setItem('ops_token', token);
  } else {
    localStorage.removeItem('ops_token');
  }
}

let dbInstance: IDBDatabase | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }
  if (dbPromise) {
    return dbPromise;
  }
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('status', 'status');
        store.createIndex('createdAt', 'createdAt');
      }
    };
    request.onsuccess = () => {
      dbInstance = request.result;
      dbPromise = null;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
      };
      dbInstance.onclose = () => {
        dbInstance = null;
      };
      resolve(dbInstance);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });
  return dbPromise;
}

export async function dbPutQueue(item: QueueItem): Promise<QueueItem> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(item);

    tx.oncomplete = () => {
      resolve(item);
    };
    tx.onerror = () => {
      reject(tx.error || req.error || new Error('Failed to save item to queue database'));
    };
    tx.onabort = () => {
      reject(tx.error || new Error('Queue transaction was aborted'));
    };
    req.onerror = () => {
      reject(req.error);
    };
  });
}

export async function dbGetAllQueue(): Promise<QueueItem[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function dbGetQueueItem(id: string): Promise<QueueItem | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearUserCache(): Promise<{ count: number; message: string }> {
  // 1. Fetch current queue to protect active or pending video items
  let activeIds = new Set<string>();
  try {
    const queue = await dbGetAllQueue();
    queue.forEach((item) => {
      if (item.status === 'pending' || item.status === 'uploading' || item.status === 'paused') {
        activeIds.add(item.id);
      }
    });
  } catch (e) {
    console.warn('Queue inspect note:', e);
  }

  // Clear in-memory blob cache ONLY for finished/non-active items
  for (const key of manualFileCache.keys()) {
    if (!activeIds.has(key)) {
      manualFileCache.delete(key);
    }
  }

  // 2. Clear browser CacheStorage if available
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cacheNames = await window.caches.keys();
      await Promise.all(cacheNames.map((name) => window.caches.delete(name)));
    } catch (e) {
      console.warn('CacheStorage deletion note:', e);
    }
  }

  // 3. Clear temporary session storage
  if (typeof window !== 'undefined' && window.sessionStorage) {
    window.sessionStorage.clear();
  }

  // 4. Clear temporary query/data caches from localStorage (preserving auth/token/branding/settings)
  const tempPrefixes = [
    'vms_search_',
    'vms_reports_',
    'vms_analytics_',
    'vms_cached_',
    'ops_temp_',
    'ops_cache_',
  ];
  let removedCount = 0;
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && tempPrefixes.some((p) => key.startsWith(p))) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach((k) => {
    localStorage.removeItem(k);
    removedCount++;
  });

  // 5. Clean completed queue items older than 24 hours if any to free IndexedDB space, while keeping pending uploads
  try {
    const all = await dbGetAllQueue();
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    for (const item of all) {
      // Keep the local copy until the file in Drive was confirmed to be complete (3 days at most).
      const confirmed = item.driveChecked || item.createdAt < oneDayAgo - 2 * 24 * 60 * 60 * 1000;
      if (item.status === 'completed' && item.createdAt < oneDayAgo && confirmed) {
        await dbDeleteQueueItem(item.id);
        removedCount++;
      }
    }
  } catch (e) {
    console.warn('Completed queue cleanup note:', e);
  }

  // Dispatch events to refresh UI components
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ops_queue_updated'));
    window.dispatchEvent(new CustomEvent('vms_cache_cleared'));
  }

  return {
    count: removedCount,
    message: 'Cache, temporary memory buffers, and browser storage cleared successfully.',
  };
}

export async function clearAllApplicationCacheAndStorage(): Promise<void> {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  dbPromise = null;

  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && (key.startsWith('ops_') || key.startsWith('vms_') || key.includes('user') || key.includes('auth'))) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach(k => localStorage.removeItem(k));

  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

export async function dbDeleteQueueItem(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}
/** Max video size in MB set by the admin (shared from the server). 0 = no limit. Default 1 GB. */
export const DEFAULT_MAX_VIDEO_SIZE_MB = 1024;
export function getStoredMaxVideoSizeMb(): number {
  try {
    const raw = localStorage.getItem('ops_max_video_size_mb');
    if (raw === null || raw === '') return DEFAULT_MAX_VIDEO_SIZE_MB;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_VIDEO_SIZE_MB;
  } catch {
    return DEFAULT_MAX_VIDEO_SIZE_MB;
  }
}

export function setStoredMaxVideoSizeMb(sizeMb: number): void {
  localStorage.setItem('ops_max_video_size_mb', Math.max(0, Math.round(sizeMb)).toString());
}

/** True when a file of this many bytes is above the admin limit (never true when the limit is 0 = no limit). */
export function exceedsMaxVideoSize(bytes: number): boolean {
  const mb = getStoredMaxVideoSizeMb();
  return mb > 0 && bytes > mb * 1024 * 1024;
}

export function formatVideoSizeLimit(mb: number = getStoredMaxVideoSizeMb()): string {
  if (!mb) return 'No limit';
  return mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} GB` : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

export function getStoredNightMode(): boolean {
  return localStorage.getItem('vms_night_mode') === 'true';
}

export function setStoredNightMode(enabled: boolean): void {
  localStorage.setItem('vms_night_mode', enabled ? 'true' : 'false');
  if (enabled) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vms_night_mode_updated', { detail: { enabled } }));
  }
}

export function getStoredMaxConcurrentUploads(): number {
  const val = parseInt(localStorage.getItem('ops_max_concurrent_uploads') || '1', 10);
  return isNaN(val) || val < 1 ? 1 : Math.min(3, val);
}

export function setStoredMaxConcurrentUploads(val: number): void {
  const sanitized = Math.min(3, Math.max(1, val));
  localStorage.setItem('ops_max_concurrent_uploads', sanitized.toString());
}
