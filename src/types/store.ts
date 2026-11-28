export type PhoneAvailability = 'Available' | 'Out of Stock';

export type BookingStatus = 'Pending' | 'Confirm Booking' | 'Out of Stock' | 'Rejected' | 'Cancelled';

export type UserRole = 'customer' | 'admin';

export interface PhoneSpecs {
  display: string;
  processor: string;
  ramStorage: string;
  camera: string;
  frontCamera?: string;
  battery: string;
  network?: string;
  os: string;
  color: string;
  fingerprintSensor?: string;
  waterDustResistance?: string;
  otherFeatures?: string;
}

export interface Phone {
  id: string;
  name: string;
  brand: string;
  price: number;
  imageUrl: string;
  status: PhoneAvailability;
  published: boolean;
  featured: boolean;
  specs: PhoneSpecs;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface Banner {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  ctaLabel: string;
  brandTag: string;
  targetBrand: string;
  imageUrl: string;
  active: boolean;
  sortOrder: number;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface BannerFormInput {
  title: string;
  subtitle: string;
  description: string;
  ctaLabel: string;
  brandTag: string;
  targetBrand: string;
  imageUrl: string;
  active: boolean;
  sortOrder: string;
}

export interface Booking {
  id: string;
  userId: string;
  phoneId: string;
  phoneName: string;
  phonePrice: number;
  phoneImageUrl: string;
  phoneBrand?: string;
  phoneRamStorage?: string;
  phoneColor?: string;
  customerName: string;
  mobileNumber: string;
  bookingDate: string;
  bookingTime: string;
  status: BookingStatus;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface UserProfile {
  uid: string;
  fullName: string;
  email: string;
  phoneNumber: string;
  role: UserRole;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface BookingFormInput {
  customerName: string;
  mobileNumber: string;
  bookingDate: string;
  bookingTime: string;
}

export interface PhoneFormInput {
  name: string;
  brand: string;
  price: string;
  imageUrl: string;
  status: PhoneAvailability;
  published: boolean;
  featured: boolean;
  specs: PhoneSpecs;
}

export interface PhoneBrand {
  id: string;
  name: string;
  mark: string;
  accentColor: string;
  colors: string;
  active: boolean;
  sortOrder: number;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface PhoneBrandFormInput {
  name: string;
  mark: string;
  accentColor: string;
  colors: string;
  sortOrder: string;
}

