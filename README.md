# PicDrop + HopNgo · Delivery Operations

Internal delivery-operations console built with React, TypeScript, and Vite. It includes a **manager demo** with seeded partners, deliveries, KYC applications, and audit history, plus a real Firebase sign-in that loads delivery_app partner records automatically.

## Run locally

Requires Node.js 22.6+ and npm.

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Fill `.env.local` with the Firebase web-app values from the same project delivery_app uses, then restart Vite. Open the URL printed by Vite. If the partner app already uses `http://localhost:5173`, the console prints `http://localhost:5174` instead.

## Manager demo

Demo access is enabled by default. On the login screen:

1. Choose **Demo access**.
2. Keep the prefilled demo email.
3. Click **Send demo OTP**.
4. Enter the demo code **`123456`**.

Opening the demo resets the local workflow to seeded demo partners, deliveries, KYC applications, notifications, and audit history. No Firebase account is required for the demo itself. The demo session lasts for the current browser tab.

The demo directory contains two accounts:

- **`admin@picdrop.demo`** — main administrator with full access.
- **`dispatch@picdrop.demo`** — restricted administrator with the Deliveries and Partners sections plus their management actions, but no KYC onboarding decisions, Audit Logs, Settings, or administrator management.

Use either email on the demo login form with the code **`123456`** to preview the two access levels.

To load live delivery_app partners while staying in the demo, open **Partners → Partner app → Sign in to load live partners**. That connects a Firebase administrator only as a data source: the demo identity stays active in the console, while partner reads and account write-through use that Firebase session. Once connected, live data refreshes automatically and survives a reload through the persistent Firebase session.

The OTP is a fixed walkthrough code, not a security control. Before a real production launch, set:

```ini
VITE_DEMO_MODE=false
```

That hides demo access and removes the demo session on the next load. Never leave demo mode enabled on a public deployment.

### Demo partner app logins

The **Demo data** settings tab lists synthetic partner phone numbers for the delivery_app demo OTP. They are not real numbers and cannot receive SMS. If the partner app stores one of those numbers in `partners/{uid}`, the next sync links that live record to the matching admin demo partner by full phone number. Approve the submitted onboarding, then suspend/reinstate the linked account to demonstrate the admin decision writing back to the partner app. A sign-in-only partner remains **KYC pending** until the onboarding form is submitted.

Partner suspension requires the administrator to choose a whole-number duration from **1 to 365 days** and provide a reason. The suspension end date is shown in the partner directory, activity view, and partner profile. When the period ends, the console automatically restores the partner's eligibility; the same deadline and day count are written to the linked `delivery_app` partner document under `adminSuspension.until` and `adminSuspension.days`. A manual restore clears the scheduled deadline immediately.

When a partner raises a support ticket from **delivery_app**, the app publishes it to the shared `support_tickets` collection. The Support page polls that small collection every 30 seconds (and has a manual **Refresh tickets** button). A newly seen ticket creates one unread **Partner Support Ticket** notification in this console. Opening the notification goes to the linked partner profile, or to Partner app data when the ticket's account has not been linked yet.

## Real Firebase sign-in

The **Firebase sign-in** tab is the real access gate. Real sign-in has no demo password or OTP.

1. In Firebase Console, enable **Authentication → Sign-in method → Email/Password**.
2. Create the operations administrator under **Authentication → Users**.
3. Set `VITE_ADMIN_EMAILS` to a comma-separated allow-list of administrator emails.
4. Allow that account’s UID in `delivery_app/firestore.rules`.
5. Sign in with that email and password on the console login screen.

The email must also have an active record in **Administrators**. The seeded directory resolves `admin@picdrop.demo` as the first main administrator. Add other Firebase accounts from **Administrators** before they sign in; an unlisted email sees an **Access not provisioned** screen.

After sign-in, partner records sync from Firestore automatically. The same connection can be attached from the demo without switching the console identity. No project fields, manual token, connection test, or save step is needed. The console refreshes full synced records every five minutes, an online-only partner presence query every 15 seconds, and support tickets every 30 seconds while that page is open. It also refreshes when the window regains focus. This is the current REST fallback; it is not a Firestore Web SDK listener. If Firestore answers `429 Quota exceeded`, automatic sync pauses until the daily quota resets at midnight Pacific Time and the console shows the reset time instead of repeating the failed request; cached records remain available. The Partner sync tab shows the signed-in account, project, last sync, and cached partner count, with a manual **Sync partner data** button.

A delivery_app partner document created at sign-in contains only the verified mobile number and no application fields. KYC Review lists that record as **KYC pending** with **Awaiting onboarding** in place of the approve/reject actions; approval becomes available only after the partner submits the onboarding wizard.

