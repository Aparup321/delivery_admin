# DELIVERY Implementation Roadmap — Phase 1 and First Release

**Status:** Proposed. No implementation is authorized by this document.  
**Related:** `PHASE_0_SECURITY_REVIEW.md`, `DELIVERY_API_CONTRACT.md`, `Fafo_Buyer/docs/fafo_delivery_architechture.md`.

---

## 1. First-release scope

### Included

- Grocery deliveries.
- Restaurant deliveries.
- Manual Admin-mediated job creation with independent operator verification.
- Partner onboarding, KYC submission and Admin review/approval.
- Partner availability and capacity.
- Partner assignment and offers.
- Single and multiple concurrent deliveries per partner (capacity-limited).
- Pickup confirmation.
- Delivery status tracking.
- Admin tracking/status view.
- Secure completion using a DELIVERY-issued code where the job has one.
- Legacy `dropOtp` migration inside DELIVERY.
- Audit trail for job, offer, assignment, KYC and completion actions.

### Excluded from the first release

- Hospital orders.
- Advanced cancellation workflows (Admin cancellation remains the safety valve).
- Automated NOMAD integration, NOMAD reads as authority, or NOMAD writes.
- Buyer-generated delivery codes.
- FCM push notifications if pull-based tracking is sufficient.
- Batch/grouped multi-order assignment UI and API.
- Payment settlement, refunds and payout automation.
- Parcel delivery endpoints, while keeping the schema extensible for future parcel support.

### Architectural boundaries

- All new delivery operational data lives in `delivery-231a0`.
- NOMAD (`nomad-815ab`) remains untouched: no Firestore, rules, indexes, functions, IAM, credentials or configuration changes.
- Admin and Partner clients never write delivery state directly; the DELIVERY backend is the only write authority.
- The first release does **not** claim buyer-verified NOMAD ownership; jobs are labelled `operator_attested`.

---

## 2. Recommended repository layout

No approved DELIVERY backend exists today. An **untracked `delivery_app/backend` scaffold** is present, containing only `src/domain/delivery.ts`, package/tsconfig files and empty `tests`/`docs` folders. It has no HTTP entrypoint, routes, auth, Firestore access, deployment artifact or tests. It must remain untouched until Phase 0 approval.

Recommended options, in order:

1. **New repository `delivery_backend`** containing the API, domain logic, Firestore schema, rules, tests and deployment configuration.
2. If a separate repository is not permitted, adopt the existing `delivery_app/backend` scaffold as the approved backend location after a review; add the missing service, auth, storage and test layers.
3. A `functions/` or `backend/` directory inside `delivery_admin` with a clearly separated Node/TypeScript service.

Do not place the backend in `Fafo_Buyer`, `Fafo_Seller` or `nomad_grocery_v2`. Do not add NOMAD functions.

**Repository rule conflict:** `delivery_app/AGENTS.md` currently says not to add backend logic or invent endpoints without explicit instruction. Phase 0 approval would be that instruction; until then the scaffold and this roadmap are planning artifacts only.

Documentation for this phase is in `delivery_admin/docs/phase-0/`.

---

## 3. Phase plan

### Phase 0 — Approval and contract freeze

**Objective:** Freeze the security decisions, API contract and scope before code.

**Repositories affected:** none (documentation only).

**Dependencies:** none.

**Tasks:**

- Review and approve `PHASE_0_SECURITY_REVIEW.md`.
- Review and approve `DELIVERY_API_CONTRACT.md`.
- Confirm the first-release scope and exclusions.
- Confirm no NOMAD changes are authorized.
- Confirm documentation location and owners.
- Confirm the DELIVERY backend repository/location.

**Tests:** document review only; no runtime tests.

**Exit criteria:** written approval of the security review, contract and roadmap; named implementation owner; no unresolved blocking security question.

**Approval checkpoint:** **required before Phase 1.**

---

### Phase 1 — DELIVERY backend foundation

**Objective:** Create a secure backend skeleton and lock the DELIVERY data boundary.

**Repositories affected:** new `delivery_backend` or the approved `delivery_app/backend` scaffold; `delivery_admin` and `delivery_app` only for API client scaffolding later.

**Dependencies:** Phase 0 approval.

**Tasks:**

