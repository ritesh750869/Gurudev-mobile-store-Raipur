export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export const ADMIN_MAX_FAILED_ATTEMPTS = 5;
export const ADMIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

export const BOOKING_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_BOOKINGS_PER_WINDOW = 5;
export const BOOKING_COOLDOWN_MS = 8 * 1000; // 8 seconds between rapid submissions

const ADMIN_LOCKOUT_STORAGE_KEY = 'gms_admin_lockout_v1';
const BOOKING_RATE_STORAGE_KEY = 'gms_booking_rate_v1';

const SAFE_LOCAL_ASSET_PATTERN = /^\/(?:src\/)?assets\/[a-zA-Z0-9_./-]+$/;
const SAFE_DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const SAFE_BLOB_IMAGE_PATTERN = /^blob:(?:https?:\/\/|null\/)[^\s"'<>]+$/;
const BLOCKED_FILENAME_EXTENSIONS = /\.(svg|svgz|html|htm|xhtml|xml|js|mjs|cjs|ts|php|exe|sh|bat)$/i;

export interface ImageFileValidationResult {
  valid: boolean;
  error?: string;
}

export function validateUploadedImageFile(
  file: { type?: string; size?: number; name?: string } | null | undefined
): ImageFileValidationResult {
  if (!file) {
    return { valid: false, error: 'Please select an image file to upload.' };
  }

  const mime = (file.type || '').trim().toLowerCase();
  const fileName = (file.name || '').trim();

  if (
    !ALLOWED_IMAGE_MIME_TYPES.includes(
      mime as (typeof ALLOWED_IMAGE_MIME_TYPES)[number]
    ) ||
    (fileName && BLOCKED_FILENAME_EXTENSIONS.test(fileName))
  ) {
    return {
      valid: false,
      error: 'Only JPEG, PNG, and WebP image files are allowed.',
    };
  }

  const size = typeof file.size === 'number' ? file.size : 0;
  if (!Number.isFinite(size) || size <= 0) {
    return {
      valid: false,
      error: 'Selected image file is empty or invalid.',
    };
  }

  if (size > MAX_IMAGE_UPLOAD_BYTES) {
    return {
      valid: false,
      error: 'Image file size must be 5 MB or less.',
    };
  }

  return { valid: true };
}

export function isValidSafeImageUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length < 5 || trimmed.length > 300000) return false;
  if (/[\u0000-\u001F\u007F"'<>\s]/.test(trimmed)) return false;

  if (SAFE_LOCAL_ASSET_PATTERN.test(trimmed) && !trimmed.includes('..')) {
    return true;
  }

  if (SAFE_DATA_IMAGE_PATTERN.test(trimmed)) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function getSafeDisplayImageUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (isValidSafeImageUrl(trimmed)) return trimmed;
  if (SAFE_BLOB_IMAGE_PATTERN.test(trimmed)) return trimmed;
  return '';
}

export interface AdminLockoutState {
  isLocked: boolean;
  failedAttempts: number;
  remainingAttempts: number;
  lockUntilMs: number;
  remainingMs: number;
}

interface StoredAdminLockout {
  failedAttempts: number;
  lockUntilMs: number;
}

let inMemoryAdminLockout: StoredAdminLockout = {
  failedAttempts: 0,
  lockUntilMs: 0,
};

function readAdminLockoutStorage(): StoredAdminLockout {
  try {
    const storage = globalThis?.localStorage;
    if (storage) {
      const raw = storage.getItem(ADMIN_LOCKOUT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredAdminLockout>;
        const failedAttempts =
          typeof parsed.failedAttempts === 'number' &&
          Number.isFinite(parsed.failedAttempts) &&
          parsed.failedAttempts >= 0
            ? Math.floor(parsed.failedAttempts)
            : 0;
        const lockUntilMs =
          typeof parsed.lockUntilMs === 'number' &&
          Number.isFinite(parsed.lockUntilMs) &&
          parsed.lockUntilMs >= 0
            ? parsed.lockUntilMs
            : 0;
        inMemoryAdminLockout = { failedAttempts, lockUntilMs };
        return inMemoryAdminLockout;
      }
    }
  } catch {
    // Fallback to in-memory store when storage is unavailable
  }
  return { ...inMemoryAdminLockout };
}

function writeAdminLockoutStorage(next: StoredAdminLockout): void {
  inMemoryAdminLockout = { ...next };
  try {
    const storage = globalThis?.localStorage;
    if (storage) {
      if (next.failedAttempts === 0 && next.lockUntilMs === 0) {
        storage.removeItem(ADMIN_LOCKOUT_STORAGE_KEY);
      } else {
        storage.setItem(ADMIN_LOCKOUT_STORAGE_KEY, JSON.stringify(next));
      }
    }
  } catch {
    // Ignore storage write errors in private/restricted browsers
  }
}

export function getAdminLockoutState(nowMs = Date.now()): AdminLockoutState {
  const stored = readAdminLockoutStorage();

  if (stored.lockUntilMs > 0 && nowMs >= stored.lockUntilMs) {
    const cleared: StoredAdminLockout = { failedAttempts: 0, lockUntilMs: 0 };
    writeAdminLockoutStorage(cleared);
    return {
      isLocked: false,
      failedAttempts: 0,
      remainingAttempts: ADMIN_MAX_FAILED_ATTEMPTS,
      lockUntilMs: 0,
      remainingMs: 0,
    };
  }

  const isLocked = stored.lockUntilMs > nowMs;
  const remainingMs = isLocked ? stored.lockUntilMs - nowMs : 0;
  const remainingAttempts = isLocked
    ? 0
    : Math.max(0, ADMIN_MAX_FAILED_ATTEMPTS - stored.failedAttempts);

  return {
    isLocked,
    failedAttempts: stored.failedAttempts,
    remainingAttempts,
    lockUntilMs: stored.lockUntilMs,
    remainingMs,
  };
}

export function recordFailedAdminAttempt(nowMs = Date.now()): AdminLockoutState {
  const current = getAdminLockoutState(nowMs);
  if (current.isLocked) {
    return current;
  }

  const nextFailed = Math.min(ADMIN_MAX_FAILED_ATTEMPTS, current.failedAttempts + 1);
  const nextLockUntil =
    nextFailed >= ADMIN_MAX_FAILED_ATTEMPTS ? nowMs + ADMIN_LOCKOUT_DURATION_MS : 0;

  writeAdminLockoutStorage({
    failedAttempts: nextFailed,
    lockUntilMs: nextLockUntil,
  });

  return getAdminLockoutState(nowMs);
}

export function resetAdminLockout(): void {
  writeAdminLockoutStorage({ failedAttempts: 0, lockUntilMs: 0 });
}

export function formatLockoutRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

let inMemoryBookingHistory: Record<string, number[]> = {};

function readBookingHistory(userId: string, nowMs: number): number[] {
  let map: Record<string, number[]> = { ...inMemoryBookingHistory };
  try {
    const storage = globalThis?.localStorage;
    if (storage) {
      const raw = storage.getItem(BOOKING_RATE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          map = Object.fromEntries(
            Object.entries(parsed).map(([k, v]) => [
              k,
              Array.isArray(v)
                ? v.filter((ts): ts is number => typeof ts === 'number' && Number.isFinite(ts))
                : [],
            ])
          );
          inMemoryBookingHistory = map;
        }
      }
    }
  } catch {
    // Use in-memory history
  }

  const list = map[userId] || [];
  return list.filter((ts) => ts <= nowMs && nowMs - ts < BOOKING_RATE_WINDOW_MS);
}

