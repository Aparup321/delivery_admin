import assert from 'node:assert/strict'
import test from 'node:test'
import { createDemoState } from '../src/domain/seed.ts'
import { getPartnerEligibility, hasPartnerAccepted, livePresenceState, liveServiceAreas, nextPartnerId, vehicleCanCarry, deliveryPaymentLabel, canAssignDelivery, distanceKmBetween, livePartnerLocation } from '../src/domain/operations.ts'
import { batchStatusFor, buildManualBatchRoute, getBatchGrouping, getPartnerBatchEligibility } from '../src/domain/batches.ts'
import { buildKycQueue, documentTracksExpiry, liveApplicationStatus, liveDocumentsBlocked, partnerVerification } from '../src/domain/kyc.ts'
import { appReducer, type AppFrame, type OperationAction } from '../src/state/operationsReducer.ts'
import { loadOperationsState, saveOperationsState } from '../src/data/persistence.ts'
import { decodeFirestoreFields, isWithdrawalSupportTicket, normalizePartnerAppDocuments, normalizePartnerAppPresence, normalizePartnerAppRecords, normalizePartnerAppTraining, parseFirebaseConfigJson, partnerAppCollectionDocumentEndpoint, partnerAppDocumentEndpoint, partnerAppEndpoint, syncPartnerAppPresence } from '../src/services/partnerApp.ts'
import { buildPartnerAppWriteIntent } from '../src/services/partnerAppIntent.ts'
import { buildDeliveryBatchAssignmentCommitWrites, type DeliveryBatchAssignmentWrite } from '../src/services/deliveryWrite.ts'
import { normalizeLiveDeliveries, groupLiveDeliveriesByBatch } from '../src/services/liveDeliveries.ts'
import { clearDemoLocalWorkflow, hasDemoLocalWorkflow, hashSharedPayload, markDemoLocalWorkflow, mergeSharedPayload, toSharedPayload } from '../src/services/sharedState.ts'
import { isQuotaError, nextQuotaResetAt, quotaMessage } from '../src/services/firestoreQuota.ts'
import { applyFirebaseConnectionDefaults, type FirebaseEnvConfig } from '../src/config/firebase.ts'
import type { AdminSection, LiveOrderSnapshot, PartnerAppConfig, PartnerAppDocument, PartnerAppRecord, PartnerAppTicket, PartnerDocumentReview, Permission } from '../src/domain/model.ts'
import { DEFAULT_ADMIN_EMAIL, DEMO_RESTRICTED_ADMIN_EMAIL, userCanReadNotification } from '../src/domain/admin.ts'
import { clearAdminSession, createAdminSession, createDemoAdminSession, DEMO_OTP_CODE, isDemoOtpValid, readAdminSession, readDemoAdminSession, storeDemoAdminSession } from '../src/auth/adminSession.ts'
import { localDateKey } from '../src/utils/date.ts'
import { activityWindow, buildActivityBuckets } from '../src/domain/activity.ts'
import { createDeliveryBackendClient, DeliveryBackendError, type CreateJobRequest, type DeliveryBackendClient, type DeliveryJob, type PartnerSummary } from '../src/services/deliveryBackend.ts'
import { assignDeliveryThroughGateway, backendJobMatchesDeliveryId, checkDeliveryGatewaySession, resetDeliveryGatewaySessionCache, resolveBackendJob } from '../src/services/deliveryGateway.ts'
import { csvCell } from '../src/utils/csv.ts'
import { redactUrlSecrets, safeExternalUrl } from '../src/utils/url.ts'
import { clearFirebaseAdminSession, isPersistedSessionFresh, readFirebaseAdminSession, storeFirebaseAdminSession, type FirebaseAdminSession } from '../src/services/firebaseAuth.ts'

function frameWithDemo(): AppFrame {
  return { data: createDemoState(), feedback: null, sequence: 0 }
}

function apply(frame: AppFrame, action: OperationAction) {
  return appReducer(frame, action)
}

function withPincodes(frame: AppFrame, ids: string[], pickup: string, drop: string) {
  for (const id of ids) {
    const delivery = frame.data.deliveries.find((item) => item.id === id)
    if (delivery) {
      delivery.pickupPincode = pickup
      delivery.dropPincode = drop
    }
  }
  return frame
}

function publishBatch(frame: AppFrame, batchId: string) {
  return apply(frame, {
    type: 'partnerApp.write-result',
    targetType: 'Batch',
    targetId: batchId,
    recordId: '',
    ok: true,
    message: 'Batch published.',
    at: '2026-11-22T08:00:00.000Z',
    applicationStatus: null,
    accountStatus: null,
  })
}

function expectSuccess(frame: AppFrame) {
  assert.notEqual(frame.feedback?.kind, 'error', frame.feedback?.message)
}

function liveOrder(id: string, status: LiveOrderSnapshot['nativeStatus'] = 'delivered', overrides: Partial<LiveOrderSnapshot> = {}): LiveOrderSnapshot {
  return {
    id,
    displayId: `#${id}`,
    partnerUid: '',
    partnerName: 'Demo partner',
    nativeStatus: status,
    withdrawn: false,
    category: 'Grocery',
    pickup: { name: 'Kolkata', address: 'Kolkata', latitude: 22.5726, longitude: 88.3639 },
    destination: { name: 'Rajarhat', address: 'Rajarhat', latitude: 22.61, longitude: 88.47 },
    distanceKm: 5,
    etaMinutes: 20,
    earnings: 80,
    itemCount: 1,
    paymentMode: 'Prepaid',
    note: null,
    dropOtp: '1234',
    buyerOtp: null,
    expiresAt: null,
    requestedAt: '2026-11-22T08:00:00.000Z',
    acceptedAt: '2026-11-22T08:01:00.000Z',
    completedAt: '2026-11-22T08:02:00.000Z',
    updatedAt: '2026-11-22T08:02:00.000Z',
    cancellationReason: null,
    events: [{ status, at: '2026-11-22T08:02:00.000Z' }],
    rejected: false,
    ...overrides,
  }
}

/** Replaces the signed-in main administrator with a restricted account. */
function restrictUser(
  frame: AppFrame,
  permissions: Permission[] = ['read'],
  sections: AdminSection[] = ['deliveries'],
) {
  frame.data.user.role = 'Restricted Administrator'
  frame.data.user.permissions = permissions
  frame.data.user.sections = sections
  frame.data.user.provisioned = true
  return frame
}

/** Re-resolves the signed-in identity through the seeded administrator directory. */
function identifyMainAdmin(frame: AppFrame) {
  return apply(frame, { type: 'user.identify', id: 'DEMO-OPS-01', name: 'Operations Administrator', email: DEFAULT_ADMIN_EMAIL })
}

test('the operations team demo exposes a main administrator with complete account details', () => {
  const state = createDemoState()
  const user = state.user
  assert.equal(user.role, 'Main Administrator')
  assert.equal(user.id, 'ADM-OPS-01')
  assert.equal(user.name, 'Operations Administrator')
  assert.equal(user.email, DEFAULT_ADMIN_EMAIL)
  assert.equal(user.title, 'Delivery Operations Administrator')
  assert.equal(user.maskedPhone, 'Not provided')
  assert.equal(user.provisioned, true)
  assert.equal(state.admins.filter((account) => account.role === 'Main Administrator').length, 1)
  assert.equal(state.admins.filter((account) => account.role === 'Restricted Administrator').length, 1)
})

test('Administrator session is derived from Firebase Authentication and cleared on sign-out', () => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    },
  })
  try {
    assert.equal(readAdminSession(), null)
    const firebase: FirebaseAdminSession = {
      uid: 'firebase-uid-1',
      email: 'ops@example.com',
      displayName: 'Ops Lead',
      idToken: 'id-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 3_600_000,
      signedInAt: '2026-05-01T09:30:00.000Z',
    }
    store.set('picdrop-firebase-admin-session-v1', JSON.stringify(firebase))
    const session = readAdminSession()
    assert.equal(session?.userId, 'firebase-uid-1')
    assert.equal(session?.email, 'ops@example.com')
    assert.equal(session?.name, 'Ops Lead')
    assert.equal(session?.mode, 'Firebase Authentication')
    assert.deepEqual(createAdminSession(firebase), session)
    assert.equal(clearAdminSession(), true)
    assert.equal(readAdminSession(), null)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
})

test('the persistent Firebase session reconnects after an app restart without storing an ID token', () => {
  const tabStore = new Map<string, string>()
  const diskStore = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => tabStore.get(key) ?? null,
        setItem: (key: string, value: string) => { tabStore.set(key, value) },
        removeItem: (key: string) => { tabStore.delete(key) },
      },
      localStorage: {
        getItem: (key: string) => diskStore.get(key) ?? null,
        setItem: (key: string, value: string) => { diskStore.set(key, value) },
        removeItem: (key: string) => { diskStore.delete(key) },
      },
    },
  })
  try {
    const firebase: FirebaseAdminSession = {
      uid: 'firebase-uid-2',
      email: 'ops@example.com',
      displayName: 'Ops Lead',
      idToken: 'short-lived-id-token',
      refreshToken: 'long-lived-refresh-token',
      expiresAt: Date.now() + 3_600_000,
      signedInAt: new Date().toISOString(),
    }
    storeFirebaseAdminSession(firebase)
    const persistedRaw = diskStore.get('picdrop-firebase-admin-session-persisted-v1')
    assert.ok(persistedRaw)
    const persisted = JSON.parse(persistedRaw) as FirebaseAdminSession
    assert.equal(persisted.refreshToken, 'long-lived-refresh-token')
    assert.equal(persisted.idToken, '')
    assert.equal(persisted.expiresAt, 0)

    // Simulate a browser restart: the tab session is gone, only disk remains.
    clearFirebaseAdminSession()
    diskStore.set('picdrop-firebase-admin-session-persisted-v1', persistedRaw)
    const restored = readFirebaseAdminSession()
    assert.equal(restored?.uid, 'firebase-uid-2')
    assert.equal(restored?.refreshToken, 'long-lived-refresh-token')
    assert.equal(restored?.idToken, '')
    assert.equal(readAdminSession()?.mode, 'Firebase Authentication')
  } finally {
    clearFirebaseAdminSession()
    delete (globalThis as { window?: unknown }).window
  }
})

test('a persisted administrator refresh token expires after 30 days', () => {
  const now = Date.now()
  const session: FirebaseAdminSession = {
    uid: 'firebase-uid-3',
    email: 'ops@example.com',
    idToken: '',
    refreshToken: 'refresh-token',
    expiresAt: 0,
    signedInAt: new Date(now - 29 * 24 * 60 * 60_000).toISOString(),
  }
  assert.equal(isPersistedSessionFresh(session, now), true)
  assert.equal(isPersistedSessionFresh({ ...session, signedInAt: new Date(now - 31 * 24 * 60 * 60_000).toISOString() }, now), false)
  assert.equal(isPersistedSessionFresh({ ...session, signedInAt: new Date(now + 60_000).toISOString() }, now), false)
  assert.equal(isPersistedSessionFresh({ ...session, signedInAt: 'not-a-date' }, now), false)
})

test('demo access can keep a separate Firebase data connection', () => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    },
  })
  try {
    clearAdminSession()
    storeDemoAdminSession(createDemoAdminSession())
    storeFirebaseAdminSession({
      uid: 'firebase-data-uid',
      email: 'ops@example.com',
      idToken: 'id-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 3_600_000,
      signedInAt: '2026-05-01T09:30:00.000Z',
    })
    assert.equal(readAdminSession()?.mode, 'Demo access')
    assert.equal(readFirebaseAdminSession()?.uid, 'firebase-data-uid')
  } finally {
    clearAdminSession()
    delete (globalThis as { window?: unknown }).window
  }
})

test('demo access uses the documented one-time code and a local demo session', () => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    },
  })
  try {
    assert.equal(isDemoOtpValid(DEMO_OTP_CODE), true)
    assert.equal(isDemoOtpValid('000000'), false)
    storeDemoAdminSession(createDemoAdminSession())
    const demo = readDemoAdminSession()
    assert.equal(demo?.mode, 'Demo access')
    assert.equal(demo?.email, 'admin@picdrop.demo')
    assert.equal(demo?.userId, 'DEMO-OPS-01')
    assert.deepEqual(readAdminSession(), demo)
    assert.equal(clearAdminSession(), true)
    assert.equal(readDemoAdminSession(), null)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
})

test('the signed-in Firebase identity resolves its access from the administrator directory', () => {
  const frame = frameWithDemo()
  const identified = apply(frame, { type: 'user.identify', id: 'firebase-uid-1', name: 'Ops Lead', email: DEFAULT_ADMIN_EMAIL })
  assert.equal(identified.data.user.id, 'firebase-uid-1')
  assert.equal(identified.data.user.name, 'Operations Administrator')
  assert.equal(identified.data.user.email, DEFAULT_ADMIN_EMAIL)
  assert.equal(identified.data.user.role, 'Main Administrator')
  assert.equal(identified.data.user.provisioned, true)
  assert.equal(identified.feedback, null)
})

test('assignment validates eligibility and updates shared delivery, partner, history, audit, and notification records', () => {
  const frame = frameWithDemo()
  const next = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(next)
  const delivery = next.data.deliveries.find((item) => item.id === 'DLV-1046')!
  const partner = next.data.partners.find((item) => item.id === 'DP-0187')!
  assert.equal(delivery.status, 'Assigned')
  assert.ok(delivery.assignmentId)
  assert.equal(partner.availability, 'On Delivery')
  assert.equal(next.data.assignments.filter((item) => item.deliveryId === delivery.id && item.status === 'Active').length, 1)
  assert.ok(next.data.partnerHistory.some((item) => item.partnerId === partner.id && item.type === 'Assignment received'))
  assert.ok(next.data.auditLogs.some((item) => item.eventType === 'Delivery assigned' && item.targetId === delivery.id))
  assert.ok(next.data.notifications.some((item) => item.category === 'Delivery Assigned' && item.relatedRecordId === delivery.id))
})

test('ineligible or duplicate partner assignment is rejected with an actionable reason', () => {
  const frame = frameWithDemo()
  const rejected = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0168' })
  assert.equal(rejected.feedback?.kind, 'error')
  assert.match(rejected.feedback?.message ?? '', /expired/i)
  const duplicate = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1048', partnerId: 'DP-0192' })
  assert.equal(duplicate.feedback?.kind, 'error')
  assert.match(duplicate.feedback?.message ?? '', /already on an active delivery|already assigned/i)
})

