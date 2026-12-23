import React, { useEffect, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, ShieldCheck, User as UserIcon } from 'lucide-react';
import {
  formatAuthError,
  sendPasswordReset,
  signInWithEmail,
  signUpWithEmail,
} from '../services/firebaseClient';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthScreenProps {
  onAuthenticated: () => void;
  initialError?: string | null;
}

export function AuthScreen({ onAuthenticated, initialError = null }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (initialError) {
      setError(initialError);
    }
  }, [initialError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Please enter your full name.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === 'signup') {
        const res = await signUpWithEmail(name, email, password);
        if (res.pendingApproval) {
          setMode('login');
          setPassword('');
          setConfirmPassword('');
          setInfo(res.message);
          return;
        }
      } else {
        await signInWithEmail(email, password);
      }
      onAuthenticated();
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    setError(null);
    setInfo(null);
    if (!email.trim()) {
      setError('Enter your email address first, then click Forgot password.');
      return;
    }
    setBusy(true);
    try {
      await sendPasswordReset(email);
      setInfo('Password reset link sent. Please check your email inbox.');
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050912] bg-[radial-gradient(ellipse_at_top,_rgba(34,211,238,0.12),_transparent_52%),radial-gradient(ellipse_at_bottom_right,_rgba(245,184,46,0.08),_transparent_45%)] text-slate-100 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <h1
            className="font-display text-4xl sm:text-5xl font-extrabold tracking-tight bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E] bg-clip-text text-transparent"
            style={{ textWrap: 'balance' }}
          >
            OTC analysis
          </h1>
          <p className="text-sm text-slate-400">
            Live multi-market charts, automated 10-minute signal engine, and cloud-synced trade history.
          </p>
        </div>

        {/* Auth Card */}
        <div className="rounded-2xl border border-slate-800/90 bg-[#0B1220]/95 p-6 sm:p-7 space-y-5 shadow-2xl shadow-black/50">
          {/* Clean Segmented Toggle */}
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#050912] p-1 border border-slate-800/80">
            <button
              type="button"
              data-testid="auth-tab-login"
              onClick={() => {
                setMode('login');
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg py-2.5 text-sm font-semibold transition cursor-pointer whitespace-nowrap ${
                mode === 'login'
                  ? 'bg-gradient-to-r from-[#22D3EE]/20 to-[#16C784]/20 text-white border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              data-testid="auth-tab-signup"
              onClick={() => {
                setMode('signup');
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg py-2.5 text-sm font-semibold transition cursor-pointer whitespace-nowrap ${
                mode === 'signup'
                  ? 'bg-gradient-to-r from-[#22D3EE]/20 to-[#16C784]/20 text-white border border-cyan-500/35'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {mode === 'signup' && (
              <div className="space-y-1.5">
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-300">
                  Full Name
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter your name"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#050912] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#22D3EE] focus:outline-none transition"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-300">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-xl border border-slate-700/80 bg-[#050912] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#22D3EE] focus:outline-none transition"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="auth-password" className="block text-xs font-medium text-slate-300">
                  Password
                </label>
                {mode === 'login' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleForgotPassword()}
                    className="text-xs text-[#22D3EE] hover:text-cyan-300 transition cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full rounded-xl border border-slate-700/80 bg-[#050912] pl-10 pr-10 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#22D3EE] focus:outline-none transition"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {mode === 'signup' && (
              <div className="space-y-1.5">
                <label htmlFor="auth-confirm" className="block text-xs font-medium text-slate-300">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#050912] pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#22D3EE] focus:outline-none transition"
                  />
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200 leading-relaxed"
              >
                {error}
              </div>
            )}

            {info && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200 leading-relaxed">
                {info}
              </div>
            )}

            <button
              type="submit"
              data-testid="auth-submit-btn"
              disabled={busy}
              className="w-full min-h-[46px] flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E] hover:brightness-110 active:scale-[0.99] disabled:opacity-60 text-slate-950 font-display text-sm font-extrabold tracking-wide transition cursor-pointer shadow-lg shadow-emerald-950/40"
            >
              <span>
                {busy
                  ? mode === 'signup'
                    ? 'Creating Account...'
                    : 'Signing In...'
                  : mode === 'signup'
                  ? 'Create Account'
                  : 'Sign In to OTC analysis'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-1">
            <PWAInstallButton />
          </div>

          <div className="pt-3 border-t border-slate-800/80 flex items-center justify-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-[#16C784] shrink-0" />
            <span>
              {mode === 'signup'
                ? 'New accounts stay Pending until admin sets status to Active.'
                : 'Your signals and Win/Loss stats sync securely to your Firebase account.'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
