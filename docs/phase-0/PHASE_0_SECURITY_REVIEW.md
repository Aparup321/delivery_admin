# Phase 0 Security Review — FAFO Delivery

**Status:** Planning only. Not approved for implementation.  
**Date:** 2026-12-10  
**Scope:** Buyer (`Fafo_Buyer`), Grocery Seller (`nomad_grocery_v2`), Restaurant Seller (`Fafo_Seller`), Delivery Admin (`delivery_admin`), Delivery Partner (`delivery_app`).  
**Constraint:** NOMAD (`nomad-815ab`) must remain completely untouched.

---

## 0. Executive summary

The current NOMAD marketplace permits public order reads and writes:

- `Fafo_Buyer/firestore.rules:547-567` allows `read: if true`, `create` for ordinary marketplace orders, and `update: if true`; only delete is denied.
- Buyer and Seller clients do not have a trusted server-side order-authority boundary for ordinary grocery/restaurant orders.
- The Buyer order model stores `buyerId`, `buyerPhone`, `orderId`, `sellerId`, items, totals and status in mutable client-writable documents (`Fafo_Buyer/src/services/orderService.js:449-509`).
- The Seller applications use the same open `orders` collection; the restaurant Seller has no Firebase-Auth-backed Firestore authorization, and the grocery Seller uses an OTP session while its Firestore data access remains open.

Therefore, no mutable NOMAD order field can prove order ownership, buyer identity, seller identity, order integrity, or payment truth. Matching a Firebase UID or an OTP-verified phone against those fields is not sufficient. An attacker can create, read or alter order data under the current rules.

**Conclusion:** secure automated buyer-order ownership verification is **not possible** under the current restrictions. The only safe initial workflow is **manual Admin-mediated job creation with independent operator verification**, backed by a DELIVERY-owned delivery code and a backend-authoritative completion endpoint. Automated NOMAD→DELIVERY ingestion remains blocked until a trusted, explicitly approved NOMAD-side mechanism exists.

This document proposes controls; it does not claim the current system is secure. No security issue is considered resolved merely because a design is described here.

---

## 1. Repositories and current implementation boundary

| Repository | Project | Observed state |
|---|---|---|
| `Fafo_Buyer` | `nomad-815ab` (hard-coded at `src/firebase/config.js:14-21`) | Buyer UI, marketplace orders, NOMAD Cloud Functions for buyer OTP and token minting |
| `nomad_grocery_v2` | `nomad-815ab` (hard-coded at `src/firebase/config.js:11-14`) | Grocery Seller; shares `orders`, `sellers`, products and notifications |
| `Fafo_Seller` | NOMAD expected; project comes from `VITE_FIREBASE_*` env (`src/firebase/config.js:3-12`); no checked-in project ID | Restaurant Seller; Firestore writes are not backed by a Firebase-Auth Firestore rule |
| `delivery_admin` | `delivery-231a0` (`.env.local:6`; `src/config/firebase.ts`) | Admin console; currently writes `partners`/`deliveries` directly over Firestore REST |
| `delivery_app` | `delivery-231a0` (`.env.local:3`; `src/firebase/config.ts`) | Partner app; currently reads/writes `deliveries` directly through the Firebase SDK |
| `delivery_app/backend` | `delivery-231a0` named in package metadata | **Untracked, incomplete scaffold**: `package.json`, `tsconfig.json`, `src/domain/delivery.ts`; empty `tests/` and `docs/`; no HTTP entrypoint, routes, auth, Firestore access, deployment artifact or tests |
| Approved DELIVERY backend | **None** | No functioning server-side delivery API exists |

`delivery_admin` and `delivery_app` are frontend-only Vite projects. `delivery_app/firebase.json` deploys Firestore/Storage rules, but there is no functioning server-side delivery API. An untracked `delivery_app/backend` scaffold appeared during this inspection and contains pure domain helpers only. It exposes no endpoints and is not an approved or deployable backend.

### 1.1 Existing backend scaffold review

The scaffold was inspected read-only. It is not treated as an existing service, and it must not be extended without approval.

