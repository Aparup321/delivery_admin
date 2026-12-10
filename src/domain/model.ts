export const DELIVERY_MILESTONES = [
  'Accepted',
  'Pickup Arrived',
  'Picked Up',
  'In Transit',
  'Drop Arrived',
  'Delivered',
] as const

export type DeliveryMilestoneName = (typeof DELIVERY_MILESTONES)[number]
export type DeliveryStatus = 'Pending' | 'Unassigned' | 'Assigned' | 'In Transit' | 'Delayed' | 'Completed' | 'Cancelled'
export type BatchStatus = 'Pending assignment' | 'Assigned' | 'Accepted' | 'In progress' | 'Partially completed' | 'Completed' | 'Cancelled'
export type PackageSize = 'Small' | 'Medium' | 'Large' | 'Extra large'
export type VehicleType = 'Bike' | 'Scooter' | 'Van' | 'Bicycle' | 'On foot'
export type PartnerAvailability = 'Available' | 'On Delivery' | 'Offline' | 'Restricted' | 'Suspended'
export type DocumentStatus = 'Missing' | 'Submitted' | 'Under Review' | 'Verified' | 'Rejected' | 'Expired'
export type OfferStatus = 'Created' | 'Sent' | 'Awaiting Response' | 'Accepted' | 'Rejected' | 'Timed Out' | 'Cancelled'
export type AdminRole = 'Main Administrator' | 'Restricted Administrator'
export type AdminSection = 'deliveries' | 'partners' | 'audit-logs' | 'settings'
export type NotificationCategory =
  | 'Delivery Assigned'
  | 'Delivery Delayed'
  | 'Unassigned Delivery'
  | 'Assignment Offer Expired'
  | 'Partner Rejected Offer'
  | 'Delivery Completed'
  | 'Partner Restricted'
  | 'Partner Suspended'
  | 'Partner Support Ticket'
  | 'Document Expired'
  | 'Verification Required'
  | 'Partner Application Approved'
  | 'Partner Application Rejected'

export type AuditEventType =
  | 'Delivery created'
  | 'Delivery updated'
  | 'Delivery assigned'
  | 'Delivery reassigned'
  | 'Delivery unassigned'
  | 'Delivery status changed'
  | 'Delivery delayed'
  | 'Delivery cancelled'
  | 'Assignment offer created'
  | 'Assignment offer rejected'
  | 'Assignment offer timed out'
  | 'Batch created'
  | 'Batch order added'
  | 'Batch order removed'
  | 'Batch assigned'
  | 'Batch reassigned'
  | 'Batch order dispatched'
  | 'Batch progress updated'
  | 'Batch offer expired'
  | 'Batch offer rejected'
  | 'Batch cancelled'
  | 'Batch completed'
  | 'Partner created'
  | 'Partner details updated'
  | 'Partner rejection ignored'
  | 'Buyer code generated'
  | 'Partner restricted'
  | 'Partner suspended'
  | 'Partner suspension expired'
  | 'Partner availability changed'
  | 'Partner eligibility changed'
  | 'Partner capacity changed'
  | 'Document verification updated'
  | 'Application approved'
  | 'Application rejected'
  | 'Partner app connection updated'
  | 'Partner app data synced'
  | 'Partner app account updated'
  | 'Settings modified'
  | 'History archived'
  | 'Administrator created'
  | 'Administrator access changed'
  | 'Administrator deactivated'
  | 'Administrator reactivated'
  | 'Local data reset'

export type DocumentType = 'Identity proof' | 'Driving licence' | 'Vehicle registration' | 'Profile photo'
export type ApplicationStatus = 'Submitted' | 'Approved' | 'Rejected'

export interface DeliveryMilestone {
  name: DeliveryMilestoneName
  completedAt: string | null
  completedBy: string | null
}

export interface DeliveryLocation {
  latitude: number
  longitude: number
}

export type DeliveryVerificationMethod = 'seller_callback' | 'buyer_callback' | 'in_person' | 'seller_ticket'

/**
 * Provenance for a manually entered delivery job. This records what an
 * operator attested to; it is never proof that the external order is genuine
 * or that it was verified against NOMAD.
 */
export interface DeliveryProvenance {
  orderData: 'operator_entered'
  seller: { name: string; phone: string } | null
  externalReference: { trust: 'untrusted'; system: 'manual'; displayId: string } | null
  verification: {
    method: DeliveryVerificationMethod
    evidenceRef: string
    verifiedBy: string
    verifiedAt: string
  } | null
}