test('the shared action layer rejects writes for a restricted viewer and resolves a main administrator from the directory', () => {
  const frame = restrictUser(frameWithDemo())
  const blocked = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.equal(blocked.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')

  const resolved = identifyMainAdmin(blocked)
  expectSuccess(resolved)
  assert.equal(resolved.data.user.role, 'Main Administrator')
  const assigned = apply(resolved, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(assigned)
})

test('an email without an active directory record is denied every administrative action', () => {
  const identified = apply(frameWithDemo(), { type: 'user.identify', id: 'firebase-unknown', name: 'Unknown Operator', email: 'unknown@example.com' })
  assert.equal(identified.data.user.provisioned, false)
  assert.equal(identified.data.user.role, 'Restricted Administrator')
  assert.deepEqual(identified.data.user.permissions, [])
  const blocked = apply(identified, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.match(blocked.feedback?.message ?? '', /cannot perform/i)
})

test('a restricted administrator only receives the directory sections and actions, and deactivation revokes sign-in', () => {
  const restricted = apply(frameWithDemo(), { type: 'user.identify', id: 'demo-dispatch', name: 'Demo Dispatch Coordinator', email: DEMO_RESTRICTED_ADMIN_EMAIL })
  assert.equal(restricted.data.user.role, 'Restricted Administrator')
  assert.equal(restricted.data.user.provisioned, true)
  assert.deepEqual(restricted.data.user.sections, ['deliveries', 'partners'])
  assert.deepEqual(restricted.data.user.permissions, ['read', 'assignment', 'delivery-management', 'partner-management', 'document-review'])

  const blockedApproval = apply(restricted, { type: 'application.approve', applicationId: 'APP-2041', note: '' })
  assert.equal(blockedApproval.feedback?.kind, 'error')
  const blockedAdminCreate = apply(restricted, { type: 'admin.create', name: 'Shadow Admin', email: 'shadow@picdrop.demo', title: '', role: 'Restricted Administrator', sections: [], permissions: [] })
  assert.equal(blockedAdminCreate.feedback?.kind, 'error')

  const main = identifyMainAdmin(blockedAdminCreate)
  const account = main.data.admins.find((item) => item.email === DEMO_RESTRICTED_ADMIN_EMAIL)!
  const deactivated = apply(main, { type: 'admin.set-active', adminId: account.id, active: false, reason: 'Access review' })
  expectSuccess(deactivated)
  assert.ok(deactivated.data.auditLogs.some((item) => item.eventType === 'Administrator deactivated' && item.targetId === account.id))

  const revoked = apply(deactivated, { type: 'user.identify', id: 'demo-dispatch', name: 'Demo Dispatch Coordinator', email: DEMO_RESTRICTED_ADMIN_EMAIL })
  assert.equal(revoked.data.user.provisioned, false)
  assert.deepEqual(revoked.data.user.permissions, [])
})

test('main administrators can create restricted accounts without delegating onboarding or administrator access', () => {
  const created = apply(frameWithDemo(), {
    type: 'admin.create', name: 'Rita Das', email: 'Rita.Das@Example.com', title: 'KYC Reviewer',
    role: 'Restricted Administrator', sections: ['partners'], permissions: ['read', 'application-review', 'admin', 'document-review'],
  })
  expectSuccess(created)
  const account = created.data.admins.find((item) => item.email === 'rita.das@example.com')!
  assert.equal(account.active, true)
  assert.equal(account.role, 'Restricted Administrator')
  assert.deepEqual(account.sections, ['partners'])
  assert.deepEqual(account.permissions, ['read', 'document-review'])
  assert.ok(created.data.auditLogs.some((item) => item.eventType === 'Administrator created' && item.targetId === account.id))

  const duplicate = apply(created, {
    type: 'admin.create', name: 'Rita Duplicate', email: 'rita.das@example.com', title: '', role: 'Restricted Administrator', sections: [], permissions: [],
  })
  assert.equal(duplicate.feedback?.kind, 'error')
  assert.match(duplicate.feedback?.message ?? '', /already/i)
})

test('the administrator directory enforces the two-main-administrator limit', () => {
  const withSecond = apply(frameWithDemo(), {
    type: 'admin.create', name: 'Second Main', email: 'second@picdrop.demo', title: 'Operations Lead',
    role: 'Main Administrator', sections: [], permissions: [],
  })
  expectSuccess(withSecond)
  assert.equal(withSecond.data.admins.filter((item) => item.active && item.role === 'Main Administrator').length, 2)

  const second = withSecond.data.admins.find((item) => item.email === 'second@picdrop.demo')!
  assert.deepEqual(second.sections, ['deliveries', 'partners', 'audit-logs', 'settings'])

  const third = apply(withSecond, {
    type: 'admin.create', name: 'Third Main', email: 'third@picdrop.demo', title: 'Operations Lead',
    role: 'Main Administrator', sections: [], permissions: [],
  })
  assert.equal(third.feedback?.kind, 'error')
  assert.match(third.feedback?.message ?? '', /only two/i)

  const downgraded = apply(withSecond, {
    type: 'admin.update', adminId: second.id, name: second.name, title: second.title,
    role: 'Restricted Administrator', sections: ['partners'], permissions: ['read', 'partner-management'],
  })
  expectSuccess(downgraded)
  assert.equal(downgraded.data.admins.filter((item) => item.active && item.role === 'Main Administrator').length, 1)

  const thirdAllowed = apply(downgraded, {
    type: 'admin.create', name: 'Third Main', email: 'third@picdrop.demo', title: 'Operations Lead',
    role: 'Main Administrator', sections: [], permissions: [],
  })
  expectSuccess(thirdAllowed)
  assert.equal(thirdAllowed.data.admins.filter((item) => item.active && item.role === 'Main Administrator').length, 2)
})

test('the administrator directory always keeps one active main administrator', () => {
  const frame = frameWithDemo()
  const main = frame.data.admins.find((item) => item.role === 'Main Administrator')!
  const downgraded = apply(frame, {
    type: 'admin.update', adminId: main.id, name: main.name, title: main.title,
    role: 'Restricted Administrator', sections: ['deliveries'], permissions: ['read'],
  })
  assert.equal(downgraded.feedback?.kind, 'error')
  assert.match(downgraded.feedback?.message ?? '', /at least one/i)
  assert.equal(downgraded.data.admins.find((item) => item.id === main.id)?.role, 'Main Administrator')

  const deactivated = apply(frame, { type: 'admin.set-active', adminId: main.id, active: false, reason: 'Access review' })
  assert.equal(deactivated.feedback?.kind, 'error')
  assert.equal(deactivated.data.admins.find((item) => item.id === main.id)?.active, true)
})

test('delivery milestones advance in order and completion releases partner availability', () => {
  let frame = frameWithDemo()
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1047')!
  assert.equal(delivery.milestones.filter((item) => item.completedAt).length, 1)
  for (let index = 0; index < 5; index++) {
    frame = apply(frame, { type: 'delivery.advance', deliveryId: delivery.id })
    expectSuccess(frame)
  }
  const completed = frame.data.deliveries.find((item) => item.id === delivery.id)!
  assert.equal(completed.status, 'Completed')
  assert.equal(completed.milestones.filter((item) => item.completedAt).length, 6)
  assert.equal(frame.data.assignments.find((item) => item.id === completed.assignmentId)?.status, 'Completed')
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0189')?.availability, 'Available')
  assert.ok(frame.data.notifications.some((item) => item.category === 'Delivery Completed' && item.relatedRecordId === delivery.id))
})

test('delay preserves milestone progress, blocks progression, and restores prior status when resolved', () => {
  let frame = frameWithDemo()
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1048')!
  const previousProgress = delivery.milestones.filter((item) => item.completedAt).length
  frame = apply(frame, { type: 'delivery.delay', deliveryId: delivery.id, reason: 'Demo test delay' })
  expectSuccess(frame)
  assert.equal(frame.data.deliveries.find((item) => item.id === delivery.id)?.status, 'Delayed')
  assert.equal(frame.data.deliveries.find((item) => item.id === delivery.id)?.milestones.filter((item) => item.completedAt).length, previousProgress)
  const blocked = apply(frame, { type: 'delivery.advance', deliveryId: delivery.id })
  assert.equal(blocked.feedback?.kind, 'error')
  frame = apply(frame, { type: 'delivery.clear-delay', deliveryId: delivery.id, reason: 'Demo test resolution' })
  expectSuccess(frame)
  assert.equal(frame.data.deliveries.find((item) => item.id === delivery.id)?.status, 'In Transit')
  assert.equal(frame.data.deliveries.find((item) => item.id === delivery.id)?.milestones.filter((item) => item.completedAt).length, previousProgress)
})

test('cancellation requires a reason, preserves assignment history, and releases partner', () => {
  let frame = frameWithDemo()
  frame = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(frame)
  const assignmentId = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!.assignmentId!
  const invalid = apply(frame, { type: 'delivery.cancel', deliveryId: 'DLV-1046', reason: ' ' })
  assert.equal(invalid.feedback?.kind, 'error')
  frame = apply(frame, { type: 'delivery.cancel', deliveryId: 'DLV-1046', reason: 'Demo cancellation test' })
  expectSuccess(frame)
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Cancelled')
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.assignmentId, null)
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.cancellationReason, 'Demo cancellation test')
  assert.equal(canAssignDelivery(frame.data.deliveries.find((item) => item.id === 'DLV-1046')!), false)
  assert.equal(frame.data.assignments.find((item) => item.id === assignmentId)?.status, 'Released')
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0187')?.availability, 'Available')
})

test('offer create/send/accept lifecycle assigns exactly once and records offer state history', () => {
  let frame = frameWithDemo()
  frame = apply(frame, { type: 'offer.create', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(frame)
  const offer = frame.data.offers[0]
  assert.equal(offer.status, 'Created')
  const duplicate = apply(frame, { type: 'offer.create', deliveryId: 'DLV-1046', partnerId: 'DP-0171' })
  assert.equal(duplicate.feedback?.kind, 'error')
  frame = apply(frame, { type: 'offer.send', offerId: offer.id })
  expectSuccess(frame)
  assert.equal(frame.data.offers[0].status, 'Awaiting Response')
  frame = apply(frame, { type: 'offer.accept', offerId: offer.id })
  expectSuccess(frame)
  assert.equal(frame.data.offers.find((item) => item.id === offer.id)?.status, 'Accepted')
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Assigned')
  assert.deepEqual(frame.data.offers.find((item) => item.id === offer.id)?.stateHistory.map((step) => step.status), ['Created', 'Sent', 'Awaiting Response', 'Accepted'])
})

test('offer rejection and timeout create audit and notification records; fallback remains off by default', () => {
  let frame = frameWithDemo()
  frame = apply(frame, { type: 'offer.create', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  const rejectedOfferId = frame.data.offers[0].id
  frame = apply(frame, { type: 'offer.send', offerId: rejectedOfferId })
  frame = apply(frame, { type: 'offer.reject', offerId: rejectedOfferId, reason: 'Demo partner declined' })
  expectSuccess(frame)
  assert.ok(frame.data.auditLogs.some((item) => item.eventType === 'Assignment offer rejected'))
  assert.ok(frame.data.notifications.some((item) => item.category === 'Partner Rejected Offer'))

  frame = apply(frame, { type: 'offer.create', deliveryId: 'DLV-1046', partnerId: 'DP-0171' })
  const timedOfferId = frame.data.offers[0].id
  frame = apply(frame, { type: 'offer.send', offerId: timedOfferId })
  frame = apply(frame, { type: 'offer.expire', offerId: timedOfferId })
  expectSuccess(frame)
  assert.equal(frame.data.offers.find((item) => item.id === timedOfferId)?.status, 'Timed Out')
  assert.equal(frame.data.offers.filter((item) => item.deliveryId === 'DLV-1046' && item.status === 'Awaiting Response').length, 0)
  assert.ok(frame.data.auditLogs.some((item) => item.eventType === 'Assignment offer timed out'))
  assert.ok(frame.data.notifications.some((item) => item.category === 'Assignment Offer Expired'))
})

test('fallback creates a next-eligible offer only when explicitly enabled', () => {
  let frame = frameWithDemo()
  frame.data.settings.fallbackEnabled = true
  frame = apply(frame, { type: 'offer.create', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  const firstOffer = frame.data.offers[0]
  frame = apply(frame, { type: 'offer.send', offerId: firstOffer.id })
  frame = apply(frame, { type: 'offer.expire', offerId: firstOffer.id })
  expectSuccess(frame)
  const fallback = frame.data.offers.find((offer) => offer.status === 'Awaiting Response')
  assert.ok(fallback)
  assert.notEqual(fallback.partnerId, firstOffer.partnerId)
  assert.equal(fallback.attempt, 2)
  assert.match(fallback.note ?? '', /fallback/i)
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')
})

test('partner suspension blocks new assignment and flags but does not silently release active delivery', () => {
  const frame = frameWithDemo()
  const before = frame.data.deliveries.find((item) => item.id === 'DLV-1048')!
  const next = apply(frame, { type: 'partner.restrict', partnerId: 'DP-0192', status: 'Suspended', reason: 'Demo review hold' })
  expectSuccess(next)
  const partner = next.data.partners.find((item) => item.id === 'DP-0192')!
  assert.equal(partner.availability, 'Suspended')
  assert.equal(partner.needsOperationalReview, true)
  assert.equal(next.data.deliveries.find((item) => item.id === before.id)?.assignmentId, before.assignmentId)
  assert.equal(next.data.assignments.find((item) => item.id === before.assignmentId)?.status, 'Active')
  const target = next.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(getPartnerEligibility(next.data, partner, target).eligible, false)
})

test('partner suspension is recorded in activity and audit history, and an Administrator can reinstate the partner', () => {
  const frame = frameWithDemo()
  const suspended = apply(frame, { type: 'partner.restrict', partnerId: 'DP-0192', status: 'Suspended', reason: 'Demo review hold' })
  expectSuccess(suspended)
  const suspensionEvent = suspended.data.partnerHistory.find((item) => item.partnerId === 'DP-0192' && item.type === 'Suspended')
  assert.ok(suspensionEvent)
  assert.match(suspensionEvent.description, /Demo review hold/)
  assert.equal(suspensionEvent.actor, 'Operations Administrator')
  assert.ok(suspended.data.auditLogs.some((item) => item.eventType === 'Partner suspended' && item.targetId === 'DP-0192' && item.reason === 'Demo review hold'))
  assert.ok(suspended.data.notifications.some((item) => item.category === 'Partner Suspended' && item.relatedRecordId === 'DP-0192'))

  const restored = apply(suspended, { type: 'partner.restore', partnerId: 'DP-0192', reason: 'Operations review completed' })
  expectSuccess(restored)
  const partner = restored.data.partners.find((item) => item.id === 'DP-0192')!
  assert.equal(partner.availability, 'On Delivery')
  assert.equal(partner.suspendedReason, null)
  assert.equal(partner.needsOperationalReview, true)
  assert.ok(restored.data.partnerHistory.some((item) => item.partnerId === 'DP-0192' && item.type === 'Eligibility restored' && item.description.includes('Operations review completed')))
})

test('partner suspension stores an administrator-selected timeline and expires automatically', () => {
  const frame = frameWithDemo()
  const suspended = apply(frame, {
    type: 'partner.restrict',
    partnerId: 'DP-0192',
    status: 'Suspended',
    durationDays: 3,
    reason: 'Temporary compliance review',
  })
  expectSuccess(suspended)
  const partner = suspended.data.partners.find((item) => item.id === 'DP-0192')!
  assert.equal(partner.suspensionDays, 3)
  assert.ok(partner.suspendedUntil)
  assert.match(suspended.data.partnerHistory.find((item) => item.partnerId === partner.id && item.type === 'Suspended')?.description ?? '', /3 days/)

  const beforeExpiry = apply(suspended, { type: 'partner.expire-suspensions', now: new Date(partner.suspendedUntil!).getTime() - 1 })
  assert.equal(beforeExpiry.data.partners.find((item) => item.id === partner.id)?.availability, 'Suspended')
  const expired = apply(beforeExpiry, { type: 'partner.expire-suspensions', now: new Date(partner.suspendedUntil!).getTime() })
  expectSuccess(expired)
  const restored = expired.data.partners.find((item) => item.id === partner.id)!
  assert.equal(restored.availability, 'On Delivery')
  assert.equal(restored.suspendedUntil, null)
  assert.equal(restored.suspensionDays, null)
  assert.ok(expired.data.auditLogs.some((item) => item.eventType === 'Partner suspension expired' && item.targetId === partner.id))
})

test('only a main administrator can approve an onboarding application, which onboards the partner and queues KYC documents', () => {
  const frame = restrictUser(frameWithDemo(), ['read', 'document-review'], ['partners'])
  const blocked = apply(frame, { type: 'application.approve', applicationId: 'APP-2041', note: '' })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.equal(blocked.data.applications.find((item) => item.id === 'APP-2041')?.status, 'Submitted')
  const blockedRejection = apply(blocked, { type: 'application.reject', applicationId: 'APP-2041', reason: 'Not eligible' })
  assert.equal(blockedRejection.feedback?.kind, 'error')
  assert.equal(blockedRejection.data.applications.find((item) => item.id === 'APP-2041')?.status, 'Submitted')

  const approved = apply(identifyMainAdmin(blocked), { type: 'application.approve', applicationId: 'APP-2041', note: 'Demo onboarding approval' })
  expectSuccess(approved)
  const application = approved.data.applications.find((item) => item.id === 'APP-2041')!
  assert.equal(application.status, 'Approved')
  assert.equal(application.decisionReason, 'Demo onboarding approval')
  assert.equal(approved.data.partners.length, frame.data.partners.length + 1)
  const partner = approved.data.partners.find((item) => item.id === application.partnerId)!
  assert.equal(partner.name, 'Rohan Mitra')
  assert.equal(partner.availability, 'Offline')
  const partnerDocuments = approved.data.documents.filter((item) => item.partnerId === partner.id)
  assert.equal(partnerDocuments.length, approved.data.settings.requiredDocuments.length)
  assert.ok(partnerDocuments.every((item) => item.status === 'Submitted'))
  assert.ok(approved.data.partnerHistory.some((item) => item.partnerId === partner.id && item.type === 'Application approved'))
  assert.ok(approved.data.auditLogs.some((item) => item.eventType === 'Application approved' && item.targetId === 'APP-2041'))
  assert.ok(approved.data.notifications.some((item) => item.category === 'Partner Application Approved' && item.relatedRecordId === 'APP-2041'))
})

test('approved live partners become available only when the partner app reports online', () => {
  const frame = frameWithDemo()
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-approved-uid', partnerId: 'live-approved-uid', name: 'Live Approved Partner', phone: '+91 90000 12345',
      email: 'live@example.com', vehicle: 'Bike', status: 'active', applicationStatus: 'submitted', isOnline: true,
      serviceAreas: ['New Town'], updatedAt: '2026-06-01T09:55:00.000Z', fields: { fullName: 'Live Approved Partner' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  const reviewed = apply(synced, { type: 'partnerApp.review', recordId: 'live-approved-uid', decision: 'Approved', note: '' })
  expectSuccess(reviewed)
  const application = reviewed.data.applications.find((item) => item.partnerAppUid === 'live-approved-uid')!
  const written = apply(reviewed, { type: 'partnerApp.write-result', targetType: 'Application', targetId: application.id, recordId: 'live-approved-uid', ok: true, message: 'approved', at: '2026-06-01T10:01:00.000Z', applicationStatus: 'approved', accountStatus: 'active' })
  const partner = written.data.partners.find((item) => item.partnerAppUid === 'live-approved-uid')!
  assert.equal(partner.availability, 'Available')
})

test('rejecting an onboarding application requires a reason and never creates a partner', () => {
  const frame = frameWithDemo()
  const rejectedWithoutReason = apply(frame, { type: 'application.reject', applicationId: 'APP-2040', reason: ' ' })
  assert.equal(rejectedWithoutReason.feedback?.kind, 'error')
  const rejected = apply(frame, { type: 'application.reject', applicationId: 'APP-2040', reason: 'Vehicle registration document is missing.' })
  expectSuccess(rejected)
  const application = rejected.data.applications.find((item) => item.id === 'APP-2040')!
  assert.equal(application.status, 'Rejected')
  assert.equal(application.decisionReason, 'Vehicle registration document is missing.')
  assert.equal(application.partnerId, null)
  assert.equal(rejected.data.partners.length, frame.data.partners.length)
  assert.ok(rejected.data.auditLogs.some((item) => item.eventType === 'Application rejected' && item.targetId === 'APP-2040'))
})

test('a main administrator can create a partner directory record with missing mandatory documents', () => {
  const frame = frameWithDemo()
  const partnerId = nextPartnerId(frame.data)
  assert.match(partnerId, /^DP-\d{4}$/)
  assert.equal(Number(partnerId.slice(3)), Math.max(...frame.data.partners.map((partner) => Number(partner.id.slice(3)))) + 1)

  const blocked = apply(restrictUser(frame), {
    type: 'partner.create', partnerId, name: 'Sneha Bose', phone: '+91 98765 43210', email: 'sneha@example.com',
    vehicle: 'Scooter', serviceAreas: ['Barasat'], registrationLast4: '1234', note: '',
  })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.equal(blocked.data.partners.some((partner) => partner.id === partnerId), false)

  const created = apply(identifyMainAdmin(blocked), {
    type: 'partner.create', partnerId, name: '  Sneha   Bose ', phone: '+91 98765 43210', email: 'sneha@example.com',
    vehicle: 'Scooter', serviceAreas: [' Barasat ', 'New Town', 'Barasat'], registrationLast4: '1234', note: 'Added from the admin console',
  })
  expectSuccess(created)
  const partner = created.data.partners.find((item) => item.id === partnerId)!
  assert.equal(partner.name, 'Sneha Bose')
  assert.equal(partner.availability, 'Offline')
  assert.equal(partner.partnerAppUid, null)
  assert.match(partner.maskedPhone, /3210$/)
  assert.equal(partner.maskedEmail, 'sneh••@example.com')
  assert.equal(partner.maskedRegistration, 'WB-••-1234')
  assert.deepEqual(partner.serviceAreas, ['Barasat', 'New Town'])

  const documents = created.data.documents.filter((item) => item.partnerId === partnerId)
  assert.equal(documents.length, created.data.settings.requiredDocuments.length)
  assert.ok(documents.every((item) => item.status === 'Missing' && item.submittedAt === null))
  assert.ok(created.data.partnerHistory.some((item) => item.partnerId === partnerId && item.type === 'Partner created'))
  assert.ok(created.data.auditLogs.some((item) => item.eventType === 'Partner created' && item.targetId === partnerId))
  assert.ok(created.data.notifications.some((item) => item.category === 'Verification Required' && item.relatedRecordId === partnerId))

  const duplicate = apply(created, {
    type: 'partner.create', partnerId, name: 'Another Person', phone: '+91 90000 11111', email: '',
    vehicle: 'Bike', serviceAreas: ['Kolkata'], registrationLast4: '', note: '',
  })
  assert.equal(duplicate.feedback?.kind, 'error')
  assert.match(duplicate.feedback?.message ?? '', /already used/)
  assert.equal(duplicate.data.partners.length, created.data.partners.length)
})

test('the KYC queue unifies local applications with synced delivery_app onboarding records', () => {
  const frame = frameWithDemo()
  const demoQueue = buildKycQueue(frame.data)
  assert.equal(demoQueue.length, frame.data.applications.length)
  assert.ok(demoQueue.every((item) => item.source === 'admin'))
  assert.equal(
    demoQueue.filter((item) => item.status === 'Submitted').length,
    frame.data.applications.filter((item) => item.status === 'Submitted').length,
  )
  const rejected = demoQueue.find((item) => item.status === 'Rejected')!
  assert.equal(rejected.decisionReason, 'Vehicle registration was not submitted with the application.')

  assert.equal(liveApplicationStatus('submitted'), 'Submitted')
  assert.equal(liveApplicationStatus('UNDER_REVIEW'), 'Submitted')
  assert.equal(liveApplicationStatus(' pending '), 'Submitted')
  assert.equal(liveApplicationStatus('approved'), 'Approved')
  assert.equal(liveApplicationStatus('rejected'), 'Rejected')
  assert.equal(liveApplicationStatus('draft'), null)
  assert.equal(liveApplicationStatus(null), null)

  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-kyc-uid', partnerId: 'live-kyc-uid', name: 'Aparup Santra', phone: '+91 98356 48245',
      email: 'aparup@example.com', vehicle: 'bike', status: 'pending', applicationStatus: 'under_review',
      serviceAreas: ['Barasat'], updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { fullName: 'Aparup Santra', applicationStatus: 'under_review' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }, {
      id: 'session-only-uid', partnerId: 'session-only-uid', name: 'session-only-uid', phone: '+91 90000 00000',
      email: null, vehicle: null, status: null, applicationStatus: 'submitted', serviceAreas: [],
      updatedAt: '2026-06-01T09:55:00.000Z', fields: { phone: '+91 90000 00000' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  const liveQueue = buildKycQueue(synced.data)
  const liveItem = liveQueue.find((item) => item.recordId === 'live-kyc-uid')!
  assert.equal(liveItem.source, 'delivery_app')
  assert.equal(liveItem.status, 'Submitted')
  assert.equal(liveItem.partnerAppUid, 'live-kyc-uid')
  assert.equal(liveItem.applicantName, 'Aparup Santra')
  assert.equal(liveItem.businessName, 'delivery_app onboarding')
  assert.equal(liveItem.documentsKnown, false)
  const sessionOnly = liveQueue.find((item) => item.recordId === 'session-only-uid')!
  assert.equal(sessionOnly.status, 'KYC pending')
  assert.equal(sessionOnly.applicantName, '+91 90000 00000')
  assert.equal(sessionOnly.businessName, 'Onboarding in progress')
  assert.equal(sessionOnly.documentsKnown, false)

  const approved = apply(synced, { type: 'partnerApp.review', recordId: 'live-kyc-uid', decision: 'Approved', note: 'Verified in delivery_app' })
  expectSuccess(approved)
  const approvedMatches = buildKycQueue(approved.data).filter((item) => item.partnerAppUid === 'live-kyc-uid')
  assert.equal(approvedMatches.length, 1)
  assert.equal(approvedMatches[0].source, 'admin')
  assert.equal(approvedMatches[0].status, 'Approved')
})

test('delivery_app document numbers are visible even when no file was uploaded', () => {
  const syncedAt = '2026-11-26T08:00:00.000Z'
  const documents = normalizePartnerAppDocuments({
    documents: [{
      name: 'projects/delivery-app/databases/(default)/documents/partner_documents/live-kyc-uid',
      fields: {
        documentNumbers: {
          mapValue: {
            fields: {
              aadhaar: { stringValue: '123412341234' },
              pan: { stringValue: 'ABCDE1234F' },
              licence: { stringValue: 'WB-1234567890' },
            },
          },
        },
        documents: {
          mapValue: {
            fields: {
              aadhaar: { nullValue: null },
              pan: { mapValue: { fields: { fileName: { stringValue: 'pan.png' } } } },
            },
          },
        },
        adminDocuments: {
          mapValue: {
            fields: {
              aadhaar: { mapValue: { fields: { status: { stringValue: 'Verified' }, reviewedBy: { stringValue: 'Operations Administrator' } } } },
            },
          },
        },
      },
    }],
  }, syncedAt)
  assert.equal(documents.length, 1)
  const aadhaar = documents[0].files.find((file) => file.key === 'aadhaar')!
  assert.equal(aadhaar.fileName, null)
  assert.equal(aadhaar.documentNumber, '123412341234')
  assert.equal(aadhaar.review?.status, 'Verified')
  assert.equal(aadhaar.review?.reviewedBy, 'Operations Administrator')
  const pan = documents[0].files.find((file) => file.key === 'pan')!
  assert.equal(pan.fileName, 'pan.png')
  assert.equal(pan.documentNumber, 'ABCDE1234F')
  // The full checklist is present even when delivery_app omitted a key.
  assert.ok(documents[0].files.some((file) => file.key === 'registration'))
  assert.ok(documents[0].files.some((file) => file.key === 'passbook'))
})

test('live KYC approval is gated by submitted numbers, not only file uploads', () => {
  const reviewed = (status: 'Verified' | 'Rejected' = 'Verified'): PartnerDocumentReview => ({
    status,
    expiresAt: null,
    note: null,
    reviewedBy: 'Operations Administrator',
    reviewedAt: '2026-11-26T08:00:00.000Z',
  })
  const record: PartnerAppRecord = {
    id: 'live-kyc-uid', partnerId: null, name: 'Aparup nomad', phone: null, email: null,
    vehicle: 'Bicycle', status: 'pending', applicationStatus: 'submitted', isOnline: false,
    serviceAreas: [], updatedAt: '2026-11-26T07:30:00.000Z', fields: {},
    syncedAt: '2026-11-26T08:00:00.000Z',
  }
  const documents = (review: PartnerDocumentReview | null, aadhaarNumber = '123412341234'): PartnerAppDocument => ({
    id: record.id,
    updatedAt: '2026-11-26T07:30:00.000Z',
    syncedAt: '2026-11-26T08:00:00.000Z',
    files: [
      { key: 'aadhaar', fileName: null, documentNumber: aadhaarNumber, downloadUrl: null, uploadedAt: null, review },
      { key: 'pan', fileName: null, documentNumber: 'ABCDE1234F', downloadUrl: null, uploadedAt: null, review: null },
    ],
  })

  assert.equal(liveDocumentsBlocked(record, documents(reviewed())), null)
  // A typed number is enough to approve; individual review can follow later.
  assert.equal(liveDocumentsBlocked(record, documents(null)), null)
  assert.match(liveDocumentsBlocked(record, documents(reviewed(), '')) ?? '', /has not been submitted/)
  assert.match(liveDocumentsBlocked(record, documents(reviewed('Rejected'))) ?? '', /was rejected/)
  assert.equal(liveDocumentsBlocked(record, undefined), 'No partner_documents record has been synced. Sync partner data before approving.')

  // The RC and licence numbers live on the delivery_app vehicles document.
  const bikeRecord: PartnerAppRecord = {
    ...record,
    vehicle: 'Bike',
    fields: { vehicleRegistrationNumber: 'WB02AB1234', vehicleLicenceNumber: 'WB-9999999' },
  }
  const bikeDocuments: PartnerAppDocument = {
    ...documents(reviewed()),
    files: [
      { key: 'aadhaar', fileName: null, documentNumber: '123412341234', downloadUrl: null, uploadedAt: null, review: reviewed() },
      { key: 'licence', fileName: null, documentNumber: null, downloadUrl: null, uploadedAt: null, review: reviewed() },
      { key: 'registration', fileName: null, documentNumber: null, downloadUrl: null, uploadedAt: null, review: reviewed() },
    ],
  }
  assert.equal(liveDocumentsBlocked(bikeRecord, bikeDocuments), null)

  // Aadhaar, PAN, and passbook never expire; licence and RC do.
  assert.equal(documentTracksExpiry('aadhaar'), false)
  assert.equal(documentTracksExpiry('pan'), false)
  assert.equal(documentTracksExpiry('passbook'), false)
  assert.equal(documentTracksExpiry('licence'), true)
  assert.equal(documentTracksExpiry('registration'), true)
  const expiredReview = { ...reviewed(), expiresAt: '2020-01-01T23:59:59.000Z' }
  assert.equal(liveDocumentsBlocked(record, documents(expiredReview)), null)
  const expiredLicence: PartnerAppDocument = {
    ...bikeDocuments,
    files: bikeDocuments.files.map((file) => file.key === 'licence' ? { ...file, review: expiredReview } : file),
  }
  assert.match(liveDocumentsBlocked(bikeRecord, expiredLicence) ?? '', /Driving licence has expired/)
})

test('directory verification follows the linked KYC decision instead of local document rows', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners[0]
  partner.partnerAppUid = 'live-verify-uid'
  frame.data.documents = frame.data.documents.filter((document) => document.partnerId !== partner.id)
  const base: PartnerAppRecord = {
    id: 'live-verify-uid', partnerId: null, name: 'Live Partner', phone: null, email: null,
    vehicle: 'Bike', status: 'active', applicationStatus: 'approved', isOnline: false,
    serviceAreas: [], updatedAt: '2026-11-26T08:00:00.000Z', fields: {},
    syncedAt: '2026-11-26T08:00:00.000Z',
  }
  frame.data.partnerAppRecords = [base]
  assert.equal(partnerVerification(frame.data, partner), 'Verified')
  frame.data.partnerAppRecords = [{ ...base, applicationStatus: 'submitted', status: 'pending' }]
  assert.equal(partnerVerification(frame.data, partner), 'Under Review')
  frame.data.partnerAppDocuments = [{ id: base.id, updatedAt: null, syncedAt: base.syncedAt, files: [] }]
  assert.equal(partnerVerification(frame.data, partner), 'Incomplete')
  frame.data.partnerAppDocuments = [{
    id: base.id, updatedAt: null, syncedAt: base.syncedAt,
    files: [{ key: 'aadhaar', fileName: null, documentNumber: '123412341234', downloadUrl: null, uploadedAt: null, review: { status: 'Rejected', expiresAt: null, note: null, reviewedBy: 'Operations Administrator', reviewedAt: '2026-11-26T08:00:00.000Z' } }],
  }]
  assert.equal(partnerVerification(frame.data, partner), 'Attention Required')
  frame.data.partnerAppDocuments = []
  frame.data.partnerAppRecords = [{ ...base, applicationStatus: 'rejected', status: 'pending' }]
  assert.equal(partnerVerification(frame.data, partner), 'Attention Required')
})

test('KYC review uses the submitted city as the service area before approval', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const record: PartnerAppRecord = {
    id: 'live-city-uid', partnerId: null, name: 'Aparup nomad', phone: '+91 98329 79099',
    email: 'aparup@example.com', vehicle: 'bike', status: 'pending', applicationStatus: 'submitted',
    isOnline: false, serviceAreas: [], updatedAt: '2026-11-26T07:30:00.000Z',
    fields: { fullName: 'Aparup nomad', applicationStatus: 'submitted', city: 'Barasat', addressLine: 'Murgi Tower', pincode: '700125' },
    syncedAt: '2026-11-26T08:00:00.000Z',
  }
  assert.deepEqual(liveServiceAreas(record), ['Barasat'])
  const synced = apply(frame, { type: 'partnerApp.sync-result', records: [record], at: '2026-11-26T08:00:00.000Z' })
  expectSuccess(synced)
  const item = buildKycQueue(synced.data).find((entry) => entry.recordId === record.id)!
  assert.deepEqual(item.serviceAreas, ['Barasat'])
  const approved = apply(synced, { type: 'partnerApp.review', recordId: record.id, decision: 'Approved', note: 'Details match delivery_app.' })
  expectSuccess(approved)
  const application = approved.data.applications.find((entry) => entry.partnerAppUid === record.id)!
  const partner = approved.data.partners.find((entry) => entry.id === application.partnerId)!
  assert.deepEqual(partner.serviceAreas, ['Barasat'])
  assert.equal(partner.name, 'Aparup nomad')
})

test('approved live records import the submitted city and RC into the partner directory', () => {
  const synced = apply(frameWithDemo(), {
    type: 'partnerApp.sync-result',
    at: '2026-11-26T09:00:00.000Z',
    records: [{
      id: 'live-auto-uid', partnerId: null, name: 'Auto Import Partner', phone: '+91 90000 55555',
      email: 'auto@example.com', vehicle: 'Bike', status: 'active', applicationStatus: 'approved',
      isOnline: false, serviceAreas: [], updatedAt: '2026-11-26T08:55:00.000Z',
      fields: { fullName: 'Auto Import Partner', city: 'Barasat', vehicleRegistrationNumber: 'WB02AB9999' },
      syncedAt: '2026-11-26T09:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  const partner = synced.data.partners.find((entry) => entry.partnerAppUid === 'live-auto-uid')!
  assert.deepEqual(partner.serviceAreas, ['Barasat'])
  assert.equal(partner.maskedRegistration, 'WB-••-9999')
})

test('a linked live partner backfills missing service area and registration from a sync', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners[0]
  partner.partnerAppUid = 'live-backfill-uid'
  partner.serviceAreas = []
  partner.maskedRegistration = 'Not provided'
  partner.upiId = null
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-26T09:00:00.000Z',
    records: [{
      id: 'live-backfill-uid', partnerId: partner.id, name: partner.name, phone: null, email: null,
      vehicle: partner.vehicle, status: 'pending', applicationStatus: 'submitted', isOnline: false,
      serviceAreas: [], upiId: 'backfill@okaxis', updatedAt: '2026-11-26T08:55:00.000Z',
      fields: { fullName: partner.name, city: 'New Town', vehicleRegistrationNumber: 'WB02AB1234' },
      syncedAt: '2026-11-26T09:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  const updated = synced.data.partners.find((entry) => entry.id === partner.id)!
  assert.deepEqual(updated.serviceAreas, ['New Town'])
  assert.equal(updated.maskedRegistration, 'WB-••-1234')
  assert.equal(updated.upiId, 'backfill@okaxis')
})

test('partner sync merges vehicle numbers without overwriting partner fields', () => {
  const records = normalizePartnerAppRecords({
    documents: [{
      name: 'projects/delivery-app/databases/(default)/documents/partners/p-1',
      fields: {
        fullName: { stringValue: 'Rahul Test' },
        partnerId: { stringValue: 'p-1' },
        vehicleType: { stringValue: 'bike' },
      },
    }],
  }, '2026-11-26T08:00:00.000Z', {
    documents: [{
      name: 'projects/delivery-app/databases/(default)/documents/vehicles/p-1',
      fields: {
        model: { stringValue: 'Hero Lectro' },
        colour: { stringValue: 'Black' },
        registrationNumber: { stringValue: 'WB02AB1234' },
        licenceNumber: { stringValue: 'WB-9999999' },
        type: { stringValue: 'bike' },
      },
    }],
  })
  assert.equal(records.length, 1)
  assert.equal(records[0].fields.vehicleRegistrationNumber, 'WB02AB1234')
  assert.equal(records[0].fields.vehicleLicenceNumber, 'WB-9999999')
  assert.equal(records[0].fields['vehicle.model'], 'Hero Lectro')
  assert.equal(records[0].fields.vehicleType, 'bike')
  assert.equal(records[0].vehicle, 'bike')
})

test('a rejected live application becomes reviewable again after delivery_app resubmits', () => {
  const synced = apply(frameWithDemo(), {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-kyc-uid', partnerId: 'live-kyc-uid', name: 'Aparup Santra', phone: '+91 98356 48245',
      email: 'aparup@example.com', vehicle: 'bike', status: 'pending', applicationStatus: 'submitted',
      serviceAreas: ['Barasat'], updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { fullName: 'Aparup Santra', applicationStatus: 'submitted' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  const rejected = apply(synced, { type: 'partnerApp.review', recordId: 'live-kyc-uid', decision: 'Rejected', note: 'Address proof is unreadable.' })
  expectSuccess(rejected)
  const rejectedItem = buildKycQueue(rejected.data).find((item) => item.recordId === 'live-kyc-uid')!
  assert.equal(rejectedItem.status, 'Rejected')
  assert.equal(rejectedItem.decisionReason, 'Address proof is unreadable.')
  assert.equal(rejectedItem.resubmitted, false)

  const application = rejected.data.applications.find((item) => item.partnerAppUid === 'live-kyc-uid')!
  const record = rejected.data.partnerAppRecords[0]
  record.applicationStatus = 'submitted'
  record.updatedAt = new Date(new Date(application.reviewedAt!).getTime() + 60_000).toISOString()
  const resubmittedItem = buildKycQueue(rejected.data).find((item) => item.recordId === 'live-kyc-uid')!
  assert.equal(resubmittedItem.status, 'Submitted')
  assert.equal(resubmittedItem.resubmitted, true)
  assert.equal(resubmittedItem.decisionReason, null)

  const approved = apply(rejected, { type: 'partnerApp.review', recordId: 'live-kyc-uid', decision: 'Approved', note: 'Resubmitted proof is clear.' })
  expectSuccess(approved)
  assert.equal(approved.data.applications.find((item) => item.partnerAppUid === 'live-kyc-uid')?.status, 'Approved')
})

test('partner app connection requires settings access, validates manual details, and caches synced records', () => {
  const frame = restrictUser(frameWithDemo())
  const blocked = apply(frame, { type: 'partnerApp.save', config: { mode: 'firestore', projectId: 'delivery-app-demo', apiKey: '', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '' } })
  assert.equal(blocked.feedback?.kind, 'error')

  const settingsFrame = identifyMainAdmin(blocked)
  const invalidProject = apply(settingsFrame, { type: 'partnerApp.save', config: { mode: 'firestore', projectId: ' ', apiKey: '', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '' } })
  assert.equal(invalidProject.feedback?.kind, 'error')
  const invalidEndpoint = apply(settingsFrame, { type: 'partnerApp.save', config: { mode: 'endpoint', projectId: '', apiKey: '', databaseId: '(default)', partnersCollection: '', endpointUrl: 'ftp://example.com/partners' } })
  assert.equal(invalidEndpoint.feedback?.kind, 'error')

  const saved = apply(settingsFrame, { type: 'partnerApp.save', config: { mode: 'firestore', projectId: 'delivery-app-demo', apiKey: 'demo-key', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '' } })
  expectSuccess(saved)
  assert.equal(saved.data.partnerApp.projectId, 'delivery-app-demo')
  assert.ok(saved.data.auditLogs.some((item) => item.eventType === 'Partner app connection updated'))

  const failed = apply(saved, { type: 'partnerApp.failed', message: 'Mock connection failure' })
  assert.equal(failed.data.partnerApp.lastError, 'Mock connection failure')

  const synced = apply(failed, {
    type: 'partnerApp.sync-result',
    at: '2026-05-01T10:00:00.000Z',
    records: [{
      id: 'partner-001', partnerId: 'DP-0192', name: 'Anirban G.', phone: '+91 90000 00000', email: 'anirban@delivery.app',
      vehicle: 'Bike', status: 'Online', serviceAreas: ['Barasat'], updatedAt: '2026-05-01T09:55:00.000Z',
      fields: { name: 'Anirban G.', status: 'Online' }, syncedAt: '2026-05-01T10:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  assert.equal(synced.data.partnerAppRecords.length, 1)
  assert.equal(synced.data.partnerApp.lastSyncAt, '2026-05-01T10:00:00.000Z')
  assert.equal(synced.data.partnerApp.lastError, null)
  assert.ok(synced.data.auditLogs.some((item) => item.eventType === 'Partner app data synced'))
  assert.equal(synced.data.partners.find((partner) => partner.id === 'DP-0192')?.partnerAppUid, 'partner-001')
})

test('a restricted partner administrator can sync and link records without changing connection settings', () => {
  const frame = restrictUser(frameWithDemo(), ['read', 'partner-management'], ['partners'])
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-05-01T10:00:00.000Z',
    records: [{
      id: 'restricted-sync-record', partnerId: null, name: 'Restricted Sync Partner', phone: '+91 81111 22222', email: null,
      vehicle: 'Scooter', status: 'Online', serviceAreas: ['Barasat'], updatedAt: '2026-05-01T09:55:00.000Z',
      fields: { name: 'Restricted Sync Partner' }, syncedAt: '2026-05-01T10:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  assert.equal(synced.data.partnerAppRecords.length, 1)

  const linked = apply(synced, { type: 'partnerApp.link', recordId: 'restricted-sync-record', partnerId: 'DP-0192' })
  expectSuccess(linked)
  assert.equal(linked.data.partners.find((partner) => partner.id === 'DP-0192')?.partnerAppUid, 'restricted-sync-record')

  const blockedSave = apply(linked, {
    type: 'partnerApp.save',
    config: { mode: 'firestore', projectId: 'delivery-app-demo', apiKey: 'demo-key', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '' },
  })
  assert.equal(blockedSave.feedback?.kind, 'error')
})

test('a newly synced delivery_app support ticket creates one unread admin notification', () => {
  const frame = frameWithDemo()
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-02T10:00:00.000Z',
    records: [],
    tickets: [{
      id: 'ticket-1001',
      partnerUid: 'delivery-app-user-1001',
      subject: 'Unable to go online',
      message: 'The app says my account is paused.',
      status: 'Open',
      priority: 'High' as const,
      createdAt: '2026-06-02T09:59:00.000Z',
      updatedAt: null,
      syncedAt: '2026-06-02T10:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  const ticketNotification = synced.data.notifications.find((item) => item.category === 'Partner Support Ticket')
  assert.ok(ticketNotification)
  assert.equal(ticketNotification?.readAt, null)
  assert.equal(ticketNotification?.relatedRecordId, 'ticket-1001')
  assert.equal(ticketNotification?.relatedPath, '/admin/support?ticket=ticket-1001')
  assert.equal(synced.data.partnerAppTickets[0].priority, 'High')
  assert.match(ticketNotification?.title ?? '', /Unable to go online/)

  const repeated = apply(synced, {
    type: 'partnerApp.sync-result',
    at: '2026-06-02T10:01:00.000Z',
    records: [],
    tickets: synced.data.partnerAppTickets,
  })
  assert.equal(repeated.data.notifications.filter((item) => item.relatedRecordId === 'ticket-1001').length, 1)
})

test('withdrawal support tickets are identified so resolving them also settles the payout', () => {
  assert.equal(isWithdrawalSupportTicket({
    subject: 'High priority · Withdrawal request #WD-ABC',
    message: 'Withdrawal requested for #WD-ABC. Amount ₹500.',
  }), true)
  assert.equal(isWithdrawalSupportTicket({
    subject: 'Unable to go online',
    message: 'The app says my account is paused.',
  }), false)
})

test('a live delivery_app application can be reviewed, approved, and linked without a local application record', () => {
  const frame = frameWithDemo()
  const records = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-partner-uid', partnerId: 'live-partner-uid', name: 'Aparup Santra', phone: '+91 98356 48245',
      email: 'aparup@example.com', vehicle: 'bike', status: 'pending', applicationStatus: 'submitted',
      serviceAreas: ['Barasat'], upiId: 'aparup@okhdfcbank', updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { fullName: 'Aparup Santra', applicationStatus: 'submitted' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  expectSuccess(records)
  restrictUser(records, ['read', 'partner-management'], ['partners'])

  const blocked = apply(records, { type: 'partnerApp.review', recordId: 'live-partner-uid', decision: 'Approved', note: '' })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.equal(blocked.data.applications.some((item) => item.partnerAppUid === 'live-partner-uid'), false)

  const mainAdmin = identifyMainAdmin(blocked)
  const rejectedWithoutReason = apply(mainAdmin, { type: 'partnerApp.review', recordId: 'live-partner-uid', decision: 'Rejected', note: ' ' })
  assert.equal(rejectedWithoutReason.feedback?.kind, 'error')

  const approved = apply(mainAdmin, { type: 'partnerApp.review', recordId: 'live-partner-uid', decision: 'Approved', note: 'Checked in delivery_app' })
  expectSuccess(approved)
  const application = approved.data.applications.find((item) => item.partnerAppUid === 'live-partner-uid')!
  assert.equal(application.status, 'Approved')
  assert.equal(application.applicantName, 'Aparup Santra')
  assert.equal(application.demoRecord, false)
  const partner = approved.data.partners.find((item) => item.id === application.partnerId)!
  assert.equal(partner.name, 'Aparup Santra')
  assert.equal(partner.partnerAppUid, 'live-partner-uid')
  assert.equal(partner.upiId, 'aparup@okhdfcbank')
  const approvalLog = approved.data.auditLogs.find((item) => item.eventType === 'Application approved' && item.targetId === application.id)!
  const approvalIntent = buildPartnerAppWriteIntent(approved.data, approvalLog)
  assert.equal(approvalIntent?.kind, 'application')
  if (approvalIntent?.kind === 'application') {
    assert.equal(approvalIntent.decision, 'Approved')
    assert.equal(approvalIntent.partnerAppUid, 'live-partner-uid')
    assert.equal(approvalIntent.adminPartnerId, partner.id)
    assert.equal(approvalIntent.reason, 'Checked in delivery_app')
  }

  const suspended = apply(approved, { type: 'partner.restrict', partnerId: partner.id, status: 'Suspended', reason: 'Chargeback investigation' })
  expectSuccess(suspended)
  const suspendLog = suspended.data.auditLogs.find((item) => item.eventType === 'Partner suspended' && item.targetId === partner.id)!
  const suspendIntent = buildPartnerAppWriteIntent(suspended.data, suspendLog)
  assert.equal(suspendIntent?.kind, 'account')
  if (suspendIntent?.kind === 'account') {
    assert.equal(suspendIntent.active, false)
    assert.equal(suspendIntent.reason, 'Chargeback investigation')
    assert.equal(suspendIntent.partnerAppUid, 'live-partner-uid')
  }

  const restored = apply(suspended, { type: 'partner.restore', partnerId: partner.id, reason: 'Investigation closed' })
  expectSuccess(restored)
  const restoreLog = restored.data.auditLogs.find((item) => item.eventType === 'Partner eligibility changed' && item.targetId === partner.id && item.previousValue === 'Suspended')!
  const restoreIntent = buildPartnerAppWriteIntent(restored.data, restoreLog)
  assert.equal(restoreIntent?.kind, 'account')
  if (restoreIntent?.kind === 'account') {
    assert.equal(restoreIntent.active, true)
    assert.equal(restoreIntent.reason, 'Investigation closed')
  }
})

test('assigning a linked partner builds a delivery offer write for delivery_app', () => {
  let frame = frameWithDemo()
  // Link the demo partner to a delivery_app Firebase UID first.
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-assignee-uid', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
      email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town', 'Bidhannagar', 'Rajarhat'], updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { phone: '+91 90000 04748', isOnline: 'true' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  frame = identifyMainAdmin(synced)
  const approved = apply(frame, { type: 'partnerApp.review', recordId: 'live-assignee-uid', decision: 'Approved', note: 'Approved for the assignment test' })
  expectSuccess(approved)
  const configured = apply(approved, { type: 'settings.save', settings: { ...approved.data.settings, offerTimeoutMinutes: 3 } })
  expectSuccess(configured)

  const assigned = apply(configured, { type: 'delivery.create', pickup: 'New Town', drop: 'Salt Lake', packageSize: 'Small', weight: 1.5, vehicle: 'Any', scheduledStart: '2026-06-01T11:00:00.000Z', scheduledEnd: '2026-06-01T12:00:00.000Z', instructions: 'Ring the bell twice', category: 'Grocery', itemCount: 3, paymentMode: 'Prepaid', earnings: 90, customerUid: 'customer-chat-1' })
  expectSuccess(assigned)
  const createdId = assigned.data.deliveries[0].id
  assert.equal(assigned.data.deliveries[0].category, 'Grocery')
  assert.equal(assigned.data.deliveries[0].itemCount, 3)
  assert.equal(assigned.data.deliveries[0].partnerEarnings, 90)
  assert.equal(assigned.data.deliveries[0].customerUid, 'customer-chat-1')

  frame = apply(assigned, { type: 'delivery.assign', deliveryId: createdId, partnerId: configured.data.applications.find((item) => item.partnerAppUid === 'live-assignee-uid')!.partnerId! })
  expectSuccess(frame)
  const assignment = frame.data.assignments.find((item) => item.deliveryId === createdId)!
  assert.equal(assignment.dropOtp, null)
  const assignedDelivery = frame.data.deliveries.find((item) => item.id === createdId)!
  assert.equal(assignedDelivery.buyerOtp, undefined)
  assert.equal(assignedDelivery.buyerOtpSource, undefined)
  assert.equal(
    new Date(assignedDelivery.offerExpiresAt!).getTime() - new Date(assignment.assignedAt).getTime(),
    3 * 60_000,
  )
  const assignLog = frame.data.auditLogs.find((item) => item.eventType === 'Delivery assigned' && item.targetId === createdId)!
  const intent = buildPartnerAppWriteIntent(frame.data, assignLog)
  assert.equal(intent?.kind, 'delivery-assignment')
  if (intent?.kind === 'delivery-assignment') {
    assert.equal(intent.partnerAppUid, 'live-assignee-uid')
    assert.equal(intent.deliveryId, createdId)
    assert.equal(intent.dropOtp, null)
    assert.equal(intent.category, 'Grocery')
    assert.equal(intent.itemCount, 3)
    assert.equal(intent.paymentMode, 'Prepaid')
    assert.equal(intent.earnings, 90)
    assert.equal(intent.note, 'Ring the bell twice')
    assert.equal(intent.customerUid, 'customer-chat-1')
    assert.equal(intent.expiresInSeconds, 180)
    assert.equal(
      new Date(intent.expiresAt).getTime() - new Date(intent.requestedAt).getTime(),
      intent.expiresInSeconds * 1_000,
    )
    assert.ok(intent.distanceKm > 0)
  }

  const cancelled = apply(frame, { type: 'delivery.cancel', deliveryId: createdId, reason: 'Customer changed the window' })
  expectSuccess(cancelled)
  const cancelLog = cancelled.data.auditLogs.find((item) => item.eventType === 'Delivery cancelled' && item.targetId === createdId)!
  const cancelIntent = buildPartnerAppWriteIntent(cancelled.data, cancelLog)
  assert.equal(cancelIntent?.kind, 'delivery-cancel')
  if (cancelIntent?.kind === 'delivery-cancel') {
    assert.equal(cancelIntent.partnerAppUid, 'live-assignee-uid')
    assert.equal(cancelIntent.reason, 'Customer changed the window')
  }
})

test('UPI deliveries require an order value and never carry a cash collection amount', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const base = {
    type: 'delivery.create' as const,
    pickup: 'New Town', drop: 'Salt Lake', packageSize: 'Small' as const, weight: 1.5,
    vehicle: 'Any' as const, scheduledStart: '2026-06-01T11:00:00.000Z',
    scheduledEnd: '2026-06-01T12:00:00.000Z', instructions: 'Pay by UPI',
    category: 'Grocery' as const, itemCount: 1, paymentMode: 'UPI' as const,
  }
  const missingAmount = apply(frame, base)
  assert.equal(missingAmount.feedback?.kind, 'error')
  assert.match(missingAmount.feedback?.message ?? '', /order value/i)

  const created = apply(frame, { ...base, orderValue: 450, collectAmount: 200 })
  expectSuccess(created)
  const delivery = created.data.deliveries[0]
  assert.equal(delivery.paymentMode, 'UPI')
  assert.equal(delivery.orderValue, 450)
  assert.equal(delivery.collectAmount, null)
  assert.equal(deliveryPaymentLabel(delivery), 'UPI · ₹450')
})

test('editing an unassigned delivery updates shared details without a live write', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.deliveryId !== delivery.id || assignment.status !== 'Active')
  delivery.assignmentId = null
  delivery.status = 'Unassigned'
  delivery.publicationStatus = 'Not linked'

  const result = apply(frame, {
    type: 'delivery.update',
    deliveryId: delivery.id,
    pickup: 'Barasat',
    drop: 'New Town',
    pickupLocation: { latitude: 22.72, longitude: 88.48 },
    dropLocation: { latitude: 22.58, longitude: 88.46 },
    packageSize: 'Medium',
    weight: 3.5,
    vehicle: 'Bike',
    scheduledStart: '2026-11-27T10:00:00.000Z',
    scheduledEnd: '2026-11-27T12:00:00.000Z',
    instructions: 'Call the customer',
    category: 'Grocery',
    itemCount: 4,
    paymentMode: 'Cash on delivery',
    earnings: 120,
    customerName: 'Test Customer',
    customerPhone: '9876543210',
    orderValue: 500,
    collectAmount: 500,
  })
  expectSuccess(result)
  const updated = result.data.deliveries.find((item) => item.id === delivery.id)!
  assert.equal(updated.pickup, 'Barasat')
  assert.equal(updated.drop, 'New Town')
  assert.equal(updated.packageSize, 'Medium')
  assert.equal(updated.estimatedWeightKg, 3.5)
  assert.equal(updated.itemCount, 4)
  assert.equal(updated.customerName, 'Test Customer')
  assert.equal(updated.collectAmount, 500)
  assert.equal(updated.publicationStatus, 'Not linked')
  const log = result.data.auditLogs.find((item) => item.eventType === 'Delivery updated' && item.targetId === delivery.id)!
  assert.ok(log)
  assert.equal(buildPartnerAppWriteIntent(result.data, log), null)
})

test('editing a published offer builds a targeted delivery_app detail update', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-edit-uid'
  delivery.assignmentId = 'ASN-EDIT-TEST'
  delivery.status = 'Assigned'
  delivery.liveStatus = 'assigned'
  delivery.publicationStatus = 'Published'
  frame.data.assignments.unshift({
    id: 'ASN-EDIT-TEST', deliveryId: delivery.id, partnerId: partner.id,
    assignedAt: '2026-11-22T09:00:00.000Z', assignedBy: 'Operations Administrator',
    status: 'Active', releasedAt: null, releaseReason: null, attempt: 1, dropOtp: '1234',
  })

  const result = apply(frame, {
    type: 'delivery.update',
    deliveryId: delivery.id,
    pickup: 'Barasat',
    drop: 'New Town',
    pickupLocation: { latitude: 22.72, longitude: 88.48 },
    dropLocation: { latitude: 22.58, longitude: 88.46 },
    packageSize: 'Medium',
    weight: 3.5,
    vehicle: 'Bike',
    scheduledStart: '2026-11-27T10:00:00.000Z',
    scheduledEnd: '2026-11-27T12:00:00.000Z',
    instructions: 'Call the customer',
    category: 'Grocery',
    itemCount: 4,
    paymentMode: 'Cash on delivery',
    earnings: 120,
    customerName: 'Test Customer',
    customerPhone: '9876543210',
    customerUid: 'customer-chat-2',
    orderValue: 500,
    collectAmount: 500,
  })
  expectSuccess(result)
  const updated = result.data.deliveries.find((item) => item.id === delivery.id)!
  assert.equal(updated.publicationStatus, 'Pending')
  const log = result.data.auditLogs.find((item) => item.eventType === 'Delivery updated' && item.targetId === delivery.id)!
  const intent = buildPartnerAppWriteIntent(result.data, log)
  assert.equal(intent?.kind, 'delivery-details')
  if (intent?.kind === 'delivery-details') {
    assert.equal(intent.partnerAppUid, 'live-edit-uid')
    assert.equal(intent.pickupName, 'Barasat')
    assert.equal(intent.dropName, 'New Town')
    assert.equal(intent.itemCount, 4)
    assert.equal(intent.earnings, 120)
    assert.equal(intent.customerName, 'Test Customer')
    assert.equal(intent.customerPhone, '9876543210')
    assert.equal(intent.customerUid, 'customer-chat-2')
    assert.equal(intent.orderValue, 500)
    assert.equal(intent.collectAmount, 500)
    assert.ok(intent.distanceKm > 0)
  }
})

test('editing a delivery is blocked after partner acceptance', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  delivery.assignmentId = 'ASN-ACCEPTED-TEST'
  delivery.status = 'In Transit'
  delivery.liveStatus = 'in_transit'
  frame.data.assignments.unshift({
    id: 'ASN-ACCEPTED-TEST', deliveryId: delivery.id, partnerId: partner.id,
    assignedAt: '2026-11-22T09:00:00.000Z', assignedBy: 'Operations Administrator',
    status: 'Active', releasedAt: null, releaseReason: null, attempt: 1, dropOtp: '1234',
  })
  const before = delivery.pickup
  const result = apply(frame, {
    type: 'delivery.update',
    deliveryId: delivery.id,
    pickup: 'Barasat',
    drop: 'New Town',
    pickupLocation: { latitude: 22.72, longitude: 88.48 },
    dropLocation: { latitude: 22.58, longitude: 88.46 },
    packageSize: 'Medium',
    weight: 3.5,
    vehicle: 'Bike',
    scheduledStart: '2026-11-27T10:00:00.000Z',
    scheduledEnd: '2026-11-27T12:00:00.000Z',
    instructions: '',
    category: 'Grocery',
    itemCount: 1,
    paymentMode: 'Prepaid',
    earnings: 100,
  })
  assert.equal(result.feedback?.kind, 'error')
  assert.match(result.feedback?.message ?? '', /locked after acceptance/)
  assert.equal(result.data.deliveries.find((item) => item.id === delivery.id)?.pickup, before)
})

test('delivery writes target deliveries while partner actions stay on partners', () => {
  const config: PartnerAppConfig = {
    mode: 'firestore',
    projectId: 'delivery-231a0',
    apiKey: 'public-web-key',
    databaseId: '(default)',
    partnersCollection: 'partners',
    endpointUrl: '',
    lastConnectedAt: null,
    lastSyncAt: null,
    lastError: null,
  }

  assert.equal(
    partnerAppCollectionDocumentEndpoint(config, 'deliveries', 'DLV-1049'),
    'https://firestore.googleapis.com/v1/projects/delivery-231a0/databases/(default)/documents/deliveries/DLV-1049?key=public-web-key',
  )
  assert.match(
    partnerAppDocumentEndpoint(config, 'partner-uid'),
    /\/documents\/partners\/partner-uid\?key=public-web-key$/,
  )
})

test('partner-app completions reconcile local assignments so the partner becomes eligible again', () => {
  let frame = frameWithDemo()
  frame = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(frame)
  const deliveryId = 'DLV-1046'
  const assignment = frame.data.assignments.find((item) => item.deliveryId === deliveryId && item.status === 'Active')!
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0187')?.availability, 'On Delivery')

  // A second assignment is refused while the first is active — the exact
  // symptom of the console never learning about partner-app completions.
  const blocked = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1039', partnerId: 'DP-0187' })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.match(blocked.feedback?.message ?? '', /Already assigned/)

  frame = apply(frame, {
    type: 'delivery.sync-live',
    at: '2026-06-01T12:00:00.000Z',
    deliveries: [{ id: deliveryId, status: 'delivered', cancellationReason: null, completedAt: '2026-06-01T11:55:00.000Z' }],
  })
  expectSuccess(frame)
  const synced = frame.data.deliveries.find((item) => item.id === deliveryId)!
  assert.equal(synced.status, 'Completed')
  assert.ok(synced.milestones.every((milestone) => milestone.completedAt))
  const released = frame.data.assignments.find((item) => item.id === assignment.id)!
  assert.equal(released.status, 'Completed')
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0187')?.availability, 'Available')

  // The partner can now take another delivery.
  const reassigned = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1039', partnerId: 'DP-0187' })
  expectSuccess(reassigned)

  // Partner-side cancellations reconcile the same way.
  frame = apply(reassigned, {
    type: 'delivery.sync-live',
    at: '2026-06-01T13:00:00.000Z',
    deliveries: [{ id: 'DLV-1039', status: 'cancelled', cancellationReason: 'Customer unreachable', completedAt: '2026-06-01T12:45:00.000Z' }],
  })
  expectSuccess(frame)
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Cancelled')
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0187')?.availability, 'Available')
})

test('assigning an unlinked partner says clearly that no offer was sent', () => {
  let frame = frameWithDemo()
  frame = identifyMainAdmin(frame)
  const result = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  expectSuccess(result)
  // Seeded demo partners have no partnerAppUid, so nothing reaches the app.
  assert.match(result.feedback?.message ?? '', /no offer was sent/)
})

test('demo partner phone numbers auto-link synced partner app records', () => {
  const synced = apply(frameWithDemo(), {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-anirban-uid', partnerId: null, name: 'Unknown Device', phone: '+91 90000 04100',
      email: null, vehicle: 'Bike', status: 'active', applicationStatus: 'approved',
      serviceAreas: ['Barasat'], updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { phone: '+91 90000 04100' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }, {
      id: 'live-subhajit-uid', partnerId: null, name: 'Unknown Device Two', phone: '+91 90000 04511',
      email: null, vehicle: 'Bike', status: 'pending', applicationStatus: 'submitted',
      serviceAreas: ['Kolkata'], updatedAt: '2026-06-01T09:56:00.000Z',
      fields: { phone: '+91 90000 04511' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  expectSuccess(synced)
  assert.equal(synced.data.partners.find((partner) => partner.id === 'DP-0192')?.partnerAppUid, 'live-anirban-uid')
  assert.equal(synced.data.partners.find((partner) => partner.id === 'DP-0195')?.partnerAppUid, 'live-subhajit-uid')
  assert.equal(synced.data.applications.find((application) => application.id === 'APP-2038')?.partnerAppUid, 'live-subhajit-uid')
})

test('a successful delivery_app write updates the cached record while a failed write keeps it unchanged', () => {
  const frame = frameWithDemo()
  const synced = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'live-partner-uid', partnerId: 'live-partner-uid', name: 'Aparup Santra', phone: '+91 98356 48245',
      email: 'aparup@example.com', vehicle: 'bike', status: 'pending', applicationStatus: 'submitted',
      serviceAreas: ['Barasat'], updatedAt: '2026-06-01T09:55:00.000Z',
      fields: { fullName: 'Aparup Santra', applicationStatus: 'submitted', status: 'pending' },
      syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  const failed = apply(synced, {
    type: 'partnerApp.write-result', targetType: 'Application', targetId: 'APP-9001', recordId: 'live-partner-uid',
    ok: false, message: 'HTTP 403: Missing or insufficient permissions.', at: '2026-06-01T10:05:00.000Z',
    applicationStatus: 'rejected', accountStatus: 'pending',
  })
  assert.equal(failed.data.partnerAppRecords[0].applicationStatus, 'submitted')
  assert.equal(failed.data.partnerApp.lastError, 'HTTP 403: Missing or insufficient permissions.')

  const written = apply(synced, {
    type: 'partnerApp.write-result', targetType: 'Application', targetId: 'APP-9001', recordId: 'live-partner-uid',
    ok: true, message: 'rejected in delivery_app.', at: '2026-06-01T10:06:00.000Z',
    applicationStatus: 'rejected', accountStatus: 'pending',
  })
  expectSuccess(written)
  assert.equal(written.data.partnerAppRecords[0].applicationStatus, 'rejected')
  assert.equal(written.data.partnerAppRecords[0].status, 'pending')
  assert.equal(written.data.partnerAppRecords[0].fields.applicationStatus, 'rejected')
  assert.equal(written.data.partnerApp.lastError, null)
  assert.ok(written.data.auditLogs.some((item) => item.eventType === 'Partner app account updated' && item.targetId === 'APP-9001'))
})

test('live delivery_app review refuses accounts that have not completed onboarding', () => {
  const frame = frameWithDemo()
  const records = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-06-01T10:00:00.000Z',
    records: [{
      id: 'session-only-uid', partnerId: 'session-only-uid', name: 'session-only-uid', phone: '+91 90000 00000',
      email: null, vehicle: null, status: null, applicationStatus: null, serviceAreas: [],
      updatedAt: '2026-06-01T09:55:00.000Z', fields: { phone: '+91 90000 00000' }, syncedAt: '2026-06-01T10:00:00.000Z',
    }],
  })
  const refused = apply(records, { type: 'partnerApp.review', recordId: 'session-only-uid', decision: 'Approved', note: '' })
  assert.equal(refused.feedback?.kind, 'error')
  assert.match(refused.feedback?.message ?? '', /has not completed onboarding/)
})

test('partner app responses are normalized from Firestore and plain JSON records', () => {
  const syncedAt = '2026-05-02T09:00:00.000Z'
  const firestore = normalizePartnerAppRecords({
    documents: [{
      name: 'projects/delivery-app/databases/(default)/documents/partners/p-100',
      updateTime: '2026-05-02T08:40:00.000Z',
      fields: {
        name: { stringValue: 'Rohan Mitra' },
        partnerId: { stringValue: 'DP-0192' },
        phone: { stringValue: '+91 90000 11111' },
        vehicle: { stringValue: 'Scooter' },
        status: { stringValue: 'Online' },
        serviceAreas: { arrayValue: { values: [{ stringValue: 'New Town' }, { stringValue: 'Rajarhat' }] } },
        rating: { doubleValue: 4.7 },
      },
    }],
  }, syncedAt)
  assert.equal(firestore.length, 1)
  assert.equal(firestore[0].id, 'p-100')
  assert.equal(firestore[0].name, 'Rohan Mitra')
  assert.equal(firestore[0].partnerId, 'DP-0192')
  assert.deepEqual(firestore[0].serviceAreas, ['New Town', 'Rajarhat'])
  assert.equal(firestore[0].updatedAt, '2026-05-02T08:40:00.000Z')
  assert.equal(firestore[0].fields['rating'], '4.7')

  const plain = normalizePartnerAppRecords({ 'p-200': { fullName: 'Sneha B.', vehicleType: 'Bike', availability: false } }, syncedAt)
  assert.equal(plain[0].id, 'p-200')
  assert.equal(plain[0].name, 'Sneha B.')
  assert.equal(plain[0].vehicle, 'Bike')
  assert.equal(plain[0].status, 'Offline')

  const config: PartnerAppConfig = { mode: 'firestore', projectId: 'delivery-app', apiKey: 'demo', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '', lastConnectedAt: null, lastSyncAt: null, lastError: null }
  assert.equal(partnerAppEndpoint(config, 1), 'https://firestore.googleapis.com/v1/projects/delivery-app/databases/(default)/documents/partners?pageSize=1&key=demo')
  assert.equal(partnerAppEndpoint(config, 1, 'next-page'), 'https://firestore.googleapis.com/v1/projects/delivery-app/databases/(default)/documents/partners?pageSize=1&pageToken=next-page&key=demo')
})

test('a pasted Firebase config fills the partner app connection values', () => {
  const consoleConfig = `const firebaseConfig = {
    apiKey: "AIzaDemoKey",
    authDomain: "delivery-app.firebaseapp.com",
    projectId: "delivery-app",
    firestoreDatabaseId: "delivery-app-db",
    storageBucket: "delivery-app.appspot.com",
    messagingSenderId: "123456789",
    appId: "1:123456789:web:abcdef"
  };`
  const parsed = parseFirebaseConfigJson(consoleConfig)
  assert.equal(parsed.projectId, 'delivery-app')
  assert.equal(parsed.apiKey, 'AIzaDemoKey')
  assert.equal(parsed.databaseId, 'delivery-app-db')

  const wrapped = parseFirebaseConfigJson('{"firebaseConfig":{"apiKey":"AIzaJson","projectId":"json-app"}}')
  assert.equal(wrapped.projectId, 'json-app')
  assert.equal(wrapped.apiKey, 'AIzaJson')
  assert.equal(wrapped.databaseId, null)

  assert.throws(() => parseFirebaseConfigJson('{"apiKey":"missing-project"}'), /projectId/i)
  assert.throws(() => parseFirebaseConfigJson('not a config'), /config object/i)
})

test('Firebase environment defaults seed an empty connector without overwriting saved settings', () => {
  const defaults: FirebaseEnvConfig = {
    apiKey: 'env-key', authDomain: 'env.firebaseapp.com', projectId: 'env-project',
    storageBucket: 'env.appspot.com', messagingSenderId: '123456789', appId: '1:123456789:web:env',
    firestoreDatabaseId: 'env-db', partnersCollection: 'env-partners',
  }
  const empty: PartnerAppConfig = { mode: 'firestore', projectId: '', apiKey: '', databaseId: '(default)', storageBucket: '', partnersCollection: 'partners', endpointUrl: '', lastConnectedAt: null, lastSyncAt: null, lastError: null }
  const seeded = applyFirebaseConnectionDefaults(empty, defaults)
  assert.equal(seeded.projectId, 'env-project')
  assert.equal(seeded.apiKey, 'env-key')
  assert.equal(seeded.databaseId, 'env-db')
  assert.equal(seeded.storageBucket, 'env.appspot.com')
  assert.equal(seeded.partnersCollection, 'env-partners')

  const saved: PartnerAppConfig = { ...empty, projectId: 'saved-project', apiKey: 'saved-key', databaseId: 'saved-db', storageBucket: 'saved.appspot.com', partnersCollection: 'saved-partners' }
  assert.deepEqual(applyFirebaseConnectionDefaults(saved, defaults), saved)

  const endpoint: PartnerAppConfig = { ...empty, mode: 'endpoint', endpointUrl: 'https://example.com/partners' }
  assert.deepEqual(applyFirebaseConnectionDefaults(endpoint, defaults), endpoint)
})

test('expired mandatory documents immediately block eligibility', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(getPartnerEligibility(frame.data, partner, delivery).eligible, true)
  const document = frame.data.documents.find((item) => item.partnerId === partner.id && item.type === 'Driving licence')!
  const updated = apply(frame, { type: 'document.update', documentId: document.id, status: 'Expired', reason: 'Demo expiry', expiresAt: null })
  expectSuccess(updated)
  assert.equal(getPartnerEligibility(updated.data, partner, delivery).eligible, false)
  assert.match(getPartnerEligibility(updated.data, partner, delivery).reasons.join(' '), /expired/i)
})

test('notification read state and administrative changes are persisted through the local data adapter', () => {
  const frame = frameWithDemo()
  const notification = frame.data.notifications.find((item) => !item.readAt)!
  const next = apply(frame, { type: 'notification.read', notificationId: notification.id })
  expectSuccess(next)
  assert.ok(next.data.notifications.find((item) => item.id === notification.id)?.readAt)

  let stored = ''
  const fakeWindow = {
    localStorage: {
      getItem: () => stored || null,
      setItem: (_key: string, value: string) => { stored = value },
      removeItem: () => { stored = '' },
    },
  }
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true })
  try {
    // Local storage never grants access: the saved profile is normalized back
    // to the default main administrator until sign-in resolves the directory.
    next.data.user.role = 'Restricted Administrator'
    next.data.user.permissions = []
    assert.equal(saveOperationsState(next.data), true)
    const loaded = loadOperationsState()
    assert.equal(loaded.user.role, 'Main Administrator')
    assert.equal(loaded.user.id, 'ADM-OPS-01')
    assert.equal(loaded.notifications.find((item) => item.id === notification.id)?.readAt, next.data.notifications.find((item) => item.id === notification.id)?.readAt)
    assert.equal(loaded.deliveries.length, next.data.deliveries.length)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
})

test('the partner accept timer defaults to two minutes and validation stays 1-60', () => {
  const frame = frameWithDemo()
  assert.equal(frame.data.settings.offerTimeoutMinutes, 2)
  const minimum = apply(frame, { type: 'settings.save', settings: { ...frame.data.settings, offerTimeoutMinutes: 1 } })
  expectSuccess(minimum)
  assert.equal(minimum.data.settings.offerTimeoutMinutes, 1)
  const maximum = apply(minimum, { type: 'settings.save', settings: { ...minimum.data.settings, offerTimeoutMinutes: 60 } })
  expectSuccess(maximum)
  assert.equal(maximum.data.settings.offerTimeoutMinutes, 60)
})

test('invalid settings and unauthorized administrative writes leave saved settings unchanged', () => {
  const frame = frameWithDemo()
  const invalid = apply(frame, { type: 'settings.save', settings: { ...frame.data.settings, offerTimeoutMinutes: 0 } })
  assert.equal(invalid.feedback?.kind, 'error')
  assert.equal(invalid.data.settings.offerTimeoutMinutes, frame.data.settings.offerTimeoutMinutes)
  restrictUser(frame, ['read'], ['deliveries'])
  const unauthorized = apply(frame, { type: 'settings.save', settings: { ...frame.data.settings, offerTimeoutMinutes: 9 } })
  assert.equal(unauthorized.feedback?.kind, 'error')
  assert.equal(unauthorized.data.settings.offerTimeoutMinutes, frame.data.settings.offerTimeoutMinutes)
})

test('demo reset restores interconnected seed records and records the reset event', () => {
  let frame = frameWithDemo()
  frame = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: 'DP-0187' })
  frame = apply(frame, { type: 'demo.reset' })
  expectSuccess(frame)
  assert.equal(frame.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')
  assert.equal(frame.data.partners.find((item) => item.id === 'DP-0187')?.availability, 'Available')
  assert.equal(frame.data.admins.length, 2)
  assert.equal(frame.data.user.role, 'Main Administrator')
  assert.ok(frame.data.auditLogs.some((item) => item.eventType === 'Local data reset'))
})

test('an online live partner is assignable even when local availability is stale, and full addresses match short service areas', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.availability = 'Offline'
  partner.partnerAppUid = 'live-online-partner'
  partner.serviceAreas = ['New Town']
  frame.data.partnerAppRecords = [{
    id: 'live-online-partner', partnerId: null, name: partner.name, phone: '+91 90000 04748',
    email: null, vehicle: 'Scooter', status: 'online', applicationStatus: 'approved', isOnline: true,
    serviceAreas: ['New Town'], updatedAt: '2026-11-22T10:00:00.000Z',
    fields: { isOnline: 'true' }, syncedAt: '2026-11-22T10:00:00.000Z',
  }]
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  delivery.pickup = 'New Town, Kolkata'
  delivery.drop = 'Salt Lake, Kolkata'
  delivery.pickupAddress = 'New Town, Kolkata'
  delivery.dropAddress = 'Salt Lake, Kolkata'
  const eligible = getPartnerEligibility(frame.data, partner, delivery)
  assert.equal(eligible.eligible, true, eligible.reasons.join('; '))

  partner.serviceAreas = ['Barasat']
  const ineligible = getPartnerEligibility(frame.data, partner, delivery)
  assert.equal(ineligible.eligible, false)
  assert.ok(ineligible.reasons.some((reason) => /Service area/.test(reason)))

  // City-level onboarding ("kolkata") covers a nearby delivery pincode even
  // when the short locality name is not part of the delivery address.
  partner.serviceAreas = ['kolkata']
  frame.data.partnerAppRecords[0].fields.pincode = '700125'
  delivery.pickup = 'Brainware University'
  delivery.drop = 'Champadali'
  delivery.pickupAddress = 'Brainware University, Barasat, 700124, India'
  delivery.dropAddress = 'Champadali, Barasat, 700124, India'
  const nearby = getPartnerEligibility(frame.data, partner, delivery)
  assert.equal(nearby.eligible, true, nearby.reasons.join('; '))
})

test('a partner can take a nearby next delivery after completing one outside their service area', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-current-area'
  partner.serviceAreas = ['Barasat']
  partner.availability = 'Available'
  frame.data.settings.requireServiceAreaMatch = true
  frame.data.settings.enforceVehicleCompatibility = false
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.partnerAppRecords = [{
    id: 'live-current-area', partnerId: null, name: partner.name, phone: '+91 90000 04748',
    email: null, vehicle: partner.vehicle, status: 'online', applicationStatus: 'approved', isOnline: true,
    serviceAreas: ['Barasat'], updatedAt: '2026-11-22T10:00:00.000Z',
    fields: { isOnline: 'true', pincode: '700125' }, syncedAt: '2026-11-22T10:00:00.000Z',
  }]

  const completed = frame.data.deliveries.find((item) => item.status === 'Completed')!
  completed.drop = 'Kolkata'
  completed.dropAddress = 'Kolkata, West Bengal, 700001, India'
  completed.dropLocation = { latitude: 22.5726, longitude: 88.3639 }
  frame.data.assignments.push({
    id: 'ASN-CURRENT-AREA', deliveryId: completed.id, partnerId: partner.id,
    assignedAt: '2026-11-22T09:00:00.000Z', assignedBy: 'Operations Administrator',
    status: 'Completed', releasedAt: '2026-11-22T09:30:00.000Z', releaseReason: 'Delivery completed', attempt: 1, dropOtp: null,
  })

  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  delivery.status = 'Unassigned'
  delivery.vehicleRequirement = 'Any'
  delivery.pickup = 'Salt Lake'
  delivery.drop = 'Kolkata'
  delivery.pickupAddress = 'Salt Lake, Kolkata, 700091, India'
  delivery.dropAddress = 'Park Street, Kolkata, 700016, India'
  delivery.pickupLocation = { latitude: 22.5867, longitude: 88.4171 }
  delivery.dropLocation = { latitude: 22.5535, longitude: 88.3520 }
  const now = Date.parse('2026-11-22T10:00:00.000Z')

  // The home service area is Barasat, but the latest drop-off is in Kolkata.
  const nearby = getPartnerEligibility(frame.data, partner, delivery, now)
  assert.equal(nearby.eligible, true, nearby.reasons.join('; '))

  // With no completed drop and a stale/remote live position, the Kolkata
  // pickup remains outside the Barasat service area.
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.id !== 'ASN-CURRENT-AREA')
  frame.data.partnerAppRecords[0].fields['lastLocation.latitude'] = '22.72'
  frame.data.partnerAppRecords[0].fields['lastLocation.longitude'] = '88.48'
  frame.data.partnerAppRecords[0].fields['lastLocationUpdatedAt'] = '2026-11-22T10:00:00.000Z'
  const far = getPartnerEligibility(frame.data, partner, delivery, now)
  assert.equal(far.eligible, false)
  assert.ok(far.reasons.some((reason) => /Service area/.test(reason)))
})

test('stale presence heartbeats make an online partner offline and unassignable', () => {
  const now = Date.now()
  const base: PartnerAppRecord = {
    id: 'live-stale-presence', partnerId: null, name: 'Stale Presence Partner', phone: '+91 90000 05050',
    email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
    serviceAreas: ['Barasat'], updatedAt: new Date(now - 60_000).toISOString(),
    fields: { isOnline: 'true', availability: 'Available' }, syncedAt: new Date(now).toISOString(),
  }
  const fresh: PartnerAppRecord = { ...base, fields: { ...base.fields, presenceUpdatedAt: new Date(now - 30_000).toISOString() } }
  const stale: PartnerAppRecord = { ...base, fields: { ...base.fields, presenceUpdatedAt: new Date(now - 10 * 60_000).toISOString() } }
  assert.equal(livePresenceState(fresh, now), 'online')
  assert.equal(livePresenceState(stale, now), 'stale')
  // A stale availability string must never override the explicit offline switch.
  assert.equal(livePresenceState({ ...fresh, isOnline: false }, now), 'offline')

  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-stale-presence'
  partner.availability = 'Available'
  partner.serviceAreas = ['Barasat']
  frame.data.partnerAppRecords = [stale]
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.settings.requireServiceAreaMatch = false
  frame.data.settings.enforceVehicleCompatibility = false
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  delivery.vehicleRequirement = 'Any'
  const result = getPartnerEligibility(frame.data, partner, delivery, now)
  assert.equal(result.eligible, false)
  assert.ok(result.reasons.some((reason) => /presence is stale/i.test(reason)))

  const synced = apply(frame, { type: 'partnerApp.sync-result', records: [stale], at: new Date(now).toISOString() })
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Offline')
})

test('presence-only polling marks a linked partner offline as soon as the app says Offline', () => {
  const payload = {
    documents: [{
      name: 'projects/delivery/databases/(default)/documents/partners/live-presence-1',
      fields: {
        isOnline: { booleanValue: false },
        availability: { stringValue: 'Offline' },
        presenceUpdatedAt: { stringValue: new Date().toISOString() },
      },
    }],
  }
  const presences = normalizePartnerAppPresence(payload)
  assert.equal(presences.length, 1)
  assert.equal(presences[0].id, 'live-presence-1')
  assert.equal(presences[0].isOnline, false)
  assert.equal(presences[0].fields.availability, 'Offline')

  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-presence-1'
  partner.availability = 'Available'
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.partnerAppRecords = [{
    id: 'live-presence-1',
    partnerId: null,
    name: 'Sayan M.',
    phone: null,
    email: null,
    vehicle: 'Scooter',
    status: 'active',
    applicationStatus: 'approved',
    isOnline: true,
    serviceAreas: ['New Town'],
    updatedAt: new Date().toISOString(),
    fields: { isOnline: 'true', availability: 'Available' },
    syncedAt: new Date().toISOString(),
  }]

  const synced = apply(frame, { type: 'partnerApp.presence', presences, at: new Date().toISOString() })
  assert.equal(synced.feedback, null)
  assert.equal(synced.data.partnerAppRecords[0].isOnline, false)
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Offline')
})

test('presence sync requests only heartbeat fields and normalizes the online flag', async () => {
  const config: PartnerAppConfig = {
    mode: 'firestore', projectId: 'delivery-app', apiKey: 'demo', databaseId: '(default)',
    partnersCollection: 'partners', endpointUrl: '', lastConnectedAt: null, lastSyncAt: null, lastError: null,
  }
  const originalFetch = globalThis.fetch
  let requested = ''
  let requestBody = ''
  let requestMethod = ''
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requested = String(input)
    requestBody = String(init?.body ?? '')
    requestMethod = String(init?.method ?? '')
    return new Response(JSON.stringify([{
      document: {
        name: 'projects/delivery-app/databases/(default)/documents/partners/live-1',
        fields: {
          isOnline: { booleanValue: true },
          availability: { stringValue: 'Available' },
          presenceUpdatedAt: { stringValue: new Date().toISOString() },
        },
      },
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    const presences = await syncPartnerAppPresence(config, '')
    assert.equal(presences.length, 1)
    assert.equal(presences[0].id, 'live-1')
    assert.equal(presences[0].isOnline, true)
    assert.match(requested, /documents:runQuery/)
    assert.equal(requestMethod, 'POST')
    assert.match(requestBody, /"fieldPath":"isOnline"/)
    assert.match(requestBody, /"booleanValue":true/)
    assert.match(requestBody, /"fieldPath":"presenceUpdatedAt"/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a complete presence snapshot marks cached partners absent from the online query as offline', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-online-before'
  partner.availability = 'Available'
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.partnerAppRecords = [{
    id: 'live-online-before',
    partnerId: null,
    name: 'Sayan M.',
    phone: null,
    email: null,
    vehicle: 'Scooter',
    status: 'active',
    applicationStatus: 'approved',
    isOnline: true,
    serviceAreas: ['New Town'],
    updatedAt: new Date().toISOString(),
    fields: { isOnline: 'true', availability: 'Available', presenceUpdatedAt: new Date().toISOString() },
    syncedAt: new Date().toISOString(),
  }]
  const synced = apply(frame, { type: 'partnerApp.presence', presences: [], at: new Date().toISOString(), complete: true })
  assert.equal(synced.data.partnerAppRecords[0].isOnline, false)
  assert.equal(synced.data.partnerAppRecords[0].fields.availability, 'Offline')
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Offline')
})

test('support ticket refresh stores a ticket raised in delivery_app', () => {
  const frame = frameWithDemo()
  const ticket: PartnerAppTicket = {
    id: 'KWfhSjlkzJcZvyMKPA305O4HZp72_SUP-5317',
    partnerUid: 'KWfhSjlkzJcZvyMKPA305O4HZp72',
    subject: 'Need help with a delivery',
    message: 'The customer address is not opening on the map.',
    status: 'Open',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    syncedAt: new Date().toISOString(),
  }
  const synced = apply(frame, { type: 'partnerApp.tickets', tickets: [ticket], at: new Date().toISOString() })
  assert.equal(synced.data.partnerAppTickets.length, 1)
  assert.equal(synced.data.partnerAppTickets[0].subject, ticket.subject)
  assert.equal(synced.feedback, null)
})

test('a linked partner with no live record is not left showing Available', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'missing-live-record'
  partner.availability = 'Available'
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.partnerAppRecords = []
  const synced = apply(frame, { type: 'partnerApp.sync-result', records: [], at: new Date().toISOString(), silent: true })
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Offline')
})

test('a stale On Delivery flag is reconciled from live presence and does not block assignment', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.availability = 'On Delivery'
  partner.partnerAppUid = 'live-stale-busy'
  partner.serviceAreas = ['New Town']
  // No real active assignment remains for this partner.
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  delivery.vehicleRequirement = 'Any'
  delivery.pickup = 'New Town, Kolkata'
  delivery.drop = 'Salt Lake, Kolkata'
  delivery.pickupAddress = 'New Town, Kolkata'
  delivery.dropAddress = 'Salt Lake, Kolkata'
  const record = {
    id: 'live-stale-busy', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
    email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
    serviceAreas: ['New Town'], updatedAt: '2026-11-22T10:00:00.000Z',
    fields: { isOnline: 'true', availability: 'Available' }, syncedAt: '2026-11-22T10:00:00.000Z',
  }
  frame.data.partnerAppRecords = [record]

  // The stale local flag alone must not make the partner ineligible.
  const before = getPartnerEligibility(frame.data, partner, delivery)
  assert.equal(before.eligible, true, before.reasons.join('; '))

  const auditCount = frame.data.auditLogs.length
  const synced = apply(frame, { type: 'partnerApp.sync-result', records: [record], at: '2026-11-22T10:01:00.000Z', silent: true })
  assert.equal(synced.feedback, null)
  assert.equal(synced.data.auditLogs.length, auditCount)
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Available')
  const after = getPartnerEligibility(synced.data, synced.data.partners.find((item) => item.id === partner.id)!, delivery)
  assert.equal(after.eligible, true, after.reasons.join('; '))
})

test('an online live partner with only status active is treated as approved', () => {
  const frame = frameWithDemo()
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.availability = 'Offline'
  partner.partnerAppUid = 'live-legacy-active'
  partner.serviceAreas = ['New Town']
  frame.data.assignments = frame.data.assignments.filter((assignment) => assignment.partnerId !== partner.id || assignment.status !== 'Active')
  frame.data.documents = frame.data.documents.filter((document) => document.partnerId !== partner.id)
  frame.data.settings = { ...frame.data.settings, requireVerifiedDocuments: true }
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  delivery.vehicleRequirement = 'Any'
  delivery.pickup = 'New Town, Kolkata'
  delivery.drop = 'Salt Lake, Kolkata'
  delivery.pickupAddress = 'New Town, Kolkata'
  delivery.dropAddress = 'Salt Lake, Kolkata'
  const record = {
    id: 'live-legacy-active', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
    email: null, vehicle: 'Scooter', status: 'active', applicationStatus: null, isOnline: true,
    serviceAreas: ['New Town'], updatedAt: '2026-11-22T10:00:00.000Z',
    fields: { isOnline: 'true', availability: 'Available' }, syncedAt: '2026-11-22T10:00:00.000Z',
  }
  frame.data.partnerAppRecords = [record]

  // Missing local KYC files are bypassed for a live-approved account. Legacy
  // records often have `status: active` but no explicit applicationStatus.
  const before = getPartnerEligibility(frame.data, partner, delivery)
  assert.equal(before.eligible, true, before.reasons.join('; '))

  const synced = apply(frame, { type: 'partnerApp.sync-result', records: [record], at: '2026-11-22T10:01:00.000Z', silent: true })
  assert.equal(synced.data.partners.find((item) => item.id === partner.id)?.availability, 'Available')
  const after = getPartnerEligibility(synced.data, synced.data.partners.find((item) => item.id === partner.id)!, delivery)
  assert.equal(after.eligible, true, after.reasons.join('; '))
})

test('bicycles can carry medium packages but not large ones', () => {
  assert.equal(vehicleCanCarry('Bicycle', 'Medium'), true)
  assert.equal(vehicleCanCarry('Bicycle', 'Large'), false)
  assert.equal(vehicleCanCarry('On foot', 'Medium'), false)
  assert.equal(vehicleCanCarry('Van', 'Large'), true)
})

test('unassigned deliveries are not treated as partner-accepted for row actions', () => {
  const frame = frameWithDemo()
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  // This was the three-dot regression: no live doc and no assignment must
  // leave Assign/Remove enabled instead of reporting "Accepted by partner".
  assert.equal(hasPartnerAccepted(delivery, undefined, false), false)
  assert.equal(hasPartnerAccepted({ ...delivery, status: 'Assigned', liveStatus: 'assigned' }, undefined, true), false)
  assert.equal(hasPartnerAccepted({ ...delivery, status: 'Assigned', liveStatus: 'accepted' }, undefined, true), true)
  assert.equal(hasPartnerAccepted(delivery, 'accepted', true), true)
  assert.equal(hasPartnerAccepted(delivery, 'assigned', true), false)
  assert.equal(hasPartnerAccepted({ ...delivery, status: 'In Transit', liveStatus: null }, undefined, true), true)
})

test('live orders are imported into the admin queue, block reassignment after acceptance, and release on rejection', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T08:00:00.000Z',
    records: [{
      id: 'live-rider-1', partnerId: null, name: 'Live Rider', phone: '+91 90000 04111',
      email: null, vehicle: 'Bike', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town'], updatedAt: '2026-11-22T07:50:00.000Z',
      fields: { registrationNumber: 'WB1234' }, syncedAt: '2026-11-22T08:00:00.000Z',
    }],
  })
  expectSuccess(frame)
  const partner = frame.data.partners.find((item) => item.partnerAppUid === 'live-rider-1')!
  assert.equal(partner.source, 'delivery_app')

  const order = {
    id: 'live-order-1', displayId: '#LIVE-1', partnerUid: 'live-rider-1', partnerName: 'Live Rider',
    nativeStatus: 'assigned', withdrawn: false, category: 'Grocery' as const,
    pickup: { name: 'New Town', address: 'New Town', latitude: 22.58, longitude: 88.46 },
    destination: { name: 'Salt Lake', address: 'Salt Lake', latitude: 22.57, longitude: 88.41 },
    distanceKm: 4.2, etaMinutes: 22, earnings: 85, itemCount: 2, paymentMode: 'Prepaid' as const,
    note: null, dropOtp: '4321', requestedAt: '2026-11-22T08:00:00.000Z', acceptedAt: null,
    completedAt: null, updatedAt: '2026-11-22T08:00:00.000Z', cancellationReason: null,
    events: [], rejected: false,
  }
  const synced = apply(frame, { type: 'delivery.sync-live-orders', at: '2026-11-22T08:00:05.000Z', orders: [order] })
  expectSuccess(synced)
  const delivery = synced.data.deliveries.find((item) => item.id === 'live-order-1')!
  assert.equal(delivery.status, 'Assigned')
  assert.equal(delivery.publicationStatus, 'Published')
  assert.equal(synced.data.assignments.find((item) => item.deliveryId === 'live-order-1' && item.status === 'Active')?.partnerId, partner.id)

  const accepted = apply(synced, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T08:01:00.000Z',
    orders: [{ ...order, nativeStatus: 'accepted', acceptedAt: '2026-11-22T08:01:00.000Z', events: [{ status: 'accepted', at: '2026-11-22T08:01:00.000Z' }] }],
  })
  assert.equal(accepted.data.deliveries.find((item) => item.id === 'live-order-1')?.liveStatus, 'accepted')
  const blocked = apply(accepted, { type: 'delivery.assign', deliveryId: 'live-order-1', partnerId: 'DP-0187' })
  assert.equal(blocked.feedback?.kind, 'error')

  const rejected = apply(accepted, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T08:02:00.000Z',
    orders: [{ ...order, rejected: true }],
  })
  assert.equal(rejected.data.deliveries.find((item) => item.id === 'live-order-1')?.status, 'Unassigned')
  assert.equal(rejected.data.assignments.some((item) => item.deliveryId === 'live-order-1' && item.status === 'Active'), false)
  assert.ok(rejected.data.notifications.some((item) => item.category === 'Partner Rejected Offer' && item.relatedRecordId === 'live-order-1'))
})

test('a partner-cancelled live order stays cancelled and can be reassigned from the same record', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T08:00:00.000Z',
    records: [{
      id: 'live-cancel-rider', partnerId: null, name: 'Cancel Rider', phone: '+91 90000 04222',
      email: null, vehicle: 'Bike', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town'], updatedAt: '2026-11-22T07:50:00.000Z',
      fields: { registrationNumber: 'WB1234' }, syncedAt: '2026-11-22T08:00:00.000Z',
    }],
  })
  expectSuccess(frame)
  const partner = frame.data.partners.find((item) => item.partnerAppUid === 'live-cancel-rider')!
  const order = {
    id: 'live-cancel-order', displayId: '#LIVE-CANCEL', partnerUid: 'live-cancel-rider', partnerName: 'Cancel Rider',
    nativeStatus: 'assigned', withdrawn: false, category: 'Grocery' as const,
    pickup: { name: 'New Town', address: 'New Town', latitude: 22.58, longitude: 88.46 },
    destination: { name: 'Salt Lake', address: 'Salt Lake', latitude: 22.57, longitude: 88.41 },
    distanceKm: 4.2, etaMinutes: 22, earnings: 85, itemCount: 2, paymentMode: 'Prepaid' as const,
    note: null, dropOtp: '4321', requestedAt: '2026-11-22T08:00:00.000Z', acceptedAt: null,
    completedAt: null, updatedAt: '2026-11-22T08:00:00.000Z', cancellationReason: null,
    events: [] as Array<{ status: string; at: string }>, rejected: false,
  }
  const synced = apply(frame, { type: 'delivery.sync-live-orders', at: '2026-11-22T08:00:05.000Z', orders: [order] })
  const accepted = apply(synced, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T08:01:00.000Z',
    orders: [{ ...order, nativeStatus: 'accepted', acceptedAt: '2026-11-22T08:01:00.000Z', events: [{ status: 'accepted', at: '2026-11-22T08:01:00.000Z' }] }],
  })
  const cancelled = apply(accepted, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T08:02:00.000Z',
    orders: [{
      ...order,
      nativeStatus: 'cancelled',
      cancellationReason: 'Customer unreachable',
      completedAt: '2026-11-22T08:02:00.000Z',
      events: [
        { status: 'accepted', at: '2026-11-22T08:01:00.000Z' },
        { status: 'cancelled', at: '2026-11-22T08:02:00.000Z' },
      ],
    }],
  })
  const delivery = cancelled.data.deliveries.find((item) => item.id === 'live-cancel-order')!
  assert.equal(delivery.status, 'Cancelled')
  assert.equal(delivery.cancelledByPartner, true)
  assert.equal(delivery.cancellationReason, 'Customer unreachable')
  assert.equal(delivery.assignmentId, null)
  assert.equal(canAssignDelivery(delivery), true)
  assert.equal(cancelled.data.assignments.some((item) => item.deliveryId === delivery.id && item.status === 'Active'), false)
  assert.ok(cancelled.data.notifications.some((item) => item.category === 'Unassigned Delivery' && item.relatedRecordId === delivery.id))

  const reassigned = apply(cancelled, { type: 'delivery.assign', deliveryId: delivery.id, partnerId: partner.id })
  expectSuccess(reassigned)
  const reassignedDelivery = reassigned.data.deliveries.find((item) => item.id === delivery.id)!
  assert.equal(reassignedDelivery.status, 'Assigned')
  assert.equal(reassignedDelivery.cancelledByPartner, false)
  assert.equal(reassignedDelivery.cancellationReason, null)
  assert.ok(reassigned.data.assignments.some((item) => item.deliveryId === delivery.id && item.status === 'Active'))
})

test('unassigning a published offer withdraws it from delivery_app before acceptance', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T10:00:00.000Z',
    records: [{
      id: 'live-withdraw-uid', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
      email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town', 'Bidhannagar', 'Rajarhat'], updatedAt: '2026-11-22T09:55:00.000Z',
      fields: {}, syncedAt: '2026-11-22T10:00:00.000Z',
    }],
  })
  expectSuccess(frame)
  const approved = apply(frame, { type: 'partnerApp.review', recordId: 'live-withdraw-uid', decision: 'Approved', note: 'Approved for withdrawal test' })
  expectSuccess(approved)
  const partnerId = approved.data.applications.find((item) => item.partnerAppUid === 'live-withdraw-uid')!.partnerId!
  const assigned = apply(approved, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId })
  expectSuccess(assigned)
  assert.equal(assigned.data.deliveries.find((item) => item.id === 'DLV-1046')?.publicationStatus, 'Pending')

  const unassigned = apply(assigned, { type: 'delivery.unassign', deliveryId: 'DLV-1046', reason: 'Rider requested removal' })
  expectSuccess(unassigned)
  assert.equal(unassigned.data.deliveries.find((item) => item.id === 'DLV-1046')?.publicationStatus, 'Pending')
  const log = unassigned.data.auditLogs.find((item) => item.eventType === 'Delivery unassigned' && item.targetId === 'DLV-1046')!
  const intent = buildPartnerAppWriteIntent(unassigned.data, log)
  assert.equal(intent?.kind, 'delivery-unassign')
  if (intent?.kind === 'delivery-unassign') {
    assert.equal(intent.partnerAppUid, 'live-withdraw-uid')
    assert.equal(intent.reason, 'Rider requested removal')
  }
})

test('a withdrawn offer is normalized separately from a real cancellation', () => {
  const [withdrawal, cancellation] = normalizeLiveDeliveries({
    documents: [
      {
        name: 'projects/delivery-231a0/databases/(default)/documents/deliveries/DLV-1046',
        fields: {
          displayId: { stringValue: '#DLV-1046' },
          partnerUid: { stringValue: '' },
          status: { stringValue: 'cancelled' },
          adminStatus: { stringValue: 'Pending' },
          pickup: { mapValue: { fields: { name: { stringValue: 'New Town' }, latitude: { doubleValue: 22.58 }, longitude: { doubleValue: 88.46 } } } },
          destination: { mapValue: { fields: { name: { stringValue: 'Salt Lake' }, latitude: { doubleValue: 22.57 }, longitude: { doubleValue: 88.41 } } } },
        },
      },
      {
        name: 'projects/delivery-231a0/databases/(default)/documents/deliveries/DLV-1047',
        fields: {
          displayId: { stringValue: '#DLV-1047' },
          partnerUid: { stringValue: 'rider-1' },
          status: { stringValue: 'cancelled' },
          adminStatus: { stringValue: 'Cancelled' },
          pickup: { mapValue: { fields: { name: { stringValue: 'New Town' }, latitude: { doubleValue: 22.58 }, longitude: { doubleValue: 88.46 } } } },
          destination: { mapValue: { fields: { name: { stringValue: 'Salt Lake' }, latitude: { doubleValue: 22.57 }, longitude: { doubleValue: 88.41 } } } },
        },
      },
    ],
  })

  assert.equal(withdrawal.withdrawn, true)
  assert.equal(withdrawal.partnerUid, '')
  assert.equal(cancellation.withdrawn, false)
  assert.equal(cancellation.nativeStatus, 'cancelled')
})

test('withdrawing a partner offer keeps the delivery Unassigned after the next live sync', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T10:00:00.000Z',
    records: [{
      id: 'live-withdraw-sync-uid', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
      email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town', 'Bidhannagar', 'Rajarhat'], updatedAt: '2026-11-22T09:55:00.000Z',
      fields: {}, syncedAt: '2026-11-22T10:00:00.000Z',
    }],
  })
  expectSuccess(frame)
  const approved = apply(frame, { type: 'partnerApp.review', recordId: 'live-withdraw-sync-uid', decision: 'Approved', note: 'Approved for withdrawal sync test' })
  expectSuccess(approved)
  const partnerId = approved.data.applications.find((item) => item.partnerAppUid === 'live-withdraw-sync-uid')!.partnerId!
  const assigned = apply(approved, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId })
  expectSuccess(assigned)
  const unassigned = apply(assigned, { type: 'delivery.unassign', deliveryId: 'DLV-1046', reason: 'Rider requested removal' })
  expectSuccess(unassigned)
  assert.equal(unassigned.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')

  // This is the document Remove partner writes. The next poll must not turn
  // the delivery itself into Cancelled.
  const synced = apply(unassigned, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T10:01:00.000Z',
    orders: [{
      id: 'DLV-1046', displayId: '#DLV-1046', partnerUid: '', partnerName: 'Delivery partner',
      nativeStatus: 'cancelled', withdrawn: true, category: 'Grocery' as const,
      pickup: { name: 'New Town', address: 'New Town, Kolkata', latitude: 22.58, longitude: 88.46 },
      destination: { name: 'Salt Lake', address: 'Salt Lake, Kolkata', latitude: 22.57, longitude: 88.41 },
      distanceKm: 4.2, etaMinutes: 22, earnings: 85, itemCount: 2, paymentMode: 'Prepaid' as const,
      note: null, dropOtp: null, requestedAt: '2026-11-22T10:00:00.000Z', acceptedAt: null,
      completedAt: null, updatedAt: '2026-11-22T10:00:30.000Z',
      cancellationReason: 'Rider requested removal', events: [], rejected: false,
    }],
  })
  expectSuccess(synced)
  const delivery = synced.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(delivery.status, 'Unassigned')
  assert.equal(delivery.assignmentId, null)
  assert.equal(synced.data.assignments.some((item) => item.deliveryId === 'DLV-1046' && item.status === 'Active'), false)
  assert.equal(synced.data.partners.find((item) => item.id === partnerId)?.availability, 'Available')

  // The delivery stays in the dispatch queue and can take a new partner.
  const reassigned = apply(synced, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId })
  expectSuccess(reassigned)
})