| Observation | Evidence | Risk/notes |
|---|---|---|
| Package metadata proposes Firebase Functions under `delivery-231a0` | `delivery_app/backend/package.json` | `serve`/`deploy:functions` scripts exist, but `main` (`lib/src/index.js`) and function entrypoints are missing. |
| Only pure domain helpers exist | `delivery_app/backend/src/domain/delivery.ts` | No Express/Functions handler, no request parsing, no auth middleware, no Firestore reads/writes. |
| Code hashing uses HMAC with a pepper | `delivery_app/backend/src/domain/delivery.ts:114-139` | Direction is sound, but the hash omits a code version, so rotation invalidates/does not distinguish versions; the final contract requires a versioned hash. |
| Attempt logic is basic | `delivery_app/backend/src/domain/delivery.ts:101-174` | Five attempts/15-minute lock is a start, but there is no per-partner, per-IP/device or daily limit, no verification token, and no audit record. |
| Manual-order validation accepts an optional `buyerCode` | `delivery_app/backend/src/domain/delivery.ts:185-228, 302-369` | The comment says a trusted buyer integration may supply a code, but the validator does not distinguish trusted from operator input. The approved contract must not allow an operator to supply a buyer code. |
| Delivery ID is derived from a timestamp | `delivery_app/backend/src/domain/delivery.ts:322-324` | Predictable and not an authorization boundary; the contract requires opaque server-generated IDs. |
| No tests | `delivery_app/backend/tests/` is empty | The scaffold has not been verified. |

**Conclusion:** the scaffold is not a backend. It may be used as a starting point only after Phase 0 approval and a security review of its domain helpers; its current `buyerCode` input and code-hash shape must not be copied into production without the controls in `DELIVERY_API_CONTRACT.md`.

The canonical architecture document `Fafo_Buyer/docs/fafo_delivery_architechture.md` was read. It already states that no trusted automated NOMAD-to-DELIVERY connection exists and that the pilot uses manual Admin-mediated creation. It does not yet contain the security decisions proposed here.

---

## 2. Verified findings

### 2.1 NOMAD order trust boundary is absent

| Finding | Evidence | Consequence |
|---|---|---|
| NOMAD `orders` are publicly readable | `Fafo_Buyer/firestore.rules:547-548` (`allow read: if true`) | Any client can read order data. |
| NOMAD `orders` are publicly updatable | `Fafo_Buyer/firestore.rules:565` (`allow update: if true`) | Any client can change buyer, seller, item, amount and status fields. |
| NOMAD `orders` are client-creatable | `Fafo_Buyer/firestore.rules:551-564` | An attacker can create arbitrary order documents and choose `orderId`, `buyerId`, `buyerPhone`, `sellerId`, items and totals. |
| Buyer identity fields are self-asserted | `Fafo_Buyer/src/pages/Cart/CartPage.jsx:783-800`; `src/services/orderService.js:449-509`; `src/context/BuyerOrdersContext.jsx:42-55` | `buyerId` is client-supplied (a Firebase UID or empty); `buyerPhone` is a separate client-supplied field; the rules do not bind either to `request.auth.uid`. |
| Seller identity fields are not protected | `Fafo_Seller/src/services/firestore.js:2021-2033`, `2220-2257`; `nomad_grocery_v2/src/repositories/orderRepository.js` | Seller clients update orders based on a client-supplied `sellerId`; Firestore rules do not authenticate the Seller. |
| Buyer and Seller apps share the same open collections | `Fafo_Buyer/firestore.rules`; `nomad_grocery_v2/src/firebase/config.js`; `Fafo_Seller/src/firebase/config.js` | There is no per-party server authority for grocery/restaurant orders. |
| Existing NOMAD functions do not issue a signed order receipt | `Fafo_Buyer/functions/src/buyerOtp/handlers.js`; `functions/src/mintFirebaseCustomToken.js` | The functions prove phone control or Hub identity, not ownership of a particular order. |
| Existing scheduled/hospital order creators do not create a delivery claim | `Fafo_Buyer/functions/src/foodPreOrder/handlers.js:322-690`; `functions/src/hospitalOrder/createHospitalOrder.js:741-770` | They may create server-side orders, but do not emit a signed delivery job or immutable ownership proof; hospital is out of scope. |

