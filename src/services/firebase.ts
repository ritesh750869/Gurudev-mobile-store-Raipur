import { getApps, initializeApp } from 'firebase/app';
import {
  initializeAppCheck,
  ReCaptchaV3Provider,
  type AppCheck,
} from 'firebase/app-check';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  getFirestore,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { DEFAULT_BANNERS, DEFAULT_PHONE_BRANDS } from '../data/defaultBanners';
import { DEFAULT_PHONES } from '../data/defaultPhones';
import type {
  Banner,
  Booking,
  BookingFormInput,
  BookingStatus,
  Phone,
  PhoneBrand,
  UserProfile,
} from '../types/store';
import {
  BLUEPRINT_LIMITS,
  buildFallbackUserProfile,
  filterBookingsByCutoff,
  filterCustomerUsers,
  isBookingBeforeCutoff,
  isOwnerEmail,
  normalizeBookingStatus,
  sanitizeText,
  validateBookingInput,
} from '../utils/bookingLogic';
import {
  checkBookingRateLimit,
  isValidSafeImageUrl,
  recordBookingAttempt,
} from '../utils/security';

export const ADMIN_EMAIL = 'gurudevmobilestore@gmail.com';
export const LEGACY_ADMIN_EMAIL = 'rkgemar437@gmail.com';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);

export const APP_CHECK_SITE_KEY = (
  (typeof import.meta !== 'undefined' &&
    (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_FIREBASE_APP_CHECK_SITE_KEY) ||
  (firebaseConfig as { recaptchaSiteKey?: string }).recaptchaSiteKey ||
  ''
).trim();

export const appCheck: AppCheck | null = (() => {
  if (typeof window === 'undefined' || !APP_CHECK_SITE_KEY) {
    return null;
  }
  try {
    return initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('App Check initialization skipped:', err);
    return null;
  }
})();

export function isAppCheckConfigured(): boolean {
  return Boolean(appCheck);
}

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = (() => {
  try {
    return initializeAuth(app, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
      ],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
})();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirestoreUiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  if (!raw) return 'An unexpected database error occurred. Please try again.';

  let parsedError = raw;
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string') {
      parsedError = parsed.error;
    }
  } catch {
    // Not a serialized FirestoreErrorInfo JSON string
  }

  if (
    parsedError.includes('permission-denied') ||
    parsedError.includes('Missing or insufficient permissions')
  ) {
    return 'Permission denied. Please sign in with a verified Google account matching your access role.';
  }
  if (parsedError.includes('Quota exceeded')) {
    return 'Firestore daily quota reached. Please try again tomorrow or upgrade your Firebase plan.';
  }
  if (parsedError.includes('client is offline') || parsedError.includes('unavailable')) {
    return 'Unable to reach Cloud Firestore right now. Check your internet connection and retry.';
  }
  return parsedError;
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

function toMillis(val: unknown): number | undefined {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  return undefined;
}

export function isOwnerAdminUser(user: User | null): boolean {
  return Boolean(user && isOwnerEmail(user.email, user.emailVerified, ADMIN_EMAIL));
}

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  return isOwnerAdminUser(user);
}

export function buildUserProfileFromAuth(user: User): UserProfile {
  return buildFallbackUserProfile(user, ADMIN_EMAIL);
}

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}

const inFlightProfileSyncs = new Map<string, Promise<UserProfile>>();