test('a failed withdrawal is not overwritten by a stale live poll', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T11:00:00.000Z',
    records: [{
      id: 'live-withdraw-failure-uid', partnerId: null, name: 'Sayan M.', phone: '+91 90000 04748',
      email: null, vehicle: 'Scooter', status: 'active', applicationStatus: 'approved', isOnline: true,
      serviceAreas: ['New Town', 'Bidhannagar', 'Rajarhat'], updatedAt: '2026-11-22T10:55:00.000Z',
      fields: {}, syncedAt: '2026-11-22T11:00:00.000Z',
    }],
  })
  expectSuccess(frame)
  const approved = apply(frame, { type: 'partnerApp.review', recordId: 'live-withdraw-failure-uid', decision: 'Approved', note: 'Approved for withdrawal failure test' })
  expectSuccess(approved)
  const partnerId = approved.data.applications.find((item) => item.partnerAppUid === 'live-withdraw-failure-uid')!.partnerId!
  const assigned = apply(approved, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId })
  expectSuccess(assigned)
  const unassigned = apply(assigned, { type: 'delivery.unassign', deliveryId: 'DLV-1046', reason: 'Rider requested removal' })
  expectSuccess(unassigned)
  assert.equal(unassigned.data.deliveries.find((item) => item.id === 'DLV-1046')?.publicationStatus, 'Pending')

  const failed = apply(unassigned, {
    type: 'partnerApp.write-result',
    targetType: 'Delivery',
    targetId: 'DLV-1046',
    recordId: 'live-withdraw-failure-uid',
    ok: false,
    message: 'delivery_app delivery write failed (HTTP 503).',
    at: '2026-11-22T11:01:00.000Z',
    applicationStatus: null,
    accountStatus: null,
  })
  assert.equal(failed.feedback?.kind, 'error')
  assert.match(failed.feedback?.message ?? '', /update failed/)
  assert.equal(failed.data.deliveries.find((item) => item.id === 'DLV-1046')?.publicationStatus, 'Failed')

  // A poll that was already in flight can still return the old accepted-offer
  // document. It must not re-create the assignment or clear the failure.
  const stale = apply(failed, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T11:01:30.000Z',
    orders: [{
      id: 'DLV-1046', displayId: '#DLV-1046', partnerUid: 'live-withdraw-failure-uid', partnerName: 'Sayan M.',
      nativeStatus: 'assigned', withdrawn: false, category: 'Grocery' as const,
      pickup: { name: 'New Town', address: 'New Town, Kolkata', latitude: 22.58, longitude: 88.46 },
      destination: { name: 'Salt Lake', address: 'Salt Lake, Kolkata', latitude: 22.57, longitude: 88.41 },
      distanceKm: 4.2, etaMinutes: 22, earnings: 85, itemCount: 2, paymentMode: 'Prepaid' as const,
      note: null, dropOtp: '4321', requestedAt: '2026-11-22T11:00:00.000Z', acceptedAt: null,
      completedAt: null, updatedAt: '2026-11-22T11:00:00.000Z',
      cancellationReason: null, events: [], rejected: false,
    }],
  })
  // Nothing changed, so the reducer intentionally returns the same frame; do
  // not assert on the previous action's feedback here.
  const delivery = stale.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(delivery.status, 'Unassigned')
  assert.equal(delivery.publicationStatus, 'Failed')
  assert.equal(delivery.assignmentId, null)
  assert.equal(stale.data.assignments.some((item) => item.deliveryId === 'DLV-1046' && item.status === 'Active'), false)
})