### 2.2 DELIVERY currently has no server authority

| Finding | Evidence | Consequence |
|---|---|---|
| Admin writes delivery documents directly over REST | `delivery_admin/src/services/deliveryWrite.ts:28-48`, `173-180`; `delivery_admin/src/state/OperationsProvider.tsx:362-580` | Business rules live in the Admin client. |
| Partner writes delivery status directly through the Firebase SDK | `delivery_app/src/services/deliveryRequests.ts:816-924`; `delivery_app/firestore.rules:506-675` | Completion is client-authoritative; a modified client can bypass the UI. |
| Completion compares a plaintext code in the browser | `delivery_app/src/services/deliveryRequests.ts:861-884` | The code is readable by the assigned partner and the comparison is not a security boundary. |
| Rules validate proof shape, not the correctness of the delivery code | `delivery_app/firestore.rules:560-644`, `651-675` | An assigned partner can write `delivered` with fabricated proof. |
| No functioning DELIVERY backend exists | Inspected `delivery_admin` and `delivery_app`; only the untracked `delivery_app/backend` domain scaffold exists, with no API/entrypoint/tests | Every API in the companion contract is newly proposed, not existing. |

### 2.3 Prior audit findings independently re-verified

These were checked against the current repositories:

- NOMAD `orders` open read/create/update: **verified** (rules above).
- `buyerId`/`buyerPhone`/`orderId` are mutable and not proof: **verified** (write model and rules).
- Admin publishes `dropOtp: null` and does not write `buyerOtp`: **verified** in the previous audit and rechecked in `delivery_admin/src/services/deliveryWrite.ts:119-170` and `partnerAppIntent.ts:525-527`.
- Partner prefers `buyerOtp` and falls back to legacy `dropOtp`: **verified** at `delivery_app/src/services/deliveryRequests.ts:861-866`.
- No `buyerOtp` producer exists in the Buyer App: **verified** by repository search; only login OTP functions exist under `Fafo_Buyer/functions/src/buyerOtp/`.
- Single live-offer expiry is not reconciled by Admin: **verified** by inspection of `delivery_admin/src/state/OperationsProvider.tsx:253-265` and the absence of a live-offer expiry branch.
- Rejection after acceptance is not prevented by Partner rules: **verified** at `delivery_app/firestore.rules:506-519, 527-532, 585-594`.
- Reassignment uses a full document replace and can wipe codes: **verified** at `delivery_admin/src/services/deliveryWrite.ts:43-47, 173-180`.
- Admin UI labels a missing code as “Buyer-provided”: **verified** at `delivery_admin/src/pages/DeliveryDetailPage.tsx:136-137` and `BatchDetailPage.tsx:130`.

### 2.4 Previous audit findings not independently verified in this phase

- The actual deployed NOMAD rules may differ from the repository file; no Firebase read or console inspection was performed.
- The actual DELIVERY Admin Firebase Auth UID was not checked against the hard-coded rules UID `Xa09IjoJrhPBvuJVWALOuCCHcvZ2` (`delivery_app/firestore.rules:11-15`).
- Live Firestore document contents (including whether any `buyerOtp` already exists) were not read.
- The deployed restaurant-Seller project ID was not verified from a checked-in environment file; `Fafo_Seller` expects `VITE_FIREBASE_*`.
- Prior audit statements about deployed quota behavior, production bundle contents and live offer expiry were not re-executed against production.

### 2.5 Assumptions

- The deployed NOMAD project matches the repository rules in intent (open marketplace), but deployment is unverified.
- The Buyer App is the only intended source of `buyerId`/`buyerPhone`, but this is not enforced.
- The untracked `delivery_app/backend` scaffold is unapproved work and does not constitute a backend. No other external DELIVERY backend was found under the inspected workspace.
- The delivery code will be delivered to the buyer by an operator out-of-band in the first release.
- Approved administrators will be provisioned with DELIVERY custom claims before any backend rollout.

---

