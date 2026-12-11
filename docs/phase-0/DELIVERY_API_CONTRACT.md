# DELIVERY API Contract — Proposed v1

**Status:** Proposed for Phase 0 approval. **No endpoint in this document exists today.**  
**Scope:** DELIVERY (`delivery-231a0`) only. NOMAD is not read, written or modified by this contract.  
**Related documents:** `PHASE_0_SECURITY_REVIEW.md`, `DELIVERY_IMPLEMENTATION_ROADMAP.md`.

**Existing backend status:** an untracked `delivery_app/backend` scaffold contains only pure domain helpers (`src/domain/delivery.ts`) and has no HTTP entrypoint, routes, authentication, Firestore access, deployment artifact or tests. It is not an existing API and must not be treated as approved. The contract below supersedes its incomplete assumptions.

---

## 1. Contract conventions

| Item | Decision |
|---|---|
| Base URL | `https://<delivery-api-host>/v1` (host to be provisioned in DELIVERY) |
| Transport | HTTPS only, JSON (`application/json`) |
| Authentication | `Authorization: Bearer <Firebase ID token>` for Partner/Admin; internal service identity for scheduled jobs |
| Caller identity | Derived only from the verified token; never from request body fields |
| Time format | ISO 8601 UTC with milliseconds |
| IDs | Opaque server-generated UUIDs; display IDs are separate and never used for authorization |
| Money | Integer paise in API payloads; UI may format rupees |
| Idempotency | `Idempotency-Key` header on all mutating POST/PATCH/PUT requests |
| Concurrency | `If-Match: <version>` on updates; server returns `412` on stale version |
| Pagination | Cursor-based: `?limit=50&cursor=...`; response includes `nextCursor` |
| Error envelope | `{ "error": { "code", "message", "details", "requestId", "retryable" } }` |
| CORS | Explicit allow-list for Admin and Partner origins; no wildcard in production |
| Sensitive responses | `Cache-Control: no-store`; never log request bodies containing codes or PII |

All endpoints are newly proposed. The existing Admin REST writes and Partner Firestore SDK writes are **not** the contract; they are legacy behavior to be retired.

---

## 2. Authentication and authorization model

### 2.1 Partner authentication

- Partner signs in through Firebase Authentication in the DELIVERY project (`delivery-231a0`).
- The API verifies the Firebase ID token signature, issuer, audience (`delivery-231a0`), expiry and revocation.
- The Partner profile must exist in `partners/{uid}`.
- `applicationStatus` must be `approved` and account `status` must be `active` for job operations.
- `pending`, `paused`, `suspended`, `rejected` or missing records receive `403 PARTNER_NOT_APPROVED` / `403 ACCOUNT_PAUSED`.
- No password, OTP or session token is issued by this API; Firebase Auth owns authentication.

### 2.2 Admin authorization

- Admin signs in through Firebase Authentication in DELIVERY.
- Admin authorization is enforced from Firebase custom claims, not email strings and not a hard-coded UID.
- Recommended claims:
  - `deliveryAdmin: true`
  - `permissions: ["delivery.jobs.read", "delivery.jobs.create", "delivery.jobs.assign", "delivery.jobs.cancel", "partners.read", "partners.kyc.review", "partners.status.manage", "delivery.codes.issue"]`
- Backend checks both role and specific permission per endpoint. Default deny for missing claims.
- The existing hard-coded rules UID (`delivery_app/firestore.rules:11-15`) must not be carried into the backend.

### 2.3 Buyer authentication (Phase 2 only)

- No Buyer API is included in the first release.
- Future claim flow uses a DELIVERY-issued one-time claim token delivered out-of-band; it is not a NOMAD order proof.
- A NOMAD Firebase ID token may be accepted as an identity factor only after explicit cross-project trust approval; it does not prove order ownership.
- Never accept `buyerId`, `buyerPhone` or `orderId` from NOMAD as sufficient authorization.

### 2.4 Internal service authorization

- Scheduled/internal endpoints require an OIDC service identity or a signed Cloud Tasks request from the DELIVERY backend.
- They are not publicly callable and are not available to Admin or Partner clients.

---

## 3. Domain model and status machine

### 3.1 Records (proposed DELIVERY collections)