test('support ticket and live document reviews update the synced admin records', () => {
  let frame = identifyMainAdmin(frameWithDemo())
  frame = apply(frame, {
    type: 'partnerApp.sync-result',
    at: '2026-11-22T09:00:00.000Z',
    records: [],
    tickets: [{
      id: 'ticket-live-1', partnerUid: 'live-rider-2', subject: 'Payout missing', message: 'The weekly payout is short.',
      status: 'Open', createdAt: '2026-11-22T08:00:00.000Z', updatedAt: null, syncedAt: '2026-11-22T09:00:00.000Z',
    }],
    documents: [{
      id: 'live-rider-2', updatedAt: '2026-11-22T08:30:00.000Z', syncedAt: '2026-11-22T09:00:00.000Z',
      files: [
        { key: 'licence', fileName: 'licence.jpg', documentNumber: null, downloadUrl: 'https://example.test/licence.jpg', uploadedAt: '2026-11-22T08:30:00.000Z', review: null },
        { key: 'registration', fileName: null, documentNumber: 'WB02AB1234', downloadUrl: null, uploadedAt: null, review: null },
      ],
    }],
  })
  expectSuccess(frame)
  assert.equal(frame.data.partnerAppTickets.length, 1)
  assert.equal(frame.data.partnerAppDocuments[0].files[0].fileName, 'licence.jpg')

  const reviewed = apply(frame, {
    type: 'partnerApp.document-review', uid: 'live-rider-2', documentKey: 'licence', at: '2026-11-22T09:05:00.000Z',
    review: { status: 'Verified', expiresAt: '2027-11-22T23:59:59.000Z', note: 'Checked', reviewedBy: 'Operations Administrator', reviewedAt: '2026-11-22T09:05:00.000Z' },
  })
  expectSuccess(reviewed)
  assert.equal(reviewed.data.partnerAppDocuments[0].files[0].review?.status, 'Verified')

  const numberReviewed = apply(reviewed, {
    type: 'partnerApp.document-review', uid: 'live-rider-2', documentKey: 'registration', at: '2026-11-22T09:05:30.000Z',
    review: { status: 'Verified', expiresAt: null, note: 'RC number checked', reviewedBy: 'Operations Administrator', reviewedAt: '2026-11-22T09:05:30.000Z' },
  })
  expectSuccess(numberReviewed)
  assert.equal(numberReviewed.data.partnerAppDocuments[0].files.find((file) => file.key === 'registration')?.review?.status, 'Verified')

  const resolved = apply(reviewed, { type: 'partnerApp.ticket-status', ticketId: 'ticket-live-1', status: 'Resolved', at: '2026-11-22T09:06:00.000Z' })
  expectSuccess(resolved)
  assert.equal(resolved.data.partnerAppTickets[0].status, 'Resolved')
})

