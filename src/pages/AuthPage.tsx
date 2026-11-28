import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Mail, Shield, Trophy } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface AuthPageProps {
  mode: 'login' | 'signup' | 'forgot-password';
  onSwitchMode: (mode: 'login' | 'signup' | 'forgot-password') => void;
  onSuccess: () => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ mode, onSwitchMode, onSuccess }) => {
  const { signInWithGoogle, signInWithEmail, signUpWithEmail, sendPasswordReset, authError } =
    useAuth();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const handleGoogle = async () => {
    setSubmitting(true);
    const prof = await signInWithGoogle();
    setSubmitting(false);
    if (prof) onSuccess();
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setResetSent(false);
    if (mode === 'forgot-password') {
      const res = await sendPasswordReset(email);
      setSubmitting(false);
      if (res.ok) setResetSent(true);
      return;
    }
    const prof =
      mode === 'signup'
        ? await signUpWithEmail(email, password, displayName)
        : await signInWithEmail(email, password);
    setSubmitting(false);
    if (prof) onSuccess();
  };

  return (
    <div className="mx-auto max-w-md py-6">
      <div className="rounded-2xl border border-neutral-200 bg-white p-7 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-600 text-white">
            <Trophy className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold text-neutral-900">
              {mode === 'signup'
                ? 'Create Account'
                : mode === 'forgot-password'
                ? 'Reset Password'
                : 'Sign In to KRISH RANK PRO'}
            </h1>
            <p className="text-xs text-neutral-500">
              {mode === 'forgot-password'
                ? 'Receive a secure Firebase password reset link via email.'
                : 'Manage verified Telegram groups, channels, and broadcasts.'}
            </p>
          </div>
        </div>

        {mode !== 'forgot-password' && (
          <div className="mt-6">
            <button
              type="button"
              onClick={handleGoogle}
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-xs font-semibold text-neutral-900 hover:bg-neutral-50 disabled:opacity-50"
            >
              <Shield className="h-4 w-4 text-red-600" />
              Continue with Google
            </button>

            <div className="my-5 flex items-center gap-3 text-[11px] text-neutral-400">
              <div className="h-px flex-1 bg-neutral-200" />
              <span>OR EMAIL & PASSWORD</span>
              <div className="h-px flex-1 bg-neutral-200" />
            </div>
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="mt-4 space-y-3.5">
          {mode === 'signup' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-700">
                Display Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your name or organization"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-red-600 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-neutral-700">
              Email Address
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-lg border border-neutral-300 py-2 pr-3 pl-9 text-sm text-neutral-900 focus:border-red-600 focus:outline-none"
              />
            </div>
          </div>

          {mode !== 'forgot-password' && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-semibold text-neutral-700">Password</label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => onSwitchMode('forgot-password')}
                    className="text-[11px] font-semibold text-red-600 hover:underline"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full rounded-lg border border-neutral-300 py-2 pr-3 pl-9 text-sm text-neutral-900 focus:border-red-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {authError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{authError}</span>
            </div>
          )}

          {resetSent && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>Password reset email sent. Check your inbox and spam folder.</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {submitting
              ? 'Please wait…'
              : mode === 'signup'
              ? 'Create Account'
              : mode === 'forgot-password'
              ? 'Send Reset Link'
              : 'Sign In'}
          </button>
        </form>

        <div className="mt-5 border-t border-neutral-200 pt-4 text-center text-xs text-neutral-600">
          {mode === 'login' ? (
            <>
              New to KRISH RANK PRO?{' '}
              <button
                type="button"
                onClick={() => onSwitchMode('signup')}
                className="font-semibold text-red-600 hover:underline"
              >
                Create an account
              </button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => onSwitchMode('login')}
                className="font-semibold text-red-600 hover:underline"
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