| Collection | Purpose | Sensitive fields |
|---|---|---|
| `partners/{uid}` | Partner account, approval, availability, capacity | phone, email, service areas |
| `partner_documents/{uid}` | KYC document metadata and review state | document numbers, file paths |
| `kyc_reviews/{reviewId}` | Immutable admin KYC decisions | reviewer, reason |
| `delivery_jobs/{jobId}` | Authoritative job, provenance, code metadata | buyer PII, code hash (never plaintext) |
| `delivery_offers/{offerId}` | Offer lifecycle to one partner | partner UID, expiry |
| `delivery_assignments/{assignmentId}` | Accepted assignment history | partner UID, timestamps |
| `delivery_events/{eventId}` | Append-only job audit trail | actor, transitions |
| `delivery_code_attempts/{attemptId}` | Verification attempts and locks | IP/device hashes, result |
| `delivery_verification_tokens/{tokenId}` | Short-lived one-time completion tokens (hashed) | token hash, expiry |
| `idempotency_keys/{keyHash}` | Mutation replay protection | request hash, response |
| `audit_logs/{auditId}` | Admin/security audit | actor, action, target |
| `buyer_claims/{claimId}` | Phase 2 buyer claim sessions | phone hash, claim token hash |

### 3.2 Job statuses

```text
DRAFT
  -> READY_FOR_ASSIGNMENT
  -> OFFERED
  -> ACCEPTED
  -> PICKUP_ARRIVED
  -> PICKED_UP
  -> IN_TRANSIT
  -> DROP_ARRIVED
  -> DELIVERED

Any non-terminal state -> CANCELLED (Admin only in first release)
```

- `DRAFT` is optional; the default create status is `READY_FOR_ASSIGNMENT`.
- `OFFERED` means at least one offer is published; the job is not yet assigned.
- `ACCEPTED` means an assignment is active.
- `DELIVERED` and `CANCELLED` are terminal. A delivered job is immutable except audit records.
- Multiple concurrent assignments per partner are allowed up to `maxActiveJobs`; each job has its own state.

### 3.3 Offer statuses

```text
DRAFT -> PUBLISHED -> ACCEPTED
                  -> REJECTED
                  -> EXPIRED
                  -> WITHDRAWN
```

Acceptance is atomic with assignment creation. A rejected/expired/withdrawn offer returns the job to `READY_FOR_ASSIGNMENT`.

### 3.4 Assignment statuses

`ACTIVE -> COMPLETED | RELEASED | CANCELLED`

- `RELEASED` is used for reassignment before pickup.
- A withdrawn unaccepted offer does not create an assignment.
- Reassignment after pickup is not allowed in the first release; use Admin cancellation/incident flow.

### 3.5 Delivery code model

- Code is a property of the **job**, not the assignment.
- Reassignment preserves the job code/version unless the Admin explicitly rotates it.
- Code fields returned to Admin: `issued`, `version`, `issuedAt`, `expiresAt`, `consumedAt`, `attemptsRemaining`, `lockedUntil`.
- Code plaintext is returned only by the issue/rotate endpoint, once. It is never returned by `GET` endpoints.

---

## 4. Shared schemas

### 4.1 Error envelope

```json
{
  "error": {
    "code": "INVALID_TRANSITION",
    "message": "The job is not in a state that allows this operation.",
    "details": { "currentStatus": "ACCEPTED" },
    "requestId": "req_...",
    "retryable": false
  }
}
```

### 4.2 Partner summary

```json
{
  "id": "partner_uuid",
  "uid": "firebase_uid",
  "fullName": "Partner Name",
  "phoneMasked": "+91 ••••• 4321",
  "email": "partner@example.com",
  "city": "Kolkata",
  "vehicleType": "bike",
  "serviceAreas": ["New Town", "Salt Lake"],
  "status": "active",
  "applicationStatus": "approved",
  "kycStatus": "approved",
  "availability": "available",
  "activeJobs": 1,
  "maxActiveJobs": 3,
  "version": 7
}
```

### 4.3 Job summary/detail

```json
{
  "id": "job_uuid",
  "displayId": "DLV-9001",
  "sourceType": "grocery",
  "externalReference": {
    "system": "manual",
    "displayId": "GRC-ORD-20261210-00042",
    "trust": "untrusted"
  },
  "provenance": {
    "orderData": "operator_entered",
    "operatorVerification": {
      "method": "callback_seller",
      "verifiedBy": "admin_uid",
      "verifiedAt": "2026-12-10T09:00:00.000Z",
      "evidenceRef": "OPS-TICKET-4412"
    }
  },
  "seller": {
    "name": "Shop Name",
    "shopId": "shop_id",
    "phoneMasked": "+91 ••••• 1111",
    "address": "Pickup address"
  },
  "buyer": {
    "name": "Buyer",
    "phoneMasked": "+91 ••••• 2222",
    "address": "Drop address",
    "instructions": "Gate 2"
  },
  "pickup": { "name": "...", "address": "...", "latitude": 22.58, "longitude": 88.46 },
  "drop": { "name": "...", "address": "...", "latitude": 22.57, "longitude": 88.41 },
  "package": { "itemCount": 2, "weightKg": null, "description": "Groceries" },
  "payment": { "mode": "cod", "orderValuePaise": 42000, "collectAmountPaise": 42000 },
  "schedule": { "pickupAfter": "2026-12-10T10:00:00.000Z", "deliverBy": null },
  "status": "OFFERED",
  "deliveryCode": {
    "issued": true,
    "version": 1,
    "issuedAt": "2026-12-10T09:01:00.000Z",
    "expiresAt": "2026-12-11T09:01:00.000Z",
    "consumedAt": null,
    "attemptsRemaining": 5,
    "lockedUntil": null
  },
  "activeOfferId": "offer_uuid",
  "activeAssignmentId": null,
  "version": 3,
  "createdAt": "2026-12-10T09:00:00.000Z",
  "updatedAt": "2026-12-10T09:01:00.000Z"
}
```