## 3. Buyer ownership verification

### 3.1 What would have to be true

To prove that a caller owns a NOMAD order, the system would need at least:

1. A trusted, immutable order identity.
2. A trusted statement that the caller is the buyer for that order.
3. Evidence that the order data being copied has not been altered by another client.
4. A trusted event that the order is ready for delivery.
5. A trusted seller identity for the pickup.

Under the current NOMAD rules, none of these can be established from the order document. `buyerId`, `buyerPhone`, `orderId`, `sellerId`, `items`, `total`, `status` and `updatedAt` are all writable by any client. A Firebase UID match is also insufficient because an attacker can write a victim's UID into `buyerId`, or the victim's own UID can be associated with a forged order.

### 3.2 Attack possibilities

- Create a fake order with a victim's phone number and a plausible order ID.
- Read a real order and alter the phone, buyer UID, items, total or seller.
- Change `orderId` after creation to point at a different job.
- Change `sellerId` to redirect a delivery request.
- Replay a previously valid order reference after the real order is complete.
- Use a public order ID to claim a delivery without being the buyer.
- If Seller clients have no authenticated Firestore boundary, impersonate a seller and alter readiness/status.

### 3.3 Options evaluated

| Approach | Security assumptions | Attack possibilities | What can actually be verified | What cannot | Automated Buyer integration | Suitable for initial release |
|---|---|---|---|---|---|---|
| **1. Manual Admin-mediated job creation** | A trusted operator independently verifies the order with the Seller/Buyer using a channel not solely dependent on mutable NOMAD fields (e.g., callback to a known Seller contact, Buyer callback, recorded ticket). DELIVERY records the operator's attestation. | Operator error, operator collusion, social engineering, wrong phone number, duplicate entry. A forged NOMAD order may still pass if the operator verifies against the same untrusted data. | Operator identity, time, method and evidence reference; DELIVERY job provenance; possession of a DELIVERY-issued code. | That the NOMAD order is authentic, unmodified, owned by the stated buyer, or paid. | No | **Yes — only safe initial workflow** |
| **2. DELIVERY-owned order registration and verification** | The same operator attestation as (1), plus a DELIVERY-issued job ID and delivery code. Optionally a Buyer claim token issued by DELIVERY. | False registration, duplicate jobs, claim-token interception, operator error. Registration does not authenticate NOMAD data. | DELIVERY ownership of the job, claim-token possession, operator attestation, audit trail. | NOMAD order ownership or integrity. | Partial: API automation is possible, but NOMAD verification remains manual | **Yes** as the implementation form of (1) |
| **3. Buyer-provided claim or proof (order ID, phone, screenshot, buyer-generated code)** | None that is trustworthy under current NOMAD rules. The buyer has no trusted way to bind a claim to an order. | Anyone who can read an order can claim it; fields can be changed; screenshots/order IDs can be replayed; a buyer-generated code can be shared or guessed. | Possession of the claim secret, if DELIVERY issued it and bound it to a verified person. | Order ownership; buyer identity; order integrity; non-repudiation. | Yes technically, but insecure | **No** as ownership proof. Only usable after a trusted DELIVERY claim issuance |
| **4a. Public NOMAD read for prefill** | Public reads are available because NOMAD rules permit them; no IAM change is needed. | Anyone can change the source fields; the prefill can be poisoned. | Convenience only. | Any security property. | Prefill only | **Not recommended** for security-critical data; if used, must be labelled untrusted |
| **4b. Existing NOMAD OTP/token functions** | Existing functions prove phone control (`verifyBuyerOtp`) or Hub identity (`mintFirebaseCustomToken`). | An attacker can verify their own phone; a phone match does not prove order ownership; NOMAD custom tokens are not DELIVERY authorization. | Phone control; Hub identity. | Order ownership, order integrity, seller authority. | No (for this purpose) | **No** as order proof; optional as an identity factor only |
| **4c. NOMAD service account / IAM read** | Requires a NOMAD IAM grant, which is not authorized. Even if granted, reads untrusted mutable orders. | Same data-tampering attacks; compromised backend can read all NOMAD data. | Access to NOMAD data. | Integrity, ownership, immutability. | Yes with a bridge, but not secure by itself | **Blocked** by IAM restriction; read access alone is insufficient |
| **4d. Signed NOMAD order receipt / trusted bridge** | NOMAD must create a signed, immutable order-claim event and expose it to DELIVERY. | Key compromise, replay, stale signatures; mitigated by versions and nonces. | Cryptographic order identity, buyer binding, integrity, readiness event. | Nothing relevant if correctly designed. | Yes | **Future only**; requires prohibited NOMAD changes or explicit approval |
| **4e. Direct Buyer/Seller writes to DELIVERY** | None. The Buyer/Seller clients are not trusted authorities. | Forgery of jobs, offers, assignments and completion. | Nothing. | Order ownership and delivery state. | No | **Prohibited** |

