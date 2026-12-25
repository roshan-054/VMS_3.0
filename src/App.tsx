import { closeOnBackdrop } from './lib/backdrop';
import React, { useState, useEffect, lazy, Suspense } from 'react';
import {
  Camera,
  UploadCloud,
  FileClock,
  Search,
  FileSpreadsheet,
  BarChart3,
  Activity,
  Shield,
  LogOut,
  Wifi,
  WifiOff,
  Video,
  CheckCircle2,
  AlertCircle,
  Info,
  Menu,
  X,
  ChevronRight,
  Sun,
  Moon,
  Trash2,
  RefreshCw,
  Sparkles,
  Smartphone,
  QrCode,
  PackagePlus,
  Settings,
  Users
} from 'lucide-react';
import { User, QueueItem } from './types';
import { getStoredToken, setStoredToken, dbGetAllQueue, getStoredAutoRefreshInterval, getStoredNightMode, setStoredNightMode, clearUserCache } from './lib/storage';
import {
  getStoredBranding,
  subscribeBranding,
  syncCloudBranding,
  getDirectImageUrl,
  getAlternativeDirectImageUrl,
  applyFavicon,
  BrandingConfig
} from './lib/branding';
import { getStoredManifests, startGlobalManifestSyncLoop } from './lib/manifestStorage';
import { startStationReporter } from './lib/stationReporter';
import { SESSION_EXPIRED_EVENT, requestApi } from './lib/api';
import BackendPermissionBanner from './components/BackendPermissionBanner';
import { initUploadWorker } from './lib/uploadWorker';
import { appBuildLabel, watchForNewBuild } from './lib/appVersion';
import { reloadWhenSafe, isTypingSomething, isPopupOpen, canAutoReloadFor } from './lib/autoUpdate';
import { isStationRecording } from './lib/recordingState';
import { getWorkerStatus } from './lib/uploadWorker';
import { ScanRecord } from './components/ScanRecord';
import { AuthView } from './components/AuthView';

// Tabs other than Scan & Record load on first use, so stations download less up front.
const lazyNamed = <K extends string>(load: () => Promise<Record<K, React.ComponentType<any>>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })));
const OrderProcessing = lazyNamed(() => import('./components/OrderProcessing'), 'OrderProcessing');
const UploadQueue = lazyNamed(() => import('./components/UploadQueue'), 'UploadQueue');
const UploadLogs = lazyNamed(() => import('./components/UploadLogs'), 'UploadLogs');
const SearchOrders = lazyNamed(() => import('./components/SearchOrders'), 'SearchOrders');
const Reports = lazyNamed(() => import('./components/Reports'), 'Reports');
const Analytics = lazyNamed(() => import('./components/Analytics'), 'Analytics');
const SystemHealth = lazyNamed(() => import('./components/SystemHealth'), 'SystemHealth');
const AdminPanel = lazyNamed(() => import('./components/AdminPanel'), 'AdminPanel');
const LiveTeam = lazyNamed(() => import('./components/LiveTeam'), 'LiveTeam');
const SettingsPage = lazyNamed(() => import('./components/SettingsPage'), 'SettingsPage');

const TabLoading = () => (
  <div className="flex items-center justify-center py-24 text-sm text-slate-500">Loading…</div>
);

import {
  canUserAccessRecord,
  canUserAccessProcessing,
  canUserAccessQueue,
  canUserAccessLogs,
  canUserAccessSearch,
  canUserAccessReports,
  canUserAccessAnalytics,
  canUserAccessHealth,
  canUserAccessAdminPanel,
  canUserAccessSettingsPage,
  isAdmin
} from './lib/permissions';
import { setActivityPage } from './lib/stationActivity';

