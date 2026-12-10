import { useEffect, useRef, useState } from 'react';
import { ShieldAlert, ExternalLink, RefreshCw } from 'lucide-react';
import { BACKEND_PERMISSION_EVENT, diagnoseBackend, getScriptEditorUrl } from '../lib/api';

const RECHECK_MS = 20000;

/**
 * Shown at the top of every page when Google stops running the VMS script because its permission
 * needs renewing. Renewing is one "Allow" click in Google, which only a person can do; the banner
 * links straight to the script, then checks every 20 s and disappears by itself once it works.
 */
export default function BackendPermissionBanner({ onFixed }: { onFixed?: () => void }) {
  const [open, setOpen] = useState(false);
  const [editorUrl, setEditorUrl] = useState(getScriptEditorUrl());
  const [checking, setChecking] = useState(false);
  const [stillBroken, setStillBroken] = useState(false);
  const openRef = useRef(false);

  useEffect(() => {
    const onPermission = (e: Event) => {
      setEditorUrl((e as CustomEvent).detail?.editorUrl || getScriptEditorUrl());
      setStillBroken(false);
      openRef.current = true;
      setOpen(true);
    };
    window.addEventListener(BACKEND_PERMISSION_EVENT, onPermission);
    return () => window.removeEventListener(BACKEND_PERMISSION_EVENT, onPermission);
  }, []);

  const check = async (manual: boolean) => {
    if (manual) setChecking(true);
    try {
      const result = await diagnoseBackend(undefined, true);
      if (result === 'ok') {
        openRef.current = false;
        setOpen(false);
        onFixed?.();
      } else if (manual) {
        setStillBroken(true);
      }
    } finally {
      if (manual) setChecking(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => { if (openRef.current) check(false); }, RECHECK_MS);
    return () => window.clearInterval(id);
  }, [open]);

  if (!open) return null;

  return (
    <div id="backend-permission-banner" role="alert" className="bg-amber-50 border-b border-amber-300 text-amber-900 px-4 py-3 text-sm">
      <div className="max-w-5xl mx-auto flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <ShieldAlert className="w-5 h-5 shrink-0 text-amber-600 mt-0.5" />
          <div>
            <p className="font-bold">Google needs you to renew the VMS backend's permission.</p>
            <p className="text-xs mt-0.5">
              Nothing is lost: videos wait in the Upload Queue. Google requires an admin to click Allow; no app can do it for you.
            </p>
          </div>
        </div>
        <ol className="list-decimal ml-11 text-xs space-y-0.5">
          <li>Click <b>Open VMS script</b> (sign in with the Google account that owns the script).</li>
          <li>In the function list at the top pick <b>authorizeBackendUpdater</b>, then click <b>Run</b>.</li>
          <li>Click <b>Review permissions</b>, pick the account, then <b>Advanced</b>, <b>Go to VMS (unsafe)</b> and <b>Allow</b>.</li>
          <li>Come back here. This message goes away by itself within 20 seconds.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-2 ml-7">
          <a
            id="backend-permission-open-script"
            href={editorUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold"
          >
            <ExternalLink className="w-3.5 h-3.5" /> Open VMS script
          </a>
          <button
            id="backend-permission-check"
            onClick={() => check(true)}
            disabled={checking}
            className="inline-flex items-center gap-1.5 bg-white border border-amber-300 hover:bg-amber-100 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} /> {checking ? 'Checking…' : 'Check again'}
          </button>
          {stillBroken && <span className="text-xs font-semibold text-red-700">Still blocked. Finish the Allow step, then check again.</span>}
        </div>
      </div>
    </div>
  );
}