async function syncUserProfileInternal(
  user: User,
  overrides?: { fullName?: string; phoneNumber?: string }
): Promise<UserProfile> {
  const fallback = buildUserProfileFromAuth(user);
  const safeEmail = fallback.email;
  const defaultName = sanitizeText(
    overrides?.fullName || fallback.fullName,
    BLUEPRINT_LIMITS.fullName.maxLength
  );
  const defaultPhone = sanitizeText(
    overrides?.phoneNumber || '',
    BLUEPRINT_LIMITS.phoneNumber.maxLength
  );
  const role: UserProfile['role'] = fallback.role;

  // Firestore security rules mandate verified Google accounts for user profile writes
  if (!user.emailVerified) {
    return {
      ...fallback,
      fullName: defaultName,
      phoneNumber: defaultPhone,
      role: 'customer',
    };
  }

  const path = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);

  try {
    const existingSnap = await getDoc(userRef);
    if (!existingSnap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        fullName: defaultName,
        email: safeEmail,
        phoneNumber: defaultPhone,
        role,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        uid: user.uid,
        fullName: defaultName,
        email: safeEmail,
        phoneNumber: defaultPhone,
        role,
      };
    }

    const data = existingSnap.data();
    const ownerAdmin = isOwnerAdminUser(user);
    const expectedRole: UserProfile['role'] = ownerAdmin ? 'admin' : 'customer';
    const nextName = ownerAdmin
      ? 'Gurudev'
      : overrides?.fullName
      ? sanitizeText(overrides.fullName, BLUEPRINT_LIMITS.fullName.maxLength)
      : (data.fullName as string) || defaultName;
    const nextPhone =
      overrides?.phoneNumber !== undefined
        ? sanitizeText(overrides.phoneNumber, BLUEPRINT_LIMITS.phoneNumber.maxLength)
        : (data.phoneNumber as string) || '';
    const needsRoleCorrection = data.role !== expectedRole;
    const needsOwnerNameCorrection = ownerAdmin && data.fullName !== 'Gurudev';

    if (
      overrides?.fullName ||
      overrides?.phoneNumber !== undefined ||
      needsRoleCorrection ||
      needsOwnerNameCorrection
    ) {
      await updateDoc(userRef, {
        fullName: nextName,
        phoneNumber: nextPhone,
        role: expectedRole,
        updatedAt: serverTimestamp(),
      });
    }

    return {
      uid: user.uid,
      fullName: nextName,
      email: (data.email as string) || safeEmail,
      phoneNumber: nextPhone,
      role: expectedRole,
      createdAtMs: toMillis(data.createdAt),
      updatedAtMs: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncUserProfile(
  user: User,
  overrides?: { fullName?: string; phoneNumber?: string }
): Promise<UserProfile> {
  if (overrides?.fullName !== undefined || overrides?.phoneNumber !== undefined) {
    return syncUserProfileInternal(user, overrides);
  }
  const existingPromise = inFlightProfileSyncs.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }
  const promise = syncUserProfileInternal(user).finally(() => {
    inFlightProfileSyncs.delete(user.uid);
  });
  inFlightProfileSyncs.set(user.uid, promise);
  return promise;
}

function mapPhoneDoc(raw: Record<string, unknown>): Phone {
  const specsRaw = (raw.specs || {}) as Record<string, unknown>;
  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    brand: String(raw.brand || ''),
    price: Number(raw.price || 0),
    imageUrl: String(raw.imageUrl || ''),
    status: raw.status === 'Out of Stock' ? 'Out of Stock' : 'Available',
    published: Boolean(raw.published),
    featured: Boolean(raw.featured),
    specs: {
      display: String(specsRaw.display || ''),
      processor: String(specsRaw.processor || ''),
      ramStorage: String(specsRaw.ramStorage || ''),
      camera: String(specsRaw.camera || ''),
      ...(typeof specsRaw.frontCamera === 'string' && specsRaw.frontCamera.trim()
        ? { frontCamera: specsRaw.frontCamera.trim() }
        : {}),
      battery: String(specsRaw.battery || ''),
      ...(typeof specsRaw.network === 'string' && specsRaw.network.trim()
        ? { network: specsRaw.network.trim() }
        : {}),
      os: String(specsRaw.os || ''),
      color: String(specsRaw.color || ''),
      ...(typeof specsRaw.fingerprintSensor === 'string' && specsRaw.fingerprintSensor.trim()
        ? { fingerprintSensor: specsRaw.fingerprintSensor.trim() }
        : {}),
      ...(typeof specsRaw.waterDustResistance === 'string' && specsRaw.waterDustResistance.trim()
        ? { waterDustResistance: specsRaw.waterDustResistance.trim() }
        : {}),
      ...(typeof specsRaw.otherFeatures === 'string' && specsRaw.otherFeatures.trim()
        ? { otherFeatures: specsRaw.otherFeatures.trim() }
        : {}),
    },
    createdAtMs: toMillis(raw.createdAt),
    updatedAtMs: toMillis(raw.updatedAt),
  };
}