export function App() {
  const [branding, setBranding] = useState<BrandingConfig>(getStoredBranding());

  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const token = getStoredToken();
    if (token) {
      try {
        const storedUser = localStorage.getItem('vms_current_user');
        if (storedUser) {
          return JSON.parse(storedUser);
        }
      } catch (e) {}
      // A token without a known user is not trusted: sign in again.
      setStoredToken('');
    }
    return null;
  });

  // Why the person was returned to the sign-in screen; stays there until they sign in.
  const [signedOutReason, setSignedOutReason] = useState<string | null>(null);

  const updateCurrentUser = (user: User | null) => {
    setCurrentUser(user);
    setSignedOutReason(null);
    if (user) {
      localStorage.setItem('vms_current_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('vms_current_user');
    }
  };

  const [activeTab, setActiveTab] = useState<
    'record' | 'processing' | 'queue' | 'logs' | 'search' | 'reports' | 'analytics' | 'health' | 'team' | 'admin' | 'settings'
  >(() => {
    // Kept for this browser tab only, so an automatic update (or a manual reload) lands back here.
    try { return (sessionStorage.getItem('vms_active_tab') as any) || 'record'; } catch { return 'record'; }
  });
  useEffect(() => {
    try { sessionStorage.setItem('vms_active_tab', activeTab); } catch { /* private mode */ }
  }, [activeTab]);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isNightMode, setIsNightMode] = useState<boolean>(() => getStoredNightMode());
  const [newBuildId, setNewBuildId] = useState<string | null>(null);
  const newBuildReady = !!newBuildId;
  // '' = about to update; otherwise why it is waiting (recording, upload, typing).
  const [updateWaitReason, setUpdateWaitReason] = useState<string>('');
  useEffect(() => watchForNewBuild((b) => setNewBuildId(b.id), 2 * 60 * 1000), []);
  // A new version installs itself: the tab reloads on its own as soon as nothing would be lost.
  useEffect(() => {
    if (!newBuildId) return;
    // Already reloaded once for this build and still on the old one (stale cache): just offer the button.
    if (!canAutoReloadFor(newBuildId)) { setUpdateWaitReason('manual'); return; }
    return reloadWhenSafe({
      targetId: newBuildId,
      blockers: () => ({
        recording: isStationRecording(),
        uploading: !!getWorkerStatus().isProcessing,
        typing: isTypingSomething(),
        popup: isPopupOpen(),
      }),
      onWaiting: setUpdateWaitReason,
    });
  }, [newBuildId]);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [pendingManifestCount, setPendingManifestCount] = useState<number>(() => {
    return getStoredManifests().filter((m) => m.status === 'Pending').length;
  });
  const [targetOrderIdToPack, setTargetOrderIdToPack] = useState<string | null>(null);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [isCacheClearModalOpen, setIsCacheClearModalOpen] = useState(false);
  const [toastInfo, setToastInfo] = useState<{
    id: number;
    msg: string;
    type: 'info' | 'success' | 'error';
  } | null>(null);

  const toggleNightMode = () => {
    const next = !isNightMode;
    setIsNightMode(next);
    setStoredNightMode(next);
    showToast(next ? 'Warehouse Night Mode activated' : 'Standard Light Mode activated', 'info');
  };

  const handleClearCache = async (reloadAfter = false) => {
    setIsClearingCache(true);
    try {
      const res = await clearUserCache();
      refreshQueueBadge();
      showToast(res.message || 'Cache & temporary memory cleared!', 'success');
      setIsCacheClearModalOpen(false);
      if (reloadAfter) {
        setTimeout(() => {
          window.location.reload();
        }, 500);
      }
    } catch (e: any) {
      showToast(`Cache clear failed: ${e.message || 'Error'}`, 'error');
    } finally {
      setTimeout(() => setIsClearingCache(false), 600);
    }
  };

  // Initialize and subscribe to branding updates (Logo, Favicon, App Title)
  useEffect(() => {
    const initial = getStoredBranding();
    setBranding(initial);
    applyFavicon(initial.faviconUrl);
    if (initial.appName) {
      document.title = `${initial.appName} - Order Packing Video System`;
    }

    // Always fetch freshest cloud branding (ensures non-admin logged in users get latest logo/assets)
    syncCloudBranding()
      .then((cloudBranding) => {
        if (cloudBranding) {
          setBranding(cloudBranding);
        }
      })
      .catch(() => {});

    const unsubscribe = subscribeBranding((updated) => {
      setBranding(updated);
    });

    // Initialize Night Mode state
    const currentNight = getStoredNightMode();
    setIsNightMode(currentNight);
    setStoredNightMode(currentNight);

    const handleNightModeChange = (e: any) => {
      if (e?.detail?.enabled !== undefined) {
        setIsNightMode(e.detail.enabled);
      } else {
        setIsNightMode(getStoredNightMode());
      }
    };

    window.addEventListener('vms_night_mode_updated', handleNightModeChange);
    window.addEventListener('storage', handleNightModeChange);

    return () => {
      unsubscribe();
      window.removeEventListener('vms_night_mode_updated', handleNightModeChange);
      window.removeEventListener('storage', handleNightModeChange);
    };
  }, []);

  // Monitor network status
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast('Network connected. Upload queue resuming.', 'success');
    };
    const handleOffline = () => {
      setIsOnline(false);
      showToast('Offline mode active. Recordings will save locally to queue.', 'info');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Update queue badge count
  const refreshQueueBadge = async () => {
    try {
      const items = await dbGetAllQueue();
      const pending = items.filter((i) => i.status === 'pending' || i.status === 'uploading').length;
      setPendingQueueCount(pending);
    } catch (e) {}
  };

  // Initialize global background upload worker, queue sync, and real-time manifest sync loop.
  // Runs once a user is signed in: the backend rejects these calls without a session, so starting
  // before login left the station without manifests until the next poll.
  const signedInEmail = currentUser?.email || '';
  useEffect(() => {
    if (!signedInEmail) return;
    const cleanupWorker = initUploadWorker((msg, type) => {
      showToast(msg, type);
    });

    // Start 15-second real-time manifest sync loop across all workstations & tabs
    const cleanupManifestSync = startGlobalManifestSyncLoop(15000);

    // Report this station's upload queue so admins see live upload / pending / failed status.
    const stopStationReporter = startStationReporter();

    const handleQueueChange = () => {
      refreshQueueBadge();
    };

    const handleManifestChange = () => {
      const pending = getStoredManifests().filter((m) => m.status === 'Pending').length;
      setPendingManifestCount(pending);
    };

    window.addEventListener('ops_queue_updated', handleQueueChange);
    window.addEventListener('vms_manifests_updated', handleManifestChange);
    refreshQueueBadge();
    handleManifestChange();
    const intervalMs = getStoredAutoRefreshInterval() * 1000;
    const timer = setInterval(refreshQueueBadge, intervalMs);

    return () => {
      cleanupWorker();
      cleanupManifestSync();
      stopStationReporter();
      window.removeEventListener('ops_queue_updated', handleQueueChange);
      window.removeEventListener('vms_manifests_updated', handleManifestChange);
      clearInterval(timer);
    };
  }, [signedInEmail]);

  const showToast = (msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    const id = Date.now();
    setToastInfo({ id, msg, type });
    setTimeout(() => {
      setToastInfo((prev) => (prev?.id === id ? null : prev));
    }, 4500);
  };

  const handleLogout = () => {
    setStoredToken('');
    updateCurrentUser(null);
    showToast('Logged out of workstation', 'info');
  };

  // Keep this user's role and permissions current: the Super Admin can change them at any time.
  useEffect(() => {
    if (!signedInEmail) return;
    let stopped = false;
    const refreshAccess = async () => {
      try {
        const res: any = await requestApi('getMyAccess', {});
        if (stopped || !res?.success || !res.user) return;
        setCurrentUser((prev) => {
          if (!prev || String(prev.email).toLowerCase() !== String(res.user.email).toLowerCase()) return prev;
          const next = { ...prev, name: res.user.name || prev.name, role: res.user.role, permissions: res.user.permissions };
          if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
          try { localStorage.setItem('vms_current_user', JSON.stringify(next)); } catch (_) {}
          return next;
        });
      } catch (_) {
        // An older backend without getMyAccess, or offline: keep what we have.
      }
    };
    refreshAccess();
    const timer = setInterval(refreshAccess, 120000);
    const onFocus = () => refreshAccess();
    window.addEventListener('focus', onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [signedInEmail]);

  // Backend rejected our session (expired, revoked or missing): return to the sign-in screen.
  useEffect(() => {
    const onExpired = (e: Event) => {
      const msg = (e as CustomEvent)?.detail?.message || 'Your session has expired. Please sign in again.';
      setStoredToken('');
      updateCurrentUser(null);
      setSignedOutReason(msg);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  if (!currentUser) {
    return (
      <>
        <BackendPermissionBanner onFixed={() => showToast('The backend is working again.', 'success')} />
        <AuthView
          notice={signedOutReason}
          onLoginSuccess={(user) => {
            updateCurrentUser(user);
          }}
          onShowToast={showToast}
        />
      </>
    );
  }

  const navItems = [
    ...(canUserAccessRecord(currentUser) ? [{ id: 'record', label: 'Scan & Record', icon: Camera }] : []),
    ...(canUserAccessProcessing(currentUser) ? [{ id: 'processing', label: 'Order Processing', icon: PackagePlus, badge: pendingManifestCount }] : []),
    ...(canUserAccessQueue(currentUser) ? [{ id: 'queue', label: 'Upload Queue', icon: UploadCloud, badge: pendingQueueCount }] : []),
    ...(canUserAccessLogs(currentUser) ? [{ id: 'logs', label: 'Upload Logs', icon: FileClock }] : []),
    ...(canUserAccessSearch(currentUser) ? [{ id: 'search', label: 'Search Videos', icon: Search }] : []),
    ...(canUserAccessReports(currentUser) ? [{ id: 'reports', label: 'Reports', icon: FileSpreadsheet }] : []),
    ...(canUserAccessAnalytics(currentUser) ? [{ id: 'analytics', label: 'Analytics', icon: BarChart3 }] : []),
    ...(isAdmin(currentUser) ? [{ id: 'team', label: 'Live Team', icon: Users }] : []),
    ...(canUserAccessHealth(currentUser) ? [{ id: 'health', label: 'Health & Diagnostics', icon: Activity }] : []),
    ...(canUserAccessAdminPanel(currentUser) ? [{ id: 'admin', label: 'Admin & Users', icon: Shield }] : []),
    ...(canUserAccessSettingsPage(currentUser) ? [{ id: 'settings', label: 'Settings', icon: Settings }] : []),
  ];
  // A page this user may not see is never shown, even if it was open when access changed.
  const allowedTabs = navItems.map((n) => n.id);
  const shownTab = allowedTabs.includes(activeTab) ? activeTab : (allowedTabs[0] as typeof activeTab | undefined);
  const shownLabel = navItems.find((n) => n.id === shownTab)?.label || '';
  // Live Team page: which page this user has open. (Plain call, not a hook: this runs after the
  // signed-out early return. It only notifies when the page actually changes.)
  setActivityPage(shownLabel);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col md:flex-row text-slate-800">
      {/* Mobile Top App Bar with Hamburger */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between sticky top-0 z-40 shadow-xs">
        <div className="flex items-center gap-2.5">
          <button
            id="mobile-nav-toggle-btn"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
            aria-label="Toggle navigation menu"
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <div className="flex items-center gap-2">
            {branding.logoUrl ? (
              <img
                src={getDirectImageUrl(branding.logoUrl)}
                alt="App Logo"
                className="w-8 h-8 rounded-lg object-contain bg-slate-50 border border-slate-200 p-0.5"
                onError={(e) => {
                  const img = e.target as HTMLImageElement;
                  const alt = getAlternativeDirectImageUrl(branding.logoUrl);
                  if (alt && img.src !== alt) {
                    img.src = alt;
                  } else {
                    img.style.display = 'none';
                    const fallback = document.getElementById('mobile-logo-fallback');
                    if (fallback) fallback.style.display = 'flex';
                  }
                }}
              />
            ) : null}
            <div
              id="mobile-logo-fallback"
              style={{ display: branding.logoUrl ? 'none' : 'flex' }}
              className="w-8 h-8 rounded-lg bg-blue-600 text-white items-center justify-center shadow-xs"
            >
              <Video className="w-4 h-4" />
            </div>
            <div>
              <span className="font-bold text-slate-900 tracking-tight text-sm">
                {branding.appName || 'VMS 3.0'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            id="mobile-clear-cache-btn"
            onClick={() => setIsCacheClearModalOpen(true)}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer"
            title="Clear Station Cache"
            aria-label="Clear Cache"
          >
            <Trash2 className="w-4 h-4 text-slate-500 hover:text-red-500" />
          </button>
          <button
            onClick={toggleNightMode}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer"
            title={isNightMode ? 'Switch to Light Mode' : 'Switch to Night Mode'}
            aria-label="Toggle Night Mode"
          >
            {isNightMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-600" />}
          </button>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
              isOnline
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-amber-50 text-amber-700 border border-amber-200'
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
          </span>
        </div>
      </div>

      {/* Mobile Drawer Backdrop */}
      {isMobileMenuOpen && (
        <div
          id="mobile-drawer-backdrop"
          onClick={() => setIsMobileMenuOpen(false)}
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-40 md:hidden transition-opacity"
        />
      )}

      {/* Left Sidebar (Desktop fixed/docked, Mobile slide-out drawer) */}
      <aside
        id="app-left-sidebar"
        className={`fixed md:sticky top-0 left-0 bottom-0 z-50 md:z-30 w-64 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 ease-in-out md:translate-x-0 ${
          isMobileMenuOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'
        } h-screen shrink-0`}
      >
        {/* Brand Header */}
        <div className="p-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {branding.logoUrl ? (
              <img
                src={getDirectImageUrl(branding.logoUrl)}
                alt="App Logo"
                className="w-9 h-9 rounded-xl object-contain bg-slate-50 border border-slate-200 p-0.5 shadow-xs"
                onError={(e) => {
                  const img = e.target as HTMLImageElement;
                  const alt = getAlternativeDirectImageUrl(branding.logoUrl);
                  if (alt && img.src !== alt) {
                    img.src = alt;
                  } else {
                    img.style.display = 'none';
                    const fallback = document.getElementById('sidebar-logo-fallback');
                    if (fallback) fallback.style.display = 'flex';
                  }
                }}
              />
            ) : null}
            <div
              id="sidebar-logo-fallback"
              style={{ display: branding.logoUrl ? 'none' : 'flex' }}
              className="w-9 h-9 rounded-xl bg-blue-600 text-white items-center justify-center shadow-xs"
            >
              <Video className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-slate-900 tracking-tight text-base truncate max-w-[160px]">
                  {branding.appName || 'VMS 3.0'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate max-w-[160px]">
                {branding.appSubtitle || 'Order Packing System'}
              </p>
            </div>
          </div>
          <button
            onClick={() => setIsMobileMenuOpen(false)}
            className="md:hidden p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Network & Cloud Status Bar */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-xs">
          <span className="text-slate-500 font-medium flex items-center gap-1.5">
            {isOnline ? (
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            ) : (
              <span className="w-2 h-2 rounded-full bg-amber-500" />
            )}
            {isOnline ? 'Cloud Synced' : 'Offline Queue'}
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            {isOnline ? 'Online' : 'Local'}
          </span>
        </div>

        {/* Navigation Items on Left Side */}
        <nav id="left-sidebar-navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((tab) => {
            const Icon = tab.icon;
            const isActive = shownTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`nav-item-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id as any);
                  setIsMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <div className="flex items-center gap-3">
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-slate-500'}`} />
                  <span>{tab.label}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {tab.badge !== undefined && tab.badge > 0 && (
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        isActive
                          ? 'bg-white text-blue-700'
                          : 'bg-blue-100 text-blue-700'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                  {isActive && <ChevronRight className="w-3.5 h-3.5 opacity-80" />}
                </div>
              </button>
            );
          })}

          {/* Quick Clear Cache Station Utility Button */}
          <div className="pt-3 mt-3 border-t border-slate-100">
            <button
              id="nav-clear-cache-btn"
              type="button"
              onClick={() => setIsCacheClearModalOpen(true)}
              className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition cursor-pointer group"
              title="Purge temporary video buffers, browser cache, and stale storage"
            >
              <div className="flex items-center gap-3">
                <Trash2 className="w-4 h-4 text-slate-400 group-hover:text-red-500 transition shrink-0" />
                <span className="font-semibold text-slate-700 group-hover:text-slate-900">Clear Cache</span>
              </div>
              <span className="text-[10px] font-medium text-slate-500 group-hover:text-slate-700 bg-slate-100 group-hover:bg-slate-200 px-2 py-0.5 rounded-md border border-slate-200">
                Purge
              </span>
            </button>
          </div>
        </nav>

        {/* User Footer Profile & Actions */}
        <div className="p-3 border-t border-slate-100 bg-slate-50/50">
          <div className="flex items-center justify-between px-2">
            <div className="truncate mr-2">
              <div className="text-xs font-bold text-slate-800 truncate">{currentUser.name}</div>
              <div className="text-[10px] text-slate-400 font-mono truncate">{currentUser.role}</div>
            </div>
            <div className="flex items-center gap-1">
              {canUserAccessSettingsPage(currentUser) && (
                <button
                  id="footer-settings-btn"
                  onClick={() => {
                    setActiveTab('settings');
                    setIsMobileMenuOpen(false);
                  }}
                  className={`p-1.5 rounded-lg transition shrink-0 cursor-pointer ${shownTab === 'settings' ? 'text-blue-600 bg-blue-50' : 'text-slate-400 hover:text-blue-600 hover:bg-slate-100'}`}
                  title="Settings"
                  aria-label="Settings"
                >
                  <Settings className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={toggleNightMode}
                className="p-1.5 text-slate-400 hover:text-amber-500 hover:bg-slate-100 rounded-lg transition shrink-0 cursor-pointer"
                title={isNightMode ? 'Switch to Light Mode' : 'Switch to Warehouse Night Mode'}
                aria-label="Toggle Night Mode"
              >
                {isNightMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                onClick={handleLogout}
                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition shrink-0 cursor-pointer"
                title="Log Out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div id="app-build-label" className="px-2 pt-1.5 text-[10px] text-slate-400 font-mono truncate" title="Version of the app running in this tab">
            Version {appBuildLabel()}
          </div>
        </div>
      </aside>

      {/* Main Content Viewport */}
      <div className="flex-1 flex flex-col min-w-0 bg-slate-100">
        <BackendPermissionBanner onFixed={() => showToast('The backend is working again.', 'success')} />
        {newBuildReady && (
          <div id="new-version-banner" className="bg-blue-600 text-white text-xs font-semibold px-4 py-2 flex items-center justify-center gap-3">
            <span>
              A newer version of VMS has been published.{' '}
              {updateWaitReason === 'manual'
                ? 'Click Reload now to switch to it.'
                : updateWaitReason
                  ? `It will update automatically ${updateWaitReason}.`
                  : 'Updating automatically in a few seconds…'}
            </span>
            <button
              id="new-version-reload-btn"
              onClick={() => window.location.reload()}
              className="bg-white text-blue-700 px-3 py-1 rounded-lg font-bold hover:bg-blue-50 cursor-pointer"
            >
              Reload now
            </button>
          </div>
        )}
        <main className="flex-1 w-full px-4 sm:px-6 lg:px-10 xl:px-12 py-6 transition-all duration-200">
          <Suspense fallback={<TabLoading />}>
          {shownTab === 'record' && (
            <ScanRecord
              onQueueUpdated={refreshQueueBadge}
              onShowToast={showToast}
              currentUser={currentUser}
              initialOrderId={targetOrderIdToPack}
              onClearInitialOrderId={() => setTargetOrderIdToPack(null)}
            />
          )}

          {shownTab === 'processing' && (
            <OrderProcessing
              currentUser={currentUser}
              onShowToast={showToast}
              onStartPackingOrder={(orderIdToPack) => {
                setTargetOrderIdToPack(orderIdToPack);
                setActiveTab('record');
              }}
            />
          )}

          {shownTab === 'queue' && (
            <UploadQueue
              onQueueChanged={refreshQueueBadge}
              onShowToast={showToast}
              onNavigateToLogs={() => setActiveTab('logs')}
            />
          )}

          {shownTab === 'logs' && (
            <UploadLogs
              onShowToast={showToast}
              onNavigateToQueue={() => setActiveTab('queue')}
              currentUser={currentUser}
            />
          )}

          {shownTab === 'search' && (
            <SearchOrders onShowToast={showToast} currentUser={currentUser} />
          )}

          {shownTab === 'reports' && <Reports onShowToast={showToast} />}

          {shownTab === 'analytics' && <Analytics onShowToast={showToast} userKey={currentUser?.email} />}

          {shownTab === 'health' && <SystemHealth onShowToast={showToast} />}

          {shownTab === 'team' && <LiveTeam onShowToast={showToast} />}

          {shownTab === 'admin' && (
            <AdminPanel onShowToast={showToast} currentUser={currentUser} />
          )}

          {shownTab === 'settings' && <SettingsPage onShowToast={showToast} currentUser={currentUser} />}

          {!shownTab && (
            <div id="no-pages-allowed" className="max-w-md mx-auto mt-16 text-center bg-white border border-slate-200 rounded-2xl p-6 text-sm text-slate-600">
              Your account has no pages turned on yet. Ask the Super Admin to give you access.
            </div>
          )}
          </Suspense>
        </main>
      </div>

      {/* Clear Cache Confirmation & Action Modal */}
      {isCacheClearModalOpen && (
        <div {...closeOnBackdrop(() => setIsCacheClearModalOpen(false))}
          id="cache-clear-modal"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-5 bg-gradient-to-r from-slate-900 to-slate-800 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-500/20 border border-blue-400/30 flex items-center justify-center">
                  <Trash2 className="w-4 h-4 text-blue-400" />
                </div>
                <div>
                  <h3 className="font-bold text-sm tracking-tight">Clear Station Cache</h3>
                  <p className="text-[11px] text-slate-400">Optimize workstation speed and memory</p>
                </div>
              </div>
              <button
                onClick={() => setIsCacheClearModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs text-slate-600">
              <p className="leading-relaxed text-slate-700">
                Clearing the application cache frees up browser memory and purges temporary video buffers without logging you out.
              </p>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 font-mono text-[11px]">
                <div className="flex items-center gap-2 text-slate-700 font-semibold font-sans">
                  <Sparkles className="w-3.5 h-3.5 text-blue-600" />
                  What will be cleared:
                </div>
                <ul className="space-y-1 text-slate-600 list-disc list-inside">
                  <li>In-memory video chunk buffers & temporary blobs</li>
                  <li>Browser CacheStorage and offline service caches</li>
                  <li>Session query caches and stale search indexes</li>
                  <li>Completed queue records older than 24 hours</li>
                </ul>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsCacheClearModalOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 font-medium text-xs transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                id="confirm-clear-cache-btn"
                disabled={isClearingCache}
                onClick={() => handleClearCache(false)}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
              >
                <Trash2 className={`w-3.5 h-3.5 ${isClearingCache ? 'animate-spin' : ''}`} />
                {isClearingCache ? 'Clearing Cache…' : 'Clear Cache Now'}
              </button>
              <button
                type="button"
                id="clear-cache-reload-btn"
                disabled={isClearingCache}
                onClick={() => handleClearCache(true)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold text-xs shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isClearingCache ? 'animate-spin' : ''}`} />
                Clear & Reload
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification Container */}
      {toastInfo && (
        <div className="fixed bottom-5 right-5 z-50 transition-all transform ease-out duration-300">
          <div
            className={`flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg text-xs font-medium border ${
              toastInfo.type === 'success'
                ? 'bg-emerald-900 text-emerald-100 border-emerald-700'
                : toastInfo.type === 'error'
                ? 'bg-red-900 text-red-100 border-red-700'
                : 'bg-slate-900 text-slate-100 border-slate-700'
            }`}
          >
            {toastInfo.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : toastInfo.type === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            ) : (
              <Info className="w-4 h-4 text-blue-400 shrink-0" />
            )}
            <span>{toastInfo.msg}</span>
          </div>
        </div>
      )}
    </div>
  );
}
export default App;
