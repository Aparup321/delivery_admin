# Shared Firebase delivery workflow

The Admin App and Partner App use the existing `partners/{uid}` and
`deliveries/{deliveryId}` documents.

## Partner state

`partners/{uid}` keeps separate concepts:

- `applicationStatus`: `draft`, `submitted`, `under_review`, `approved`, or `rejected`
- `status`: `pending`, `active`, or `paused`
- `isOnline`: the partner device's availability signal
- `lastLocation` and `lastLocationUpdatedAt`: the partner's last account location
- `adminReview`: the administrator decision metadata
- `adminSuspension`: suspension metadata

The Admin App only treats a linked partner as assignable when the application
is approved, the account is active, the partner reports online, required local
documents are valid, the vehicle/service-area rules pass, and the partner has
no active assignment.

## Delivery state

An assignment is published to `deliveries/{deliveryId}` with:

- `partnerUid`: the Partner App Firebase UID, not the admin directory ID
- `status: assigned`
- `adminStatus: Pending`
- `pickup`, `destination`, and delivery metadata
- `expiresAt`
- `events`
- `currentLocation`

The Partner App listens to deliveries filtered by `partnerUid`. It accepts or
rejects the assigned document transactionally, then advances the shared status
through `accepted`, `pickup_arrived`, `picked_up`, `in_transit`, `drop_arrived`,
and `delivered` (or `cancelled`).

## Required Partner App Firestore rule change

The current Partner App rules allow a partner to create a delivery only when
its status is already an in-progress status. That blocks the Admin App from
creating the initial `assigned` offer. The Partner App rules must allow the
trusted administrator to create an assigned delivery document, while keeping
partner writes restricted to the authenticated partner and valid transitions.

Add an administrator create branch to `match /deliveries/{deliveryId}` similar
to:

```text
allow create: if isAdmin()
  && request.resource.data.partnerUid is string
  && request.resource.data.status == 'assigned'
  && request.resource.data.deliveryId is string
  && request.resource.data.pickup is map
  && request.resource.data.destination is map;
```

Keep the existing partner create rule and the existing partner ownership checks.
Do not replace `isAdmin()` with a frontend email allow-list. The trusted admin
UID/claims must be managed in the Firebase security boundary.

The existing `allow update: if isAdmin()` branch then permits the Admin App to
cancel or reassign a delivery. Before production, replace the hardcoded admin
UID with a custom-claims or administrator-document authorization function.

## Synchronization note

The Admin App currently uses its existing Firestore REST fallback and refreshes
partner and live delivery data once a minute, pausing automatic polling while
the tab is hidden and for the rest of the day when Firestore answers
`429 Quota exceeded` (the daily quota resets at midnight Pacific Time). The
Partner App uses Firestore SDK `onSnapshot` listeners. Moving the Admin App to
the Firebase Web SDK is the next step for true bidirectional realtime listeners;
do not claim zero-latency Admin updates while the REST fallback is enabled.

## Admin data connections added in the current app

- Partner profiles, `partner_documents`, `vehicles`, presence heartbeats and
  `training_progress` are read from `delivery-231a0` after Firebase sign-in.
  Training is shown as a completed/total module count on the partner profile
  and KYC details; it never gates eligibility by itself.
- Manual job creation records operator provenance in the shared
  `admin_state/operations` document: an untrusted external reference, seller
  contact, verification method/evidence, operator identity and timestamp.
  The UI labels these jobs **Operator-entered · not verified against NOMAD**.
  A recent delivery with the same external reference and seller is rejected as
  a duplicate candidate.
- Unassigned jobs live in the shared workflow document. Assigning a partner
  publishes `deliveries/{deliveryId}`; reassignment uses an update mask that
  excludes `dropOtp`, so legacy codes and future buyer-code fields survive.
- The Admin App never issues a login or delivery OTP. The DELIVERY backend
  mints the four-digit buyer handover code when the partner accepts and reveals
  it to the buyer in their app; the console never generates or displays the
  plaintext backend code. A `buyerOtp` written by the retired console workflow
  remains visible read-only as a legacy code. The console labels the state as
  buyer code issued, legacy code, backend issues on acceptance, or no code.
- The **Partner accept timer (minutes)** setting defaults to 2 and is validated
  between 1 and 60. It controls both the direct Firestore `expiresAt`
  (`assignedAt + minutes × 60,000`) and the gateway `expiresInSeconds`
  (`minutes × 60`) used by create-offer and reassign requests.
- Assignment remains manual. When a partner's live location is fresh, the
  eligible list is sorted by straight-line distance to pickup and the nearest
  row is labelled **Nearest**. No partner is selected automatically.
- A partner rejection after acceptance is ignored by the Admin reconciler and
  recorded as an invalid transition. The Partner App rules still need to deny
  that write; the Admin client cannot enforce another client's rules.
- A live single offer past `expiresAt` is shown as expired and can be released
  manually by reassignment or Remove partner. Automatic release requires a
  server-side sweep to avoid racing an acceptance.

## DELIVERY gateway intake

The Admin client now includes `src/services/deliveryBackend.ts`, a typed client for
the `/v1` DELIVERY gateway. It is disabled until `VITE_DELIVERY_API_BASE_URL`
is set to a gateway base ending in `/v1`.

The **Order intake** page uses only the implemented gateway operations:
`GET /v1/admin/session`, `GET /v1/admin/delivery-jobs` and
`POST /v1/admin/delivery-jobs`.
Manual jobs carry the approved `CreateJobRequest` fields, including
`operatorVerification` and an untrusted `externalReference`. The page labels
the result operator-verified, never buyer-verified, and never claims to have
retrieved or verified a NOMAD order automatically. It does not issue a delivery
code; the backend mints it on partner acceptance.

When the gateway session is live, delivery detail reads the matching backend
job by display id (falling back to the job list) and surfaces the backend
status, offer deadline, and code-issued metadata. Assignment and reassignment
try the gateway first and fall back to the direct Firestore offer path when no
gateway job or partner matches. The assignment policy panel then shows a
gateway-only **Expire due now** action that calls
`POST /v1/internal/offers/expire-due` with the admin token. Without a live
gateway session, none of these actions are shown.

The gateway does not yet implement Admin partner/KYC endpoints, Admin job
updates, or eligible-order retrieval. The client keeps those methods for the
approved contract but the intake page does not call them. No plaintext delivery
code is stored in page state, localStorage, shared workflow state or logs.