Partner responses omit admin-only fields, exact buyer phone until needed, provenance internals, and all code hashes. The Partner sees a masked buyer phone and a contact action; the backend may return a temporary dial-out token instead of the raw number.

### 4.4 Offer

```json
{
  "id": "offer_uuid",
  "jobId": "job_uuid",
  "partnerId": "partner_uuid",
  "status": "PUBLISHED",
  "expiresAt": "2026-12-10T09:06:00.000Z",
  "createdAt": "2026-12-10T09:01:00.000Z",
  "respondedAt": null,
  "rejectionReason": null,
  "version": 1
}
```

### 4.5 Assignment

```json
{
  "id": "assignment_uuid",
  "jobId": "job_uuid",
  "partnerId": "partner_uuid",
  "status": "ACTIVE",
  "acceptedAt": "2026-12-10T09:02:00.000Z",
  "releasedAt": null,
  "releaseReason": null,
  "completedAt": null,
  "version": 1
}
```

### 4.6 Event

```json
{
  "id": "event_uuid",
  "jobId": "job_uuid",
  "type": "JOB_ACCEPTED",
  "actor": { "type": "partner", "id": "partner_uuid" },
  "at": "2026-12-10T09:02:00.000Z",
  "data": { "offerId": "offer_uuid", "assignmentId": "assignment_uuid" }
}
```

### 4.7 Pagination

```json
{
  "data": [],
  "page": { "limit": 50, "nextCursor": "opaque_cursor_or_null", "hasMore": false }
}
```

---

## 5. Endpoints

Legend: **Caller** = required authorization. **Records** = Firestore collections read (`R`) or written (`W`). All paths are new.

### 5.1 Authentication and partner management

| ID | Method and path | Caller | Request | Response | Validation / errors | Idempotency | Records |
|---|---|---|---|---|---|---|---|
| A1 | `POST /v1/auth/partner/session` | Partner Firebase ID token | `{ "deviceId": "uuid", "appVersion": "1.0.0" }` optional | `PartnerSession` + `serverTime` | Token valid; partner exists; status checks. `401`, `403 PARTNER_NOT_APPROVED`, `403 ACCOUNT_PAUSED` | Same token + same body returns same session; no state mutation required | R `partners`, `delivery_assignments`; optional W `partners.lastSeenAt` |
| A2 | `GET /v1/admin/session` | Admin token | none | `{ adminId, permissions, serverTime }` | Valid custom claims; no claims → `403` | GET idempotent | R Auth claims; no Firestore |
| A3 | `GET /v1/partner/profile` | Partner | none | `Partner` | Partner exists; own record only | GET idempotent | R `partners`, `partner_documents` summary |
| A4 | `PATCH /v1/partner/profile` | Partner | `{ fullName?, email?, addressLine?, city?, pincode?, upiId?, vehicle? }` + `If-Match` | Updated `Partner` | Allowed fields only; KYC-locked fields rejected; phone/Aadhaar/PAN/licence immutable; version match | `Idempotency-Key`; same version/body returns same result; stale version `412` | R/W `partners`, R `partner_documents`; W `audit_logs` |
| A5 | `PUT /v1/partner/availability` | Partner | `{ "availability": "available" \| "offline" }` + `If-Match` | `{ availability, activeJobs, maxActiveJobs, version }` | Partner active/approved; server computes `on_delivery` for active jobs; cannot set while suspended | Idempotent; same availability returns current state | R `partners`, `delivery_assignments`; W `partners`, `audit_logs` |
| A6 | `POST /v1/partner/kyc/submissions` | Partner | `{ application, documents: [{key, fileName, contentType, size}], consent: true }` | `{ submissionId, status: "submitted", submittedAt }` | Required fields and documents; file type/size; no NOMAD data; one open submission per partner | `Idempotency-Key`; repeated submit returns same submission | R/W `partner_documents`; W `partners.applicationStatus`, `audit_logs` |
| A7 | `GET /v1/partner/kyc` | Partner | none | `{ status, submittedAt, reviewedAt, rejectionReason, documents: [{key,status,expiresAt}] }` | Own record only; no document numbers returned | GET idempotent | R `partners`, `partner_documents`, `kyc_reviews` |
| A8 | `POST /v1/partner/kyc/upload-url` | Partner | `{ key, contentType, size }` | `{ uploadUrl, expiresAt, storagePath }` | Allowed MIME/size; key in allowed set; partner owns path | `Idempotency-Key`; URL may be regenerated; no duplicate document until submit | W Storage signed URL; no Firestore mutation |
| A9 | `GET /v1/admin/partners` | Admin `partners.read` | `?status=&availability=&query=&cursor=&limit=` | Paginated `Partner[]` | Admin permission; bounded page size | GET idempotent | R `partners`, `delivery_assignments` |
| A10 | `GET /v1/admin/partners/{partnerId}` | Admin `partners.read` | none | `Partner` + KYC summary | Partner in DELIVERY only | GET idempotent | R `partners`, `partner_documents`, `kyc_reviews`, assignments |
| A11 | `GET /v1/admin/partners/{partnerId}/kyc` | Admin `partners.kyc.review` | none | KYC submission + document metadata/signed URLs | Reviewer permission; audit access | GET idempotent | R `partner_documents`, `kyc_reviews`, `partners` |
| A12 | `POST /v1/admin/partners/{partnerId}/kyc/review` | Admin `partners.kyc.review` | `{ decision: "approve" \| "reject", reason, documentDecisions?, If-Match }` | `{ partner, reviewId, reviewedAt }` | Decision permitted; reason required for reject; document state; no self-review; version match | `Idempotency-Key`; repeated same decision returns same review; conflicting decision `409` | R/W `partners`, `partner_documents`, `kyc_reviews`; W `audit_logs` |
| A13 | `POST /v1/admin/partners/{partnerId}/status` | Admin `partners.status.manage` | `{ status: "active" \| "paused" \| "suspended", reason, until? , If-Match }` | Updated `Partner` | Reason required; cannot suspend with active assignment without explicit `force` and cancellation plan; version match | `Idempotency-Key`; same status returns current | R/W `partners`; W `audit_logs` |