- Create the backend service with environment separation (dev/staging/prod) in `delivery-231a0`.
- Implement Firebase ID token verification and custom-claim authorization.
- Define Firestore collections and indexes for jobs, offers, assignments, events, KYC, code attempts, verification tokens, idempotency and audit.
- Configure Firestore/Storage rules: clients cannot mutate protected collections; backend uses Admin SDK.
- Add secrets management for the code pepper and service credentials in DELIVERY only.
- Add structured logging/redaction, request IDs and audit event primitives.
- Add health/readiness endpoints and deployment configuration.
- Add CI with type checks, lint, unit tests, emulator tests and secret scanning.
- Add a migration plan for existing `deliveries`/`partners` data in DELIVERY (read-only inspection first).

**Testing requirements:**

- Unit tests for token verification, permission matrix, error envelope, redaction and versioning.
- Firestore emulator tests for default-deny client writes and backend-only writes.
- Auth emulator tests for partner/admin claims.
- No NOMAD emulator or NOMAD credentials.

**Exit criteria:** backend deploys to a non-production DELIVERY environment; unauthenticated and unauthorized requests fail closed; no plaintext code storage; audit logs working; rules review passes.

**Approval checkpoint:** before onboarding data or job creation is enabled.

---

### Phase 2 — Partner onboarding and KYC

**Objective:** Move partner onboarding/approval to the backend API without weakening the existing workflow.

**Repositories affected:** `delivery_app` (API client), `delivery_admin` (KYC review API client), `delivery_backend`.

**Dependencies:** Phase 1 auth, partner/KYC schema and storage rules.

**Tasks:**

- Implement `A1`, `A3`, `A4`, `A5`, `A6`, `A7`, `A8`.
- Implement Admin partner list/detail and KYC review (`A9`–`A12`) and account status (`A13`).
- Upload KYC files to DELIVERY Storage via short-lived signed URLs; store metadata only in Firestore.
- Enforce KYC permissions and no-self-review.
- Map existing partner documents into the new schema after backup; preserve legacy status semantics.
- Add Admin UI states for API errors, pending review, rejected/resubmitted and version conflicts.

**Testing requirements:**

- Partner cannot read another partner's profile/KYC.
- Suspended/pending partner cannot accept jobs.
- Admin without `partners.kyc.review` cannot review.
- Upload MIME/size limits and signed URL expiry.
- KYC decision idempotency and audit.
- Emulator tests for Storage/Firestore rules.

**Exit criteria:** a test partner can onboard, submit KYC, be reviewed, and be activated entirely through the API; no direct client Firestore writes are required.

**Approval checkpoint:** before production partner migration.

---

### Phase 3 — Manual job creation, code issuance and assignment

**Objective:** Deliver the core Admin-mediated workflow with secure code and offer lifecycle.

**Repositories affected:** `delivery_admin` (API client and screens), `delivery_backend`, `delivery_app` (offer API client).

**Dependencies:** Phase 2 partner approval; code pepper configured; job/offer/assignment collections and rules.

**Tasks:**

- Implement `J1`–`J11`, `J13`.
- Implement code issuance/rotation (`J5`) with one-time response, no-store headers and audit.
- Implement duplicate candidate detection and override with reason.
- Implement provenance labels and Admin UI warnings (“Operator-verified”, “External reference untrusted”).
- Implement offer create/publish/withdraw, assignment and reassignment before pickup.
- Implement Admin cancellation (`J10`) as the safety valve.
- Implement Partner offer list/accept/reject (`P1`–`P4`).
- Implement backend job expiry scheduler (`J12`).
- Remove Admin direct `deliveries` REST writes after parity.
- Add Admin UI for code-not-issued and code-issued states; never show a stale “Buyer-provided” label when no code exists.

**Testing requirements:**

- Offer expiry, duplicate candidate, idempotent create, stale version.
- Accept/reject races: two partners, repeated accept, expiry during accept.
- Reassignment preserves job code hash/version.
- Rejection after acceptance returns `409`.
- Admin without assignment permission cannot assign.
- Code issuance response is not logged/cached; reissue invalidates old code.
- Emulator/integration tests with seeded partners/jobs in DELIVERY only.

**Exit criteria:** an Admin can create a job, issue a code, create/publish an offer, and a partner can accept/reject it; expired offers return to assignment without stuck state; no direct Admin Firestore writes.

**Approval checkpoint:** before any pilot job creation.

---

### Phase 4 — Partner execution and secure completion

**Objective:** Complete the delivery lifecycle through the backend.

**Repositories affected:** `delivery_app`, `delivery_backend`, `delivery_admin` (tracking read).

**Dependencies:** Phase 3 jobs/offers/assignments; code verification service; rate limiting.

**Tasks:**

