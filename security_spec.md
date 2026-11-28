# Firestore Security Specification (Phase 0: Payload-First Security TDD)

## 1. Data Invariants

1. **Identity Integrity (`users/{userId}`)**: A user profile can only be created or updated by the authenticated user whose `uid` matches `{userId}` (or an Admin). Non-admin users can only register with `role: "customer"` and can never escalate their own `role` to `"admin"`.
2. **PII Isolation (`users/{userId}`, `bookings/{bookingId}`)**: Customer email, mobile number, and booking history are strictly restricted to the owning `userId` or a verified Admin. Blanket `isSignedIn()` reads and unguarded `allow list` queries are forbidden.
3. **Catalog Authority (`phones/{phoneId}`)**: Only verified Admins may create, update, publish, unpublish, mark Out of Stock, or delete phones. Public/customer reads on `phones` are restricted to `published == true`.
4. **Booking Integrity (`bookings/{bookingId}`)**:
   - A booking cannot exist without an existing, published, `Available` phone document at `/phones/{phoneId}` (or one of the exact unseeded default phone ID/name/price tuples).
   - Submitted `phoneName` and `phonePrice` MUST match the authoritative server catalog document so price/model tampering is rejected.
   - A booking on creation MUST have `userId == request.auth.uid`, `status == "Pending"`, and `createdAt == request.time`.
   - Customers may ONLY transition their own booking from `"Pending"` or `"Confirm Booking"` to `"Cancelled"`, modifying only `["status", "updatedAt"]`.
   - Terminal statuses (`"Rejected"`, `"Cancelled"`) cannot be modified by non-admins.
   - Only verified Admins may set a booking status to `"Confirm Booking"`, `"Out of Stock"`, or `"Rejected"`.
5. **Email Spoofing & Unverified Access**: Admin privileges require `request.auth.token.email_verified == true` and case-insensitive match on `gurudevmobilestore@gmail.com`. Standard writes require `request.auth.token.email_verified == true`.
6. **Temporal Integrity & Safe Media URLs**: All `createdAt` and `updatedAt` fields must equal `request.time`; `createdAt`, `uid`, `userId`, `id`, and `phoneId` are immutable after creation; all `imageUrl`/`phoneImageUrl` fields must use safe `https://`, local `/assets/` / `/src/assets/`, or raster `data:image/(png|jpeg|webp);base64,...` formats.

## 2. The "Dirty Dozen" Attack Payloads

1. **Self-Role Escalation**: Customer creates `/users/user123` with `{ role: "admin" }`. -> `PERMISSION_DENIED`
2. **Profile Role Tampering**: Customer updates `/users/user123` changing `role` from `"customer"` to `"admin"`. -> `PERMISSION_DENIED`
3. **PII Cross-User Read**: Customer A calls `get(/users/customerB)` or `get(/bookings/bookingOfB)`. -> `PERMISSION_DENIED`
4. **Unguarded List Scraping**: Customer A runs `getDocs(collection(db, "bookings"))` without `where("userId", "==", customerA.uid)`. -> `PERMISSION_DENIED`
5. **Shadow / Ghost Field Injection**: Customer creates booking with extra field `{ isAdminApproved: true }`. -> `PERMISSION_DENIED`
6. **Self-Confirming Booking**: Customer creates booking with `{ status: "Confirm Booking" }`. -> `PERMISSION_DENIED`
7. **Orphaned / Out-of-Stock / Price-Tampered Phone Booking**: Customer creates booking referencing a non-existent / `"Out of Stock"` / unpublished `phoneId`, or alters `phonePrice` / `phoneName` away from the catalog value. -> `PERMISSION_DENIED`
8. **Customer Confirming Own Booking**: Customer updates their `"Pending"` booking to `{ status: "Confirm Booking" }`. -> `PERMISSION_DENIED`
9. **Terminal State Resurrection**: Customer updates a `"Rejected"` or `"Cancelled"` booking back to `"Pending"`. -> `PERMISSION_DENIED`
10. **Non-Admin Phone Mutation & Unsafe Image URL**: Customer attempts to add/edit `/phones/{phoneId}` or Admin attempts to save `javascript:` / `data:image/svg+xml` URLs. -> `PERMISSION_DENIED`
11. **Timestamp Forgery & ID Poisoning**: Attacker creates booking with client-forged `createdAt` or 1.5KB invalid `bookingId`. -> `PERMISSION_DENIED`
12. **Unverified Admin Email Spoof**: User with `email: "gurudevmobilestore@gmail.com"` and `email_verified: false` attempts admin read/write. -> `PERMISSION_DENIED`