**`KYCSubmissionRequest` (A6):**

```json
{
  "application": {
    "fullName": "Partner Name",
    "dateOfBirth": "1995-04-12",
    "city": "Kolkata",
    "addressLine": "Street address",
    "pincode": "700156",
    "addressLocation": { "latitude": 22.58, "longitude": 88.46 },
    "upiId": "partner@upi",
    "vehicle": {
      "type": "bike",
      "model": "Model",
      "colour": "Black",
      "registrationNumber": "WB-00-0000"
    },
    "documentNumbers": {
      "aadhaar": "123412341234",
      "pan": "ABCDE1234F",
      "licence": "WB-0000000000"
    }
  },
  "documents": [
    { "key": "aadhaar", "fileName": "aadhaar.jpg", "contentType": "image/jpeg", "size": 245760 }
  ],
  "consent": true
}
```

Files are uploaded through A8 first; A6 stores metadata only. Document numbers are write-only and must never be returned by list endpoints. The server validates required documents for the vehicle type, file type/size, phone/address bounds, and consent.

**Partner session response (A1):**

```json
{
  "partner": { "...": "Partner summary" },
  "permissions": ["partner.jobs.read", "partner.offers.respond", "partner.jobs.execute"],
  "activeJobs": 1,
  "maxActiveJobs": 3,
  "serverTime": "2026-12-10T09:00:00.000Z"
}
```

---

### 5.2 Delivery job management