### 3.4 What can be verified versus what cannot

**Can be verified under the recommended design:**

- That an operator personally recorded an attestation, with method, time and evidence reference.
- That a DELIVERY job was created and is owned by the DELIVERY backend.
- That a partner is approved, active, available and assigned to a specific job.
- That a partner possessed the DELIVERY-issued delivery code at handover.
- That a completion was authorized by the backend and recorded atomically.
- That an external order reference was supplied, but **not** that it is authentic or belongs to the buyer.

**Cannot be verified without changing NOMAD or introducing a trusted signed claim:**

- That the NOMAD order is genuine and was created by the stated buyer.
- That `buyerId` corresponds to the person presenting the order.
- That `buyerPhone` belongs to the buyer (the number may be changed by any client).
- That `orderId` is unique or immutable.
- That the item list, total, payment state or seller identity is authentic.
- That the order is ready for pickup.

### 3.5 Conclusion

**A secure automated buyer integration is impossible under the current NOMAD rules.** The initial release must not claim buyer-verified order ownership. It should use a manual, audited workflow and clearly label the trust level as `operator_attested`, not `buyer_verified` or `platform_verified`.

A future automated path requires one of:

1. A NOMAD-side signed order/readiness claim exposed to DELIVERY (preferred, strongest).
2. An explicitly approved NOMAD IAM/service-account bridge **plus** a NOMAD-side integrity control; read access alone is not enough because orders are mutable.
3. A NOMAD Cloud Function that writes a trusted delivery request into DELIVERY at order creation/readiness time (requires NOMAD function changes and cross-project credentials, both currently prohibited).

---

## 4. NOMAD-to-DELIVERY integration restrictions

### 4.1 Approved mechanisms

Under the current restrictions, there is **no approved trusted integration mechanism**:

- No NOMAD IAM changes or service-account grants are authorized.
- No NOMAD Cloud Function deployment or modification is authorized.
- No NOMAD rules or schema changes are authorized.
- No direct Buyer or Seller client writes to DELIVERY are authorized.
- Public NOMAD reads are technically available but are not trustworthy verification.

### 4.2 Is manual Admin-mediated ingestion the only feasible option?

**Yes, for the initial release.** The Admin operator is the only party that can perform an independent, audited check using information outside the mutable order document. Even that check cannot prove NOMAD ownership; it records that a human verified the request through an approved procedure.

### 4.3 Information Admin needs to create a delivery job safely

Minimum intake fields:

- Source type: `grocery` or `restaurant` (parcel future).
- Seller/shop name, shop ID if known, contact phone, pickup address and coordinates.
- Buyer name, contact phone, drop address and coordinates, delivery instructions.
- External order display ID and/or seller ticket reference; explicitly mark it **untrusted**.
- Item summary and item count; order value; payment mode; amount to collect.
- Pickup/delivery schedule or service window.
- Operator verification method and evidence reference (callback, seller confirmation, in-person).
- Operator identity and timestamp.
- Duplicate-check confirmation.

The operator must not rely solely on a caller-provided order ID. The verification procedure should be documented and should use an independent contact channel (for example, a callback to the Seller's known number and/or Buyer's known number) rather than only the fields in the mutable order.

### 4.4 Duplicate prevention within DELIVERY