The Firebase refresh token is stored in the browser's `localStorage`, so the console reconnects and syncs delivery_app data automatically after a restart. A persisted session stops working 30 days after the original sign-in and then requires a fresh Firebase sign-in. The short-lived ID token is refreshed on demand. The password is never stored. Signing out clears the persistent Firebase session, demo session, and partner token. On a shared computer, sign out when finished.

The email allow-list is a client-side gate for the console shell. It is not a security boundary: Firestore rules and API key restrictions remain authoritative. With demo mode disabled, production Firebase sign-in fails closed when `VITE_ADMIN_EMAILS` is empty.

## Administrators

**Administrators** is visible only to main administrators. The directory supports one or two active main administrators:

- **Main administrator** — full access to every section and action, including KYC onboarding approval/rejection and administrator management.
- **Restricted administrator** — only the sections and actions selected by a main administrator. Onboarding decisions and administrator management can never be delegated.

A main administrator can add an account, change its sections and actions, and deactivate or reactivate it. Deactivation blocks sign-in while keeping the recorded access. The directory always keeps at least one active main administrator and refuses a third active main administrator. Every change is written to the audit log.

Section access controls navigation and direct URLs. Action access controls the reducer, so a restricted account cannot perform blocked writes even if it reaches a screen through a stale link. Accounts without an active directory record see **Access not provisioned** instead of the console.

### Directory scope

The administrator directory is stored in the console's local data, like KYC decisions, assignments, and audit history. It is **not yet a shared server-backed directory**:

- A new account exists only in the browser profile where the main administrator created it. Add the account again in another browser profile, or move to a shared directory before relying on it across devices.
- Firebase Authentication and `VITE_ADMIN_EMAILS` still decide who can complete Firebase sign-in.
- The current `delivery_app/firestore.rules` authorizes one administrator UID. Additional Firebase administrators need a matching rules update before live partner sync works for them.

## Verify

```sh
npm run check
```

This runs the production TypeScript/Vite build and the Node test suite.

## Routes

- `/admin` — operations overview, attention queue, live delivery map, and recent audit activity.
- `/admin/deliveries` — searchable, filterable, sortable delivery queue and delivery creation.
- `/admin/backend-intake` — manual operator-verified intake through the DELIVERY gateway. It creates jobs only in DELIVERY; the backend mints the buyer handover code on partner acceptance, and the console never issues or displays a plaintext code. Automated NOMAD order retrieval is not part of this phase.
- `/admin/tracking` — live delivery_app delivery monitor with selected-delivery map, partner location freshness warnings, protected customer details, partner-published lifecycle events, and text handover proof (recipient name, note, verification time) when present. The page polls every 10 seconds while visible.
- `/admin/deliveries/:id` — milestones, delay/cancellation actions, assignment and offer history.
- `/admin/deliveries/:id/assign` — eligibility-based partner assignment and partner offers.
- `/admin/partners` — **All partners** directory and profile, verification, delivery history, and account controls.
- `/admin/partners?view=activity` — partner activity history with suspension and reinstatement controls.
- `/admin/partners?view=new` — **Create partner** record with mandatory KYC documents marked missing.
- `/admin/partners?view=expiring` — **Expiring documents** view for expired documents and documents due within 30 days.
- `/admin/partners?view=app` — delivery_app partner records synced from Firestore, with linking and live account actions.
- `/admin/kyc` — unified onboarding KYC queue for local and synced delivery_app applications, including sign-in-only records as KYC pending. A read-only **Details** action shows the submitted application, applicant contact, KYC documents, and synced delivery_app fields before a main administrator decides.
- `/admin/notifications` — event-driven notifications with read state and record navigation.
- `/admin/support` — partner support tickets synced from delivery_app, with open/resolved status and resolution write-through.
- `/admin/audit-logs` — searchable, filterable administrative audit history and CSV export.
- `/admin/settings` — simple **General**, **Partner sync**, and **Demo data** tabs.
- `/admin/administrators` — main-administrator-only directory with the two-main limit, section/action restrictions, and deactivate/reactivate controls.

## Firebase connection

The console reads its Firebase defaults from Vite environment variables:

```ini
VITE_DEMO_MODE=true
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_API_KEY=your-web-api-key
VITE_ADMIN_EMAILS=ops@example.com,lead@example.com
VITE_FIREBASE_FIRESTORE_DATABASE_ID=(default)
VITE_FIREBASE_PARTNERS_COLLECTION=partners
VITE_DELIVERY_API_BASE_URL=https://<region>-delivery-231a0.cloudfunctions.net/deliveryApi/v1
```

