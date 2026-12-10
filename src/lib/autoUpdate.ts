// Install a newly published build on its own: once a newer version.json is seen, the tab reloads
// itself as soon as it is safe, so nobody has to click "Reload". It never reloads while a video is
// being recorded, while an upload chunk is being sent, or while someone is typing into a field.
// The tab and Order Processing sub-tab are kept across the reload (see App.tsx / OrderProcessing.tsx).
import { APP_BUILD } from './appVersion';

export interface ReloadBlockers {
  recording: boolean;
  uploading: boolean;
  typing: boolean;
  /** A popup is open (pack verification scan, edit form, confirm box...). */
  popup?: boolean;
}

/** Why the update has to wait, or '' when the tab can reload now. */
export function reloadBlockReason(b: ReloadBlockers): string {
  if (b.recording) return 'after the current recording';
  if (b.uploading) return 'after the current upload';
  if (b.typing) return 'when you finish typing';
  if (b.popup) return 'when the open window is closed';
  return '';
}

/** True when the user is in the middle of typing something into a field. */
export function isTypingSomething(el: Element | null = typeof document !== 'undefined' ? document.activeElement : null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return !!(el as HTMLTextAreaElement).value;
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    const t = (input.type || 'text').toLowerCase();
    if (['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(t)) return false;
    return !!input.value;
  }
  return !!(el as HTMLElement).isContentEditable;
}

/** True when a full-screen popup/modal is open (they all use a fixed inset-0 backdrop). */
export function isPopupOpen(): boolean {
  if (typeof document === 'undefined') return false;
  return !!document.querySelector('[role="dialog"], .fixed.inset-0');
}

const TRIED_KEY = 'vms_auto_update_tried';

/**
 * Guards against a reload loop: if this tab already reloaded for `targetId` and still runs an older
 * build (e.g. the CDN served stale files), don't reload for that build again in this tab.
 */
export function canAutoReloadFor(targetId: string, storage: Pick<Storage, 'getItem'> = sessionStorage): boolean {
  if (!targetId || targetId === APP_BUILD.id) return false;
  try {
    return storage.getItem(TRIED_KEY) !== targetId;
  } catch {
    return true;
  }
}

export function markAutoReloadFor(targetId: string, storage: Pick<Storage, 'setItem'> = sessionStorage): void {
  try { storage.setItem(TRIED_KEY, targetId); } catch { /* private mode */ }
}

/**
 * Waits until the tab has been safe to reload for `quietMs` in a row, then calls `reload`.
 * `onWaiting` gets the reason while it has to wait ('' once it is about to reload).
 * Returns a stop function.
 */
export function reloadWhenSafe(opts: {
  targetId: string;
  blockers: () => ReloadBlockers;
  onWaiting?: (reason: string) => void;
  reload?: () => void;
  quietMs?: number;
  everyMs?: number;
}): () => void {
  const { targetId, blockers, onWaiting, quietMs = 8000, everyMs = 1000 } = opts;
  const reload = opts.reload || (() => window.location.reload());
  if (!canAutoReloadFor(targetId)) return () => {};
  let safeSince = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const reason = reloadBlockReason(blockers());
    onWaiting?.(reason);
    if (reason) { safeSince = 0; return; }
    const now = Date.now();
    if (!safeSince) safeSince = now;
    // A hidden tab can update straight away: nobody is looking at it.
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (hidden || now - safeSince >= quietMs) {
      stopped = true;
      clearInterval(timer);
      markAutoReloadFor(targetId);
      reload();
    }
  };
  const timer = setInterval(tick, everyMs);
  tick();
  return () => { stopped = true; clearInterval(timer); };
}
