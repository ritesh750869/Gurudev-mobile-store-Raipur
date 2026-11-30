import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKING_TIME_SLOTS,
  buildFallbackUserProfile,
  canUserCancelBooking,
  computeAdminMetrics,
  countPhonesByBrand,
  filterBookingsByCutoff,
  filterCustomerUsers,
  filterPhones,
  filterVisibleBookingsForAdmin,
  formatColorList,
  formatDisplayDate,
  formatINR,
  formatReadableBookingDate,
  inferBrandFromPhoneName,
  isBookingBeforeCutoff,
  isOwnerEmail,
  matchesBookingSearch,
  normalizeBookingStatus,
  parseCameraSpecs,
  parseColorList,
  parseRamAndStorage,
  resolveBookingDetails,
  resolveHeaderDisplayName,
  slugifyPhoneId,
  validateBannerInput,
  validateBookingInput,
  validatePhoneInput,
  validatePhoneBrandInput,
  validatePhoneNameEntry,
} from './bookingLogic';
import { stripBackgroundFromImageData } from './imageBackground';
import {
  ADMIN_LOCKOUT_DURATION_MS,
  ADMIN_MAX_FAILED_ATTEMPTS,
  BOOKING_COOLDOWN_MS,
  BOOKING_RATE_WINDOW_MS,
  MAX_BOOKINGS_PER_WINDOW,
  MAX_IMAGE_UPLOAD_BYTES,
  checkBookingRateLimit,
  clearBookingRateLimit,
  formatLockoutRemaining,
  getAdminLockoutState,
  getSafeDisplayImageUrl,
  isValidSafeImageUrl,
  recordBookingAttempt,
  recordFailedAdminAttempt,
  resetAdminLockout,
  validateUploadedImageFile,
} from './security';
import {
  STORE_LOCATION,
  buildStoreGoogleMapsDirectionsUrl,
} from '../data/storeLocation';
import type { Booking, Phone, UserProfile } from '../types/store';

const samplePhones: Phone[] = [
  {
    id: 'iphone-16-pro',
    name: 'iPhone 16 Pro',
    brand: 'Apple',
    price: 119900,
    imageUrl: '/src/assets/images/phone_iphone_16_pro_1795585104988.jpg',
    status: 'Available',
    published: true,
    featured: true,
    specs: {
      display: '6.3" Super Retina XDR OLED 120Hz',
      processor: 'Apple A18 Pro (3nm)',
      ramStorage: '8GB RAM · 256GB NVMe',
      camera: '48MP Fusion + 48MP Ultra Wide + 12MP 5x Telephoto',
      battery: '3582 mAh · MagSafe & 30W Fast Charge',
      os: 'iOS 18',
      color: 'Desert Titanium',
    },
  },
  {
    id: 'oneplus-13r',
    name: 'OnePlus 13R',
    brand: 'OnePlus',
    price: 69999,
    imageUrl: '/src/assets/images/phone_oneplus_13r_1795585106041.jpg',
    status: 'Out of Stock',
    published: true,
    featured: true,
    specs: {
      display: '6.78" LTPO AMOLED 120Hz',
      processor: 'Snapdragon 8 Gen 3',
      ramStorage: '12GB RAM · 256GB UFS 4.0',
      camera: '50MP Sony LYT-700 + 50MP Telephoto + 8MP Ultra Wide',
      battery: '6000 mAh · 80W SuperVOOC',
      os: 'OxygenOS 15 (Android 15)',
      color: 'Astral Emerald',
    },
  },
  {
    id: 'draft-phone',
    name: 'Hidden Concept Phone',
    brand: 'Samsung',
    price: 99999,
    imageUrl: '/src/assets/images/phone_galaxy_s24_1795585102758.jpg',
    status: 'Available',
    published: false,
    featured: false,
    specs: {
      display: '6.8" AMOLED',
      processor: 'Snapdragon 8 Elite',
      ramStorage: '12GB · 512GB',
      camera: '200MP Quad',
      battery: '5000 mAh',
      os: 'Android 15',
      color: 'Titanium Gray',
    },
  },
];

test('formatINR formats Indian currency grouping cleanly without decimals', () => {
  assert.equal(formatINR(119900), '₹1,19,900');
  assert.equal(formatINR(69999), '₹69,999');
});

test('formatDisplayDate converts YYYY-MM-DD to DD-MM-YYYY', () => {
  assert.equal(formatDisplayDate('2026-11-27'), '27-11-2026');
});

test('validateBookingInput enforces required fields, 10-digit mobile, and non-past dates', () => {
  const emptyResult = validateBookingInput(
    {
      customerName: '',
      mobileNumber: '',
      bookingDate: '',
      bookingTime: '',
    },
    '2026-11-24'
  );
  assert.equal(emptyResult.valid, false);
  assert.ok(emptyResult.errors.customerName);
  assert.ok(emptyResult.errors.mobileNumber);
  assert.ok(emptyResult.errors.bookingDate);
  assert.ok(emptyResult.errors.bookingTime);

  const pastDateResult = validateBookingInput(
    {
      customerName: 'Ritesh Kumar',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-20',
      bookingTime: '05:30 PM',
    },
    '2026-11-24'
  );
  assert.equal(pastDateResult.valid, false);
  assert.match(pastDateResult.errors.bookingDate || '', /past/i);

  const validResult = validateBookingInput(
    {
      customerName: 'Ritesh Kumar',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-27',
      bookingTime: '05:30 PM',
    },
    '2026-11-24'
  );
  assert.equal(validResult.valid, true);
  assert.deepEqual(validResult.errors, {});
});