- `VITE_DELIVERY_API_BASE_URL` is the deployed DELIVERY gateway base including `/v1`. If it is empty, the backend intake page stays disabled and no backend request is made. The backend writes jobs, offers, assignments and delivery codes only in DELIVERY. Until the gateway session is live, or for legacy records with no matching backend job/partner, assignment offers continue through the direct delivery_app Firestore path. The Admin client never queries NOMAD.
- `projectId` and `apiKey` are required for real Firebase sign-in and automatic partner sync.
- Partner data is read from the configured Firestore collection (default `partners`) automatically after Firebase sign-in; no token or project fields are entered in the console.
- The Firebase refresh token is persisted in the browser so the connection survives app restarts. It is cleared by **Sign out**.
- Partner account actions (KYC approval/rejection and suspension/reinstatement) are PATCHed to the matching `partners/{uid}` document so delivery_app can react immediately.
- Assigning a partner to a delivery writes an offer into delivery_app's `deliveries/{deliveryId}` collection (pickup/drop coordinates, distance, ETA, payout, item count, payment mode, expiry window) so the partner app receives it live; cancelling an assigned delivery PATCHes the cancellation onto the same document. The console never issues a login OTP or a plaintext delivery code. The DELIVERY backend mints the four-digit **buyer handover code** when the partner accepts and reveals it to the buyer in their app; legacy admin-issued codes remain visible read-only and survive reassignment through update masks. Offers publish `dropOtp: null`. The partner app's acceptance and lifecycle updates flow back into the same record for `/admin/tracking`. Delivery writes target `deliveries` explicitly; partner account actions continue to target the configured `partners/{uid}` collection. A delivery-shaped document under `partners/{deliveryId}` is a stale misfile and will never appear in the partner app's Orders tab.
- When `VITE_DELIVERY_API_BASE_URL` is set and `GET /v1/admin/session` succeeds, assignment and reassignment use the DELIVERY gateway first (create/publish offer or reassign the active assignment) with the configured partner accept timer. A legacy delivery with no matching gateway job or partner continues through the direct Firestore offer path, so the console keeps working before the gateway is deployed. Delivery detail also reads the gateway job and code status when the session is live.
- Manually created jobs record operator provenance in `admin_state/operations`: an untrusted external order reference, seller contact, verification method/evidence, operator identity and timestamp. The UI labels these jobs **Operator-entered · not verified against NOMAD**; a recent delivery with the same reference and seller blocks duplicate creation. Unassigned jobs remain in the shared workflow document and are written to `deliveries/{deliveryId}` when an offer is published.
- Partner onboarding training is read from `training_progress` and shown on the partner profile and KYC details. `partner_documents` metadata, `vehicles`, presence and `partners` records continue to sync from DELIVERY.
- The console polls the partner app's live deliveries once a minute (while a Firebase administrator session is connected) and reconciles terminal events: when the partner completes or cancels a delivery in their app, the matching local assignment is released and the delivery record is marked Completed or Cancelled with an audit entry. The dedicated Tracking page uses a 15-second visible-tab poll with a 5-second read cache and a two-minute stale warning, so the partner marker stays useful without increasing the cadence of every other page. Pages share one short-lived read cache, so navigating between Overview, Deliveries, Tracking and a delivery detail does not re-read the collection each time. This keeps partner eligibility accurate — without it, a partner stayed "already on an active delivery" forever after their first assignment. Offline partners are ineligible: an assignment written while the partner cannot see offers would expire before they could respond. When live partner-app data is connected, partners without a current linked delivery_app record are marked **Not linked**; assigning one records the local decision but warns that no offer was sent. Link the partner from **Partners → Partner app** first.
- Administrator workflow state — deliveries, partner directory, applications, documents, assignments, offers, notifications, audit history, settings, and the administrator directory — is stored in Firestore at `admin_state/operations` and loaded after Firebase sign-in. Browser `localStorage` remains a cache/offline copy. Live partner, ticket, and delivery caches stay local and are refreshed from their own collections.
- The shared workflow document is loaded on sign-in, saved after local changes, and refreshed every 60 seconds. If another administrator has newer changes while this browser has unsaved changes, the console keeps the local state and reports a conflict instead of silently overwriting it.
- Live delivery_app orders are imported into the admin queue on each partner sync. Acceptance, rejection, pickup and transit events update the local order, and an accepted order cannot be reassigned from the console without cancelling it first. Rejected offers release the rider and notify operations.
- Approved delivery_app accounts are imported into **All partners** automatically. Their `partner_documents` metadata is synced into **KYC Review → Details**, where each required document can be marked verified/rejected with an expiry date. Approval is blocked until required live documents are uploaded, reviewed and unexpired.
- Each assignment shows a publication state: **Not linked**, **Pending**, **Published**, or **Failed**. A failed write remains retryable from the delivery record.
- Distance, ETA, and payout now use the selected pickup/drop coordinates instead of the old area-name lookup.
- A 403 usually means Firestore rules do not allow the signed-in UID, or the API key’s HTTP-referrer restriction does not include the console origin. A 429 with `Quota exceeded` means the project's daily Firestore read quota is used up: automatic sync pauses until the next Pacific-midnight reset, and the console keeps the cached partner and delivery rows. Enable billing on the Firebase project or wait for the reset to resume live reads.
- `VITE_*` values are embedded in the browser bundle. Never put service-account or Admin SDK credentials in `.env.local`.