export interface Delivery {
  id: string
  pickup: string
  drop: string
  pickupAddress: string
  dropAddress: string
  pickupLocation?: DeliveryLocation
  dropLocation?: DeliveryLocation
  packageSize: PackageSize
  estimatedWeightKg: number
  vehicleRequirement: VehicleType | 'Any'
  scheduledStart: string
  scheduledEnd: string
  specialInstructions: string
  createdAt: string
  /** Operator-entered attribution for manually created jobs. */
  provenance?: DeliveryProvenance | null
  status: DeliveryStatus
  statusBeforeDelay: Exclude<DeliveryStatus, 'Delayed' | 'Cancelled' | 'Completed'> | null
  delayReason: string | null
  assignmentId: string | null
  /** Deadline for the currently published offer, mirrored from the partner app. */
  offerExpiresAt?: string | null
  /** Four-digit handover code shared with the buyer; never an Admin OTP. */
  buyerOtp?: string | null
  /** Where the handover code originated. Admin-issued codes are shown to operators. */
  buyerOtpSource?: 'admin' | 'buyer' | null
  /** True when the assigned partner cancelled after acceptance; the order can be reassigned. */
  cancelledByPartner?: boolean
  /** Latest cancellation reason from the console or partner app. */
  cancellationReason?: string | null
  /** Batch this order belongs to; each order keeps its own lifecycle. */
  batchId?: string | null
  /** Number of child orders published together in this batch. */
  batchSize?: number | null
  /** Position of this order in the batch's planned sequence. */
  batchSequence?: number | null
  /** Structured pincodes used by the Admin grouping rules. */
  pickupPincode?: string | null
  dropPincode?: string | null
  milestones: DeliveryMilestone[]
  /** Job type shown in the partner app; defaults to Grocery when absent. */
  category?: 'Grocery' | 'Restaurant'
  /** Number of items the partner carries; defaults to 1 when absent. */
  itemCount?: number
  /** Who pays for the job; defaults to Prepaid when absent. */
  paymentMode?: 'Prepaid' | 'Cash on delivery' | 'UPI'
  /** Partner payout in ₹ chosen by the Administrator, null when not set. */
  partnerEarnings?: number | null
  /** Optional customer handover details sent to the partner. */
  customerName?: string
  customerPhone?: string
  /** Firebase Auth UID of the customer, used to join delivery chat. */
  customerUid?: string
  /** Value of the order and the cash the partner must collect for COD. */
  orderValue?: number | null
  collectAmount?: number | null
  /** Native delivery_app status, when this record is driven by the live app. */
  liveStatus?: string | null
  /** Whether the order offer reached delivery_app. */
  publicationStatus?: 'Not linked' | 'Pending' | 'Published' | 'Failed' | null
  publishError?: string | null
}

export interface BatchStop {
  sequence: number
  type: 'pickup' | 'drop'
  deliveryId: string
  label: string
  address: string
  location: DeliveryLocation | null
  scheduledAt: string | null
  completedAt: string | null
}

export type BatchGroupingRule = 'Same pickup pincode' | 'Same drop pincode' | 'Operator route confirmation' | 'Not confirmed'

export interface BatchRoutePlan {
  stops: BatchStop[]
  totalDistanceKm: number
  totalDurationMinutes: number
  pickupSpreadKm: number
  dropSpreadKm: number
  detourPercent: number
  provider: 'Manual order'
  calculatedAt: string
  warnings: string[]
}

export interface BatchEvent {
  id: string
  type:
    | 'Batch created'
    | 'Order added'
    | 'Order removed'
    | 'Partner assigned'
    | 'Partner reassigned'
    | 'Order dispatched'
    | 'Progress updated'
    | 'Batch cancelled'
    | 'Batch completed'
  actor: string
  actorRole: 'Administrator' | 'Partner' | 'System'
  reason: string | null
  at: string
  detail: string
}

export interface DeliveryBatch {
  id: string
  orderIds: string[]
  partnerId: string | null
  partnerAppUid: string | null
  status: BatchStatus
  capacity: number
  createdAt: string
  createdBy: string
  assignedAt: string | null
  assignedBy: string | null
  acceptedAt: string | null
  completedAt: string | null
  cancelledAt: string | null
  cancellationReason: string | null
  /** Why these child orders were allowed to be grouped. */
  groupingRule: BatchGroupingRule
  /** Operator explicitly confirmed the map route when pincodes did not match. */
  routeConfirmed: boolean
  /** Absolute offer deadline for the whole group. */
  offerExpiresAt: string | null
  route: BatchRoutePlan | null
  events: BatchEvent[]
  updatedAt: string
}

export interface VerificationHistoryEntry {
  status: DocumentStatus
  changedAt: string
  reviewer: string
  reason: string | null
}

export interface PartnerDocument {
  id: string
  partnerId: string
  type: DocumentType
  submittedAt: string | null
  status: DocumentStatus
  expiresAt: string | null
  reviewer: string | null
  rejectionReason: string | null
  history: VerificationHistoryEntry[]
  demoRecord: true
}