function writeBookingHistory(userId: string, timestamps: number[]): void {
  if (timestamps.length === 0) {
    delete inMemoryBookingHistory[userId];
  } else {
    inMemoryBookingHistory[userId] = timestamps;
  }
  try {
    const storage = globalThis?.localStorage;
    if (storage) {
      if (Object.keys(inMemoryBookingHistory).length === 0) {
        storage.removeItem(BOOKING_RATE_STORAGE_KEY);
      } else {
        storage.setItem(BOOKING_RATE_STORAGE_KEY, JSON.stringify(inMemoryBookingHistory));
      }
    }
  } catch {
    // Ignore storage errors
  }
}

export function checkBookingRateLimit(
  userId: string,
  nowMs = Date.now()
): { allowed: boolean; retryAfterMs: number; reason?: string } {
  const safeUserId = userId.trim();
  if (!safeUserId) {
    return {
      allowed: false,
      retryAfterMs: BOOKING_COOLDOWN_MS,
      reason: 'Please sign in before submitting a booking.',
    };
  }

  const recent = readBookingHistory(safeUserId, nowMs).sort((a, b) => a - b);

  if (recent.length > 0) {
    const lastTs = recent[recent.length - 1];
    const elapsedSinceLast = nowMs - lastTs;
    if (elapsedSinceLast < BOOKING_COOLDOWN_MS) {
      const waitSec = Math.ceil((BOOKING_COOLDOWN_MS - elapsedSinceLast) / 1000);
      return {
        allowed: false,
        retryAfterMs: BOOKING_COOLDOWN_MS - elapsedSinceLast,
        reason: `Please wait ${waitSec} second${waitSec === 1 ? '' : 's'} before placing another booking.`,
      };
    }
  }

  if (recent.length >= MAX_BOOKINGS_PER_WINDOW) {
    const oldest = recent[0];
    const retryAfterMs = Math.max(1000, oldest + BOOKING_RATE_WINDOW_MS - nowMs);
    const waitMins = Math.ceil(retryAfterMs / 60000);
    return {
      allowed: false,
      retryAfterMs,
      reason: `Booking limit reached (${MAX_BOOKINGS_PER_WINDOW} bookings per 15 minutes). Please try again in ${waitMins} minute${waitMins === 1 ? '' : 's'}.`,
    };
  }

  return { allowed: true, retryAfterMs: 0 };
}

export function recordBookingAttempt(userId: string, nowMs = Date.now()): void {
  const safeUserId = userId.trim();
  if (!safeUserId) return;
  const recent = readBookingHistory(safeUserId, nowMs);
  recent.push(nowMs);
  writeBookingHistory(safeUserId, recent.slice(-MAX_BOOKINGS_PER_WINDOW));
}

export function clearBookingRateLimit(userId?: string): void {
  if (!userId) {
    inMemoryBookingHistory = {};
    try {
      globalThis?.localStorage?.removeItem(BOOKING_RATE_STORAGE_KEY);
    } catch {
      // Ignore
    }
    return;
  }
  writeBookingHistory(userId.trim(), []);
}