- Implement partner job list/detail/status (`P5`–`P7`).
- Implement progress/pickup/location (`P8`–`P10`).
- Implement `P11` verify-code and `P12` complete with token, rate limits, lockout and audit.
- Remove Partner direct Firestore status writes for live jobs.
- Implement Admin live tracking via filtered job queries/events; start with polling, no full-collection scans.
- Implement completion proof fields and Admin display.
- Implement legacy `dropOtp` migration: hash existing DELIVERY codes, mark legacy, verify via backend, never return plaintext; retire direct legacy writes.
- Implement production guard that rejects demo codes and blocks `VITE_DEMO_DELIVERY_OTP`.

**Testing requirements:**

- Full lifecycle: create → code → offer → accept → pickup → in transit → drop → verify → complete.
- Wrong code, lockout, expired code, consumed code, replay token, repeated completion.
- Partner cannot complete another partner's job.
- Partner cannot write `DELIVERED` directly through Firestore.
- Admin receives completion and proof within the polling interval.
- Legacy code migration test in a copy of staging data; no production data.
- Rate-limit tests at job, partner and IP levels.
- Audit trail completeness and immutability.

**Exit criteria:** a staging delivery completes only with a backend-verified code; direct Firestore completion is denied; attempt limits and audit are proven; Admin tracking reflects status.

**Approval checkpoint:** before pilot rollout.

---

### Phase 5 — Pilot hardening and operational readiness

**Objective:** Run a limited pilot with production-like controls and no NOMAD coupling.

**Repositories affected:** `delivery_backend`, `delivery_admin`, `delivery_app`; monitoring/deployment configuration.

**Dependencies:** Phase 4 exit criteria.

**Tasks:**

- Deploy to staging, then a limited production pilot with test partners and test jobs.
- Verify Admin UID/custom-claim alignment in DELIVERY.
- Load test polling/query endpoints and rate limits.
- Run a security review of the deployed rules, secrets, CORS, logs and backups.
- Run an incident drill: expired offer, stuck assignment, lost code, partner suspension, duplicate job.
- Verify no NOMAD traffic or credentials exist in DELIVERY.
- Collect pilot metrics: completion rate, failed attempts, expiry, duplicate rate, support tickets.
- Document runbooks and rollback.

**Testing requirements:**

- Production smoke tests with synthetic jobs only.
- Authorization tests against deployed rules.
- Log redaction review.
- Backup/restore test in DELIVERY.
- No use of production customer/partner data for testing.

**Exit criteria:** pilot sign-off; no critical security findings; operational runbooks approved.

**Approval checkpoint:** before broader production rollout.

---

### Phase 6 — Future work (not approved, not in first release)

- Buyer claim portal and buyer-retrieved codes.
- Automated NOMAD ingestion after an approved signed-claim/IAM design.
- FCM push notifications.
- Batch/multi-order grouping.
- Advanced cancellation/refund workflows.
- Parcel delivery endpoints.
- Seller/Buyer direct API integration.

Each item requires a separate security review and explicit approval. None is authorized by this roadmap.

---

## 4. Repository impact summary

| Repository | Phase 1 | Phase 2 | Phase 3 | Phase 4 | Phase 5 |
|---|---|---|---|---|---|
| `delivery_backend` (new) or `delivery_app/backend` scaffold | Create/Review | Extend | Extend | Extend | Harden |
| `delivery_admin` | API client scaffold | KYC/partner API client | Job/code/offer UI | Tracking read | Operational UI |
| `delivery_app` | API client scaffold | Profile/KYC client | Offer client | Execution/completion | Hardening |
| `delivery_app/firestore.rules` | Backend-only writes; default deny | KYC/storage rules | Job/offer rules | Execution/completion rules | Audit |
| `Fafo_Buyer` | No change | No change | No change | No change | No change |
| `Fafo_Seller` | No change | No change | No change | No change | No change |
| `nomad_grocery_v2` | No change | No change | No change | No change | No change |
| NOMAD project | No change | No change | No change | No change | No change |

Documentation changes are limited to the DELIVERY docs folder. The canonical architecture document remains untouched unless a post-approval addendum is explicitly authorized.

---

## 5. Cross-cutting dependencies

1. **DELIVERY backend hosting and deployment identity.** A dedicated service account/identity for the backend, scoped to `delivery-231a0` only.
2. **Firebase Auth custom claims** for Admin roles and permissions.
3. **Secret Manager** for the delivery-code pepper and any SMS provider credential (if used).
4. **Approved SMS/communication channel** if the operator sends codes directly; otherwise manual call/in-person.
5. **Staging data** in DELIVERY for tests; never NOMAD production data.
6. **Legacy data migration plan** for `deliveries`, `partners`, `partner_documents`, `vehicles` and any plaintext `dropOtp`.
7. **Operational procedure** documenting how Admin verifies a job and gives the code to the buyer.
8. **Security sign-off** on the deployed DELIVERY rules and API before pilot.