function mapBookingDoc(
  raw: Record<string, unknown>,
  options?: { hasPendingWrites?: boolean; cutoffMs?: number | null }
): Booking {
  const createdAtMs =
    raw.createdAt instanceof Timestamp
      ? raw.createdAt.toMillis()
      : options?.hasPendingWrites
      ? Math.max(Date.now(), (options?.cutoffMs ?? 0) + 1000)
      : 0;
  return {
    id: String(raw.id || ''),
    userId: String(raw.userId || ''),
    phoneId: String(raw.phoneId || ''),
    phoneName: String(raw.phoneName || ''),
    phonePrice: Number(raw.phonePrice || 0),
    phoneImageUrl: String(raw.phoneImageUrl || ''),
    ...(typeof raw.phoneBrand === 'string' && raw.phoneBrand.trim()
      ? { phoneBrand: raw.phoneBrand.trim() }
      : {}),
    ...(typeof raw.phoneRamStorage === 'string' && raw.phoneRamStorage.trim()
      ? { phoneRamStorage: raw.phoneRamStorage.trim() }
      : {}),
    ...(typeof raw.phoneColor === 'string' && raw.phoneColor.trim()
      ? { phoneColor: raw.phoneColor.trim() }
      : {}),
    customerName: String(raw.customerName || ''),
    mobileNumber: String(raw.mobileNumber || ''),
    bookingDate: String(raw.bookingDate || ''),
    bookingTime: String(raw.bookingTime || ''),
    status: normalizeBookingStatus(raw.status),
    createdAtMs,
    updatedAtMs: toMillis(raw.updatedAt) ?? Date.now(),
  };
}

function reportSnapshotError(
  error: unknown,
  operationType: OperationType,
  path: string,
  onError?: (err: Error) => void
) {
  try {
    handleFirestoreError(error, operationType, path);
  } catch (wrapped) {
    if (onError && wrapped instanceof Error) {
      onError(wrapped);
    }
  }
}

