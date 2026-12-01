import type { PartnerAppWriteIntent } from './partnerAppIntent.ts'

const STORAGE_KEY = 'picdrop-partner-write-queue-v1'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isIntent(value: unknown): value is PartnerAppWriteIntent {
  return isRecord(value)
    && typeof value.kind === 'string'
    && typeof value.targetType === 'string'
    && typeof value.targetId === 'string'
    && typeof value.partnerAppUid === 'string'
    && typeof value.at === 'string'
}

/** Durable retry queue for writes that failed against delivery_app. */
export function loadPartnerWriteQueue(): PartnerAppWriteIntent[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isIntent) : []
  } catch {
    return []
  }
}

export function savePartnerWriteQueue(intents: PartnerAppWriteIntent[]) {
  if (typeof window === 'undefined') return
  try {
    if (!intents.length) {
      window.localStorage.removeItem(STORAGE_KEY)
      return
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(intents))
  } catch {
    // The in-memory queue still retries during this page view.
  }
}

export function clearPartnerWriteQueue() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