| ID | Method and path | Caller | Request | Response | Validation / errors | Idempotency | Records |
|---|---|---|---|---|---|---|---|
| J1 | `POST /v1/admin/delivery-jobs` | Admin `delivery.jobs.create` | `CreateJobRequest` + `Idempotency-Key` | `201` `Job` | Source enum; required operator verification; phones/coordinates/amounts; duplicate candidate check; no raw card data | Required; same key+body returns same job; different body `409`; duplicate candidate `409 DUPLICATE_JOB_CANDIDATE` unless override | W `delivery_jobs`, `delivery_events`, `idempotency_keys`, `audit_logs`; R duplicate candidates |
| J2 | `GET /v1/admin/delivery-jobs` | Admin `delivery.jobs.read` | `?status=&sourceType=&partnerId=&from=&to=&cursor=&limit=` | Paginated `Job[]` | Bounded page; admin scope | GET idempotent | R `delivery_jobs`, offers, assignments (summary only) |
| J3 | `GET /v1/admin/delivery-jobs/{jobId}` | Admin `delivery.jobs.read` | none | `Job` + offers + assignment + deliveryCode status | Job exists; admin scope | GET idempotent | R `delivery_jobs`, `delivery_offers`, `delivery_assignments`, `delivery_events` |
| J4 | `PATCH /v1/admin/delivery-jobs/{jobId}` | Admin `delivery.jobs.create` | `{ pickup?, drop?, buyer?, package?, payment?, schedule?, notes? }` + `If-Match` | Updated `Job` | Only before pickup; immutable provenance; amount/phone validation; version match | `Idempotency-Key`; stale version `412` | R/W `delivery_jobs`; W `delivery_events`, `audit_logs` |
| J5 | `POST /v1/admin/delivery-jobs/{jobId}/delivery-code` | Admin `delivery.codes.issue` | `{ reason, ttlHours?, rotate?: boolean }` | `{ code, codeVersion, issuedAt, expiresAt }` **once**, `no-store` | Job non-terminal; no active code unless `rotate=true`; rotate requires reason; never return code again | `Idempotency-Key`; repeat returns `409 CODE_ALREADY_ISSUED` without code; rotate with new key | R/W `delivery_jobs`; W `audit_logs`; no plaintext stored |
| J6 | `POST /v1/admin/delivery-jobs/{jobId}/offers` — **assign partner / create offer** | Admin `delivery.jobs.assign` | `{ partnerId, expiresInSeconds?: 60..1800 }` + `Idempotency-Key` | `201` `Offer` (`DRAFT`) | Job `READY_FOR_ASSIGNMENT`; partner approved/active/available; vehicle/service area; capacity; no active offer/assignment | Required; same key returns same offer; conflicting active offer `409` | R `delivery_jobs`, `partners`, `delivery_assignments`; W `delivery_offers`, `delivery_events`, `audit_logs` |
| J7 | `POST /v1/admin/delivery-jobs/{jobId}/offers/{offerId}/publish` | Admin `delivery.jobs.assign` | `{}` + `Idempotency-Key` | `Offer` (`PUBLISHED`) + `expiresAt` | Offer `DRAFT`; job `READY_FOR_ASSIGNMENT`; partner still eligible; server sets expiry | Same key returns same published state; already published returns current | R `delivery_offers`, `delivery_jobs`, `partners`; W `delivery_offers`, `delivery_jobs`, `delivery_events`, `audit_logs` |
| J8 | `POST /v1/admin/delivery-jobs/{jobId}/offers/{offerId}/withdraw` | Admin `delivery.jobs.assign` | `{ reason }` + `Idempotency-Key` | `Offer` (`WITHDRAWN`), `Job` ready | Offer `PUBLISHED` only; accepted offer uses reassign/cancel | Same key returns current; accepted `409` | R/W offers/jobs; W events/audit |
| J9 | `POST /v1/admin/delivery-jobs/{jobId}/assignments/{assignmentId}/reassign` | Admin `delivery.jobs.assign` | `{ partnerId, reason, expiresInSeconds? }` + `Idempotency-Key` | `{ assignment, offer }` | Assignment `ACTIVE`; job not picked up (first release: before `PICKUP_ARRIVED`); new partner eligible; code preserved | Same key returns same result; completed/picked-up `409` | R/W jobs/assignments/offers; W events/audit |
| J10 | `POST /v1/admin/delivery-jobs/{jobId}/cancel` | Admin `delivery.jobs.cancel` | `{ reason }` + `Idempotency-Key` | `Job` (`CANCELLED`) | Non-terminal; reason required; audit; release assignment/offer | Same key returns same; terminal `409` | R/W jobs/assignments/offers; W events/audit/notifications |
| J11 | `GET /v1/admin/delivery-jobs/{jobId}/events` | Admin `delivery.jobs.read` | `?cursor=&limit=` | Paginated `Event[]` | Append-only; admin scope | GET idempotent | R `delivery_events` |
| J12 | `POST /v1/internal/offers/expire-due` | Internal service identity | `{ now }` | `{ expired: number, offerIds: [] }` | Server time only; idempotent per offer state | Same run/offer returns no duplicate events | R `delivery_offers`; W offers/jobs/events/notifications |
| J13 | `POST /v1/admin/delivery-jobs/{jobId}/offers/{offerId}/expire` | Admin `delivery.jobs.assign` | `{ reason }` + `Idempotency-Key` | `Offer` (`EXPIRED`) | Offer `PUBLISHED`; manual expiry for support | Same key returns current | R/W offers/jobs; W events/audit |

**`CreateJobRequest`:**