## Deploy

`firebase.json` includes an SPA rewrite, long-lived caching for hashed assets, and security headers (HSTS, CSP, no framing, no MIME sniffing, restricted permissions).

```sh
npm ci
npm run check
firebase use your-project-id
firebase deploy --only hosting
```

For a manager walkthrough build, demo mode can stay enabled and Firebase values are optional. For a real production deploy:

- Set `VITE_DEMO_MODE=false` and `VITE_ADMIN_EMAILS` in the build environment.
- Set the Firebase web-app values in the build environment.
- Deploy the delivery_app Firestore rules that allow the administrator UID.
- Restrict the web API key to the production console origin and the required Firebase APIs.
- Keep `robots.txt` and the `noindex` metadata in place.
- Replace the `console.error` in `src/components/AppErrorBoundary.tsx` with your production error reporter.

## Current limitations

- Partner records and delivery_app live deliveries are read from Firebase through the REST fallback (full partner sync every five minutes, live deliveries once a minute, an online-only presence query every 15 seconds while visible, support tickets every 30 seconds on the Support page, and the Tracking page's 10-second visible-tab poll), not a Firestore Web SDK realtime listener. Automatic polling pauses while the tab is hidden and after a `429 Quota exceeded` until the daily reset; pages share one short-lived delivery cache. Live orders are imported into the shared queue; KYC decisions, delivery assignment, offers, notifications, audit history, settings, and the administrator directory are stored in the Firestore `admin_state/operations` document, with `localStorage` used as a cache/offline copy. The shared document is a transitional single-document store; archive old audit history before it approaches Firestore's 1 MB document limit. Admin document reviews, ticket resolutions, and partner-account decisions are written to Firestore. The Partner App rules must allow the trusted admin UID to create `deliveries/{deliveryId}` with `status: assigned`; otherwise assignment publication fails with permission denied. KYC-pending rows are informational until the partner submits onboarding. Clearing browser data or using another device loses those local records. Signing out clears the sessions but leaves those local workflow records in the browser profile.
- A single published live offer that passes `expiresAt` is hidden by the Partner App but is not automatically released by this client. The delivery detail shows the deadline and lets an administrator reassign or remove the partner; automatic release needs a server-side sweep to avoid racing an acceptance. Likewise, the Admin ignores a partner rejection after acceptance, but the Partner App rules must deny that write for a complete enforcement boundary.
- Administrator access is resolved from the local directory after Firebase sign-in. A restricted administrator created on another device or browser will not exist there yet and is shown **Access not provisioned** until the account is added in that profile or the directory is moved to a shared backend.
- The KYC **Details** view combines the synced delivery_app partner document with `partner_documents`, `vehicles`, and `training_progress` metadata. KYC files remain in Firebase Storage and are opened with the administrator token; the console never stores a second copy.
- The delivery_app demo creates one stable Email/Password Firebase account per mobile number, so re-entering a number resolves to the same UID and its submitted application after sign-out, a number switch, a browser restart or on another device. Existing anonymous accounts are linked to that credential on the next sign-in. A sign-in-only row remains **KYC pending** until onboarding is submitted; rows left by earlier anonymous test accounts remain in the queue until their partner documents are removed from Firestore.
- Demo access is a walkthrough shortcut, not an authentication mechanism. Disable it with `VITE_DEMO_MODE=false` before production.
- The app does not include partner-app messaging, payments, document upload, external notifications, routing, or ETAs. A partner is only assignable after application approval, account activation, online availability, and required document verification; approval alone intentionally leaves newly submitted documents in `Submitted` state.
- Maps use interactive Leaflet views over public OpenStreetMap raster tiles: drag to pan, scroll or use the controls to zoom, and click the create-delivery map to place a stop. Location sharing is best-effort and only available while the partner is online; the tracking map refreshes about every 10 seconds and can follow the partner marker.
