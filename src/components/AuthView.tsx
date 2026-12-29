import React, { useState, useEffect } from 'react';
import {
  Video,
  Lock,
  Mail,
  User as UserIcon,
  ArrowRight,
  Eye,
  EyeOff,
  AlertCircle,
  Settings,
} from 'lucide-react';
import { requestApi } from '../lib/api';
import { setStoredToken } from '../lib/storage';
import {
  getStoredBranding,
  subscribeBranding,
  syncCloudBranding,
  getDirectImageUrl,
  getAlternativeDirectImageUrl,
  BrandingConfig
} from '../lib/branding';
import { User } from '../types';

interface AuthViewProps {
  /** Why the person was signed out, if the app did it. */
  notice?: string | null;
  onLoginSuccess: (user: User) => void;
  onOpenSetup?: () => void;
  onShowToast: (msg: string, type: 'info' | 'success' | 'error') => void;
}

export const AuthView: React.FC<AuthViewProps> = ({
  notice,
  onLoginSuccess,
  onOpenSetup,
  onShowToast,
}) => {
  const [branding, setBranding] = useState<BrandingConfig>(getStoredBranding());
  const [isSignup, setIsSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    setBranding(getStoredBranding());
    const unsub = subscribeBranding((updated) => setBranding(updated));
    syncCloudBranding().catch(() => {});
    return () => unsub();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setAuthError(null);

    const cleanEmail = email.trim().toLowerCase();

    try {
      if (isSignup) {
        const res = await requestApi<{ token?: string; user?: User; message?: string; pending?: boolean }>('signup', {
          fullName: fullName.trim() || 'Packing Operator',
          email: cleanEmail,
          password,
        });

        if (res.pending) {
          // New accounts wait for an administrator to approve them.
          setIsSignup(false);
          setPassword('');
          onShowToast(res.message || 'Account created. An administrator must approve it before you can sign in.', 'success');
          return;
        }

        if (res.token && res.user) {
          setStoredToken(res.token);
          onLoginSuccess(res.user);
          onShowToast(res.message || 'Account created successfully! Logged in.', 'success');
          return;
        }

        onShowToast(res.message || 'Account created! Signing in...', 'success');

        // Auto sign in right after signup
        const loginRes = await requestApi<{ token: string; user: User }>('login', {
          email: cleanEmail,
          password,
        });
        setStoredToken(loginRes.token);
        syncCloudBranding().catch(() => {});
        onLoginSuccess(loginRes.user);
      } else {
        const res = await requestApi<{ token: string; user: User }>('login', {
          email: cleanEmail,
          password,
        });
        setStoredToken(res.token);
        syncCloudBranding().catch(() => {});
        onLoginSuccess(res.user);
        onShowToast(`Welcome, ${res.user.name || res.user.email}!`, 'success');
      }
    } catch (err: any) {
      const errMsg = err.message || 'Invalid ID or password. Please check your credentials.';
      setAuthError(errMsg);
      onShowToast(errMsg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const directLogo = branding.logoUrl ? getDirectImageUrl(branding.logoUrl) : '';

  return (
    <div className="relative min-h-screen bg-slate-900 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          {directLogo ? (
            <img
              src={directLogo}
              alt="App Logo"
              className="w-14 h-14 rounded-2xl object-contain bg-white/10 p-1 border border-white/20 mx-auto shadow-lg"
              onError={(e) => {
                const img = e.target as HTMLImageElement;
                const alt = getAlternativeDirectImageUrl(branding.logoUrl);
                if (alt && img.src !== alt) {
                  img.src = alt;
                } else {
                  img.style.display = 'none';
                  const fb = document.getElementById('auth-logo-fallback');
                  if (fb) fb.style.display = 'flex';
                }
              }}
            />
          ) : null}
          <div
            id="auth-logo-fallback"
            style={{ display: directLogo ? 'none' : 'flex' }}
            className="w-12 h-12 rounded-xl bg-blue-600 text-white items-center justify-center mx-auto shadow-lg shadow-blue-500/30"
          >
            <Video className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">
            {branding.appName || 'VMS 3.0'}
          </h1>
          <p className="text-xs text-slate-400">
            {branding.appSubtitle || 'VMS 3.0 • Order Packing & Verification System'}
          </p>
        </div>

        {/* Auth Box */}
        <div className="bg-white rounded-2xl p-6 sm:p-8 shadow-2xl border border-slate-800 space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-800 text-center">
              {isSignup ? 'Create Operator / Admin Account' : 'Sign In with ID & Password'}
            </h2>
            {/* Says plainly what this page is. Google Safe Browsing flagged the site as deceptive
                (Dec 2026): a password form under a logo with nothing saying whose form it is. */}
            <p id="auth-purpose" className="mt-1.5 text-xs text-slate-600 text-center leading-relaxed">
              Private staff tool for recording order packing videos.{' '}
              {isSignup
                ? 'Choose a new password only for this tool. Do not reuse your Google, email or bank password.'
                : 'Use only the ID and password created in this tool, never your Google, email or bank password.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {isSignup && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <div className="relative">
                  <input
                    type="text"
                    required
                    placeholder="Enter your full name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <UserIcon className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">User ID / Email</label>
              <div className="relative">
                <input
                  type="text"
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="Your email or user ID"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={isSignup ? 'new-password' : 'current-password'}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-9 pr-10 py-2 bg-slate-50 border border-slate-300 rounded-lg text-xs font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                  title={showPassword ? 'Hide password' : 'View password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {notice && !authError && (
              <div id="signed-out-reason" role="status" className="p-3 bg-amber-50 border border-amber-300 text-amber-900 text-xs rounded-xl flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="font-medium">{notice}</p>
              </div>
            )}

            {authError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl space-y-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <p className="font-medium">{authError}</p>
                </div>
                {onOpenSetup &&
                  (authError.includes('Apps Script') ||
                    authError.includes('Anyone') ||
                    authError.includes('Version')) && (
                    <button
                      type="button"
                      onClick={onOpenSetup}
                      className="w-full py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      Configure Google Apps Script URL
                    </button>
                  )}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs rounded-lg shadow-sm transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Authenticating…' : isSignup ? 'Create Account & Sign In' : 'Sign In'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="pt-2 border-t border-slate-100 text-xs">
            <div className="flex items-center justify-center">
              <button
                onClick={() => {
                  setIsSignup(!isSignup);
                  setAuthError(null);
                }}
                className="text-blue-600 hover:underline font-medium cursor-pointer"
              >
                {isSignup
                  ? 'Already have an account? Sign In with ID & Password'
                  : "Don't have an account? Create Account"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