export function subscribePublishedPhones(
  onData: (phones: Phone[], hasRemoteDocs: boolean) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'phones';
  const q = query(collection(db, path), where('published', '==', true));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapPhoneDoc(d.data()))
        .sort(
          (a, b) =>
            (b.featured ? 1 : 0) - (a.featured ? 1 : 0) ||
            a.name.localeCompare(b.name)
        );
      onData(list, snap.docs.length > 0);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export function subscribeAllPhones(
  onData: (phones: Phone[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'phones';
  return onSnapshot(
    collection(db, path),
    (snap) => {
      const list = snap.docs
        .map((d) => mapPhoneDoc(d.data()))
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export async function seedDefaultPhonesIfEmpty(): Promise<number> {
  const path = 'phones';
  try {
    const existing = await getDocs(collection(db, path));
    if (!existing.empty) return 0;

    for (const phone of DEFAULT_PHONES) {
      await setDoc(doc(db, path, phone.id), {
        id: phone.id,
        name: sanitizeText(phone.name, BLUEPRINT_LIMITS.phoneName.maxLength),
        brand: sanitizeText(phone.brand, BLUEPRINT_LIMITS.brand.maxLength),
        price: Math.round(phone.price),
        imageUrl: sanitizeText(phone.imageUrl, BLUEPRINT_LIMITS.imageUrl.maxLength),
        status: phone.status,
        published: phone.published,
        featured: phone.featured,
        specs: {
          display: sanitizeText(phone.specs.display, BLUEPRINT_LIMITS.specs.display),
          processor: sanitizeText(phone.specs.processor, BLUEPRINT_LIMITS.specs.processor),
          ramStorage: sanitizeText(phone.specs.ramStorage, BLUEPRINT_LIMITS.specs.ramStorage),
          camera: sanitizeText(phone.specs.camera, BLUEPRINT_LIMITS.specs.camera),
          battery: sanitizeText(phone.specs.battery, BLUEPRINT_LIMITS.specs.battery),
          os: sanitizeText(phone.specs.os, BLUEPRINT_LIMITS.specs.os),
          color: sanitizeText(phone.specs.color, BLUEPRINT_LIMITS.specs.color),
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return DEFAULT_PHONES.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertPhone(phone: Phone, isNew: boolean): Promise<void> {
  const safeImageUrl = sanitizeText(phone.imageUrl, BLUEPRINT_LIMITS.imageUrl.maxLength);
  if (!isValidSafeImageUrl(safeImageUrl)) {
    throw new Error('Provide a valid HTTPS photo URL, store preset, or JPEG/PNG/WebP upload.');
  }

  const path = `phones/${phone.id}`;
  const ref = doc(db, 'phones', phone.id);
  const frontCamera = sanitizeText(phone.specs.frontCamera || '', BLUEPRINT_LIMITS.specs.frontCamera);
  const network = sanitizeText(phone.specs.network || '', BLUEPRINT_LIMITS.specs.network);
  const fingerprintSensor = sanitizeText(
    phone.specs.fingerprintSensor || '',
    BLUEPRINT_LIMITS.specs.fingerprintSensor
  );
  const waterDustResistance = sanitizeText(
    phone.specs.waterDustResistance || '',
    BLUEPRINT_LIMITS.specs.waterDustResistance
  );
  const otherFeatures = sanitizeText(
    phone.specs.otherFeatures || '',
    BLUEPRINT_LIMITS.specs.otherFeatures
  );

  const sanitizedPayload = {
    id: phone.id,
    name: sanitizeText(phone.name, BLUEPRINT_LIMITS.phoneName.maxLength),
    brand: sanitizeText(phone.brand, BLUEPRINT_LIMITS.brand.maxLength),
    price: Math.min(
      BLUEPRINT_LIMITS.price.max,
      Math.max(BLUEPRINT_LIMITS.price.min, Math.round(phone.price))
    ),
    imageUrl: safeImageUrl,
    status: phone.status,
    published: phone.published,
    featured: phone.featured,
    specs: {
      display: sanitizeText(phone.specs.display, BLUEPRINT_LIMITS.specs.display),
      processor: sanitizeText(phone.specs.processor, BLUEPRINT_LIMITS.specs.processor),
      ramStorage: sanitizeText(phone.specs.ramStorage, BLUEPRINT_LIMITS.specs.ramStorage),
      camera: sanitizeText(phone.specs.camera, BLUEPRINT_LIMITS.specs.camera),
      ...(frontCamera ? { frontCamera } : {}),
      battery: sanitizeText(phone.specs.battery, BLUEPRINT_LIMITS.specs.battery),
      ...(network ? { network } : {}),
      os: sanitizeText(phone.specs.os, BLUEPRINT_LIMITS.specs.os),
      color: sanitizeText(phone.specs.color, BLUEPRINT_LIMITS.specs.color),
      ...(fingerprintSensor ? { fingerprintSensor } : {}),
      ...(waterDustResistance ? { waterDustResistance } : {}),
      ...(otherFeatures ? { otherFeatures } : {}),
    },
    updatedAt: serverTimestamp(),
  };

  try {
    if (isNew) {
      await setDoc(ref, {
        ...sanitizedPayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, sanitizedPayload);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export async function deletePhoneDoc(phoneId: string): Promise<void> {
  const path = `phones/${phoneId}`;
  try {
    await deleteDoc(doc(db, 'phones', phoneId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const BOOKING_CUTOFF_DOC_ID = 'booking_cutoff_v1';
let cachedBookingCutoffMs: number | null = null;
let inFlightCutoffPromise: Promise<number | null> | null = null;
const purgedLegacyBookingIds = new Set<string>();

export async function ensureBookingCutoffMs(): Promise<number | null> {
  if (cachedBookingCutoffMs !== null) {
    return cachedBookingCutoffMs;
  }
  if (!auth.currentUser?.emailVerified) {
    return null;
  }
  if (inFlightCutoffPromise) {
    return inFlightCutoffPromise;
  }

  inFlightCutoffPromise = (async () => {
    const cutoffRef = doc(db, 'store_meta', BOOKING_CUTOFF_DOC_ID);
    try {
      const existingSnap = await getDocFromServer(cutoffRef);
      if (existingSnap.exists()) {
        const ts = existingSnap.data()?.cutoffAt;
        if (ts instanceof Timestamp) {
          cachedBookingCutoffMs = ts.toMillis();
          return cachedBookingCutoffMs;
        }
      }

      try {
        await setDoc(cutoffRef, {
          id: BOOKING_CUTOFF_DOC_ID,
          cutoffAt: serverTimestamp(),
        });
      } catch {
        // Another concurrent verified session may have just created the immutable cutoff doc
      }

      const confirmedSnap = await getDocFromServer(cutoffRef);
      if (confirmedSnap.exists()) {
        const ts = confirmedSnap.data()?.cutoffAt;
        if (ts instanceof Timestamp) {
          cachedBookingCutoffMs = ts.toMillis();
          return cachedBookingCutoffMs;
        }
      }
      return null;
    } catch (err) {
      console.warn('Could not resolve booking cutoff timestamp:', err);
      return null;
    }
  })().finally(() => {
    inFlightCutoffPromise = null;
  });

  return inFlightCutoffPromise;
}

export async function purgeLegacyBookingsBeforeCutoff(
  cutoffMs: number | null
): Promise<number> {
  if (!isOwnerAdminUser(auth.currentUser) || cutoffMs === null) {
    return 0;
  }
  const path = 'bookings';
  try {
    const snap = await getDocs(collection(db, path));
    let deletedCount = 0;
    for (const d of snap.docs) {
      if (d.metadata.hasPendingWrites) continue;
      const rawCreatedAt = d.data()?.createdAt;
      const docCreatedAtMs = rawCreatedAt instanceof Timestamp ? rawCreatedAt.toMillis() : 0;
      if (isBookingBeforeCutoff(docCreatedAtMs, cutoffMs)) {
        purgedLegacyBookingIds.add(d.id);
        await deleteDoc(doc(db, path, d.id));
        deletedCount += 1;
      }
    }
    return deletedCount;
  } catch (err) {
    console.warn('Legacy booking cleanup skipped:', err);
    return 0;
  }
}

export async function createBookingDoc(
  userId: string,
  phone: Phone,
  form: BookingFormInput
): Promise<Booking> {
  const rateCheck = checkBookingRateLimit(userId);
  if (!rateCheck.allowed) {
    throw new Error(
      rateCheck.reason || 'Too many booking attempts. Please wait a moment and try again.'
    );
  }

  const formCheck = validateBookingInput(form);
  if (!formCheck.valid) {
    const firstError = Object.values(formCheck.errors)[0] || 'Invalid booking details.';
    throw new Error(firstError);
  }

  const safePhoneImageUrl = sanitizeText(phone.imageUrl, BLUEPRINT_LIMITS.imageUrl.maxLength);
  if (!isValidSafeImageUrl(safePhoneImageUrl)) {
    throw new Error('Selected phone image URL is invalid.');
  }

  const cutoffMs = await ensureBookingCutoffMs();
  const bookingId = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `bookings/${bookingId}`;
  const phoneBrand = sanitizeText(phone.brand || '', BLUEPRINT_LIMITS.brand.maxLength);
  const phoneRamStorage = sanitizeText(
    phone.specs?.ramStorage || '',
    BLUEPRINT_LIMITS.specs.ramStorage
  );
  const phoneColor = sanitizeText(
    phone.specs?.color || '',
    BLUEPRINT_LIMITS.specs.color
  );
  const bookingPayload = {
    id: bookingId,
    userId,
    phoneId: phone.id,
    phoneName: sanitizeText(phone.name, BLUEPRINT_LIMITS.phoneName.maxLength),
    phonePrice: Math.round(phone.price),
    phoneImageUrl: safePhoneImageUrl,
    ...(phoneBrand ? { phoneBrand } : {}),
    ...(phoneRamStorage ? { phoneRamStorage } : {}),
    ...(phoneColor ? { phoneColor } : {}),
    customerName: sanitizeText(form.customerName, BLUEPRINT_LIMITS.customerName.maxLength),
    mobileNumber: sanitizeText(form.mobileNumber, BLUEPRINT_LIMITS.mobileNumber.maxLength),
    bookingDate: sanitizeText(form.bookingDate, BLUEPRINT_LIMITS.bookingDate.maxLength),
    bookingTime: sanitizeText(form.bookingTime, BLUEPRINT_LIMITS.bookingTime.maxLength),
    status: 'Pending' as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'bookings', bookingId), bookingPayload);
    recordBookingAttempt(userId);
    const optimisticTs = Math.max(Date.now(), (cutoffMs ?? 0) + 1000);
    return {
      ...bookingPayload,
      createdAtMs: optimisticTs,
      updatedAtMs: optimisticTs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeUserBookings(
  userId: string,
  onData: (bookings: Booking[]) => void,
  onError?: (err: Error) => void,
  cutoffMs: number | null = cachedBookingCutoffMs
): Unsubscribe {
  const path = 'bookings';
  const q = query(collection(db, path), where('userId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const mapped = snap.docs
        .map((d) =>
          mapBookingDoc(d.data(), {
            hasPendingWrites: d.metadata.hasPendingWrites,
            cutoffMs,
          })
        )
        .filter((b) => b.userId === userId);
      const list = filterBookingsByCutoff(mapped, cutoffMs).sort(
        (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
      );
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

const migratedLegacyBookingIds = new Set<string>();

export async function reconcileLegacyAcceptedBookings(
  cutoffMs: number | null = cachedBookingCutoffMs
): Promise<number> {
  if (!isOwnerAdminUser(auth.currentUser)) {
    return 0;
  }
  const path = 'bookings';
  try {
    const q = query(collection(db, path), where('status', '==', 'Accepted'));
    const snap = await getDocs(q);
    let updatedCount = 0;
    for (const d of snap.docs) {
      const rawCreatedAt = d.data()?.createdAt;
      const docCreatedAtMs = rawCreatedAt instanceof Timestamp ? rawCreatedAt.toMillis() : 0;
      if (isBookingBeforeCutoff(docCreatedAtMs, cutoffMs)) {
        continue;
      }
      migratedLegacyBookingIds.add(d.id);
      await updateDoc(doc(db, path, d.id), {
        status: 'Confirm Booking',
        updatedAt: serverTimestamp(),
      });
      updatedCount += 1;
    }
    return updatedCount;
  } catch (err) {
    console.warn('Legacy Accepted booking status reconciliation skipped:', err);
    return 0;
  }
}

export function subscribeAllBookings(
  onData: (bookings: Booking[]) => void,
  onError?: (err: Error) => void,
  cutoffMs: number | null = cachedBookingCutoffMs
): Unsubscribe {
  const path = 'bookings';
  return onSnapshot(
    collection(db, path),
    (snap) => {
      if (isOwnerAdminUser(auth.currentUser)) {
        for (const d of snap.docs) {
          const data = d.data();
          const rawCreatedAt = data?.createdAt;
          const docCreatedAtMs =
            rawCreatedAt instanceof Timestamp
              ? rawCreatedAt.toMillis()
              : d.metadata.hasPendingWrites
              ? Math.max(Date.now(), (cutoffMs ?? 0) + 1000)
              : 0;

          if (
            !d.metadata.hasPendingWrites &&
            cutoffMs !== null &&
            isBookingBeforeCutoff(docCreatedAtMs, cutoffMs)
          ) {
            if (!purgedLegacyBookingIds.has(d.id)) {
              purgedLegacyBookingIds.add(d.id);
              void deleteDoc(doc(db, path, d.id)).catch(() => {
                purgedLegacyBookingIds.delete(d.id);
              });
            }
            continue;
          }

          const rawStatus = data?.status;
          if (rawStatus === 'Accepted' && !migratedLegacyBookingIds.has(d.id)) {
            migratedLegacyBookingIds.add(d.id);
            void updateDoc(doc(db, path, d.id), {
              status: 'Confirm Booking',
              updatedAt: serverTimestamp(),
            }).catch(() => {
              migratedLegacyBookingIds.delete(d.id);
            });
          }
        }
      }
      const mapped = snap.docs.map((d) =>
        mapBookingDoc(d.data(), {
          hasPendingWrites: d.metadata.hasPendingWrites,
          cutoffMs,
        })
      );
      const list = filterBookingsByCutoff(mapped, cutoffMs).sort(
        (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
      );
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export async function updateBookingStatusDoc(
  bookingId: string,
  status: BookingStatus
): Promise<void> {
  const path = `bookings/${bookingId}`;
  const normalizedStatus = normalizeBookingStatus(status);
  if (normalizedStatus !== 'Cancelled' && !isOwnerAdminUser(auth.currentUser)) {
    throw new Error('Only the verified store owner can update booking status.');
  }
  try {
    await updateDoc(doc(db, 'bookings', bookingId), {
      status: normalizedStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeAllUsers(
  onData: (users: UserProfile[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'users';
  const q = query(collection(db, path), where('role', '==', 'customer'));
  return onSnapshot(
    q,
    (snap) => {
      const mapped = snap.docs.map((d) => {
        const raw = d.data();
        return {
          uid: String(raw.uid || d.id),
          fullName: String(raw.fullName || ''),
          email: String(raw.email || ''),
          phoneNumber: String(raw.phoneNumber || ''),
          role: raw.role === 'admin' ? 'admin' : 'customer',
          createdAtMs: toMillis(raw.createdAt),
          updatedAtMs: toMillis(raw.updatedAt),
        } satisfies UserProfile;
      });
      const list = filterCustomerUsers(mapped, ADMIN_EMAIL, LEGACY_ADMIN_EMAIL).sort(
        (a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0)
      );
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export async function reconcileLegacyAdminAccess(): Promise<string[]> {
  if (!isOwnerAdminUser(auth.currentUser)) {
    return [];
  }
  const path = 'users';
  try {
    const q = query(collection(db, path), where('email', '==', LEGACY_ADMIN_EMAIL));
    const snap = await getDocs(q);
    const legacyUids: string[] = [];

    for (const d of snap.docs) {
      const raw = d.data();
      const uid = String(raw.uid || d.id);
      if (uid) {
        legacyUids.push(uid);
      }
      if (raw.role !== 'customer') {
        await updateDoc(doc(db, path, d.id), {
          role: 'customer',
          updatedAt: serverTimestamp(),
        });
      }
    }
    return legacyUids;
  } catch (err) {
    console.warn('Legacy admin role reconciliation skipped:', err);
    return [];
  }
}

function mapBannerDoc(raw: Record<string, unknown>): Banner {
  return {
    id: String(raw.id || ''),
    title: String(raw.title || ''),
    subtitle: String(raw.subtitle || ''),
    description: String(raw.description || ''),
    ctaLabel: String(raw.ctaLabel || 'Book Now'),
    brandTag: String(raw.brandTag || ''),
    targetBrand: String(raw.targetBrand || ''),
    imageUrl: String(raw.imageUrl || ''),
    active: Boolean(raw.active),
    sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 0,
    createdAtMs: toMillis(raw.createdAt),
    updatedAtMs: toMillis(raw.updatedAt),
  };
}

export function subscribeActiveBanners(
  onData: (banners: Banner[], hasRemoteDocs: boolean) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'banners';
  const q = query(collection(db, path), where('active', '==', true));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapBannerDoc(d.data()))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
      onData(list, snap.docs.length > 0);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export function subscribeAllBanners(
  onData: (banners: Banner[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'banners';
  return onSnapshot(
    collection(db, path),
    (snap) => {
      const list = snap.docs
        .map((d) => mapBannerDoc(d.data()))
        .sort((a, b) => a.sortOrder - b.sortOrder || (b.createdAtMs || 0) - (a.createdAtMs || 0));
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export async function seedDefaultBannersIfEmpty(): Promise<number> {
  const path = 'banners';
  try {
    const existing = await getDocs(collection(db, path));
    const legacyDefaultIds = new Set([
      'banner-iphone-16-pro',
      'banner-galaxy-s24',
      'banner-pixel-9',
      'banner-oneplus-13r',
    ]);
    const isLegacySeedOnly =
      !existing.empty &&
      existing.docs.every((d) => {
        const data = d.data();
        const img = String(data.imageUrl || '');
        return legacyDefaultIds.has(d.id) && img.startsWith('/src/assets/images/');
      });

    if (!existing.empty && !isLegacySeedOnly) return 0;

    if (isLegacySeedOnly) {
      for (const oldId of ['banner-galaxy-s24', 'banner-pixel-9', 'banner-oneplus-13r']) {
        if (existing.docs.some((d) => d.id === oldId)) {
          await deleteDoc(doc(db, path, oldId));
        }
      }
    }

    for (const banner of DEFAULT_BANNERS) {
      await setDoc(doc(db, path, banner.id), {
        id: banner.id,
        title: sanitizeText(banner.title, BLUEPRINT_LIMITS.banner.title.maxLength),
        subtitle: sanitizeText(banner.subtitle, BLUEPRINT_LIMITS.banner.subtitle.maxLength),
        description: sanitizeText(banner.description, BLUEPRINT_LIMITS.banner.description.maxLength),
        ctaLabel: sanitizeText(banner.ctaLabel, BLUEPRINT_LIMITS.banner.ctaLabel.maxLength),
        brandTag: sanitizeText(banner.brandTag, BLUEPRINT_LIMITS.banner.brandTag.maxLength),
        targetBrand: sanitizeText(banner.targetBrand, BLUEPRINT_LIMITS.banner.targetBrand.maxLength),
        imageUrl: sanitizeText(banner.imageUrl, BLUEPRINT_LIMITS.imageUrl.maxLength),
        active: banner.active,
        sortOrder: Math.max(0, Math.min(999, Math.round(banner.sortOrder))),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return DEFAULT_BANNERS.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertBanner(banner: Banner, isNew: boolean): Promise<void> {
  const safeImageUrl = sanitizeText(banner.imageUrl, BLUEPRINT_LIMITS.imageUrl.maxLength);
  if (!isValidSafeImageUrl(safeImageUrl)) {
    throw new Error('Provide a valid HTTPS banner URL, store preset, or JPEG/PNG/WebP upload.');
  }

  const path = `banners/${banner.id}`;
  const ref = doc(db, 'banners', banner.id);
  const sanitizedPayload = {
    id: banner.id,
    title: sanitizeText(banner.title, BLUEPRINT_LIMITS.banner.title.maxLength),
    subtitle: sanitizeText(banner.subtitle, BLUEPRINT_LIMITS.banner.subtitle.maxLength),
    description: sanitizeText(banner.description, BLUEPRINT_LIMITS.banner.description.maxLength),
    ctaLabel: sanitizeText(banner.ctaLabel, BLUEPRINT_LIMITS.banner.ctaLabel.maxLength),
    brandTag: sanitizeText(banner.brandTag, BLUEPRINT_LIMITS.banner.brandTag.maxLength),
    targetBrand: sanitizeText(banner.targetBrand, BLUEPRINT_LIMITS.banner.targetBrand.maxLength),
    imageUrl: safeImageUrl,
    active: Boolean(banner.active),
    sortOrder: Math.min(
      BLUEPRINT_LIMITS.banner.sortOrder.max,
      Math.max(BLUEPRINT_LIMITS.banner.sortOrder.min, Math.round(banner.sortOrder))
    ),
    updatedAt: serverTimestamp(),
  };

  try {
    if (isNew) {
      await setDoc(ref, {
        ...sanitizedPayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, sanitizedPayload);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export async function deleteBannerDoc(bannerId: string): Promise<void> {
  const path = `banners/${bannerId}`;
  try {
    await deleteDoc(doc(db, 'banners', bannerId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function mapPhoneBrandDoc(raw: Record<string, unknown>): PhoneBrand {
  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    mark: String(raw.mark || raw.name || ''),
    accentColor: String(raw.accentColor || '#1E3A8A'),
    colors: String(raw.colors || ''),
    active: Boolean(raw.active),
    sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : 0,
    createdAtMs: toMillis(raw.createdAt),
    updatedAtMs: toMillis(raw.updatedAt),
  };
}

export function subscribeActivePhoneBrands(
  onData: (brands: PhoneBrand[], hasRemoteDocs: boolean) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'phone_brands';
  const q = query(collection(db, path), where('active', '==', true));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => mapPhoneBrandDoc(d.data()))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      onData(list, snap.docs.length > 0);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export function subscribeAllPhoneBrands(
  onData: (brands: PhoneBrand[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'phone_brands';
  return onSnapshot(
    collection(db, path),
    (snap) => {
      const list = snap.docs
        .map((d) => mapPhoneBrandDoc(d.data()))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      onData(list);
    },
    (error) => reportSnapshotError(error, OperationType.LIST, path, onError)
  );
}

export async function seedDefaultPhoneBrandsIfEmpty(): Promise<number> {
  const path = 'phone_brands';
  try {
    const existing = await getDocs(collection(db, path));
    if (!existing.empty) return 0;

    for (const brand of DEFAULT_PHONE_BRANDS) {
      await setDoc(doc(db, path, brand.id), {
        id: brand.id,
        name: sanitizeText(brand.name, BLUEPRINT_LIMITS.phoneBrand.name.maxLength),
        mark: sanitizeText(brand.mark, BLUEPRINT_LIMITS.phoneBrand.mark.maxLength),
        accentColor: sanitizeText(
          brand.accentColor,
          BLUEPRINT_LIMITS.phoneBrand.accentColor.maxLength
        ),
        colors: sanitizeText(brand.colors, BLUEPRINT_LIMITS.phoneBrand.colors.maxLength),
        active: brand.active,
        sortOrder: Math.max(
          BLUEPRINT_LIMITS.phoneBrand.sortOrder.min,
          Math.min(BLUEPRINT_LIMITS.phoneBrand.sortOrder.max, Math.round(brand.sortOrder))
        ),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return DEFAULT_PHONE_BRANDS.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertPhoneBrand(brand: PhoneBrand, isNew: boolean): Promise<void> {
  const path = `phone_brands/${brand.id}`;
  const ref = doc(db, 'phone_brands', brand.id);
  const sanitizedPayload = {
    id: brand.id,
    name: sanitizeText(brand.name, BLUEPRINT_LIMITS.phoneBrand.name.maxLength),
    mark: sanitizeText(brand.mark || brand.name, BLUEPRINT_LIMITS.phoneBrand.mark.maxLength),
    accentColor: sanitizeText(
      brand.accentColor || '#1E3A8A',
      BLUEPRINT_LIMITS.phoneBrand.accentColor.maxLength
    ),
    colors: sanitizeText(brand.colors, BLUEPRINT_LIMITS.phoneBrand.colors.maxLength),
    active: Boolean(brand.active),
    sortOrder: Math.min(
      BLUEPRINT_LIMITS.phoneBrand.sortOrder.max,
      Math.max(BLUEPRINT_LIMITS.phoneBrand.sortOrder.min, Math.round(brand.sortOrder))
    ),
    updatedAt: serverTimestamp(),
  };

  try {
    if (isNew) {
      await setDoc(ref, {
        ...sanitizedPayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, sanitizedPayload);
    }
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path
    );
  }
}

export async function deletePhoneBrandDoc(brandId: string): Promise<void> {
  const path = `phone_brands/${brandId}`;
  try {
    await deleteDoc(doc(db, 'phone_brands', brandId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}