test('demo workflow marker only matches the exact local payload and can be cleared', () => {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
        removeItem: (key: string) => { store.delete(key) },
      },
    },
  })
  try {
    markDemoLocalWorkflow('demo-hash')
    assert.equal(hasDemoLocalWorkflow('demo-hash'), true)
    // A real local edit changes the hash and must not be mistaken for demo data.
    assert.equal(hasDemoLocalWorkflow('real-edit-hash'), false)
    clearDemoLocalWorkflow()
    assert.equal(hasDemoLocalWorkflow('demo-hash'), false)
  } finally {
    delete (globalThis as { window?: unknown }).window
  }
})

test('delivery activity date keys use the local calendar day', () => {
  const noon = new Date(2026, 10, 28, 12, 0, 0)
  assert.equal(localDateKey(noon), '2026-11-28')
  assert.equal(localDateKey(noon.toISOString()), '2026-11-28')
  assert.equal(localDateKey(''), '')
  assert.equal(localDateKey('not-a-date'), '')
})

test('presence and ticket no-ops do not create a new state frame', () => {
  const frame = frameWithDemo()
  frame.data.partnerAppRecords = [{
    id: 'noop-presence', partnerId: null, name: 'Noop Partner', phone: null, email: null,
    vehicle: 'Bike', status: 'active', applicationStatus: 'approved', isOnline: true,
    serviceAreas: [], updatedAt: '2026-11-28T08:00:00.000Z',
    fields: { isOnline: 'true', availability: 'Available' }, syncedAt: '2026-11-28T08:00:00.000Z',
  }]
  const presence = { id: 'noop-presence', isOnline: true, fields: { isOnline: 'true', availability: 'Available' } }
  const beforePresence = frame.sequence
  const firstPresence = apply(frame, { type: 'partnerApp.presence', presences: [presence], at: '2026-11-28T08:01:00.000Z', complete: true })
  const secondPresence = apply(firstPresence, { type: 'partnerApp.presence', presences: [presence], at: '2026-11-28T08:02:00.000Z', complete: true })
  assert.equal(firstPresence.sequence, beforePresence)
  assert.equal(secondPresence.sequence, beforePresence)

  frame.data.partnerAppTickets = [{
    id: 'ticket-noop', partnerUid: 'noop-presence', subject: 'Existing ticket', message: 'No change in this poll.',
    status: 'Open', createdAt: '2026-11-28T08:00:00.000Z', updatedAt: null, syncedAt: '2026-11-28T08:00:00.000Z',
  }]
  const beforeTickets = frame.sequence
  const tickets = apply(frame, { type: 'partnerApp.tickets', tickets: frame.data.partnerAppTickets, at: '2026-11-28T08:03:00.000Z' })
  assert.equal(tickets.sequence, beforeTickets)
  const repolledTickets = apply(tickets, {
    type: 'partnerApp.tickets',
    tickets: frame.data.partnerAppTickets.map((ticket) => ({ ...ticket, syncedAt: '2026-11-28T08:04:00.000Z' })),
    at: '2026-11-28T08:04:00.000Z',
  })
  assert.equal(repolledTickets.sequence, beforeTickets)
})