---

## 6. Testing strategy

### Unit

- Auth token verification and claim mapping.
- Permission matrix per endpoint.
- Job/offer/assignment state machine.
- Code generation, hashing, constant-time comparison, attempt counters.
- Idempotency key hashing/replay.
- Duplicate candidate detection.
- Provenance label rules.
- Error redaction.

### Emulator/integration

- Firestore emulator with DELIVERY rules: client writes denied; backend writes succeed.
- Auth emulator: partner/admin/buyer claim contexts.
- Storage emulator: KYC upload limits and signed URLs.
- API contract tests with the Admin and Partner clients.
- No NOMAD emulator, credentials or data.

### Security

- Horizontal access: partner A cannot read/act on partner B.
- Admin permission denial and custom-claim forgery attempts.
- Code brute-force, lockout, replay, token expiry, repeated completion.
- Expired offer acceptance, accept/reject races, reassignment/pickup conflicts.
- Direct Firestore mutation attempts from both clients.
- Idempotency key reuse with different bodies.
- PII/code leakage in logs and error responses.
- Production build scan for `4821` and demo env values.

### Pilot/operations

- Synthetic staging jobs only.
- Expiry and reassignment drills.
- Lost-code reissue procedure.
- Partner suspension during active job.
- Admin auth UID/claims verification.
- Backup/restore and rollback.

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Operator attests a forged order | Documented callback procedure using independent contacts; audit evidence; no “buyer-verified” label; pilot review |
| Duplicate jobs | Idempotency key + candidate detection + explicit override; operator training |
| Code brute force | Server pepper, attempt limits, lockout, audit, one-time token |
| Partner reads code | Code never returned to partner; only hash stored; completion token only after verification |
| Direct client writes bypass API | Rules default-deny; Admin SDK only; tests for direct mutation denial |
| Reassignment wipes code | Code is job-level; reassign preserves hash unless explicit rotation |
| Expired offers stuck | Scheduled expiry + Admin notification + manual expire endpoint |
| Admin auth mismatch | Custom claims + explicit UID verification before pilot; no hard-coded rules UID |
| Legacy plaintext codes | Migrate/hash in DELIVERY; retire direct legacy path after migration |
| Scope creep into NOMAD | Hard gate: no NOMAD changes, no NOMAD credentials, no NOMAD functions; review every phase |
| Demo code in production | Remove client override; CI scan; backend rejects demo path |
| Polling load | Filtered/paginated endpoints; cache; defer full-collection scans |

---

## 8. Approval checkpoints

1. **Phase 0:** approve security review, API contract, roadmap, scope and documentation location.
2. **Phase 1:** approve backend foundation, auth model, Firestore schema/rules, secrets and staging deployment.
3. **Phase 2:** approve KYC/partner migration and Admin permissions.
4. **Phase 3:** approve manual job creation, code issuance, offer/assignment behavior and legacy code plan.
5. **Phase 4:** approve execution/completion, rate limits, legacy migration and removal of direct writes.
6. **Phase 5:** approve pilot, operational runbooks and production rollout.
7. **Phase 6:** separate approval for any NOMAD integration, Buyer portal, FCM, batches, refunds or parcel work.

---

## 9. Definition of done for the first release

- A grocery or restaurant job can be created manually with recorded operator verification.
- A DELIVERY code can be issued once and given to the buyer out-of-band.
- A partner can be offered, accept/reject, and be reassigned only under allowed states.
- Pickup and delivery progress are backend-recorded.
- Completion requires a valid one-time backend verification token; wrong/locked/replayed attempts cannot complete.
- Admin can see status, proof and audit history without querying NOMAD.
- Direct client writes to protected DELIVERY collections are denied.
- Expired offers are released automatically.
- Legacy codes are migrated without plaintext exposure.
- No NOMAD data, credentials, rules, functions or IAM were changed.
- Tests and pilot sign-off pass.

---

## 10. Immediate recommendation

The recommended first implementation phase is **Phase 1 — DELIVERY backend foundation**, and only after explicit approval of Phase 0.

Do not start with UI rewrites or NOMAD integration. Start with the backend authorization boundary, DELIVERY schema/rules and server-side completion design; every later phase depends on those being correct.