Because the NOMAD order ID is not trustworthy, duplicate prevention cannot use it as a unique security key. Use:

1. **Idempotency key** on every create request (`Idempotency-Key`), stored in DELIVERY; same key + same request returns the same job; different body returns `409`.
2. **Candidate duplicate detection**: query `delivery_jobs` by `sourceType`, `seller.shopId` (if present), normalized `externalReference.displayId`, and `buyer.phoneHash` within a configurable time window (for example, 48 hours).
3. If a candidate exists, return `409 DUPLICATE_JOB_CANDIDATE` with the candidates. The operator must either cancel the new request or provide `duplicateOverride: {reason, confirmedBy}`; the override is audited.
4. Optionally store a **non-authoritative** `externalReference.fingerprint`; never use it as proof of identity.
5. Backend-generated job IDs and delivery codes are the authoritative identifiers.

### 4.5 Provenance model

Every job must distinguish:

```text
provenance: {
  orderData: "operator_entered",
  operatorVerification: {
    method: "callback_seller" | "callback_buyer" | "in_person" | "seller_ticket",
    verifiedBy: "adminUid",
    verifiedAt: "ISO-8601",
    evidenceRef: "ticket/notes reference"
  },
  externalReference: {
    trust: "untrusted",
    system: "manual" | "nomad_public_read",
    displayId: "..."
  }
}
```

Rules:

- `operatorVerification` is mandatory for initial-release jobs.
- The UI and API must render the job as **“Operator-verified”**, never “Buyer-verified” or “Platform-verified.”
- If a future NOMAD bridge supplies data, it must add a separate `trustedClaim` object with signature/version fields; it must not reuse `operatorVerification`.
- No field copied from an untrusted NOMAD read may be used for authorization, ownership or payment decisions.

### 4.6 Why a service-account read alone is insufficient

A DELIVERY service account with NOMAD read access would solve access, not integrity. It would read the same publicly writable documents, so an attacker could still create or mutate an order and have the backend copy it. A secure automated bridge needs a NOMAD-side **signed or immutable** order/readiness event, not just a read credential.

---

## 5. Secure delivery completion

### 5.1 Required properties

- Four-digit code for Partner UI compatibility.
- Code generated and verified by the DELIVERY backend.
- No plaintext code stored in Firestore or returned to the Partner.
- Strict online attempt limits and rate limiting.
- One-time, time-bound verification token followed by an atomic completion.
- Auditable attempts, locks and completions.
- No `4821` or equivalent development override in production.
- No direct client-side status write that can bypass the backend.

### 5.2 Code generation and storage

- Generate with a CSPRNG: `crypto.randomInt(0, 10000)` rendered as four digits (including leading zeros).
- Store only a keyed hash: `HMAC-SHA-256(serverPepper, jobId + ":" + codeVersion + ":" + code)`, optionally strengthened with Argon2id. The pepper lives in DELIVERY Secret Manager, never in Firestore or the client.
- Store `codeVersion`, `issuedAt`, `expiresAt`, `consumedAt`, `lockedUntil`, `failedAttempts`, and `codeHash`. Never store the plaintext.
- Return the code **once** to an authorized Admin over TLS with `Cache-Control: no-store`; never expose it via a normal GET, list, log, analytics event or error response.
- Reissuing a code increments `codeVersion`, invalidates the previous hash and is audited.
- The Partner never receives the code or the hash.

### 5.3 Verification and completion flow

1. Partner requests `POST /v1/partner/jobs/{jobId}/verify-code` with the four-digit code.
2. Backend checks the partner is the active assignee, the job is `DROP_ARRIVED`, a code exists, the code is not expired/consumed/locked, and rate limits allow the attempt.
3. Backend records an attempt (no code value), compares hashes in constant time, and on success issues a short-lived, one-time `verificationToken` (random 32 bytes; hash stored; TTL 120 seconds).
4. Partner calls `POST /v1/partner/jobs/{jobId}/complete` with the token and proof fields.
5. Backend consumes the token and completes the job in one transaction: job `DELIVERED`, assignment `COMPLETED`, code consumed, event appended, audit record written, partner availability recalculated.
6. Repeated completion with the same idempotency key returns the existing completion; a different request after completion returns `409 ALREADY_DELIVERED`.