```json
{
  "sourceType": "grocery",
  "externalReference": {
    "system": "manual",
    "displayId": "GRC-ORD-20261210-00042",
    "note": "Seller-confirmed order; reference in OPS-TICKET-4412"
  },
  "seller": {
    "name": "Shop Name",
    "shopId": "shop_id_optional",
    "phone": "+919000000001",
    "address": "Pickup address",
    "latitude": 22.58,
    "longitude": 88.46
  },
  "buyer": {
    "name": "Buyer",
    "phone": "+919000000002",
    "address": "Drop address",
    "latitude": 22.57,
    "longitude": 88.41,
    "instructions": "Gate 2"
  },
  "package": { "itemCount": 2, "weightKg": null, "description": "Groceries" },
  "payment": { "mode": "cod", "orderValuePaise": 42000, "collectAmountPaise": 42000 },
  "schedule": { "pickupAfter": "2026-12-10T10:00:00.000Z", "deliverBy": null },
  "operatorVerification": {
    "method": "callback_seller",
    "verifiedAt": "2026-12-10T09:00:00.000Z",
    "evidenceRef": "OPS-TICKET-4412"
  },
  "duplicateOverride": null
}
```

`verifiedBy` is taken from the authenticated Admin, not the body. `externalReference.trust` is always set to `untrusted` by the server.

**Duplicate response:**

```json
{
  "error": {
    "code": "DUPLICATE_JOB_CANDIDATE",
    "message": "A similar job may already exist. Review before creating another.",
    "details": {
      "candidates": [
        { "jobId": "job_uuid", "displayId": "DLV-9001", "status": "OFFERED", "createdAt": "..." }
      ]
    },
    "requestId": "req_...",
    "retryable": false
  }
}
```

A retry with `duplicateOverride: { "reason": "...", "confirmedBy": "admin_uid" }` is allowed only after the Admin confirms; the override is audited.

`sourceType` is `grocery` or `restaurant` in the first release. `parcel` is reserved for a future schema expansion and must be rejected by the first-release API. The job model is intentionally source-agnostic so parcel can be added later without changing the state machine.

---

### 5.3 Partner offers and execution

| ID | Method and path | Caller | Request | Response | Validation / errors | Idempotency | Records |
|---|---|---|---|---|---|---|---|
| P1 | `GET /v1/partner/offers` | Partner | `?cursor=&limit=` | Paginated `Offer[]` | Only offers for this partner, `PUBLISHED`, unexpired; no codes | GET idempotent | R `delivery_offers`, `delivery_jobs` (redacted) |
| P2 | `GET /v1/partner/offers/{offerId}` | Partner | none | `Offer` + job summary | Own offer only; no code/hash | GET idempotent | R `delivery_offers`, `delivery_jobs` |
| P3 | `POST /v1/partner/offers/{offerId}/accept` | Partner | `{}` + `Idempotency-Key` | `{ offer, assignment, job }` | Offer `PUBLISHED`, not expired; partner matches; approved/active/capacity; job ready | Same partner repeat returns existing assignment (200); another partner/expired `409` | R offers/jobs/partners/assignments; W offer/job/assignment/events/audit |
| P4 | `POST /v1/partner/offers/{offerId}/reject` | Partner | `{ reason? }` + `Idempotency-Key` | `{ offer, job }` (`REJECTED`, ready) | Offer `PUBLISHED`; partner matches; rejection after acceptance `409` | Repeat returns current; accepted `409` | R/W offers/jobs; W events/audit |
| P5 | `GET /v1/partner/jobs` | Partner | `?status=&cursor=&limit=` | Paginated `Job[]` (partner view) | Own active/history only; no codes | GET idempotent | R assignments/jobs/events summary |
| P6 | `GET /v1/partner/jobs/{jobId}` | Partner | none | `Job` (partner view) | Active/assigned partner only; no code/hash/provenance internals | GET idempotent | R jobs/assignments/offers/events |
| P7 | `GET /v1/partner/jobs/{jobId}/status` | Partner | none | `{ status, events, updatedAt, serverTime }` | Own job only | GET idempotent | R jobs/events |
| P8 | `POST /v1/partner/jobs/{jobId}/progress` | Partner | `{ eventId, event: "PICKUP_ARRIVED" \| "IN_TRANSIT" \| "DROP_ARRIVED", at?, location? }` | `Job` status + event | Active assignment; valid transition; eventId unique; location bounds; server time authoritative | `eventId` idempotency; duplicate event returns current | R job/assignment; W job/events; W partner location optional |
| P9 | `POST /v1/partner/jobs/{jobId}/pickup` | Partner | `{ eventId, arrivedAt?, location? }` | `Job` (`PICKED_UP`) | Job `ACCEPTED` or `PICKUP_ARRIVED`; active assignment; if `ACCEPTED`, atomically records arrival; idempotent | `eventId`; repeated returns current | R job/assignment; W job/events |
| P10 | `POST /v1/partner/jobs/{jobId}/location` | Partner | `{ latitude, longitude, accuracy, capturedAt }` | `{ accepted: true, updatedAt }` | Active job; bounds; throttling; no historical replay | Same location/event idempotent by timestamp | W job location/event; R assignment |
| P11 | `POST /v1/partner/jobs/{jobId}/verify-code` | Partner | `{ code: "1234", deviceId }` | `{ valid: true, verificationToken, expiresAt, attemptsRemaining }` | Job `DROP_ARRIVED`; active assignee; code issued/unexpired/unconsumed/unlocked; rate limits; never echo code | Same request key does not bypass attempt limits; success token one per verification | R job/attempts; W attempts, verification token, audit |
| P12 | `POST /v1/partner/jobs/{jobId}/complete` | Partner | `{ verificationToken, proof: { recipientName?, note?, latitude?, longitude?, accuracy? } }` + `Idempotency-Key` | `Job` (`DELIVERED`) + assignment summary | Token valid/one-time/TTL; job `DROP_ARRIVED`; active assignment; proof bounds; atomic | Same key returns existing completion; different after delivered `409` | R job/assignment/token; W job/assignment/code consumed/events/audit/notifications |