export interface PartnerApplication {
  id: string
  applicantName: string
  businessName: string
  maskedPhone: string
  maskedEmail: string
  vehicle: VehicleType
  serviceAreas: string[]
  submittedAt: string
  documents: DocumentType[]
  status: ApplicationStatus
  reviewedBy: string | null
  reviewedAt: string | null
  decisionReason: string | null
  partnerId: string | null
  /** Firestore document ID in delivery_app's partners collection, when linked. */
  partnerAppUid: string | null
  /** False when the application was created from a live delivery_app record. */
  demoRecord: boolean
}

export type PartnerAppMode = 'firestore' | 'endpoint'

export interface PartnerAppConfig {
  mode: PartnerAppMode
  projectId: string
  apiKey: string
  databaseId: string
  storageBucket: string
  partnersCollection: string
  endpointUrl: string
  lastConnectedAt: string | null
  lastSyncAt: string | null
  lastError: string | null
}

export interface PartnerAppRecord {
  id: string
  partnerId: string | null
  name: string
  phone: string | null
  email: string | null
  vehicle: string | null
  status: string | null
  applicationStatus: string | null
  /** Partner App's explicit online/availability signal, when present. */
  isOnline?: boolean | null
  serviceAreas: string[]
  updatedAt: string | null
  /** Partner payout UPI stored by delivery_app at partners/{uid}.upiId. */
  upiId?: string | null
  fields: Record<string, string>
  syncedAt: string
}

/** Lightweight presence-only projection of one delivery_app partner. */
export interface PartnerPresence {
  id: string
  isOnline: boolean | null
  fields: Record<string, string>
}

export interface PartnerAppTicket {
  id: string
  partnerUid: string
  subject: string
  message: string
  status: string
  /** delivery_app writes High for withdrawal and urgent tickets. */
  priority?: 'High' | 'Normal'
  createdAt: string
  updatedAt: string | null
  syncedAt: string
}

export interface Partner {
  id: string
  name: string
  maskedPhone: string
  /** Synthetic number shown only for demo partner-app sign-in. */
  demoPhone: string | null
  maskedEmail: string
  registeredAt: string
  vehicle: VehicleType
  maskedRegistration: string
  serviceAreas: string[]
  availability: PartnerAvailability
  restrictedReason: string | null
  suspendedReason: string | null
  /** ISO timestamp when a timed suspension ends and eligibility is restored automatically. */
  suspendedUntil: string | null
  /** Whole-day suspension length chosen by the administrator. */
  suspensionDays: number | null
  needsOperationalReview: boolean
  /** Firestore document ID in delivery_app's partners collection, when linked. */
  partnerAppUid: string | null
  /** Payout UPI copied from delivery_app; read-only in the console. */
  upiId?: string | null
  /** Maximum number of orders that may be grouped into one batch. Defaults to 3. */
  maxActiveOrders?: number
  /** Where the directory record originated. */
  source?: 'admin' | 'delivery_app'
}

/** Administrator-editable profile fields mirrored to delivery_app when the partner is linked. */
export interface PartnerDetailsUpdate {
  name: string
  /** Full phone number; omitted for an unlinked directory record when it should stay masked. */
  phone?: string
  email?: string
  vehicle: Partner['vehicle']
  /** Last four registration digits for a local directory record. */
  registrationLast4?: string
  serviceAreas: string[]
  addressLine?: string
  city?: string
  pincode?: string
  vehicleModel?: string
  vehicleColour?: string
  vehicleRegistrationNumber?: string
  vehicleLicenceNumber?: string
  upiId?: string | null
}

export interface PartnerDocumentReview {
  status: 'Verified' | 'Rejected'
  expiresAt: string | null
  note: string | null
  reviewedBy: string | null
  reviewedAt: string | null
}

export interface PartnerAppDocumentFile {
  key: string
  fileName: string | null
  /** Firebase Storage object path; preferred over the legacy public download URL. */
  storagePath: string | null
  /** Number typed during onboarding (Aadhaar, PAN, licence, registration, or any newer key). */
  documentNumber: string | null
  downloadUrl: string | null
  uploadedAt: string | null
  review: PartnerDocumentReview | null
}

export interface PartnerAppDocument {
  id: string
  files: PartnerAppDocumentFile[]
  updatedAt: string | null
  syncedAt: string
}

/** Read-only training progress synced from delivery_app's training_progress collection. */
export interface PartnerTraining {
  id: string
  completed: number
  total: number
  updatedAt: string | null
  syncedAt: string
}