### 5.4 Attempt limits

Recommended defaults, configurable by environment and logged with each change:

- Per job: 5 failed attempts per 15 minutes, 10 per 24 hours, maximum 20; after the threshold, lock for 30 minutes.
- Per partner UID: 20 failed attempts per hour, 100 per day; exponential backoff after repeated locks.
- Per IP/device fingerprint: 100 verification requests per hour; Cloud Armor/API gateway rate limit for unauthenticated traffic.
- Successful verification clears the job attempt counter but retains immutable attempt records.
- Return `423 CODE_LOCKED` with `retryAfter`; do not reveal whether a guessed code was close.

A four-digit code has only 10,000 possibilities. The pepper prevents offline brute force if Firestore is exposed; the online limits are essential and must be enforced server-side, not in the Partner client.

### 5.5 Buyer retrieval without trusting mutable NOMAD fields

**Initial release:** no Buyer API. The Admin/operator receives the code once from the DELIVERY backend and gives it to the buyer through an independent channel (phone call, SMS from an approved provider, or in-person handover). The code is bound to the DELIVERY job, not to a mutable NOMAD field.

**Phase 2 (proposed, not approved):** a DELIVERY buyer-claim flow:

- Admin issues a one-time claim invite to a phone number that the operator independently verified.
- The Buyer opens a DELIVERY-hosted claim page, verifies the claim token (and optionally an OTP), and retrieves the delivery code.
- The claim token is DELIVERY-owned and one-time; it is not a NOMAD order proof.
- Even this flow must not claim that the NOMAD order belongs to the buyer unless NOMAD supplies a signed claim.

**Do not** use `buyerId`, `buyerPhone` or `orderId` from NOMAD as the sole gate for retrieving a delivery code. Those fields are mutable.

### 5.6 Production demo override

- The backend must have no hard-coded `4821` path. A production request containing `4821` is treated like any other code and will normally fail.
- The existing demo override in `delivery_app/src/config/demoDelivery.ts` and `AppProvider.tsx:1461-1474` must be removed or hard-disabled in production as part of implementation.
- Test codes must be environment-specific fixtures or emulator-only, not production configuration.
- CI must fail if a production build contains a demo-code literal or an enabled `VITE_DEMO_DELIVERY_OTP`.

---

## 6. Admin and Partner integration risks

| Risk | Current evidence | Required change (planned) |
|---|---|---|
| Single live-offer expiry is not reconciled | `delivery_admin/src/state/OperationsProvider.tsx:253-265` handles simulated offers/batches, not single live offers; Partner hides expired offers at `delivery_app/src/context/AppProvider.tsx:1094-1110` | Backend scheduled expiry endpoint; offer status `EXPIRED`; job returns to `READY_FOR_ASSIGNMENT`; Admin notification |
| Rejection after acceptance | Partner rules allow `partnerResponse` with unchanged status (`delivery_app/firestore.rules:506-519, 527-532, 585-594`); Admin releases on `rejected` (`delivery_admin/src/state/operationsReducer.ts:588-601`) | Backend rejects reject after acceptance; rules deny partner status/rejection writes outside the API; state machine check |
| Reassignment wipes codes | Full PATCH without update mask (`delivery_admin/src/services/deliveryWrite.ts:43-47, 173-180`); `dropOtp` forced null (`partnerAppIntent.ts:525-527`) | Code is job-level, not assignment-level; backend reassignment preserves `codeHash`/version; no full-document replacement |
| Admin polling and scalability | Admin fetches the whole `deliveries` collection every 60 s, Tracking about every 10 s (`delivery_admin/src/services/liveDeliveries.ts:298-356`; `OperationsProvider.tsx:289-...`) | Backend list endpoints with filters/pagination; start with polling, add SSE/webhooks later; no full-collection scans |
| Admin UID alignment | Rules hard-code `Xa09IjoJrhPBvuJVWALOuCCHcvZ2` (`delivery_app/firestore.rules:11-15`); Admin allow-lists emails (`delivery_admin/src/config/firebase.ts`) | Replace with Firebase custom claims checked by the backend; migrate the rules only in DELIVERY; verify the real admin UID before rollout |
| Partner direct status writes | `delivery_app/firestore.rules:651-675` permits partner transitions; completion is client-side (`deliveryRequests.ts:816-924`) | All mutations through the backend; Firestore rules default-deny client writes; server-only Admin SDK |
| Legacy `dropOtp` compatibility | Partner reads/falls back (`deliveryRequests.ts:275-281, 861-864`); Admin displays legacy (`DeliveryDetailPage.tsx:136`) | One-time migration: hash legacy codes, keep job-level, never return plaintext; retire the legacy field after migration |
| Admin UI claims a buyer code exists when absent | `DeliveryDetailPage.tsx:136-137`; `BatchDetailPage.tsx:130` | Use API `deliveryCode.issued`; show “Code not issued” / “Operator-issued code” explicitly |
| Production demo OTP | `delivery_app/src/config/demoDelivery.ts:9-14`; bundle contains `4821` strings and offline fallback | Remove demo override; CI guard; no production `VITE_DEMO_DELIVERY_OTP` |
| Buyer code has no producer | Previous audit: no `buyerOtp` writer; Admin publishes none; Buyer cannot write DELIVERY | Initial release uses DELIVERY-issued code; automated Buyer integration deferred |