test('history pruning removes only activity older than the cutoff and records an audit event', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const oldEvent = {
    ...frame.data.auditLogs[0],
    id: 'EVT-OLD-HISTORY',
    eventType: 'Settings modified' as const,
    timestamp: '2020-01-01T00:00:00.000Z',
  }
  frame.data.auditLogs.push(oldEvent)
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60_000).toISOString()
  const pruned = apply(frame, { type: 'history.prune', before: cutoff, at: new Date().toISOString() })
  expectSuccess(pruned)
  assert.equal(pruned.data.auditLogs.some((event) => event.id === oldEvent.id), false)
  assert.ok(pruned.data.auditLogs.some((event) => event.eventType === 'History archived'))
})

test('security helpers block external JavaScript links and CSV formula injection', () => {
  assert.equal(safeExternalUrl('https://example.com/file.pdf'), 'https://example.com/file.pdf')
  assert.equal(safeExternalUrl('javascript:alert(1)'), null)
  assert.equal(safeExternalUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(safeExternalUrl('not a url'), null)
  assert.equal(
    redactUrlSecrets('https://firestore.googleapis.com/v1/projects/demo/documents/partners?key=secret&pageSize=300'),
    'https://firestore.googleapis.com/v1/projects/demo/documents/partners?key=redacted&pageSize=300',
  )
  assert.equal(redactUrlSecrets('not a url'), '')
  assert.match(csvCell('=1+1'), /^"'/)
  assert.match(csvCell('+cmd|calc'), /^"'/)
  assert.match(csvCell('@SUM(A1:A2)'), /^"'/)
  assert.match(csvCell('  =1+1'), /^"'/)
  assert.equal(csvCell('normal value'), '"normal value"')
})

test('sensitive notification categories require the matching action permission', () => {
  const restricted = {
    role: 'Restricted Administrator' as const,
    permissions: ['read', 'delivery-management'] as Permission[],
    provisioned: true,
  }
  assert.equal(userCanReadNotification(restricted, 'Partner Support Ticket'), false)
  assert.equal(userCanReadNotification(restricted, 'Partner Application Approved'), false)
  assert.equal(userCanReadNotification(restricted, 'Delivery Assigned'), true)
  assert.equal(userCanReadNotification({ ...restricted, permissions: ['read', 'partner-management'] }, 'Partner Support Ticket'), true)
})

test('batch creation publishes every child with the same batch contract', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const orders = frame.data.deliveries.filter((item) => ['DLV-1046', 'DLV-1039'].includes(item.id))
  const route = buildManualBatchRoute(orders)
  assert.equal(route.stops.length, 4)
  assert.equal(route.stops[0].type, 'pickup')
  assert.equal(route.stops.at(-1)?.type, 'drop')
  assert.equal(route.provider, 'Manual order')
  assert.equal(route.totalDistanceKm, 0)

  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0001',
    orderIds: orders.map((order) => order.id),
    partnerId: partner.id,
    route,
    reason: 'Group the two matching pincode orders.',
  })
  expectSuccess(created)
  const batch = created.data.batches.find((item) => item.id === 'BAT-0001')!
  assert.equal(batch.partnerId, partner.id)
  assert.equal(batch.capacity, 3)
  assert.equal(batch.groupingRule, 'Same pickup pincode')
  assert.equal(batchStatusFor(batch, created.data.deliveries), 'Assigned')
  const first = created.data.deliveries.find((item) => item.id === 'DLV-1046')!
  const second = created.data.deliveries.find((item) => item.id === 'DLV-1039')!
  assert.equal(first.status, 'Assigned')
  assert.equal(second.status, 'Assigned')
  assert.ok(first.assignmentId)
  assert.ok(second.assignmentId)
  assert.equal(first.buyerOtp, undefined)
  assert.equal(second.buyerOtp, undefined)
  assert.ok(created.data.assignments.filter((item) => [first.id, second.id].includes(item.deliveryId)).every((item) => item.dropOtp === null))
  assert.equal(first.batchId, 'BAT-0001')
  assert.equal(second.batchId, 'BAT-0001')
  assert.equal(first.batchSize, 2)
  assert.equal(second.batchSize, 2)
  assert.equal(first.batchSequence, 1)
  assert.equal(second.batchSequence, 2)
  assert.equal(created.data.partners.find((item) => item.id === partner.id)?.availability, 'On Delivery')
  assert.equal(created.data.auditLogs.filter((event) => event.eventType === 'Batch assigned').length, 1)
  assert.equal(created.data.auditLogs.filter((event) => event.eventType === 'Delivery assigned' && ['DLV-1046', 'DLV-1039'].includes(event.targetId)).length, 0)

  const linkedPartner = created.data.partners.find((item) => item.id === partner.id)!
  linkedPartner.partnerAppUid = 'live-batch-partner'
  const audit = created.data.auditLogs.find((event) => event.eventType === 'Batch assigned')!
  const intent = buildPartnerAppWriteIntent(created.data, audit)
  assert.equal(intent?.kind, 'delivery-batch-assignment')
  if (intent?.kind === 'delivery-batch-assignment') {
    assert.equal(intent.batchSize, 2)
    assert.equal(intent.children.length, 2)
    assert.ok(intent.children.every((child) => child.partnerAppUid === 'live-batch-partner'))
  }

  const removeAfterPublish = apply(created, { type: 'batch.remove-order', batchId: 'BAT-0001', orderId: 'DLV-1039', reason: 'Should be blocked.' })
  assert.equal(removeAfterPublish.feedback?.kind, 'error')
  assert.match(removeAfterPublish.feedback?.message ?? '', /after the batch is published/i)
})

test('batch grouping accepts a matching pickup or drop pincode and requires confirmation otherwise', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const first = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  const second = frame.data.deliveries.find((item) => item.id === 'DLV-1039')!

  first.pickupPincode = '700001'
  first.dropPincode = '700002'
  second.pickupPincode = '700001'
  second.dropPincode = '700003'
  assert.equal(getBatchGrouping([first, second], false).rule, 'Same pickup pincode')

  second.pickupPincode = '700010'
  second.dropPincode = '700002'
  assert.equal(getBatchGrouping([first, second], false).rule, 'Same drop pincode')

  second.pickupPincode = '700010'
  second.dropPincode = '700011'
  const unmatched = getBatchGrouping([first, second], false)
  assert.equal(unmatched.eligible, false)
  assert.equal(getBatchGrouping([first, second], true).rule, 'Operator route confirmation')

  const rejected = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0002',
    orderIds: ['DLV-1046', 'DLV-1039'],
    reason: 'Non-matching pincodes without confirmation.',
  })
  assert.equal(rejected.feedback?.kind, 'error')
  assert.equal(rejected.data.batches.length, 0)

  const confirmed = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0003',
    orderIds: ['DLV-1046', 'DLV-1039'],
    routeConfirmed: true,
    reason: 'Operator confirmed the map route.',
  })
  expectSuccess(confirmed)
  assert.equal(confirmed.data.batches[0].groupingRule, 'Operator route confirmation')
})

test('batch assignment enforces capacity and one active batch per partner', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 1
  const rejected = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0004',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Capacity should reject this batch.',
  })
  assert.equal(rejected.feedback?.kind, 'error')
  assert.match(rejected.feedback?.message ?? '', /allows 1/i)
  assert.equal(rejected.data.batches.length, 0)

  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0005',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'One active batch test.',
  })
  expectSuccess(created)
  const eligibility = getPartnerBatchEligibility(created.data, created.data.partners.find((item) => item.id === partner.id)!, [created.data.deliveries.find((item) => item.id === 'DLV-1046')!])
  assert.equal(eligibility.eligible, false)
  assert.ok(eligibility.reasons.some((reason) => /active order/i.test(reason)))
})

test('batch assignment builds one atomic commit with batch fields on every child', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0006',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Atomic commit test.',
  })
  expectSuccess(created)
  const children = ['DLV-1046', 'DLV-1039'].map((id) => {
    const delivery = created.data.deliveries.find((item) => item.id === id)!
    const assignment = created.data.assignments.find((item) => item.deliveryId === id && item.status === 'Active')!
    return {
      deliveryId: id,
      partnerAppUid: 'partner-live-uid',
      partnerName: partner.name,
      partnerVehicle: partner.vehicle,
      category: 'Grocery' as const,
      pickupName: delivery.pickup,
      pickupAddress: delivery.pickupAddress,
      pickupLatitude: 22.5,
      pickupLongitude: 88.3,
      dropName: delivery.drop,
      dropAddress: delivery.dropAddress,
      dropLatitude: 22.6,
      dropLongitude: 88.4,
      distanceKm: 5,
      etaMinutes: 20,
      earnings: 80,
      itemCount: 1,
      paymentMode: 'Prepaid' as const,
      customerName: null,
      customerPhone: null,
      orderValue: null,
      collectAmount: null,
      note: null,
      dropOtp: assignment.dropOtp,
      expiresAt: '2026-11-22T08:10:00.000Z',
      requestedAt: '2026-11-22T08:00:00.000Z',
      at: '2026-11-22T08:00:00.000Z',
    }
  })
  const config: PartnerAppConfig = { mode: 'firestore', projectId: 'delivery-app', apiKey: 'demo', databaseId: '(default)', partnersCollection: 'partners', endpointUrl: '', lastConnectedAt: null, lastSyncAt: null, lastError: null }
  const write: DeliveryBatchAssignmentWrite = { config, token: '', batchId: 'BAT-0006', batchSize: 2, children }
  const writes = buildDeliveryBatchAssignmentCommitWrites(write)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].fields.batchId, 'BAT-0006')
  assert.equal(writes[1].fields.batchId, 'BAT-0006')
  assert.equal(writes[0].fields.batchSize, 2)
  assert.equal(writes[1].fields.batchSize, 2)
  assert.equal(writes[0].fields.batchSequence, 1)
  assert.equal(writes[1].fields.batchSequence, 2)
  assert.equal(writes[0].fields.partnerUid, 'partner-live-uid')
  assert.equal(writes[1].fields.partnerUid, 'partner-live-uid')
  assert.ok(writes[0].fieldPaths?.includes('partnerUid'))
  assert.equal(writes[0].fieldPaths?.includes('dropOtp'), false)
  assert.equal(writes[1].fieldPaths?.includes('dropOtp'), false)
})