export interface LiveOrderSnapshot {
  id: string
  displayId: string
  partnerUid: string
  partnerName: string
  nativeStatus: string
  /** The offer was withdrawn after Remove partner; the delivery is Unassigned. */
  withdrawn: boolean
  category: 'Grocery' | 'Restaurant'
  pickup: { name: string; address: string; latitude: number; longitude: number }
  destination: { name: string; address: string; latitude: number; longitude: number }
  distanceKm: number
  etaMinutes: number
  earnings: number
  itemCount: number
  paymentMode: 'Prepaid' | 'Cash on delivery' | 'UPI'
  /** Customer Firebase Auth UID for delivery chat, when the ordering app sent one. */
  customerUid?: string | null
  note: string | null
  /** Legacy admin-issued code when an older live document still carries one. */
  dropOtp: string | null
  /** Buyer-app completion code when a delivery document carries one. */
  buyerOtp: string | null
  /** Absolute offer deadline on the shared delivery document. */
  expiresAt: string | null
  batchId?: string | null
  batchSize?: number | null
  batchSequence?: number | null
  pickupPincode?: string | null
  dropPincode?: string | null
  requestedAt: string | null
  acceptedAt: string | null
  completedAt: string | null
  updatedAt: string | null
  cancellationReason: string | null
  events: Array<{ status: string; at: string }>
  rejected: boolean
}

export interface Assignment {
  id: string
  deliveryId: string
  partnerId: string
  assignedAt: string
  assignedBy: string
  status: 'Active' | 'Released' | 'Completed'
  releasedAt: string | null
  releaseReason: string | null
  attempt: number
  /** Legacy admin-issued code; new assignments leave this null. */
  dropOtp: string | null
}

export interface AssignmentOffer {
  id: string
  deliveryId: string
  partnerId: string
  status: OfferStatus
  createdAt: string
  expiresAt: string
  respondedAt: string | null
  attempt: number
  note: string | null
  stateHistory: Array<{ status: OfferStatus; at: string }>
}

export interface PartnerHistoryEntry {
  id: string
  partnerId: string
  type: string
  description: string
  at: string
  actor: string
  relatedDeliveryId: string | null
}

export interface NotificationRecord {
  id: string
  category: NotificationCategory
  title: string
  message: string
  createdAt: string
  readAt: string | null
  relatedPath: string
  relatedRecordId: string
}

export interface AuditLogEntry {
  id: string
  eventType: AuditEventType
  operator: string
  operatorRole: AdminRole
  targetType: 'Delivery' | 'Partner' | 'Document' | 'Offer' | 'Application' | 'Batch' | 'Settings' | 'Admin user' | 'Local data'
  targetId: string
  previousValue: string
  newValue: string
  timestamp: string
  reason: string
  /** Structured profile change used to publish the exact values to delivery_app. */
  partnerDetails?: PartnerDetailsUpdate
}

export interface AdminUser {
  id: string
  name: string
  email: string
  role: AdminRole
  title: string
  maskedPhone: string
  /** Console pages this account may open. Main administrators have every section. */
  sections: AdminSection[]
  /** Actions this account may perform. Main administrators have every permission. */
  permissions: Permission[]
  /** False when the signed-in Firebase or demo email has no active directory record. */
  provisioned: boolean
}

export interface AdminAccount {
  id: string
  name: string
  email: string
  role: AdminRole
  title: string
  maskedPhone: string
  sections: AdminSection[]
  permissions: Permission[]
  active: boolean
  createdAt: string
  lastSignedInAt: string | null
}

export interface OperationsSettings {
  offerTimeoutMinutes: number
  maxAssignmentAttempts: number
  delayThresholdMinutes: number
  fallbackEnabled: boolean
  fallbackBehavior: 'Next eligible partner' | 'Return to dispatch queue' | 'Notify operations manager'
  requireVerifiedDocuments: boolean
  requireAvailability: boolean
  requireServiceAreaMatch: boolean
  enforceVehicleCompatibility: boolean
  requiredDocuments: DocumentType[]
  notifications: Record<NotificationCategory, boolean>
}

export interface OperationsState {
  schemaVersion: 3
  deliveries: Delivery[]
  partners: Partner[]
  applications: PartnerApplication[]
  partnerApp: PartnerAppConfig
  partnerAppRecords: PartnerAppRecord[]
  partnerAppTickets: PartnerAppTicket[]
  partnerAppDocuments: PartnerAppDocument[]
  partnerAppTraining: PartnerTraining[]
  documents: PartnerDocument[]
  assignments: Assignment[]
  offers: AssignmentOffer[]
  batches: DeliveryBatch[]
  partnerHistory: PartnerHistoryEntry[]
  notifications: NotificationRecord[]
  auditLogs: AuditLogEntry[]
  admins: AdminAccount[]
  user: AdminUser
  settings: OperationsSettings
}

export type Permission = 'read' | 'assignment' | 'delivery-management' | 'partner-management' | 'document-review' | 'application-review' | 'settings' | 'admin'