---

## 7. Feasible versus infeasible

### Feasible now without touching NOMAD

- Manual Admin-mediated job creation with operator attestation.
- DELIVERY-owned job IDs, offers, assignments, events and delivery codes.
- Backend-authoritative partner authentication, KYC review and job execution.
- Server-side code verification and completion.
- Multiple concurrent jobs per partner, subject to capacity.
- Legacy `dropOtp` migration within DELIVERY.
- Read-only convenience from public NOMAD data **only if clearly labelled untrusted**, and preferably not in the first release.

### Not feasible now

- Automated proof that a NOMAD order belongs to a given buyer.
- Automated ingestion of NOMAD order readiness.
- Direct Buyer/Seller writes to DELIVERY.
- A NOMAD service account or IAM grant.
- NOMAD Cloud Function deployment or modification.
- A production-hardcoded or client-readable delivery code.
- Direct Partner completion writes that bypass the backend.

---

## 8. Final recommendations

1. **Approve the manual-only first release.** No claim of buyer-verified NOMAD ownership.
2. **Build a DELIVERY backend** as the only authority for job creation, assignment, execution and completion. Do not put it in NOMAD.
3. **Use DELIVERY-issued four-digit codes** with server-side hashing, attempt limits and atomic completion.
4. **Keep NOMAD untouched.** Do not add fields, rules, indexes, functions, IAM or credentials.
5. **Record provenance** on every job: `operator_attested`, `untrusted_external_reference`, `data_source=operator_entered`.
6. **Defer automated Buyer integration** until a signed NOMAD order/readiness claim or an explicitly approved bridge exists.
7. **Remove the demo OTP path** and all client-side completion authority in production.
8. **Migrate legacy `dropOtp`** by hashing existing DELIVERY values before disabling the old direct-write path.
9. **Do not mark any security issue resolved** until the backend, rules, tests and pilot evidence are approved.

---

## 9. Decisions requiring explicit approval

1. Approve manual Admin-mediated creation as the only initial-release ingestion path.
2. Approve DELIVERY backend as the sole write authority for delivery jobs, offers, assignments and completion.
3. Approve DELIVERY-issued codes delivered to buyers out-of-band for the pilot.
4. Approve no NOMAD changes and no automated NOMAD integration in the first release.
5. Approve the provenance labels and the explicit “not buyer-verified” limitation.
6. Approve the API contract and status model in `DELIVERY_API_CONTRACT.md`.
7. Approve the phased roadmap and its checkpoints in `DELIVERY_IMPLEMENTATION_ROADMAP.md`.
8. Approve the documentation location under `delivery_admin/docs/phase-0/`.

---

**End of Phase 0 security review.**