test('a failed batch publish marks every child as failed, never partially published', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0007',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Publish failure test.',
  })
  expectSuccess(created)
  for (const delivery of created.data.deliveries.filter((item) => ['DLV-1046', 'DLV-1039'].includes(item.id))) {
    delivery.publicationStatus = 'Pending'
  }
  const failed = apply(created, {
    type: 'partnerApp.write-result',
    targetType: 'Batch',
    targetId: 'BAT-0007',
    recordId: '',
    ok: false,
    message: 'Atomic commit failed.',
    at: '2026-11-22T08:00:00.000Z',
    applicationStatus: null,
    accountStatus: null,
  })
  assert.equal(failed.data.deliveries.find((item) => item.id === 'DLV-1046')?.publicationStatus, 'Failed')
  assert.equal(failed.data.deliveries.find((item) => item.id === 'DLV-1039')?.publicationStatus, 'Failed')
  assert.equal(failed.data.deliveries.find((item) => item.id === 'DLV-1046')?.publishError, 'Atomic commit failed.')
  assert.equal(failed.data.deliveries.find((item) => item.id === 'DLV-1039')?.publishError, 'Atomic commit failed.')
})

test('batch rejection releases the whole group for reassignment', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0008',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Rejection test.',
  })
  expectSuccess(created)
  const published = publishBatch(created, 'BAT-0008')
  const rejected = apply(published, {
    type: 'delivery.sync-live-orders',
    at: '2026-11-22T08:05:00.000Z',
    orders: [
      liveOrder('DLV-1046', 'assigned', { rejected: true }),
      liveOrder('DLV-1039', 'assigned', { rejected: true }),
    ],
  })
  const batch = rejected.data.batches.find((item) => item.id === 'BAT-0008')!
  assert.equal(batch.status, 'Pending assignment')
  assert.equal(batch.partnerId, null)
  assert.equal(rejected.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')
  assert.equal(rejected.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Unassigned')
  assert.equal(rejected.data.deliveries.find((item) => item.id === 'DLV-1046')?.assignmentId, null)
  assert.equal(rejected.data.deliveries.find((item) => item.id === 'DLV-1039')?.assignmentId, null)
  assert.equal(rejected.data.auditLogs.filter((event) => event.eventType === 'Batch offer rejected').length, 1)
})

test('batch cancellation updates every open child and preserves completed ones', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0012',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Cancellation group test.',
  })
  expectSuccess(created)
  const cancelled = apply(created, { type: 'delivery.cancel', deliveryId: 'DLV-1046', reason: 'Customer cancelled the route.' })
  const batch = cancelled.data.batches.find((item) => item.id === 'BAT-0012')!
  assert.equal(batch.status, 'Cancelled')
  assert.equal(cancelled.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Cancelled')
  assert.equal(cancelled.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Cancelled')
  assert.equal(cancelled.data.deliveries.find((item) => item.id === 'DLV-1046')?.assignmentId, null)
  assert.equal(cancelled.data.deliveries.find((item) => item.id === 'DLV-1039')?.assignmentId, null)
  assert.equal(cancelled.data.auditLogs.filter((event) => event.eventType === 'Batch cancelled').length, 1)
  assert.equal(cancelled.data.partners.find((item) => item.id === partner.id)?.availability, 'Available')
})

test('batch offer timeout releases every child and one batch notification is recorded', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0009',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Timeout test.',
  })
  expectSuccess(created)
  const expired = apply(created, { type: 'batch.expire-due', now: Date.now() + 60 * 60_000 })
  const batch = expired.data.batches.find((item) => item.id === 'BAT-0009')!
  assert.equal(batch.status, 'Pending assignment')
  assert.equal(batch.partnerId, null)
  assert.equal(expired.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Unassigned')
  assert.equal(expired.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Unassigned')
  assert.equal(expired.data.deliveries.find((item) => item.id === 'DLV-1046')?.assignmentId, null)
  assert.equal(expired.data.deliveries.find((item) => item.id === 'DLV-1039')?.assignmentId, null)
  assert.equal(expired.data.auditLogs.filter((event) => event.eventType === 'Batch offer expired').length, 1)
})

test('batch reassignment moves every child to the new partner', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  const replacement = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.maxActiveOrders = 3
  replacement.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0010',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Reassignment test.',
  })
  expectSuccess(created)
  const reassigned = apply(created, { type: 'batch.reassign', batchId: 'BAT-0010', partnerId: replacement.id, reason: 'Partner unavailable for the batch route.' })
  expectSuccess(reassigned)
  const batch = reassigned.data.batches.find((item) => item.id === 'BAT-0010')!
  assert.equal(batch.partnerId, replacement.id)
  for (const id of ['DLV-1046', 'DLV-1039']) {
    const active = reassigned.data.assignments.find((item) => item.deliveryId === id && item.status === 'Active')!
    assert.equal(active.partnerId, replacement.id)
    assert.equal(reassigned.data.deliveries.find((item) => item.id === id)?.assignmentId, active.id)
    assert.ok(reassigned.data.assignments.some((item) => item.deliveryId === id && item.partnerId === partner.id && item.status === 'Released'))
  }
  assert.equal(reassigned.data.auditLogs.filter((event) => event.eventType === 'Batch reassigned').length, 1)
})

test('mixed batch completion keeps the partner on delivery until every child finishes', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046', 'DLV-1039'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  partner.maxActiveOrders = 3
  const created = apply(frame, {
    type: 'batch.create',
    batchId: 'BAT-0011',
    orderIds: ['DLV-1046', 'DLV-1039'],
    partnerId: partner.id,
    reason: 'Mixed completion test.',
  })
  expectSuccess(created)
  const published = publishBatch(created, 'BAT-0011')
  const firstDelivered = apply(published, { type: 'delivery.sync-live-orders', at: '2026-11-22T08:05:00.000Z', orders: [liveOrder('DLV-1046')] })
  const firstBatch = firstDelivered.data.batches.find((item) => item.id === 'BAT-0011')!
  assert.equal(firstDelivered.data.deliveries.find((item) => item.id === 'DLV-1046')?.status, 'Completed')
  assert.equal(firstDelivered.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Assigned')
  assert.equal(firstBatch.status, 'Partially completed')
  assert.equal(firstDelivered.data.partners.find((item) => item.id === partner.id)?.availability, 'On Delivery')

  const reassignBlocked = apply(firstDelivered, { type: 'batch.reassign', batchId: 'BAT-0011', partnerId: 'DP-0187', reason: 'Should be blocked after a child completes.' })
  assert.equal(reassignBlocked.feedback?.kind, 'error')
  assert.match(reassignBlocked.feedback?.message ?? '', /blocked after any child/i)

  const secondDelivered = apply(firstDelivered, { type: 'delivery.sync-live-orders', at: '2026-11-22T08:10:00.000Z', orders: [liveOrder('DLV-1039')] })
  const secondBatch = secondDelivered.data.batches.find((item) => item.id === 'BAT-0011')!
  assert.equal(secondDelivered.data.deliveries.find((item) => item.id === 'DLV-1039')?.status, 'Completed')
  assert.equal(secondBatch.status, 'Completed')
  assert.ok(secondBatch.completedAt)
  assert.equal(secondDelivered.data.partners.find((item) => item.id === partner.id)?.availability, 'Available')
})

test('a single delivery assignment still works without batch fields', () => {
  const frame = withPincodes(identifyMainAdmin(frameWithDemo()), ['DLV-1046'], '700001', '700001')
  const partner = frame.data.partners.find((item) => item.id === 'DP-0182')!
  const assigned = apply(frame, { type: 'delivery.assign', deliveryId: 'DLV-1046', partnerId: partner.id })
  expectSuccess(assigned)
  const delivery = assigned.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(delivery.status, 'Assigned')
  assert.ok(delivery.assignmentId)
  assert.equal(delivery.batchId, undefined)
  assert.equal(delivery.batchSize, undefined)
})

test('shared workflow hashing ignores sign-in metadata but detects real changes', () => {
  const frame = frameWithDemo()
  const payload = toSharedPayload(frame.data)
  const first = structuredClone(payload)
  first.admins = first.admins.map((admin, index) => ({ ...admin, lastSignedInAt: index === 0 ? '2026-12-01T10:00:00.000Z' : admin.lastSignedInAt }))
  const second = structuredClone(payload)
  second.admins = second.admins.map((admin, index) => ({ ...admin, lastSignedInAt: index === 0 ? '2026-12-02T10:00:00.000Z' : admin.lastSignedInAt }))
  assert.equal(hashSharedPayload(JSON.stringify(first)), hashSharedPayload(JSON.stringify(second)))

  const changed = structuredClone(second)
  changed.settings.offerTimeoutMinutes += 1
  assert.notEqual(hashSharedPayload(JSON.stringify(first)), hashSharedPayload(JSON.stringify(changed)))
})

test('shared workflow state excludes identity and live caches and hydrates without overwriting them', () => {
  const frame = frameWithDemo()
  const payload = toSharedPayload(frame.data)
  assert.equal('user' in payload, false)
  assert.equal('partnerApp' in payload, false)
  assert.equal('partnerAppRecords' in payload, false)
  assert.equal(payload.admins.length, frame.data.admins.length)

  const remote = structuredClone(payload)
  remote.notifications = []
  remote.deliveries = []
  const merged = mergeSharedPayload(frame.data, remote)
  assert.equal(merged.notifications.length, 0)
  assert.equal(merged.deliveries.length, 0)
  assert.equal(merged.user.email, frame.data.user.email)
  assert.equal(merged.partnerApp.projectId, frame.data.partnerApp.projectId)

  const hydrated = apply(frame, { type: 'state.hydrate', state: merged })
  assert.equal(hydrated.data.deliveries.length, 0)
  assert.equal(hydrated.feedback, null)
})

test('live deliveries from delivery_app are normalized for the operations map', () => {
  const deliveries = normalizeLiveDeliveries({
    documents: [
      {
        name: 'projects/delivery-231a0/databases/(default)/documents/deliveries/PK-2001',
        fields: {
          displayId: { stringValue: '#PK-2001' },
          partnerUid: { stringValue: 'partner-1' },
          partnerName: { stringValue: 'Aparup Santra' },
          status: { stringValue: 'in_transit' },
          adminStatus: { stringValue: 'In Transit' },
          source: { stringValue: 'live' },
          pickup: {
            mapValue: {
              fields: {
                name: { stringValue: 'Salt Lake Hub' },
                address: { stringValue: 'Salt Lake, Kolkata' },
                latitude: { doubleValue: 22.5867 },
                longitude: { doubleValue: 88.4171 },
              },
            },
          },
          destination: {
            mapValue: {
              fields: {
                name: { stringValue: 'New Town' },
                address: { stringValue: 'New Town, Kolkata' },
                latitude: { doubleValue: 22.52 },
                longitude: { doubleValue: 88.46 },
              },
            },
          },
          distanceKm: { doubleValue: 6.4 },
          etaMinutes: { integerValue: '22' },
          earnings: { doubleValue: 95 },
          itemCount: { integerValue: '2' },
          paymentMode: { stringValue: 'Cash' },
          customerName: { stringValue: 'R. Das' },
          customerPhoneMasked: { stringValue: '+91 ***** 4321' },
          customerUid: { stringValue: 'customer-auth-2001' },
          buyerOtp: { stringValue: '8642' },
          expiresAt: { stringValue: '2026-11-16T09:05:00.000Z' },
          batchId: { stringValue: 'BATCH-2026-0001' },
          batchSize: { integerValue: '2' },
          batchSequence: { integerValue: '1' },
          pickupPincode: { stringValue: '700091' },
          dropPincode: { stringValue: '700156' },
          requestedAt: { stringValue: '2026-11-16T09:00:00.000Z' },
          events: {
            arrayValue: {
              values: [
                { mapValue: { fields: { status: { stringValue: 'accepted' }, at: { stringValue: '2026-11-16T09:01:00.000Z' } } } },
                { mapValue: { fields: { status: { stringValue: 'in_transit' }, at: { stringValue: '2026-11-16T09:10:00.000Z' } } } },
              ],
            },
          },
          currentLocation: {
            mapValue: {
              fields: {
                latitude: { doubleValue: 22.59 },
                longitude: { doubleValue: 88.42 },
                accuracy: { doubleValue: 12 },
                updatedAt: { stringValue: '2026-11-16T09:12:00.000Z' },
              },
            },
          },
          updatedAt: { stringValue: '2026-11-16T09:12:00.000Z' },
        },
      },
      {
        name: 'projects/delivery-231a0/databases/(default)/documents/deliveries/PK-2002',
        fields: { displayId: { stringValue: '#PK-2002' } },
      },
    ],
  })

  assert.equal(deliveries.length, 1)
  const delivery = deliveries[0]
  assert.equal(delivery.id, 'PK-2001')
  assert.equal(delivery.displayId, '#PK-2001')
  assert.equal(delivery.status, 'In Transit')
  assert.equal(delivery.nativeStatus, 'in_transit')
  assert.equal(delivery.pickup.name, 'Salt Lake Hub')
  assert.equal(delivery.destination.latitude, 22.52)
  assert.equal(delivery.etaMinutes, 22)
  assert.equal(delivery.customerUid, 'customer-auth-2001')
  assert.equal(delivery.buyerOtp, '8642')
  assert.equal(delivery.expiresAt, '2026-11-16T09:05:00.000Z')
  assert.equal(delivery.batchId, 'BATCH-2026-0001')
  assert.equal(delivery.batchSize, 2)
  assert.equal(delivery.batchSequence, 1)
  assert.equal(delivery.pickupPincode, '700091')
  assert.equal(delivery.dropPincode, '700156')
  assert.equal(delivery.events.length, 2)
  assert.equal(delivery.currentLocation?.updatedAt, '2026-11-16T09:12:00.000Z')
  const grouped = groupLiveDeliveriesByBatch([
    delivery,
    { ...delivery, id: 'PK-2003', displayId: '#PK-2003', batchSequence: 2 },
  ])
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].batchId, 'BATCH-2026-0001')
  assert.equal(grouped[0].batchSize, 2)
  assert.deepEqual(grouped[0].children.map((child) => child.batchSequence), [1, 2])
})

test('Firestore decoding caps nesting and array length', () => {
  let nested: Record<string, unknown> = { stringValue: 'bottom' }
  for (let index = 0; index < 30; index += 1) {
    nested = { mapValue: { fields: { child: nested } } }
  }
  const decoded = decodeFirestoreFields({ root: nested })
  let cursor: unknown = decoded.root
  let depth = 0
  while (cursor && typeof cursor === 'object' && 'child' in cursor && depth < 40) {
    cursor = (cursor as Record<string, unknown>).child
    depth += 1
  }
  assert.ok(depth <= 22)

  const values = Array.from({ length: 600 }, (_, index) => ({ integerValue: String(index) }))
  const list = decodeFirestoreFields({ list: { arrayValue: { values } } }).list
  assert.equal(Array.isArray(list) ? list.length : -1, 500)
})

test('live delivery normalization tolerates missing optional fields', () => {
  const [delivery] = normalizeLiveDeliveries({
    documents: [
      {
        name: 'projects/delivery-231a0/databases/(default)/documents/deliveries/PK-2003',
        fields: {
          status: { stringValue: 'accepted' },
          pickup: { mapValue: { fields: { name: { stringValue: 'Hub' }, latitude: { doubleValue: 22.5 }, longitude: { doubleValue: 88.4 } } } },
          destination: { mapValue: { fields: { name: { stringValue: 'Drop' }, latitude: { doubleValue: 22.6 }, longitude: { doubleValue: 88.5 } } } },
        },
      },
    ],
  })

  assert.equal(delivery.displayId, '#PK-2003')
  assert.equal(delivery.status, 'accepted')
  assert.equal(delivery.partnerName, 'Delivery partner')
  assert.equal(delivery.currentLocation, null)
  assert.deepEqual(delivery.events, [])
})

test('Firestore quota errors are recognized without hiding other failures', () => {
  assert.equal(isQuotaError(new Error('Partner app request failed (HTTP 429): Quota exceeded.')), true)
  assert.equal(isQuotaError(new Error('{"status":"RESOURCE_EXHAUSTED"}')), true)
  assert.equal(isQuotaError('Quota exceeded.'), true)
  assert.equal(isQuotaError(new Error('Partner app request failed (HTTP 403): Missing or insufficient permissions.')), false)
  assert.equal(isQuotaError(null), false)
})

test('the quota pause lasts until the next Pacific midnight', () => {
  // 2026-11-21T10:00:00Z is 02:00 PST, so the reset is 2026-11-22T08:00:00Z.
  assert.equal(new Date(nextQuotaResetAt(Date.parse('2026-11-21T10:00:00.000Z'))).toISOString(), '2026-11-22T08:00:00.000Z')
  // 2026-07-01T12:00:00Z is 05:00 PDT, so the reset is 2026-07-02T07:00:00Z.
  assert.equal(new Date(nextQuotaResetAt(Date.parse('2026-07-01T12:00:00.000Z'))).toISOString(), '2026-07-02T07:00:00.000Z')
})

test('the quota notice explains the pause and the reset time', () => {
  const reset = Date.parse('2026-11-22T08:00:00.000Z')
  const message = quotaMessage(reset)
  assert.match(message, /daily read quota is exhausted/)
  assert.match(message, /paused until the quota resets/)
  assert.match(message, /quota resets \([^)]+\)/)
  // The locale decides whether the reset renders as "Nov 22" or "22 Nov".
  const formatted = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: 'America/Los_Angeles',
  }).format(new Date(reset))
  assert.ok(message.includes(formatted), message)
  assert.match(message, /cached data remains available/)
})

test('delivery activity buckets cover week, month, and year periods', () => {
  const base = frameWithDemo().data.deliveries[0]
  const milestones = base.milestones.map((milestone) => ({ ...milestone, completedAt: null as string | null }))
  milestones[5].completedAt = '2026-12-08T18:00:00'
  const delivery = { ...base, id: 'DLV-ACT-1', status: 'Completed' as const, createdAt: '2026-12-09T08:30:00', milestones }
  const now = new Date('2026-12-09T12:00:00')

  const week = buildActivityBuckets([delivery], 'week', now)
  assert.equal(week.length, 7)
  assert.equal(week.at(-1)?.start, '2026-12-09')
  assert.equal(week.at(-1)?.end, '2026-12-09')
  assert.equal(week.at(-1)?.created, 1)
  assert.equal(week.at(-1)?.completed, 0)
  assert.equal(week.at(-2)?.start, '2026-12-08')
  assert.equal(week.at(-2)?.completed, 1)

  const month = buildActivityBuckets([delivery], 'month', now)
  assert.equal(month.length, 5)
  assert.equal(month[0]?.start, '2026-11-10')
  assert.equal(month.at(-1)?.end, '2026-12-09')
  assert.equal(month.at(-1)?.created, 1)
  assert.equal(month.at(-1)?.completed, 1)

  const year = buildActivityBuckets([delivery], 'year', now)
  assert.equal(year.length, 12)
  assert.equal(year[0]?.start, '2026-01-01')
  assert.equal(year.at(-1)?.start, '2026-12-01')
  assert.equal(year.at(-1)?.end, '2026-12-31')
  assert.equal(year.at(-1)?.created, 1)
  assert.equal(year.at(-1)?.completed, 1)
})

test('delivery activity buckets use local day boundaries', () => {
  const base = frameWithDemo().data.deliveries[0]
  const milestones = base.milestones.map((milestone) => ({ ...milestone, completedAt: null as string | null }))
  milestones[5].completedAt = '2026-11-10T00:00:00'
  const delivery = { ...base, id: 'DLV-ACT-2', status: 'Completed' as const, createdAt: '2026-11-09T23:59:59', milestones }
  const now = new Date('2026-12-09T12:00:00')

  const month = buildActivityBuckets([delivery], 'month', now)
  assert.equal(month.reduce((sum, bucket) => sum + bucket.created, 0), 0)
  assert.equal(month[0]?.start, '2026-11-10')
  assert.equal(month[0]?.completed, 1)

  const week = buildActivityBuckets([delivery], 'week', now)
  assert.ok(week.every((bucket) => bucket.created === 0 && bucket.completed === 0))
})

test('delivery status windows match the activity ranges', () => {
  const now = new Date('2026-12-09T12:00:00')
  assert.deepEqual(activityWindow('week', now), { start: '2026-12-03', end: '2026-12-09' })
  assert.deepEqual(activityWindow('month', now), { start: '2026-11-10', end: '2026-12-09' })
  assert.deepEqual(activityWindow('year', now), { start: '2026-01-01', end: '2026-12-09' })
})

