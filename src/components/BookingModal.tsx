import React, { useEffect, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Phone as PhoneIcon,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { Booking, BookingFormInput, Phone, UserProfile } from '../types/store';
import {
  BOOKING_TIME_SLOTS,
  formatDisplayDate,
  formatINR,
  getTodayIsoDate,
  validateBookingInput,
} from '../utils/bookingLogic';
import { formatFirestoreUiError } from '../services/firebase';
import { PhoneStudioImage } from './PhoneStudioImage';

interface BookingModalProps {
  phone: Phone | null;
  userProfile: UserProfile | null;
  emailVerified: boolean;
  hasRemoteCatalog: boolean;
  onClose: () => void;
  onBackToHome?: () => void;
  onSubmitBooking: (phone: Phone, form: BookingFormInput) => Promise<Booking>;
  onViewMyBookings: () => void;
  onOpenGoogleAuth?: () => void;
}

export const BookingModal: React.FC<BookingModalProps> = ({
  phone,
  userProfile,
  emailVerified,
  hasRemoteCatalog,
  onClose,
  onBackToHome,
  onSubmitBooking,
  onViewMyBookings,
  onOpenGoogleAuth,
}) => {
  const [customerName, setCustomerName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [bookingDate, setBookingDate] = useState('');
  const [bookingTime, setBookingTime] = useState('');
  const [errors, setErrors] = useState<Partial<Record<keyof BookingFormInput, string>>>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);
  const modalContainerRef = React.useRef<HTMLDivElement | null>(null);

  const phoneId = phone?.id ?? null;

  const resetFormFields = () => {
    setCustomerName('');
    setMobileNumber('');
    setBookingDate('');
    setBookingTime('');
    setErrors({});
    setSubmitError('');
  };

  // Always start with completely empty fields whenever the modal opens, closes, or switches phones
  useEffect(() => {
    resetFormFields();
    setConfirmedBooking(null);
  }, [phoneId]);

  if (!phone) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');

    if (!emailVerified) {
      setSubmitError(
        'Please sign in with your verified Google account before confirming a booking.'
      );
      return;
    }

    const formInput: BookingFormInput = {
      customerName,
      mobileNumber,
      bookingDate,
      bookingTime,
    };

    const validation = validateBookingInput(formInput);
    if (!validation.valid) {
      setErrors(validation.errors);
      return;
    }

    setErrors({});
    setSubmitting(true);
    try {
      const created = await onSubmitBooking(phone, formInput);
      resetFormFields();
      setConfirmedBooking(created);
      modalContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
        setSubmitError(
          hasRemoteCatalog
            ? 'Your account could not complete this booking. Please ensure you are signed in with Google and the selected phone is Available.'
            : 'Booking could not be saved right now. Please sign in with a verified Google account or ask the store owner to publish inventory.'
        );
      } else {
        setSubmitError(formatFirestoreUiError(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-modal-title"
    >
      <div
        ref={modalContainerRef}
        className={`relative w-full ${
          confirmedBooking ? 'max-w-xl' : 'max-w-2xl'
        } bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden max-h-[92vh] flex flex-col`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close booking dialog"
          className="absolute top-4 right-4 w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors z-10"
        >
          <X className="w-4 h-4" />
        </button>

        {confirmedBooking ? (
          /* Booking Request Successful Confirmation View */
          <div
            data-testid="booking-success-card"
            className="px-6 py-8 sm:px-9 sm:py-9 text-center overflow-y-auto space-y-5"
          >
            <div className="w-16 h-16 rounded-full bg-[#10B981] text-white flex items-center justify-center mx-auto shadow-md shadow-emerald-500/20">
              <Check className="w-8 h-8 stroke-[2.75]" />
            </div>

            <div>
              <h2
                id="booking-modal-title"
                className="font-display text-2xl sm:text-[26px] font-bold text-[#059669] leading-tight"
              >
                Booking Request Successful!
              </h2>
              <p className="text-sm text-slate-600 mt-1.5">
                Your booking request has been submitted successfully. Please wait for admin approval.
              </p>
            </div>

            <div className="bg-[#F4F7FC] border border-slate-200/80 rounded-2xl p-4 sm:p-5 text-left">
              <h3 className="font-display text-base font-bold text-slate-900 text-center mb-4">
                Booking Details
              </h3>

              <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-5">
                <PhoneStudioImage
                  src={confirmedBooking.phoneImageUrl}
                  alt={confirmedBooking.phoneName}
                  containerClassName="w-24 h-24 rounded-2xl bg-white border border-slate-200/70 p-2 shrink-0"
                  iconSizeClass="w-8 h-8"
                  showFallbackTitle={false}
                />

                <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-x-7 gap-y-3 text-sm w-full">
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Phone</span>
                    <span className="font-semibold text-slate-900 block leading-snug">
                      {confirmedBooking.phoneName}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Date</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums block leading-snug">
                      {formatDisplayDate(confirmedBooking.bookingDate)}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Name</span>
                    <span className="font-semibold text-slate-900 block leading-snug">
                      {confirmedBooking.customerName}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Time</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums block leading-snug">
                      {confirmedBooking.bookingTime}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Mobile</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums block leading-snug">
                      {confirmedBooking.mobileNumber}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-slate-500 block leading-snug">Status</span>
                    <span className="inline-flex items-center px-2.5 py-0.5 mt-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-700 text-xs font-semibold">
                      {confirmedBooking.status}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onViewMyBookings();
                }}
                className="w-full sm:w-auto px-6 py-2.5 rounded-full bg-[#0057FF] hover:bg-blue-700 text-white text-sm font-semibold shadow-sm transition-colors whitespace-nowrap"
              >
                View My Bookings
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onBackToHome) {
                    onBackToHome();
                  } else {
                    onClose();
                  }
                }}
                className="w-full sm:w-auto px-6 py-2.5 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors whitespace-nowrap"
              >
                Back to Home
              </button>
            </div>
          </div>
        ) : (
          /* Book Your Mobile Form View */
          <div className="overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 bg-blue-50/70 flex items-center gap-2.5">
              <Calendar className="w-5 h-5 text-blue-600" aria-hidden="true" />
              <h2
                id="booking-modal-title"
                className="font-display text-xl font-bold text-blue-950"
              >
                Book Your Mobile
              </h2>
            </div>

            <div className="p-6 grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
              {/* Left Phone Summary */}
              <div className="md:col-span-5 bg-slate-50 rounded-2xl border border-slate-200/80 p-4 space-y-3">
                <PhoneStudioImage
                  src={phone.imageUrl}
                  alt={phone.name}
                  containerClassName="aspect-[4/3] rounded-xl p-3"
                  iconSizeClass="w-10 h-10"
                />
                <div>
                  <h3 className="font-display font-bold text-base text-slate-900">
                    {phone.name}
                  </h3>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span className="font-mono font-bold text-lg text-slate-900 tabular-nums">
                      {formatINR(phone.price)}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold">
                      <CheckCircle2 className="w-3 h-3" />
                      {phone.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-2">
                    Reserve now and pay in person at Gurudev Mobile Store. No online payment required.
                  </p>
                </div>
              </div>

              {/* Right Form */}
              <form
                onSubmit={handleSubmit}
                autoComplete="off"
                className="md:col-span-7 space-y-3.5"
                noValidate
              >
                <p className="text-xs font-semibold text-blue-900">
                  Fill in the booking details
                </p>

                {submitError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium space-y-2"
                  >
                    <p>{submitError}</p>
                    {!emailVerified && onOpenGoogleAuth && (
                      <button
                        type="button"
                        onClick={onOpenGoogleAuth}
                        className="inline-flex items-center px-3 py-1.5 rounded-lg bg-red-700 text-white font-semibold hover:bg-red-800 transition-colors"
                      >
                        Sign in with Google
                      </button>
                    )}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="booking-name"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Your Name *
                  </label>
                  <div className="relative">
                    <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="booking-name"
                      type="text"
                      autoComplete="off"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Enter your full name"
                      className={`w-full pl-10 pr-4 py-2.5 rounded-xl border text-sm text-slate-900 focus:outline-none focus:ring-2 ${
                        errors.customerName
                          ? 'border-red-400 focus:ring-red-500/20'
                          : 'border-slate-300 focus:border-blue-600 focus:ring-blue-600/20'
                      }`}
                      required
                    />
                  </div>
                  {errors.customerName && (
                    <p className="text-xs text-red-600 mt-1">{errors.customerName}</p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="booking-mobile"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Mobile Number *
                  </label>
                  <div className="relative">
                    <PhoneIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="booking-mobile"
                      type="tel"
                      autoComplete="off"
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value)}
                      placeholder="e.g. 9876543210"
                      className={`w-full pl-10 pr-4 py-2.5 rounded-xl border text-sm text-slate-900 focus:outline-none focus:ring-2 ${
                        errors.mobileNumber
                          ? 'border-red-400 focus:ring-red-500/20'
                          : 'border-slate-300 focus:border-blue-600 focus:ring-blue-600/20'
                      }`}
                      required
                    />
                  </div>
                  {errors.mobileNumber && (
                    <p className="text-xs text-red-600 mt-1">{errors.mobileNumber}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="booking-date"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Select Date *
                    </label>
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="booking-date"
                        type="date"
                        min={getTodayIsoDate()}
                        value={bookingDate}
                        onChange={(e) => setBookingDate(e.target.value)}
                        className={`w-full pl-10 pr-3 py-2.5 rounded-xl border text-sm text-slate-900 font-mono focus:outline-none focus:ring-2 ${
                          errors.bookingDate
                            ? 'border-red-400 focus:ring-red-500/20'
                            : 'border-slate-300 focus:border-blue-600 focus:ring-blue-600/20'
                        }`}
                        required
                      />
                    </div>
                    {errors.bookingDate && (
                      <p className="text-xs text-red-600 mt-1">{errors.bookingDate}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="booking-time"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Select Time *
                    </label>
                    <div className="relative">
                      <Clock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <select
                        id="booking-time"
                        autoComplete="off"
                        value={bookingTime}
                        onChange={(e) => setBookingTime(e.target.value)}
                        className={`w-full pl-10 pr-3 py-2.5 rounded-xl border text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 ${
                          errors.bookingTime
                            ? 'border-red-400 focus:ring-red-500/20'
                            : 'border-slate-300 focus:border-blue-600 focus:ring-blue-600/20'
                        }`}
                        required
                      >
                        <option value="">Select time</option>
                        {BOOKING_TIME_SLOTS.map((slot) => (
                          <option key={slot} value={slot}>
                            {slot}
                          </option>
                        ))}
                      </select>
                    </div>
                    {errors.bookingTime && (
                      <p className="text-xs text-red-600 mt-1">{errors.bookingTime}</p>
                    )}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full mt-2 py-3 px-5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-sm transition-colors disabled:opacity-60"
                >
                  {submitting ? 'Confirming Booking...' : 'Confirm Booking'}
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