**Offer acceptance rules:**

- `P3` checks `expiresAt` against server time. A client cannot extend or ignore expiry.
- Acceptance is one transaction: offer `ACCEPTED`, assignment `ACTIVE`, job `ACCEPTED`, events, capacity check.
- A partner may hold multiple active assignments up to `maxActiveJobs`, but cannot accept an offer for a job that already has an active assignment.
- `P4` never changes status to `cancelled`; it only rejects an unaccepted offer. Rejection of an active job requires Admin cancellation.

**Progress transitions:**

| Current | Allowed via | Next |
|---|---|---|
| `ACCEPTED` | `P8` `PICKUP_ARRIVED` | `PICKUP_ARRIVED` |
| `PICKUP_ARRIVED` | `P9` | `PICKED_UP` |
| `PICKED_UP` | `P8` `IN_TRANSIT` | `IN_TRANSIT` |
| `IN_TRANSIT` | `P8` `DROP_ARRIVED` | `DROP_ARRIVED` |
| `DROP_ARRIVED` | `P12` after `P11` | `DELIVERED` |

Client-supplied `DELIVERED`, `CANCELLED`, `ASSIGNED`, `OFFERED`, `DRAFT` are rejected with `INVALID_TRANSITION`.

---

### 5.4 Buyer claim endpoints (Phase 2, not first release)

These are included to show the future shape; they are **not approved for the pilot**.

| ID | Method and path | Caller | Request | Response | Validation / errors | Idempotency | Records |
|---|---|---|---|---|---|---|---|
| B1 | `POST /v1/buyer/claims` | Claim token delivered out-of-band | `{ claimToken, phoneLast4? }` | `{ claimId, expiresAt }` | Claim token hash valid, unused, unexpired; rate limit; does not consult NOMAD | One-time claim; repeated returns existing session | R/W `buyer_claims`, `delivery_jobs`; W attempts/audit |
| B2 | `GET /v1/buyer/claims/{claimId}/code` | Buyer claim session | none | `{ code, expiresAt }` once or bounded re-reveal | Claim session valid; code not consumed; attempt limits | Idempotent within session; no NOMAD fields | R claim/job; W reveal audit |

A claim token proves DELIVERY-issued claim possession, not NOMAD order ownership. Do not present it as buyer-verified NOMAD ownership.

---

## 6. Error codes and status codes

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Malformed or invalid request |
| 401 | `UNAUTHENTICATED` | Missing/invalid Firebase token |
| 403 | `FORBIDDEN` | Missing permission |
| 403 | `PARTNER_NOT_APPROVED` | Partner KYC/application not approved |
| 403 | `ACCOUNT_PAUSED` | Partner account not active |
| 404 | `NOT_FOUND` | Resource not found or not visible to caller |
| 409 | `CONFLICT` | State conflict |
| 409 | `INVALID_TRANSITION` | Status change not allowed |
| 409 | `OFFER_EXPIRED` | Offer deadline passed |
| 409 | `OFFER_ALREADY_ACCEPTED` | Another partner accepted first |
| 409 | `DUPLICATE_JOB_CANDIDATE` | Possible duplicate; requires review/override |
| 409 | `CODE_NOT_ISSUED` | No active delivery code |
| 409 | `CODE_ALREADY_ISSUED` | Code exists; use rotate |
| 409 | `ALREADY_DELIVERED` | Job already terminal |
| 412 | `PRECONDITION_FAILED` | `If-Match` version mismatch |
| 422 | `CODE_INVALID` | Wrong code; `attemptsRemaining` included |
| 423 | `CODE_LOCKED` | Too many failures; `retryAfter` |
| 429 | `RATE_LIMITED` | Request rate exceeded |
| 500 | `INTERNAL` | Server error; no sensitive details |

Validation details:

- All string fields bounded; no HTML/script injection into audit/UI.
- Phone numbers normalized to E.164 (India) and stored hashed for dedupe; full number encrypted/restricted.
- Coordinates within valid ranges; addresses bounded.
- Money in integer paise; non-negative; `collectAmount <= orderValue` where applicable.
- No card numbers, CVV, UPI PIN or raw payment credentials in any request.
- Admin-created jobs require `operatorVerification`; the server sets `verifiedBy` from the token.
- Partner progress requests cannot set status; only the allowed event.
- Completion proof text bounded (recipient 80, note 280), location bounds and accuracy.
- Code attempt requests are always rate-limited before hash comparison.

---

## 7. Authorization matrix

| Operation | Partner | Admin (permission) | Internal |
|---|---|---|---|
| Partner session/profile/availability | Own only | Read via admin endpoints | No |
| KYC submit | Own only | Review (`partners.kyc.review`) | No |
| Create/update job | No | `delivery.jobs.create` | No |
| List/retrieve jobs | Assigned/offered only | `delivery.jobs.read` | No |
| Issue/rotate code | No | `delivery.codes.issue` | No |
| Create/publish/withdraw offer | No | `delivery.jobs.assign` | No |
| Accept/reject offer | Own offer only | No (Admin reassigns/withdraws) | No |
| Progress/pickup/location | Own active job only | Read only | No |
| Verify code/complete | Own active job only | No completion on behalf of partner in first release | No |
| Cancel job | No (first release) | `delivery.jobs.cancel` | No |
| Expire offers | No | Manual endpoint (`delivery.jobs.assign`) | Scheduled endpoint |
| KYC review/status | No | `partners.kyc.review` / `partners.status.manage` | No |
| Buyer claim | Claim token only (Phase 2) | Issue via operator flow (Phase 2) | No |

No endpoint accepts an `actorId`, `partnerId` or `adminId` from the body as authorization. Target IDs are path/body resources; the caller identity comes from the verified token.

---

## 8. Idempotency and concurrency details

- `Idempotency-Key` must be a UUID or 16+ character random string. Server stores a hash of the key, method, path, caller and canonical body, plus the response status/body for 24 hours.
- Same key + same request returns the stored response. Same key + different body returns `409 IDEMPOTENCY_KEY_REUSED`.
- Mutations that create records (`J1`, `J6`, `A6`, `J9`, `J10`, `P3`, `P4`, `P12`) require the header.
- `P8`/`P9` use `eventId` as the natural idempotency key; a repeated `eventId` returns the current state.
- Offer accept/reject are state-idempotent even without a key: repeating the same partner's accept returns the existing assignment; repeated reject returns the existing rejection; contradictory transitions return `409`.
- `If-Match` is required for profile/status updates and any Admin edit. The server increments `version` on every mutation and includes it in responses.

---

## 9. Security invariants enforced by the backend

1. No client can write directly to `delivery_jobs`, `delivery_offers`, `delivery_assignments`, `delivery_events`, `delivery_code_attempts`, `delivery_verification_tokens` or `partners` in production; Firestore rules default-deny client writes.
2. The backend uses the Admin SDK and is the only writer of protected fields.
3. Partner requests are scoped by `request.auth.uid`; a partner cannot read or mutate another partner's job, offer, assignment or code attempts.
4. Admin requests require custom claims and specific permissions; no email-only or hard-coded UID authorization.
5. Delivery code plaintext is never stored, listed, logged or returned by a GET.
6. Completion requires a valid one-time verification token; no direct status write is accepted.
7. Rejection after acceptance is impossible through the API state machine; direct Firestore writes are denied.
8. Reassignment preserves the job-level code hash and version unless the Admin explicitly rotates it.
9. `expiresAt` is evaluated server-side; no client clock or query can extend an offer.
10. Every sensitive action writes an append-only audit event with actor, timestamp and target.
11. All errors avoid leaking whether a phone, order, code or partner exists to an unauthorized caller.
12. Production has no `4821` path; CI blocks demo-code literals in release builds.

---

## 10. Explicit non-endpoints

The following are deliberately **not** in the first-release contract:

- Direct Buyer or Seller writes to DELIVERY.
- Public NOMAD order ingestion.
- NOMAD service-account/IAM endpoints.
- Buyer-generated delivery codes.
- Hospital delivery endpoints.
- FCM push registration/workflows.
- Batch/multi-order grouping endpoints (single and multiple concurrent jobs are supported; grouped batches are future).
- Advanced partner cancellation workflows (Admin cancellation is the initial safety valve).
- Payment settlement/refund endpoints.

---

## 11. Approval note

This document defines a target contract only. It does not imply that the backend, Firestore rules or clients exist. Implementation must not begin until the security review, this contract and the roadmap are approved, and the first implementation phase is explicitly authorized.
