import React, { useEffect, useState } from 'react';
import { CheckCircle2, Crown, Lock, LogIn, ShieldCheck, X } from 'lucide-react';
import {
  ADMIN_EMAIL,
  formatFirestoreUiError,
  isOwnerAdminUser,
  signInWithGoogle,
  syncUserProfile,
} from '../services/firebase';
import {
  formatLockoutRemaining,
  getAdminLockoutState,
  recordFailedAdminAttempt,
  resetAdminLockout,
  type AdminLockoutState,
} from '../utils/security';

interface AuthModalProps {
  isOpen: boolean;
  intent?: 'customer' | 'owner';
  onClose: () => void;
  onSuccess: (isOwner: boolean) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  intent = 'customer',
  onClose,
  onSuccess,
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lockoutState, setLockoutState] = useState<AdminLockoutState>(() =>
    getAdminLockoutState()
  );

  const isOwnerFlow = intent === 'owner';

  useEffect(() => {
    if (isOpen) {
      setError('');
      setLockoutState(getAdminLockoutState());
    }
  }, [isOpen, intent]);

  useEffect(() => {
    if (!isOpen || !isOwnerFlow || !lockoutState.isLocked) return;
    const timer = window.setInterval(() => {
      const next = getAdminLockoutState();
      setLockoutState(next);
      if (!next.isLocked) {
        setError('');
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, isOwnerFlow, lockoutState.isLocked]);

  if (!isOpen) return null;

  const formatGoogleAuthError = (err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('auth/popup-blocked')) {
      return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and click "Continue with Google" again.';
    }
    if (
      msg.includes('auth/popup-closed-by-user') ||
      msg.includes('auth/cancelled-popup-request')
    ) {
      return 'Google Sign-In popup was closed before completing authentication. Please try again.';
    }
    if (msg.includes('auth/unauthorized-domain')) {
      return 'This domain is not yet listed under Firebase Console -> Authentication -> Settings -> Authorized domains.';
    }
    if (msg.includes('auth/network-request-failed')) {
      return 'Network error while connecting to Google Sign-In. Please check your connection and try again.';
    }
    if (msg.includes('auth/account-exists-with-different-credential')) {
      return 'This email is linked to another sign-in provider. Please use the matching Google account.';
    }
    return formatFirestoreUiError(err);
  };

  const handleGoogleAuth = async () => {
    if (isOwnerFlow) {
      const currentLock = getAdminLockoutState();
      setLockoutState(currentLock);
      if (currentLock.isLocked) {
        setError(
          `Admin sign-in is temporarily locked due to 5 failed attempts. Please wait ${formatLockoutRemaining(
            currentLock.remainingMs
          )} before trying again.`
        );
        return;
      }
    }

    setError('');
    setLoading(true);
    try {
      const user = await signInWithGoogle();
      const isOwner = isOwnerAdminUser(user);

      // Sync profile without blocking authenticated session if Firestore is momentarily busy
      void syncUserProfile(user).catch((syncErr) => {
        console.warn('Non-fatal profile sync error after login:', syncErr);
      });

      if (intent === 'owner' && !isOwner) {
        const updatedLock = recordFailedAdminAttempt();
        setLockoutState(updatedLock);
        if (updatedLock.isLocked) {
          setError(
            `Unauthorized account (${user.email || 'customer'}). Admin sign-in is now temporarily locked for 15 minutes (${formatLockoutRemaining(
              updatedLock.remainingMs
            )} remaining).`
          );
        } else {
          setError(
            `Signed in as ${user.email || 'customer'}. Admin Panel access is strictly reserved for the store owner account (${ADMIN_EMAIL}). ${updatedLock.remainingAttempts} attempt${
              updatedLock.remainingAttempts === 1 ? '' : 's'
            } remaining before a 15-minute lockout.`
          );
        }
        return;
      }

      if (isOwner) {
        resetAdminLockout();
        setLockoutState(getAdminLockoutState());
      }

      onSuccess(isOwner);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isUserCancel =
        msg.includes('auth/popup-closed-by-user') ||
        msg.includes('auth/cancelled-popup-request') ||
        msg.includes('auth/popup-blocked');

      if (isOwnerFlow && !isUserCancel) {
        const updatedLock = recordFailedAdminAttempt();
        setLockoutState(updatedLock);
        if (updatedLock.isLocked) {
          setError(
            `Admin sign-in temporarily locked for 15 minutes (${formatLockoutRemaining(
              updatedLock.remainingMs
            )} remaining) after repeated failed attempts.`
          );
          return;
        }
      }
      setError(formatGoogleAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const isLockedOut = isOwnerFlow && lockoutState.isLocked;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close authentication modal"
          className="absolute top-4 right-4 w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors z-10"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header */}
        <div className="px-8 pt-8 pb-5 text-center bg-gradient-to-b from-blue-50/90 to-white">
          <div
            className={`w-14 h-14 rounded-2xl text-white flex items-center justify-center mx-auto mb-3 shadow-md ${
              isOwnerFlow ? 'bg-[#09205E]' : 'bg-blue-600'
            }`}
          >
            {isOwnerFlow ? (
              <Crown className="w-7 h-7 text-amber-400" />
            ) : (
              <LogIn className="w-7 h-7" />
            )}
          </div>
          <h2
            id="auth-modal-title"
            className="font-display text-2xl font-bold text-slate-900"
          >
            {isOwnerFlow ? 'Owner Admin Sign-In' : 'Welcome to Gurudev Store'}
          </h2>
          <p className="text-sm text-slate-600 mt-1.5">
            {isOwnerFlow
              ? `Sign in with the verified store owner Google account (${ADMIN_EMAIL}) to open the Admin Panel.`
              : 'Sign in quickly with your Google Account to book phones, view booking history, or access store controls.'}
          </p>
        </div>

        <div className="px-8 pb-8 space-y-5">
          {isLockedOut && (
            <div
              role="alert"
              data-testid="admin-lockout-banner"
              className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium leading-relaxed flex items-start gap-2.5"
            >
              <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                Admin Sign-In temporarily locked after 5 unsuccessful attempts. Try again in{' '}
                <strong className="font-mono tabular-nums">
                  {formatLockoutRemaining(lockoutState.remainingMs)}
                </strong>
                .
              </span>
            </div>
          )}

          {error && !isLockedOut && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium leading-relaxed"
            >
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleAuth}
            disabled={loading || isLockedOut}
            className="w-full py-3.5 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-900 font-semibold text-sm flex items-center justify-center gap-3 shadow-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            {loading
              ? 'Signing in with Google...'
              : isLockedOut
              ? `Locked (${formatLockoutRemaining(lockoutState.remainingMs)})`
              : 'Continue with Google'}
          </button>

          <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 space-y-2.5 text-xs text-slate-600">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                <strong className="text-slate-900">Instant Store Reservation:</strong> Verified Google accounts can reserve any available smartphone and manage bookings under My Bookings.
              </span>
            </div>
            {isOwnerFlow && (
              <div className="flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-900">Store Owner:</strong> Sign in with the authorized owner Google account to open the Admin Panel. Protected by 15-minute lockout after 5 failed attempts.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