test('validatePhoneInput validates price bounds and required specs', () => {
  const invalid = validatePhoneInput({
    name: 'A',
    brand: '',
    price: '500',
    imageUrl: '',
    status: 'Available',
    published: true,
    featured: false,
    specs: {
      display: '',
      processor: 'A18',
      ramStorage: '256GB',
      camera: '48MP',
      battery: '4000mAh',
      os: 'iOS 18',
      color: 'Blue',
    },
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.name);
  assert.ok(invalid.errors.brand);
  assert.ok(invalid.errors.price);
  assert.ok(invalid.errors['specs.display']);

  const valid = validatePhoneInput({
    name: 'iPhone 16 Pro',
    brand: 'Apple',
    price: '119900',
    imageUrl: '/src/assets/images/phone_iphone_16_pro_1795585104988.jpg',
    status: 'Available',
    published: true,
    featured: true,
    specs: {
      display: '6.3" OLED',
      processor: 'A18 Pro',
      ramStorage: '8GB · 256GB',
      camera: '48MP Triple',
      battery: '3582 mAh',
      os: 'iOS 18',
      color: 'Blue Titanium',
    },
  });
  assert.equal(valid.valid, true);
});

test('canUserCancelBooking allows Pending and Confirm Booking but blocks terminal states', () => {
  assert.equal(normalizeBookingStatus('Accepted'), 'Confirm Booking');
  assert.equal(normalizeBookingStatus('Confirm Booking'), 'Confirm Booking');
  assert.equal(normalizeBookingStatus('Out of Stock'), 'Out of Stock');
  assert.equal(normalizeBookingStatus('Cancelled'), 'Cancelled');
  assert.equal(normalizeBookingStatus('Pending'), 'Pending');

  assert.equal(canUserCancelBooking('Pending'), true);
  assert.equal(canUserCancelBooking('Confirm Booking'), true);
  assert.equal(canUserCancelBooking('Out of Stock'), false);
  assert.equal(canUserCancelBooking('Rejected'), false);
  assert.equal(canUserCancelBooking('Cancelled'), false);
});

test('filterPhones filters unpublished items by default and supports search/brand/stock', () => {
  const publicPhones = filterPhones(samplePhones, { onlyPublished: true });
  assert.equal(publicPhones.length, 2);

  const appleOnly = filterPhones(samplePhones, { brand: 'Apple', onlyPublished: true });
  assert.equal(appleOnly.length, 1);
  assert.equal(appleOnly[0].id, 'iphone-16-pro');

  const outOfStock = filterPhones(samplePhones, { availability: 'Out of Stock', onlyPublished: true });
  assert.equal(outOfStock.length, 1);
  assert.equal(outOfStock[0].id, 'oneplus-13r');

  const adminAll = filterPhones(samplePhones, { onlyPublished: false });
  assert.equal(adminAll.length, 3);
});

test('computeAdminMetrics counts phones, bookings, and users accurately', () => {
  const bookings: Booking[] = [
    {
      id: 'b1',
      userId: 'u1',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Ritesh Kumar',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-27',
      bookingTime: '05:30 PM',
      status: 'Pending',
    },
    {
      id: 'b2',
      userId: 'u2',
      phoneId: 'oneplus-13r',
      phoneName: 'OnePlus 13R',
      phonePrice: 69999,
      phoneImageUrl: '/img2.jpg',
      customerName: 'Ajay Sharma',
      mobileNumber: '9123456780',
      bookingDate: '2026-11-25',
      bookingTime: '02:00 PM',
      status: 'Confirm Booking',
    },
  ];
  const users: UserProfile[] = [
    { uid: 'u1', fullName: 'Ritesh Kumar', email: 'ritesh@example.com', phoneNumber: '9876543210', role: 'customer' },
  ];

  const metrics = computeAdminMetrics(samplePhones, bookings, users);
  assert.equal(metrics.totalPhones, 3);
  assert.equal(metrics.availablePhones, 2);
  assert.equal(metrics.publishedPhones, 2);
  assert.equal(metrics.totalBookings, 2);
  assert.equal(metrics.pendingBookings, 1);
  assert.equal(metrics.confirmedBookings, 1);
  assert.equal(metrics.totalUsers, 1);
});

test('slugifyPhoneId generates Firestore-safe document IDs', () => {
  assert.equal(slugifyPhoneId('iPhone 16 Pro Max (256GB)'), 'iphone-16-pro-max-256gb');
});

test('validateBannerInput validates required fields and sortOrder bounds', () => {
  const invalid = validateBannerInput({
    title: 'A',
    subtitle: '',
    description: '',
    ctaLabel: 'X',
    brandTag: 'Apple',
    targetBrand: 'Apple',
    imageUrl: '',
    active: true,
    sortOrder: '1500',
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.title);
  assert.ok(invalid.errors.subtitle);
  assert.ok(invalid.errors.ctaLabel);
  assert.ok(invalid.errors.imageUrl);
  assert.ok(invalid.errors.sortOrder);

  const valid = validateBannerInput({
    title: 'iPhone 16 Pro',
    subtitle: 'More Power. More Possibilities.',
    description: 'Discover the latest flagship smartphone.',
    ctaLabel: 'Book Now',
    brandTag: 'Apple',
    targetBrand: 'Apple',
    imageUrl: '/src/assets/images/hero_flagship_phones_1795585104989.jpg',
    active: true,
    sortOrder: '0',
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.errors, {});
});

test('isOwnerEmail requires exact verified store owner email match', () => {
  assert.equal(isOwnerEmail('gurudevmobilestore@gmail.com', true, 'gurudevmobilestore@gmail.com'), true);
  assert.equal(isOwnerEmail('GURUDEVMOBILESTORE@GMAIL.COM', true, 'gurudevmobilestore@gmail.com'), true);
  assert.equal(isOwnerEmail('gurudevmobilestore@gmail.com', false, 'gurudevmobilestore@gmail.com'), false);
  assert.equal(isOwnerEmail('rkgemar437@gmail.com', true, 'gurudevmobilestore@gmail.com'), false);
  assert.equal(isOwnerEmail('customer@gmail.com', true, 'gurudevmobilestore@gmail.com'), false);
});

test('buildFallbackUserProfile synchronously hydrates persistent session profile from Auth user', () => {
  const customerProfile = buildFallbackUserProfile(
    {
      uid: 'cust_123',
      email: 'ritesh@gmail.com',
      displayName: 'Ritesh Kumar',
      emailVerified: true,
    },
    'gurudevmobilestore@gmail.com'
  );
  assert.deepEqual(customerProfile, {
    uid: 'cust_123',
    fullName: 'Ritesh Kumar',
    email: 'ritesh@gmail.com',
    phoneNumber: '',
    role: 'customer',
  });

  const previousOwnerNowCustomer = buildFallbackUserProfile(
    {
      uid: 'prev_owner',
      email: 'rkgemar437@gmail.com',
      displayName: 'Previous User',
      emailVerified: true,
    },
    'gurudevmobilestore@gmail.com'
  );
  assert.equal(previousOwnerNowCustomer.role, 'customer');

  const adminProfile = buildFallbackUserProfile(
    {
      uid: 'owner_1',
      email: 'gurudevmobilestore@gmail.com',
      displayName: 'Ritesh',
      emailVerified: true,
    },
    'gurudevmobilestore@gmail.com'
  );
  assert.equal(adminProfile.role, 'admin');
  assert.equal(adminProfile.fullName, 'Gurudev');

  assert.equal(
    resolveHeaderDisplayName({ ...adminProfile, fullName: 'Ritesh' }, true),
    'Gurudev'
  );
  assert.equal(resolveHeaderDisplayName(customerProfile, false), 'Ritesh Kumar');
});

function createSyntheticPhoneRgba(
  width: number,
  height: number,
  bgRgb: [number, number, number],
  bodyRgb: [number, number, number],
  screenRgb: [number, number, number]
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inOuterBody = x >= 8 && x <= width - 9 && y >= 6 && y <= height - 7;
      const inInnerScreen = x >= 11 && x <= width - 12 && y >= 9 && y <= height - 10;
      const [r, g, b] = inInnerScreen ? screenRgb : inOuterBody ? bodyRgb : bgRgb;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return data;
}

test('stripBackgroundFromImageData removes white and colored backgrounds while preserving phone and white screen details', () => {
  // Case 1: Dark phone with bright white inner screen display on pure white background
  const whiteBg = createSyntheticPhoneRgba(
    32,
    32,
    [255, 255, 255],
    [35, 38, 45],
    [255, 255, 255]
  );
  const res1 = stripBackgroundFromImageData(whiteBg, 32, 32);
  assert.equal(res1.changed, true);
  // Corner background must be transparent
  assert.equal(whiteBg[3], 0);
  // Inner pure-white screen center pixel (16, 16) must stay completely opaque and pure white!
  const centerIdx = (16 * 32 + 16) * 4;
  assert.equal(whiteBg[centerIdx], 255);
  assert.equal(whiteBg[centerIdx + 1], 255);
  assert.equal(whiteBg[centerIdx + 2], 255);
  assert.equal(whiteBg[centerIdx + 3], 255);

  // Case 2: Colored background (e.g. warm yellow/amber backdrop) around a blue phone
  const yellowBg = createSyntheticPhoneRgba(
    32,
    32,
    [245, 210, 90],
    [30, 80, 180],
    [18, 25, 42]
  );
  const res2 = stripBackgroundFromImageData(yellowBg, 32, 32);
  assert.equal(res2.changed, true);
  assert.equal(yellowBg[3], 0);
  assert.equal(yellowBg[centerIdx], 18);
  assert.equal(yellowBg[centerIdx + 1], 25);
  assert.equal(yellowBg[centerIdx + 2], 42);
  assert.equal(yellowBg[centerIdx + 3], 255);
  assert.ok(res2.foregroundBounds);
  assert.equal(res2.foregroundBounds.minX, 8);
  assert.equal(res2.foregroundBounds.maxX, 23);
});

test('parseColorList, formatColorList, and inferBrandFromPhoneName handle phone names & colors cleanly', () => {
  assert.deepEqual(
    parseColorList(' Desert Titanium , Black Titanium , desert titanium ,  '),
    ['Desert Titanium', 'Black Titanium']
  );
  assert.equal(
    formatColorList(['Blue Titanium', 'Black Titanium', 'blue titanium']),
    'Blue Titanium, Black Titanium'
  );
  assert.equal(inferBrandFromPhoneName('iPhone 17 Pro Max'), 'Apple');
  assert.equal(inferBrandFromPhoneName('Samsung Galaxy S25 Ultra'), 'Samsung');
  assert.equal(inferBrandFromPhoneName('iQOO Neo 10R'), 'iQOO');

  const invalid = validatePhoneNameEntry({
    name: 'A',
    brand: '',
    colorText: '   ',
    price: '100',
    isNew: true,
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.name);
  assert.ok(invalid.errors.brand);
  assert.ok(invalid.errors.colors);
  assert.ok(invalid.errors.price);

  const valid = validatePhoneNameEntry({
    name: 'iPhone 17 Pro',
    brand: 'Apple',
    colorText: 'Desert Titanium, Natural Titanium',
    price: '129900',
    isNew: true,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.normalizedColor, 'Desert Titanium, Natural Titanium');
});

test('countPhonesByBrand counts phone models per brand case-insensitively', () => {
  const counts = countPhonesByBrand(samplePhones, ['Apple', 'OnePlus', 'Samsung', 'Xiaomi', 'iQOO']);
  assert.equal(counts.Apple, 1);
  assert.equal(counts.OnePlus, 1);
  assert.equal(counts.Samsung, 1);
  assert.equal(counts.Xiaomi, 0);
  assert.equal(counts.iQOO, 0);
});

test('validatePhoneBrandInput validates brand name, hex accent color, and colors list', () => {
  const invalid = validatePhoneBrandInput({
    name: 'A',
    accentColor: 'not-a-hex',
    colorText: '  ',
    sortOrder: '0',
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.name);
  assert.ok(invalid.errors.accentColor);
  assert.ok(invalid.errors.colors);

  const valid = validatePhoneBrandInput({
    name: 'Apple',
    accentColor: '#111827',
    colorText: 'Blue Titanium, Black Titanium, blue titanium',
    sortOrder: '0',
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.resolvedMark, 'Apple');
  assert.equal(valid.normalizedColor, 'Blue Titanium, Black Titanium');
});

test('STORE_LOCATION and buildStoreGoogleMapsDirectionsUrl expose exact store address and Google Maps directions URL', () => {
  const fullAddress = STORE_LOCATION.addressLines.join(' ');
  assert.ok(fullAddress.includes('6J6V+777 Danish Hair Cut'));
  assert.ok(fullAddress.includes('Chorasiya Colony Road, Opposite Radhaswami Traders'));
  assert.ok(fullAddress.includes('Krishna Nagar, Santoshi Nagar, Raipur'));
  assert.ok(fullAddress.includes('Mathpurena, Chhattisgarh – 492001, India.'));

  const mapsUrl = buildStoreGoogleMapsDirectionsUrl();
  assert.equal(mapsUrl, 'https://maps.app.goo.gl/KRAp8HKRcW3hmmqU6');
});

test('BOOKING_TIME_SLOTS includes every hourly slot from 10:00 AM to 10:00 PM', () => {
  assert.deepEqual([...BOOKING_TIME_SLOTS], [
    '10:00 AM',
    '11:00 AM',
    '12:00 PM',
    '01:00 PM',
    '02:00 PM',
    '03:00 PM',
    '04:00 PM',
    '05:00 PM',
    '06:00 PM',
    '07:00 PM',
    '08:00 PM',
    '09:00 PM',
    '10:00 PM',
  ]);
});

test('validateUploadedImageFile accepts only JPEG, PNG, and WebP files up to 5 MB', () => {
  assert.equal(
    validateUploadedImageFile({ type: 'image/jpeg', size: 1024 * 500, name: 'phone.jpg' }).valid,
    true
  );
  assert.equal(
    validateUploadedImageFile({ type: 'image/png', size: MAX_IMAGE_UPLOAD_BYTES, name: 'phone.png' }).valid,
    true
  );
  assert.equal(
    validateUploadedImageFile({ type: 'image/webp', size: 2048, name: 'phone.webp' }).valid,
    true
  );

  // Reject oversized (> 5 MB)
  const tooBig = validateUploadedImageFile({
    type: 'image/jpeg',
    size: MAX_IMAGE_UPLOAD_BYTES + 1,
    name: 'huge.jpg',
  });
  assert.equal(tooBig.valid, false);
  assert.match(tooBig.error || '', /5 MB/i);

  // Reject SVG, GIF, HTML, PDF, and zero-byte files
  assert.equal(
    validateUploadedImageFile({ type: 'image/svg+xml', size: 512, name: 'xss.svg' }).valid,
    false
  );
  assert.equal(
    validateUploadedImageFile({ type: 'image/gif', size: 1024, name: 'anim.gif' }).valid,
    false
  );
  assert.equal(
    validateUploadedImageFile({ type: 'text/html', size: 256, name: 'page.html' }).valid,
    false
  );
  assert.equal(
    validateUploadedImageFile({ type: 'image/png', size: 512, name: 'disguised.svg' }).valid,
    false
  );
  assert.equal(
    validateUploadedImageFile({ type: 'image/png', size: 0, name: 'empty.png' }).valid,
    false
  );
});

test('isValidSafeImageUrl and form validators block dangerous URI schemes while allowing safe photos', () => {
  assert.equal(isValidSafeImageUrl('https://cdn.example.com/iphone.jpg'), true);
  assert.equal(isValidSafeImageUrl('/src/assets/images/phone_iphone_16_pro_1795585104988.jpg'), true);
  assert.equal(isValidSafeImageUrl('/assets/aistudio/file_0000000092a88211a97f573b77daac68_3ffdf2e3.png'), true);
  assert.equal(isValidSafeImageUrl('data:image/webp;base64,UklGRh4AAABXRUJQVlA4'), true);

  assert.equal(isValidSafeImageUrl('javascript:alert(1)'), false);
  assert.equal(isValidSafeImageUrl('http://insecure.example.com/phone.jpg'), false);
  assert.equal(isValidSafeImageUrl('data:image/svg+xml;base64,PHN2Zy8+'), false);
  assert.equal(isValidSafeImageUrl('data:text/html;base64,PGI+'), false);
  assert.equal(isValidSafeImageUrl('/src/assets/images/../../etc/passwd'), false);
  assert.equal(getSafeDisplayImageUrl('javascript:alert(1)'), '');
  assert.equal(getSafeDisplayImageUrl('blob:http://localhost:3000/abc-123'), 'blob:http://localhost:3000/abc-123');

  const xssPhoneValidation = validatePhoneInput({
    name: 'iPhone 16 Pro',
    brand: 'Apple',
    price: '119900',
    imageUrl: 'javascript:alert(document.cookie)',
    status: 'Available',
    published: true,
    featured: true,
    specs: {
      display: '6.3" OLED',
      processor: 'A18 Pro',
      ramStorage: '8GB · 256GB',
      camera: '48MP Triple',
      battery: '3582 mAh',
      os: 'iOS 18',
      color: 'Blue Titanium',
    },
  });
  assert.equal(xssPhoneValidation.valid, false);
  assert.ok(xssPhoneValidation.errors.imageUrl);

  const svgBannerValidation = validateBannerInput({
    title: 'iPhone 16 Pro',
    subtitle: 'Flagship',
    description: 'Latest model',
    ctaLabel: 'Book Now',
    brandTag: 'Apple',
    targetBrand: 'Apple',
    imageUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
    active: true,
    sortOrder: '0',
  });
  assert.equal(svgBannerValidation.valid, false);
  assert.ok(svgBannerValidation.errors.imageUrl);
});

test('Admin sign-in locks for 15 minutes after 5 failed attempts and automatically unlocks afterward', () => {
  resetAdminLockout();
  const t0 = 1_700_000_000_000;

  assert.equal(getAdminLockoutState(t0).isLocked, false);
  assert.equal(getAdminLockoutState(t0).remainingAttempts, ADMIN_MAX_FAILED_ATTEMPTS);

  for (let i = 1; i <= 4; i++) {
    const state = recordFailedAdminAttempt(t0 + i * 1000);
    assert.equal(state.isLocked, false);
    assert.equal(state.failedAttempts, i);
    assert.equal(state.remainingAttempts, ADMIN_MAX_FAILED_ATTEMPTS - i);
  }

  const fifthFailTs = t0 + 5000;
  const lockedState = recordFailedAdminAttempt(fifthFailTs);
  assert.equal(lockedState.isLocked, true);
  assert.equal(lockedState.remainingAttempts, 0);
  assert.equal(lockedState.remainingMs, ADMIN_LOCKOUT_DURATION_MS);
  assert.equal(formatLockoutRemaining(lockedState.remainingMs), '15:00');

  // Still locked 14 minutes later
  const midway = getAdminLockoutState(fifthFailTs + 14 * 60 * 1000);
  assert.equal(midway.isLocked, true);
  assert.equal(formatLockoutRemaining(midway.remainingMs), '01:00');

  // Unlocks automatically after 15 minutes
  const expired = getAdminLockoutState(fifthFailTs + ADMIN_LOCKOUT_DURATION_MS + 1);
  assert.equal(expired.isLocked, false);
  assert.equal(expired.failedAttempts, 0);
  assert.equal(expired.remainingAttempts, ADMIN_MAX_FAILED_ATTEMPTS);

  resetAdminLockout();
});

test('checkBookingRateLimit throttles rapid bursts and limits per-user bookings within 15 minutes', () => {
  clearBookingRateLimit();
  const baseTs = 1_700_000_000_000;
  const userA = 'cust_user_a';
  const userB = 'cust_user_b';

  assert.equal(checkBookingRateLimit(userA, baseTs).allowed, true);
  recordBookingAttempt(userA, baseTs);

  // Immediate retry within cooldown window is blocked
  const burstCheck = checkBookingRateLimit(userA, baseTs + 2000);
  assert.equal(burstCheck.allowed, false);
  assert.match(burstCheck.reason || '', /wait/i);

  // Different customer userB is not affected
  assert.equal(checkBookingRateLimit(userB, baseTs + 2000).allowed, true);

  // Space out remaining allowed bookings past cooldown up to MAX_BOOKINGS_PER_WINDOW
  for (let i = 1; i < MAX_BOOKINGS_PER_WINDOW; i++) {
    const ts = baseTs + i * (BOOKING_COOLDOWN_MS + 1000);
    assert.equal(checkBookingRateLimit(userA, ts).allowed, true);
    recordBookingAttempt(userA, ts);
  }

  // 6th booking inside 15-minute window is rejected
  const overWindowTs = baseTs + MAX_BOOKINGS_PER_WINDOW * (BOOKING_COOLDOWN_MS + 1000);
  const limitCheck = checkBookingRateLimit(userA, overWindowTs);
  assert.equal(limitCheck.allowed, false);
  assert.match(limitCheck.reason || '', /limit reached/i);

  // Once 15-minute window expires, bookings work again
  assert.equal(
    checkBookingRateLimit(userA, baseTs + BOOKING_RATE_WINDOW_MS + 60_000).allowed,
    true
  );

  clearBookingRateLimit();
});

test('filterCustomerUsers hides owner and legacy admin accounts while preserving real customers', () => {
  const mixedUsers: UserProfile[] = [
    {
      uid: 'owner_uid',
      fullName: 'Store Owner',
      email: 'gurudevmobilestore@gmail.com',
      phoneNumber: '9826100001',
      role: 'admin',
    },
    {
      uid: 'legacy_uid',
      fullName: 'Legacy Admin',
      email: 'RKGEMAR437@GMAIL.COM',
      phoneNumber: '9826100002',
      role: 'customer',
    },
    {
      uid: 'other_admin',
      fullName: 'Accidental Admin',
      email: 'random@example.com',
      phoneNumber: '9826100003',
      role: 'admin',
    },
    {
      uid: 'cust_1',
      fullName: 'Ritesh Kumar',
      email: 'ritesh@example.com',
      phoneNumber: '9876543210',
      role: 'customer',
    },
    {
      uid: 'cust_2',
      fullName: 'Neha Verma',
      email: 'neha@example.com',
      phoneNumber: '9811122233',
      role: 'customer',
    },
  ];

  const customersOnly = filterCustomerUsers(mixedUsers);
  assert.deepEqual(
    customersOnly.map((u) => u.uid),
    ['cust_1', 'cust_2']
  );

  const metrics = computeAdminMetrics(samplePhones, [], mixedUsers);
  assert.equal(metrics.totalUsers, 2);
});

test('filterVisibleBookingsForAdmin excludes legacy admin activity and updates booking KPI counts accurately', () => {
  const bookings: Booking[] = [
    {
      id: 'b_cust_1',
      userId: 'cust_1',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Ritesh Kumar',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-27',
      bookingTime: '11:00 AM',
      status: 'Pending',
    },
    {
      id: 'b_cust_2',
      userId: 'cust_2',
      phoneId: 'oneplus-13r',
      phoneName: 'OnePlus 13R',
      phonePrice: 69999,
      phoneImageUrl: '/img2.jpg',
      customerName: 'Ajay Sharma',
      mobileNumber: '9123456780',
      bookingDate: '2026-11-28',
      bookingTime: '02:00 PM',
      status: 'Confirm Booking',
    },
    {
      id: 'b_legacy_test',
      userId: 'legacy_uid',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Test Legacy',
      mobileNumber: '9999999999',
      bookingDate: '2026-11-27',
      bookingTime: '10:00 AM',
      status: 'Rejected',
    },
  ];

  const visible = filterVisibleBookingsForAdmin(bookings, ['legacy_uid']);
  assert.deepEqual(
    visible.map((b) => b.id),
    ['b_cust_1', 'b_cust_2']
  );

  const metrics = computeAdminMetrics(samplePhones, bookings, [], {
    excludedBookingUserIds: ['legacy_uid'],
  });
  assert.equal(metrics.totalBookings, 2);
  assert.equal(metrics.pendingBookings, 1);
  assert.equal(metrics.confirmedBookings, 1);
  assert.equal(metrics.rejectedBookings, 0);
});

test('computeAdminMetrics tracks Out of Stock and Cancelled bookings accurately', () => {
  const bookings: Booking[] = [
    {
      id: 'b_pending',
      userId: 'cust_1',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Ritesh Kumar',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-27',
      bookingTime: '11:00 AM',
      status: 'Pending',
    },
    {
      id: 'b_confirmed',
      userId: 'cust_2',
      phoneId: 'oneplus-13r',
      phoneName: 'OnePlus 13R',
      phonePrice: 69999,
      phoneImageUrl: '/img2.jpg',
      customerName: 'Ajay Sharma',
      mobileNumber: '9123456780',
      bookingDate: '2026-11-28',
      bookingTime: '02:00 PM',
      status: 'Confirm Booking',
    },
    {
      id: 'b_oos',
      userId: 'cust_3',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Neha Verma',
      mobileNumber: '9811122233',
      bookingDate: '2026-11-29',
      bookingTime: '04:00 PM',
      status: 'Out of Stock',
    },
    {
      id: 'b_cancelled',
      userId: 'cust_4',
      phoneId: 'oneplus-13r',
      phoneName: 'OnePlus 13R',
      phonePrice: 69999,
      phoneImageUrl: '/img2.jpg',
      customerName: 'Rahul Patel',
      mobileNumber: '9822233344',
      bookingDate: '2026-11-30',
      bookingTime: '06:00 PM',
      status: 'Cancelled',
    },
  ];

  const metrics = computeAdminMetrics(samplePhones, bookings, []);
  assert.equal(metrics.totalBookings, 4);
  assert.equal(metrics.pendingBookings, 1);
  assert.equal(metrics.confirmedBookings, 1);
  assert.equal(metrics.outOfStockBookings, 1);
  assert.equal(metrics.cancelledBookings, 1);
  assert.equal(metrics.rejectedBookings, 0);
});

test('parseRamAndStorage parses multi-format RAM/Storage strings cleanly', () => {
  assert.deepEqual(parseRamAndStorage('8GB RAM · 256GB NVMe'), {
    ram: '8GB RAM',
    storage: '256GB NVMe',
    combined: '8GB RAM · 256GB NVMe',
  });
  assert.deepEqual(parseRamAndStorage('12GB / 512GB'), {
    ram: '12GB',
    storage: '512GB',
    combined: '12GB / 512GB',
  });
  assert.deepEqual(parseRamAndStorage('256GB'), {
    ram: '—',
    storage: '256GB',
    combined: '256GB',
  });
  assert.deepEqual(parseRamAndStorage('   '), {
    ram: '—',
    storage: '—',
    combined: '—',
  });
});

test('resolveBookingDetails merges booking snapshot fields and falls back to catalog & user lookup for legacy bookings', () => {
  const users: UserProfile[] = [
    {
      uid: 'cust_1',
      fullName: 'Ritesh Account',
      email: 'ritesh@example.com',
      phoneNumber: '9876543210',
      role: 'customer',
    },
  ];

  const snapshotBooking: Booking = {
    id: 'b_snap',
    userId: 'cust_1',
    phoneId: 'iphone-16-pro',
    phoneName: 'iPhone 16 Pro',
    phonePrice: 119900,
    phoneImageUrl: '/snap.jpg',
    phoneBrand: 'Apple',
    phoneRamStorage: '8GB RAM · 512GB NVMe',
    phoneColor: 'Black Titanium',
    customerName: 'Ritesh Kumar',
    mobileNumber: '9876543210',
    bookingDate: '2026-11-27',
    bookingTime: '05:00 PM',
    status: 'Pending',
  };

  const resolvedSnapshot = resolveBookingDetails(snapshotBooking, samplePhones, users);
  assert.equal(resolvedSnapshot.brand, 'Apple');
  assert.equal(resolvedSnapshot.ram, '8GB RAM');
  assert.equal(resolvedSnapshot.storage, '512GB NVMe');
  assert.equal(resolvedSnapshot.color, 'Black Titanium');
  assert.equal(resolvedSnapshot.imageUrl, '/snap.jpg');
  assert.equal(resolvedSnapshot.accountName, 'Ritesh Account');
  assert.equal(resolvedSnapshot.accountEmail, 'ritesh@example.com');

  const legacyBooking: Booking = {
    id: 'b_legacy',
    userId: 'unknown_user',
    phoneId: 'oneplus-13r',
    phoneName: 'OnePlus 13R',
    phonePrice: 69999,
    phoneImageUrl: '',
    customerName: 'Vikram Singh',
    mobileNumber: '9988776655',
    bookingDate: '2026-11-28',
    bookingTime: '11:00 AM',
    status: 'Out of Stock',
  };

  const resolvedLegacy = resolveBookingDetails(legacyBooking, samplePhones, users);
  assert.equal(resolvedLegacy.brand, 'OnePlus');
  assert.equal(resolvedLegacy.ram, '12GB RAM');
  assert.equal(resolvedLegacy.storage, '256GB UFS 4.0');
  assert.equal(resolvedLegacy.color, 'Astral Emerald');
  assert.equal(resolvedLegacy.imageUrl, '/src/assets/images/phone_oneplus_13r_1795585106041.jpg');
  assert.equal(resolvedLegacy.accountName, 'Vikram Singh');
  assert.equal(resolvedLegacy.accountEmail, '');
  assert.equal(resolvedLegacy.fullSpecs.ram, '12GB RAM');
  assert.equal(resolvedLegacy.fullSpecs.storage, '256GB UFS 4.0');
  assert.equal(resolvedLegacy.fullSpecs.display, '6.78" LTPO AMOLED 120Hz');
  assert.equal(resolvedLegacy.fullSpecs.processor, 'Snapdragon 8 Gen 3');
  assert.equal(resolvedLegacy.fullSpecs.rearCamera, '50MP Sony LYT-700 + 50MP Telephoto + 8MP Ultra Wide');
  assert.equal(resolvedLegacy.fullSpecs.frontCamera, 'N/A');
  assert.equal(resolvedLegacy.fullSpecs.network, 'N/A');
  assert.equal(resolvedLegacy.fullSpecs.fingerprintSensor, 'N/A');
  assert.equal(resolvedLegacy.fullSpecs.waterDustResistance, 'N/A');
  assert.equal(resolvedLegacy.fullSpecs.otherFeatures, 'N/A');
});

test('parseCameraSpecs and fullSpecs extract real optional product specs without inventing missing values', () => {
  assert.deepEqual(
    parseCameraSpecs('50MP (OIS) + 8MP | 16MP Selfie'),
    { rearCamera: '50MP (OIS) + 8MP', frontCamera: '16MP Selfie' }
  );
  assert.deepEqual(
    parseCameraSpecs('50MP + 48MP', '10.5MP Selfie'),
    { rearCamera: '50MP + 48MP', frontCamera: '10.5MP Selfie' }
  );
  assert.deepEqual(
    parseCameraSpecs('48MP Fusion + 48MP Ultra Wide'),
    { rearCamera: '48MP Fusion + 48MP Ultra Wide', frontCamera: 'N/A' }
  );
  assert.deepEqual(
    parseCameraSpecs(''),
    { rearCamera: 'N/A', frontCamera: 'N/A' }
  );

  const enrichedPhone: Phone = {
    id: 'iqoo-neo-10r',
    name: 'iQOO Neo 10R 5G',
    brand: 'iQOO',
    price: 31000,
    imageUrl: '/img.jpg',
    status: 'Available',
    published: true,
    featured: true,
    specs: {
      display: '6.78" AMOLED, 1.5K Resolution, 144Hz Refresh Rate',
      processor: 'Snapdragon 8s Gen 3',
      ramStorage: '8GB · 128GB / 256GB',
      camera: '50MP (OIS) + 8MP',
      frontCamera: '16MP Selfie',
      battery: '6400mAh, 80W Fast Charging',
      network: '5G, 4G VoLTE',
      os: 'Android 15, Funtouch OS',
      color: 'Inferno Red, Titanium Chrome',
      fingerprintSensor: 'In-Display Fingerprint',
      waterDustResistance: 'IP64 Dust & Water Resistance',
      otherFeatures: 'Stereo Speakers, IR Blaster',
    },
  };

  const booking: Booking = {
    id: 'bk_1',
    userId: 'u1',
    phoneId: 'iqoo-neo-10r',
    phoneName: 'iQOO Neo 10R 5G',
    phonePrice: 31000,
    phoneImageUrl: '/img.jpg',
    customerName: 'Ritesh',
    mobileNumber: '6268513185',
    bookingDate: '2026-11-28',
    bookingTime: '11:00 AM',
    status: 'Pending',
  };

  const resolved = resolveBookingDetails(booking, [enrichedPhone], []);
  assert.deepEqual(resolved.fullSpecs, {
    brand: 'iQOO',
    model: 'iQOO Neo 10R 5G',
    ram: '8GB',
    storage: '128GB / 256GB',
    color: 'Inferno Red, Titanium Chrome',
    display: '6.78" AMOLED, 1.5K Resolution, 144Hz Refresh Rate',
    processor: 'Snapdragon 8s Gen 3',
    rearCamera: '50MP (OIS) + 8MP',
    frontCamera: '16MP Selfie',
    battery: '6400mAh, 80W Fast Charging',
    network: '5G, 4G VoLTE',
    os: 'Android 15, Funtouch OS',
    fingerprintSensor: 'In-Display Fingerprint',
    waterDustResistance: 'IP64 Dust & Water Resistance',
    otherFeatures: 'Stereo Speakers, IR Blaster',
  });

  // Unmatched deleted catalog phone falls back strictly to N/A for unavailable specs
  const orphanedBooking: Booking = {
    id: 'bk_orphan',
    userId: 'u2',
    phoneId: 'deleted-phone',
    phoneName: 'Redmi Note 14',
    phonePrice: 18999,
    phoneImageUrl: '/img.jpg',
    customerName: 'Ajay',
    mobileNumber: '9876543210',
    bookingDate: '2026-11-29',
    bookingTime: '02:00 PM',
    status: 'Pending',
  };

  const resolvedOrphan = resolveBookingDetails(orphanedBooking, [enrichedPhone], []);
  assert.equal(resolvedOrphan.fullSpecs.brand, 'Redmi');
  assert.equal(resolvedOrphan.fullSpecs.ram, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.storage, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.display, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.processor, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.rearCamera, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.frontCamera, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.battery, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.network, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.os, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.fingerprintSensor, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.waterDustResistance, 'N/A');
  assert.equal(resolvedOrphan.fullSpecs.otherFeatures, 'N/A');
});

test('isBookingBeforeCutoff and filterBookingsByCutoff remove old pre-reset bookings while preserving all future bookings', () => {
  const cutoffMs = 1_795_868_515_000;

  // Before cutoff -> removed
  assert.equal(isBookingBeforeCutoff(cutoffMs - 1, cutoffMs), true);
  assert.equal(isBookingBeforeCutoff(0, cutoffMs), true);
  assert.equal(isBookingBeforeCutoff(undefined, cutoffMs), true);

  // At or after cutoff -> preserved forever
  assert.equal(isBookingBeforeCutoff(cutoffMs, cutoffMs), false);
  assert.equal(isBookingBeforeCutoff(cutoffMs + 5000, cutoffMs), false);

  // Unresolved cutoff -> do not filter anything
  assert.equal(isBookingBeforeCutoff(cutoffMs - 1000, null), false);

  const mixedBookings: Booking[] = [
    {
      id: 'bk_old_1',
      userId: 'u1',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'Old Customer',
      mobileNumber: '9876543210',
      bookingDate: '2026-11-27',
      bookingTime: '11:00 AM',
      status: 'Confirm Booking',
      createdAtMs: cutoffMs - 86_400_000,
    },
    {
      id: 'bk_new_1',
      userId: 'u1',
      phoneId: 'iphone-16-pro',
      phoneName: 'iPhone 16 Pro',
      phonePrice: 119900,
      phoneImageUrl: '/img.jpg',
      customerName: 'New Customer',
      mobileNumber: '9876543211',
      bookingDate: '2026-11-29',
      bookingTime: '02:00 PM',
      status: 'Pending',
      createdAtMs: cutoffMs + 1000,
    },
  ];

  const filtered = filterBookingsByCutoff(mixedBookings, cutoffMs);
  assert.deepEqual(
    filtered.map((b) => b.id),
    ['bk_new_1']
  );
});

test('formatReadableBookingDate formats YYYY-MM-DD cleanly for booking slips', () => {
  assert.equal(formatReadableBookingDate('2026-11-30'), '30 Nov 2026');
  assert.equal(formatReadableBookingDate('2026-01-05'), '5 Jan 2026');
  assert.equal(formatReadableBookingDate('invalid-date'), 'invalid-date');
});

test('matchesBookingSearch matches normalized mobile numbers, customer names, and phone models', () => {
  const sampleBooking: Booking = {
    id: 'bk_search_1',
    userId: 'u_rahul',
    phoneId: 'iphone-16-pro',
    phoneName: 'iPhone 16 Pro',
    phonePrice: 119900,
    phoneImageUrl: '/src/assets/images/phone_iphone_16_pro_1795585104988.jpg',
    customerName: 'Rahul Sharma',
    mobileNumber: '+91 98765 43210',
    bookingDate: '2026-11-30',
    bookingTime: '02:00 PM',
    status: 'Confirm Booking',
  };
  const details = resolveBookingDetails(sampleBooking, samplePhones, []);

  assert.equal(matchesBookingSearch(sampleBooking, details, '9876543210'), true);
  assert.equal(matchesBookingSearch(sampleBooking, details, '98765 43210'), true);
  assert.equal(matchesBookingSearch(sampleBooking, details, 'Rahul'), true);
  assert.equal(matchesBookingSearch(sampleBooking, details, 'iPhone 16'), true);
  assert.equal(matchesBookingSearch(sampleBooking, details, 'Desert Titanium'), true);
  assert.equal(matchesBookingSearch(sampleBooking, details, '9999999999'), false);
});