test('an administrator can update linked partner details and queue the delivery_app write', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const partner = frame.data.partners.find((item) => item.id === 'DP-0187')!
  partner.partnerAppUid = 'live-profile-uid'
  partner.upiId = 'old@okaxis'
  frame.data.partnerAppRecords = [{
    id: 'live-profile-uid', partnerId: partner.id, name: partner.name,
    phone: '+919876543210', email: 'old@example.com', vehicle: 'bike',
    status: 'active', applicationStatus: 'approved', isOnline: true,
    serviceAreas: ['Rajarhat'], updatedAt: '2026-11-22T08:00:00.000Z',
    upiId: 'old@okaxis',
    fields: {
      fullName: partner.name, phone: '+919876543210', email: 'old@example.com',
      vehicleType: 'bike', addressLine: '12 Test Road', city: 'Kolkata', pincode: '700001',
      vehicleModel: 'Activa', vehicleColour: 'Black',
      vehicleRegistrationNumber: 'WB01AB1234', vehicleLicenceNumber: 'WB012345',
      upiId: 'old@okaxis', updatedAt: '2026-11-22T08:00:00.000Z',
    },
    syncedAt: '2026-11-22T08:00:00.000Z',
  }]

  const blocked = apply(frame, {
    type: 'partner.details', partnerId: partner.id, reason: 'Try an unsupported vehicle for delivery_app',
    details: {
      name: partner.name, phone: '9876500000', email: 'new@example.com', vehicle: 'Van',
      serviceAreas: ['Rajarhat'],
    },
  })
  assert.equal(blocked.feedback?.kind, 'error')
  assert.match(blocked.feedback?.message ?? '', /delivery_app supports/i)

  const result = apply(frame, {
    type: 'partner.details', partnerId: partner.id,
    reason: 'Partner raised a support ticket to correct the contact email and vehicle',
    details: {
      name: 'Sayan Mondal', phone: '9876500000', email: 'new@example.com', vehicle: 'Scooter',
      serviceAreas: ['Rajarhat', 'New Town'], addressLine: '44 New Road', city: 'Kolkata',
      pincode: '700002', vehicleModel: 'Jupiter', vehicleColour: 'White',
      vehicleRegistrationNumber: 'wb02cd5678', vehicleLicenceNumber: 'wb098765',
      upiId: 'sayan@okhdfcbank',
    },
  })
  expectSuccess(result)
  const updated = result.data.partners.find((item) => item.id === partner.id)!
  assert.equal(updated.name, 'Sayan Mondal')
  assert.equal(updated.maskedPhone, '+91 ••••• 0000')
  assert.equal(updated.maskedEmail, 'new••@example.com')
  assert.equal(updated.vehicle, 'Scooter')
  assert.equal(updated.maskedRegistration, 'WB-••-5678')
  assert.deepEqual(updated.serviceAreas, ['Rajarhat', 'New Town'])
  assert.equal(updated.upiId, 'sayan@okhdfcbank')

  const record = result.data.partnerAppRecords[0]
  assert.equal(record.name, 'Sayan Mondal')
  assert.equal(record.phone, '+919876500000')
  assert.equal(record.email, 'new@example.com')
  assert.equal(record.vehicle, 'scooter')
  assert.deepEqual(record.serviceAreas, ['Rajarhat', 'New Town'])
  assert.equal(record.fields.vehicleType, 'scooter')
  assert.equal(record.fields.vehicleModel, 'Jupiter')
  assert.equal(record.fields.vehicleRegistrationNumber, 'WB02CD5678')
  assert.equal(record.fields.vehicleLicenceNumber, 'WB098765')
  assert.equal(record.fields.upiId, 'sayan@okhdfcbank')
  assert.ok(result.data.partnerHistory.some((entry) => entry.partnerId === partner.id && entry.type === 'Partner details updated'))

  const log = result.data.auditLogs.find((item) => item.eventType === 'Partner details updated' && item.targetId === partner.id)!
  assert.ok(log)
  const intent = buildPartnerAppWriteIntent(result.data, log)
  assert.equal(intent?.kind, 'partner-details')
  if (intent?.kind === 'partner-details') {
    assert.equal(intent.partnerAppUid, 'live-profile-uid')
    assert.equal(intent.fullName, 'Sayan Mondal')
    assert.equal(intent.phone, '+919876500000')
    assert.equal(intent.email, 'new@example.com')
    assert.equal(intent.vehicleType, 'scooter')
    assert.deepEqual(intent.serviceAreas, ['Rajarhat', 'New Town'])
    assert.equal(intent.upiId, 'sayan@okhdfcbank')
    assert.equal(intent.addressLine, '44 New Road')
    assert.equal(intent.city, 'Kolkata')
    assert.equal(intent.pincode, '700002')
    assert.equal(intent.vehicleModel, 'Jupiter')
    assert.equal(intent.vehicleColour, 'White')
    assert.equal(intent.vehicleRegistrationNumber, 'WB02CD5678')
    assert.equal(intent.vehicleLicenceNumber, 'WB098765')
    assert.match(intent.reason, /support ticket/i)
  }
})

test('onboarding training progress is normalized from DELIVERY', () => {
  const training = normalizePartnerAppTraining({
    documents: [{
      name: 'projects/delivery-231a0/databases/(default)/documents/training_progress/uid-training-1',
      fields: {
        partnerId: { stringValue: 'uid-training-1' },
        completed: {
          arrayValue: {
            values: [
              { booleanValue: true },
              { booleanValue: true },
              { booleanValue: true },
              { booleanValue: false },
              { booleanValue: false },
              { booleanValue: false },
            ],
          },
        },
        completedCount: { integerValue: '3' },
        updatedAt: { stringValue: '2026-12-10T08:00:00.000Z' },
      },
    }],
  }, '2026-12-10T08:01:00.000Z')
  assert.equal(training.length, 1)
  assert.equal(training[0].id, 'uid-training-1')
  assert.equal(training[0].completed, 3)
  assert.equal(training[0].total, 6)
  assert.equal(training[0].updatedAt, '2026-12-10T08:00:00.000Z')
})

test('manual delivery creation records operator provenance and blocks duplicate references', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const base = {
    pickup: 'New Town', drop: 'Salt Lake', packageSize: 'Medium' as const, weight: 2,
    vehicle: 'Bike' as const, scheduledStart: '2026-12-10T10:00:00.000Z', scheduledEnd: '2026-12-10T12:00:00.000Z',
    instructions: 'Call the seller on arrival', category: 'Grocery' as const, itemCount: 2,
    paymentMode: 'Prepaid' as const, earnings: 90, customerName: 'Operator supplied buyer',
    customerPhone: '9876543210', orderValue: null, collectAmount: null,
    provenance: {
      orderData: 'operator_entered' as const,
      seller: { name: 'FreshMart', phone: '9000000001' },
      externalReference: { trust: 'untrusted' as const, system: 'manual' as const, displayId: 'SELLER-ORDER-1042' },
      verification: {
        method: 'seller_callback' as const,
        evidenceRef: 'Callback at 10:12, seller confirmed order',
        verifiedBy: 'Operations Administrator',
        verifiedAt: '2026-12-10T09:30:00.000Z',
      },
    },
  }
  const created = apply(frame, { type: 'delivery.create', ...base })
  expectSuccess(created)
  const delivery = created.data.deliveries.find((item) => item.provenance?.externalReference?.displayId === 'SELLER-ORDER-1042')!
  assert.equal(delivery.provenance?.orderData, 'operator_entered')
  assert.equal(delivery.provenance?.seller?.name, 'FreshMart')
  assert.equal(delivery.provenance?.verification?.method, 'seller_callback')
  assert.equal(delivery.provenance?.verification?.verifiedBy, 'Operations Administrator')

  const duplicate = apply(created, { type: 'delivery.create', ...base })
  assert.equal(duplicate.feedback?.kind, 'error')
  assert.match(duplicate.feedback?.message ?? '', /duplicate/i)
})

test('a partner rejection after acceptance is ignored and the assignment is preserved', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1048')!
  assert.ok(delivery.assignmentId)
  const order = liveOrder('DLV-1048', 'in_transit', {
    partnerUid: 'live-reject-after-accept',
    rejected: true,
    events: [
      { status: 'accepted', at: '2026-11-22T08:01:00.000Z' },
      { status: 'in_transit', at: '2026-11-22T08:10:00.000Z' },
    ],
  })
  const result = apply(frame, { type: 'delivery.sync-live-orders', at: '2026-11-22T08:12:00.000Z', orders: [order] })
  expectSuccess(result)
  const updated = result.data.deliveries.find((item) => item.id === 'DLV-1048')!
  assert.equal(updated.assignmentId, delivery.assignmentId)
  assert.notEqual(updated.status, 'Unassigned')
  assert.ok(result.data.auditLogs.some((event) => event.eventType === 'Partner rejection ignored' && event.targetId === 'DLV-1048'))
})

test('plaintext buyer-code generation is retired and legacy codes stay read-only', () => {
  const frame = identifyMainAdmin(frameWithDemo())
  const delivery = frame.data.deliveries.find((item) => item.id === 'DLV-1046')!
  assert.equal(delivery.buyerOtp, undefined)
  const assigned = apply(frame, { type: 'delivery.assign', deliveryId: delivery.id, partnerId: 'DP-0187' })
  expectSuccess(assigned)
  assert.equal(assigned.data.deliveries.find((item) => item.id === delivery.id)?.buyerOtp, undefined)
  assert.equal(assigned.data.deliveries.find((item) => item.id === delivery.id)?.buyerOtpSource, undefined)
  assert.equal(assigned.data.auditLogs.some((event) => event.eventType === 'Buyer code generated'), false)

  // A code written by the retired console workflow remains visible and is
  // never overwritten or republished by a new assignment.
  const legacy = identifyMainAdmin(frameWithDemo())
  const legacyDelivery = legacy.data.deliveries.find((item) => item.id === 'DLV-1046')!
  legacyDelivery.buyerOtp = '4821'
  legacyDelivery.buyerOtpSource = 'admin'
  const reassigned = apply(legacy, { type: 'delivery.assign', deliveryId: legacyDelivery.id, partnerId: 'DP-0187' })
  expectSuccess(reassigned)
  const updated = reassigned.data.deliveries.find((item) => item.id === legacyDelivery.id)!
  assert.equal(updated.buyerOtp, '4821')
  assert.equal(updated.buyerOtpSource, 'admin')
})

test('the DELIVERY backend client sends the approved manual job shape to /v1', async () => {
  let capturedUrl = ''
  let capturedInit: RequestInit | null = null
  const client = createDeliveryBackendClient({
    baseUrl: 'https://delivery-api.test',
    getToken: async () => 'firebase-id-token',
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedInit = init ?? null
      return new Response(JSON.stringify({ id: 'job-1', displayId: 'DLV-1', status: 'READY_FOR_ASSIGNMENT' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch,
  })
  const body: CreateJobRequest = {
    sourceType: 'grocery',
    externalReference: { system: 'manual', displayId: 'SELLER-1042', note: 'Seller ticket' },
    seller: { name: 'FreshMart', phone: '9000000001', address: 'New Town', latitude: 22.58, longitude: 88.46 },
    buyer: { name: 'Buyer', phone: '9000000002', address: 'Salt Lake', latitude: 22.57, longitude: 88.41, instructions: 'Gate 2' },
    package: { itemCount: 2, weightKg: null, description: 'Groceries' },
    payment: { mode: 'cod', orderValuePaise: 42000, collectAmountPaise: 42000 },
    schedule: { pickupAfter: '2026-12-10T10:00:00.000Z', deliverBy: null },
    operatorVerification: { method: 'callback_seller', verifiedAt: '2026-12-10T09:00:00.000Z', evidenceRef: 'OPS-TICKET-4412' },
    duplicateOverride: null,
  }
  await client.createJob(body, 'intake-key-1')
  assert.equal(capturedUrl, 'https://delivery-api.test/v1/admin/delivery-jobs')
  assert.ok(capturedInit)
  const headers = new Headers(capturedInit.headers)
  assert.equal(capturedInit.method, 'POST')
  assert.equal(headers.get('Authorization'), 'Bearer firebase-id-token')
  assert.equal(headers.get('Idempotency-Key'), 'intake-key-1')
  const sent = JSON.parse(String(capturedInit.body))
  assert.equal(sent.sourceType, 'grocery')
  assert.equal(sent.externalReference.displayId, 'SELLER-1042')
  assert.equal(sent.seller.name, 'FreshMart')
  assert.equal(sent.buyer.phone, '9000000002')
  assert.equal(sent.package.itemCount, 2)
  assert.equal(sent.payment.collectAmountPaise, 42000)
  assert.equal(sent.operatorVerification.method, 'callback_seller')
  assert.equal(sent.operatorVerification.evidenceRef, 'OPS-TICKET-4412')
  assert.equal(sent.duplicateOverride, null)
})

test('the DELIVERY backend client calls the one-time delivery-code endpoint', async () => {
  let capturedUrl = ''
  const client = createDeliveryBackendClient({
    baseUrl: 'https://delivery-api.test/v1',
    getToken: async () => 'firebase-id-token',
    fetchImpl: (async (url: string | URL | Request) => {
      capturedUrl = String(url)
      return new Response(JSON.stringify({
        code: '4321', codeVersion: 1,
        issuedAt: '2026-12-10T09:00:00.000Z', expiresAt: '2026-12-11T09:00:00.000Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch,
  })
  const issued = await client.issueCode('job-1', { reason: 'Pilot code', ttlHours: 24 }, 'code-key-1')
  assert.equal(capturedUrl, 'https://delivery-api.test/v1/admin/delivery-jobs/job-1/delivery-code')
  assert.equal(issued.code, '4321')
})

test('the DELIVERY backend client exposes duplicate candidate details from the gateway', async () => {
  const client = createDeliveryBackendClient({
    baseUrl: 'https://delivery-api.test/v1',
    getToken: async () => 'firebase-id-token',
    fetchImpl: (async () => new Response(JSON.stringify({
      error: {
        code: 'DUPLICATE_JOB_CANDIDATE',
        message: 'A similar delivery job already exists.',
        details: { candidates: [{ jobId: 'job-9', displayId: 'DLV-9', status: 'OFFERED' }] },
      },
    }), { status: 409, headers: { 'Content-Type': 'application/json' } })) as typeof fetch,
  })
  await assert.rejects(
    () => client.createJob({} as CreateJobRequest, 'duplicate-key'),
    (error: unknown) => {
      assert.ok(error instanceof DeliveryBackendError)
      assert.equal(error.status, 409)
      assert.equal(error.code, 'DUPLICATE_JOB_CANDIDATE')
      const details = error.details as { candidates?: Array<{ displayId?: string }> }
      assert.equal(details.candidates?.[0]?.displayId, 'DLV-9')
      return true
    },
  )
})

function gatewayTestJob(overrides: Partial<DeliveryJob> = {}): DeliveryJob {
  return {
    id: 'job-uuid',
    displayId: 'DLV-1046',
    sourceType: 'grocery',
    externalReference: null,
    provenance: {
      orderData: 'operator_entered',
      operatorVerification: { method: 'callback_seller', verifiedBy: 'admin-uid', verifiedAt: '2026-12-11T09:00:00.000Z', evidenceRef: 'OPS-1' },
    },
    seller: { name: 'Seller', shopId: null, phoneMasked: '+91 ••••• 0001', address: 'Pickup' },
    buyer: { name: 'Buyer', phoneMasked: '+91 ••••• 0002', address: 'Drop', instructions: null },
    pickup: { name: 'New Town', address: 'New Town', latitude: 22.58, longitude: 88.46 },
    drop: { name: 'Salt Lake', address: 'Salt Lake', latitude: 22.57, longitude: 88.41 },
    package: { itemCount: 1, weightKg: null, description: null },
    payment: { mode: 'prepaid', orderValuePaise: null, collectAmountPaise: null },
    schedule: { pickupAfter: null, deliverBy: null },
    status: 'READY_FOR_ASSIGNMENT',
    deliveryCode: { issued: false, version: null, issuedAt: null, expiresAt: null, consumedAt: null, attemptsRemaining: null, lockedUntil: null },
    activeOfferId: null,
    activeAssignmentId: null,
    version: 1,
    createdAt: '2026-12-11T09:00:00.000Z',
    updatedAt: '2026-12-11T09:00:00.000Z',
    ...overrides,
  }
}

const gatewayTestPartner: PartnerSummary = {
  id: 'partner-uuid',
  uid: 'live-partner-uid',
  fullName: 'Partner',
  phoneMasked: '+91 ••••• 0003',
  email: null,
  city: null,
  vehicleType: 'bike',
  serviceAreas: [],
  status: 'active',
  applicationStatus: 'approved',
  kycStatus: 'approved',
  availability: 'available',
  activeJobs: 0,
  maxActiveJobs: 3,
  version: 1,
}

test('gateway activation requires a successful admin session', async () => {
  resetDeliveryGatewaySessionCache()
  const live = {
    baseUrl: 'https://gateway-live.test/v1',
    session: async () => ({ adminId: 'admin-1', permissions: ['delivery.jobs.assign'], serverTime: '2026-12-11T09:00:00.000Z' }),
  } as unknown as DeliveryBackendClient
  const liveSession = await checkDeliveryGatewaySession(live, 1_000)
  assert.equal(liveSession.live, true)
  assert.equal(liveSession.session?.adminId, 'admin-1')

  resetDeliveryGatewaySessionCache()
  const unavailable = {
    baseUrl: 'https://gateway-down.test/v1',
    session: async () => { throw new DeliveryBackendError(404, { code: 'NOT_FOUND', message: 'Gateway is not deployed.' }) },
  } as unknown as DeliveryBackendClient
  const failedSession = await checkDeliveryGatewaySession(unavailable, 2_000)
  assert.equal(failedSession.live, false)
  assert.match(failedSession.error ?? '', /not deployed/i)
  resetDeliveryGatewaySessionCache()
})

test('gateway job reads resolve an opaque job by its display id', async () => {
  const job = gatewayTestJob()
  const client = {
    getJob: async () => { throw new DeliveryBackendError(404, { code: 'NOT_FOUND', message: 'No job with that id.' }) },
    listJobs: async () => ({ items: [job], nextCursor: null }),
  } as unknown as DeliveryBackendClient
  const resolved = await resolveBackendJob(client, 'DLV-1046')
  assert.equal(resolved?.id, 'job-uuid')
  assert.equal(backendJobMatchesDeliveryId(job, '#DLV-1046'), true)
  assert.equal(backendJobMatchesDeliveryId(job, 'DLV-9999'), false)
})

test('gateway assignment publishes with the configured partner accept timer', async () => {
  const calls: Array<{ step: string; body?: unknown }> = []
  const client = {
    getJob: async () => gatewayTestJob(),
    listPartners: async () => ({ items: [gatewayTestPartner], nextCursor: null }),
    createOffer: async (jobId: string, body: unknown) => {
      calls.push({ step: `create:${jobId}`, body })
      return { id: 'offer-uuid', status: 'DRAFT' }
    },
    publishOffer: async (jobId: string, offerId: string) => {
      calls.push({ step: `publish:${jobId}:${offerId}` })
      return { id: offerId, status: 'PUBLISHED' }
    },
    withdrawOffer: async () => { throw new Error('An unoffered job must not be withdrawn.') },
  } as unknown as DeliveryBackendClient

  const result = await assignDeliveryThroughGateway({
    client,
    deliveryId: 'DLV-1046',
    partnerAppUid: 'live-partner-uid',
    expiresInSeconds: 180,
    reason: 'Manual assignment from the Admin console.',
  })
  assert.equal(result.status, 'published')
  assert.deepEqual(calls[0], {
    step: 'create:job-uuid',
    body: { partnerId: 'partner-uuid', expiresInSeconds: 180 },
  })
  assert.deepEqual(calls[1], { step: 'publish:job-uuid:offer-uuid' })
})

test('gateway reassignment uses the active assignment and partner accept timer', async () => {
  let captured: { jobId: string; assignmentId: string; body: unknown } | null = null
  const client = {
    getJob: async () => gatewayTestJob({ status: 'ACCEPTED', activeAssignmentId: 'assignment-uuid' }),
    listPartners: async () => ({ items: [gatewayTestPartner], nextCursor: null }),
    reassign: async (jobId: string, assignmentId: string, body: unknown) => {
      captured = { jobId, assignmentId, body }
      return { assignment: { id: 'assignment-new' }, offer: { id: 'offer-new', status: 'PUBLISHED' } }
    },
  } as unknown as DeliveryBackendClient

  const result = await assignDeliveryThroughGateway({
    client,
    deliveryId: 'DLV-1046',
    partnerAppUid: 'live-partner-uid',
    expiresInSeconds: 120,
    reason: 'Previous partner cancelled.',
  })
  assert.equal(result.status, 'published')
  if (result.status === 'published') assert.equal(result.assignmentId, 'assignment-new')
  assert.deepEqual(captured, {
    jobId: 'job-uuid',
    assignmentId: 'assignment-uuid',
    body: { partnerId: 'partner-uuid', reason: 'Previous partner cancelled.', expiresInSeconds: 120 },
  })
})

test('gateway assignment leaves legacy records on the direct path when no job matches', async () => {
  const client = {
    getJob: async () => { throw new DeliveryBackendError(404, { code: 'NOT_FOUND', message: 'No job with that id.' }) },
    listJobs: async () => ({ items: [], nextCursor: null }),
  } as unknown as DeliveryBackendClient
  const result = await assignDeliveryThroughGateway({
    client,
    deliveryId: 'DLV-1046',
    partnerAppUid: 'live-partner-uid',
    expiresInSeconds: 120,
    reason: 'Manual assignment.',
  })
  assert.equal(result.status, 'unmapped')
})

test('the DELIVERY gateway expiry sweep uses the admin token and internal endpoint', async () => {
  let capturedUrl = ''
  let capturedInit: RequestInit | null = null
  const client = createDeliveryBackendClient({
    baseUrl: 'https://delivery-api.test',
    getToken: async () => 'firebase-id-token',
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedInit = init ?? null
      return new Response(JSON.stringify({ expired: 2, offerIds: ['offer-1', 'offer-2'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch,
  })
  const result = await client.expireDue({ now: '2026-12-11T09:10:00.000Z' }, 'sweep-key-1')
  assert.equal(capturedUrl, 'https://delivery-api.test/v1/internal/offers/expire-due')
  assert.ok(capturedInit)
  assert.equal(capturedInit.method, 'POST')
  const headers = new Headers(capturedInit.headers)
  assert.equal(headers.get('Authorization'), 'Bearer firebase-id-token')
  assert.equal(headers.get('Idempotency-Key'), 'sweep-key-1')
  assert.equal(JSON.parse(String(capturedInit.body)).now, '2026-12-11T09:10:00.000Z')
  assert.equal(result.expired, 2)
  assert.deepEqual(result.offerIds, ['offer-1', 'offer-2'])
})

test('live partner distance ranks eligible partners by pickup proximity', () => {
  const pickup = { latitude: 22.5867, longitude: 88.467 }
  const drop = { latitude: 22.5726, longitude: 88.416 }
  const distanceKm = distanceKmBetween(pickup, drop)
  assert.ok(distanceKm > 5 && distanceKm < 6)
  const record = {
    id: 'live-partner-uid', partnerId: null, name: 'Partner', phone: null, email: null,
    vehicle: null, status: 'active', applicationStatus: 'approved', isOnline: true,
    serviceAreas: [], updatedAt: '2026-12-11T09:00:00.000Z',
    fields: {
      'lastLocation.latitude': '22.5867',
      'lastLocation.longitude': '88.467',
      'lastLocation.updatedAt': '2026-12-11T09:00:00.000Z',
    },
    syncedAt: '2026-12-11T09:00:00.000Z',
  }
  const fresh = livePartnerLocation(record, Date.parse('2026-12-11T09:30:00.000Z'))
  assert.equal(fresh?.latitude, 22.5867)
  assert.equal(fresh?.longitude, 88.467)
  assert.equal(livePartnerLocation(record, Date.parse('2026-12-11T12:00:00.000Z')), null)
})
