export type PlatformType = 'Amazon' | 'D2C' | 'JioMart' | 'Custom';
export type RecordingType = 'Forward' | 'Return';
export type UserRole = 'Super Admin' | 'Admin' | 'User';
export type UserStatus = 'Approved' | 'Pending' | 'Rejected' | 'Disabled';

export interface AdminPermissions {
  canAccessRecord: boolean;
  canAccessProcessing: boolean;
  canAccessQueue: boolean;
  canAccessLogs: boolean;
  canDeleteData: boolean;
  canManageUsers: boolean;
  canManageSettings: boolean;
  canManageBranding: boolean;
  canAccessSearch: boolean;
  canAccessReports: boolean;
  canAccessAnalytics: boolean;
  canAccessHealth: boolean;
}

export interface User {
  row?: number;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  created?: string;
  permissions?: AdminPermissions;
  /** True when the Super Admin changed this user's permissions from their role's defaults. */
  customPermissions?: boolean;
}

export interface VideoRecord {
  timestamp: string;
  orderId: string;
  platform: string;
  recordingType: string;
  fileName: string;
  fileSize: string;
  driveLink?: string;
  webViewLink?: string;
  playbackUrl?: string;
  fileId?: string;
  packerEmail: string;
  status: string;
  source: string;
  sheet?: string;
  queueJobId?: string;
  uploadId?: string;
}

export interface QueueItem {
  id: string;
  createdAt: number;
  orderId: string;
  platform: string;
  recordingType: string;
  fileName: string;
  fileSize?: number;
  mimeType: string;
  source: string;
  blob?: Blob;
  isInMemory?: boolean;
  status: 'pending' | 'uploading' | 'completed' | 'failed' | 'paused';
  progress: number;
  stage?: string;
  error?: string;
  uploadId?: string;
  chunkSize?: number;
  currentChunk?: number;
  totalChunks?: number;
  uploadedBytes?: number;
  driveFolderId?: string;
  recordingDate?: string;
  token?: string;
  webViewLink?: string;
  fileId?: string;
  isDuplicate?: boolean;
  duplicateReason?: string;
  bypassDuplicate?: boolean;
  /** The file in Drive was compared with this recording and is complete. */
  driveChecked?: boolean;
  driveCheckTries?: number;
  /** A file in Drive that holds only part of this recording; it is being replaced. */
  incompleteFileId?: string;
  /** Times this recording was sent again because the file in Drive was incomplete. */
  resendCount?: number;
  /** Job ID used for a re-send, so the backend does not take it for the incomplete upload. */
  uploadJobId?: string;
  /** Do not try this item before this time (ms). */
  nextTryAt?: number;
  /** Server refused it as above the admin's video size limit; not auto-retried. */
  tooLarge?: boolean;
}

export interface UploadLogItem {
  timestamp: string;
  orderId: string;
  platform: string;
  packerEmail: string;
  fileName: string;
  fileSize: string;
  uploadId: string;
  stage: string;
  progress: string | number;
  driveFileId: string;
  status: string;
  error?: string;
  recordingType: string;
  source?: string;
  queueJobId?: string;
  playbackUrl?: string;
  downloadUrl?: string;
}

export interface DailyMetricItem {
  date: string;
  total: number;
  platforms: Record<string, number>;
  types: Record<string, number>;
  users: Record<string, number>;
  firstRecordTime?: string;
  lastRecordTime?: string; // Daily shift conclusion / till what time recording is done
  firstTimestamp?: string;
  lastTimestamp?: string;
  operatingMinutes?: number;
  lastOrderId?: string;
  lastPlatform?: string;
  lastPacker?: string;
}

export interface AnalyticsData {
  total: number;
  uniqueOrders: number;
  duplicateScans?: number;
  forwardCount?: number;
  returnCount?: number;
  platforms: { label: string; count: number }[];
  types: { label: string; count: number }[];
  users: { label: string; count: number }[];
  statuses: { label: string; count: number }[];
  daily: DailyMetricItem[];
  fromDate?: string;
  toDate?: string;
  latestRecordingTimeToday?: string;
  avgDailyWrapUpTime?: string;
}

export interface ManifestItem {
  id: string;
  sku: string;
  productName: string;
  shortName: string;
  gtin: string; // Barcode / EAN / UPC for physical scan verification
  quantity: number; // Required quantity to pack
  scannedCount: number; // Currently scanned count by packer
  imageUrl?: string;
}

export type ManifestStatus = 'Pending' | 'In Progress' | 'Packed' | 'Cancelled';

export interface OrderManifest {
  id: string;
  orderId: string;
  platform: PlatformType;
  assignedPackerName: string;
  assignedPackerEmail: string;
  processedByName: string;
  processedByEmail: string;
  processedAt: string; // ISO string
  items: ManifestItem[];
  status: ManifestStatus;
  notes?: string;
  packedAt?: string;
  packedByName?: string;
  packedByEmail?: string;
  videoDriveUrl?: string;
  /** Only sent with a save from Edit when the status was changed there (never stored). */
  statusChanged?: boolean;
}

export interface GtinCatalogProduct {
  gtin: string; // Barcode (EAN-13, Code 128, UPC, etc.)
  sku: string; // Product Code / SKU
  productName: string;
  shortName: string;
  imageUrl?: string;
  category?: string;
  tag?: string; // e.g. "Active-online", "offline", etc.
  cogs?: number | string;
  defaultQuantity?: number;
  notes?: string;
}

export interface PackVerificationLog {
  timestamp: string;
  orderId: string;
  platform: string;
  assignedPacker: string;
  verifiedByPacker: string;
  packerEmail: string;
  processedBy: string;
  status: 'MATCHED' | 'MISMATCH' | 'UNASSIGNED' | 'OVER_PACK';
  totalRequired: number;
  totalScanned: number;
  itemsSummary: string; // Stringified summary of items & quantities
  scannedGtinsLog: string[];
  durationSeconds: number;
  videoDriveUrl?: string;
  notes?: string;
}

