import type { BatchRoutePlan, BatchStop, DeliveryLocation } from '../domain/model.ts'

const ROUTE_API_BASE = (import.meta.env?.VITE_ROUTE_API_BASE ?? 'https://router.project-osrm.org').replace(/\/+$/, '')
const CACHE_LIMIT = 20
const cache = new Map<string, BatchRoutePlan | null>()

function routeKey(stops: BatchStop[]) {
  return stops
    .map((stop) => stop.location ? `${stop.location.latitude.toFixed(4)},${stop.location.longitude.toFixed(4)}` : '')
    .join(';')
}

/**
 * Reuses the console's existing OSRM routing base to obtain a road distance and
 * duration for the planned batch sequence. Returns null when the routing
 * service is unavailable; callers keep the Haversine estimate in that case.
 */
export async function fetchBatchRoadRoute(
  stops: BatchStop[],
  fallback: BatchRoutePlan,
  signal?: AbortSignal,
): Promise<BatchRoutePlan | null> {
  const points = stops.map((stop) => stop.location).filter((location): location is DeliveryLocation => Boolean(location))
  if (points.length < 2) return null
  const key = routeKey(stops)
  if (cache.has(key)) return cache.get(key) ?? null

  const coordinates = points.map((point) => `${point.longitude},${point.latitude}`).join(';')
  const url = `${ROUTE_API_BASE}/route/v1/driving/${coordinates}?overview=false&steps=false`
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), 15_000)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) {
      cache.set(key, null)
      return null
    }
    const payload: unknown = await response.json()
    const route = typeof payload === 'object' && payload !== null && 'routes' in payload
      ? (payload as { routes?: Array<{ distance?: unknown; duration?: unknown }> }).routes?.[0]
      : undefined
    if (!route || typeof route.distance !== 'number' || typeof route.duration !== 'number') {
      cache.set(key, null)
      return null
    }
    const plan: BatchRoutePlan = {
      ...fallback,
      totalDistanceKm: Math.round((route.distance / 1000) * 10) / 10,
      totalDurationMinutes: Math.max(0, Math.round(route.duration / 60)),
      provider: 'OSRM',
      calculatedAt: new Date().toISOString(),
    }
    cache.set(key, plan)
    if (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest) cache.delete(oldest)
    }
    return plan
  } catch {
    cache.set(key, null)
    return null
  } finally {
    globalThis.clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
