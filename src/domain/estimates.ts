/**
 * Route estimates the console sends with every assigned delivery so the
 * partner app can show distance, ETA and payout without a routing provider.
 *
 * Distances come from the demo service-area coordinates and are therefore
 * approximations; the payout default is a suggestion the Administrator edits
 * before assigning. Neither value is a billing figure.
 */



function haversineKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) {
  const earthRadiusKm = 6371
  const deltaLatitude = ((b.latitude - a.latitude) * Math.PI) / 180
  const deltaLongitude = ((b.longitude - a.longitude) * Math.PI) / 180
  const latitudeA = (a.latitude * Math.PI) / 180
  const latitudeB = (b.latitude * Math.PI) / 180

  const h =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2) ** 2

  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Distance between two selected map points in km, floored at 1 km and rounded. */
export function coordinateDistanceKm(pickup: { latitude: number; longitude: number }, drop: { latitude: number; longitude: number }): number {
  return Math.max(1, Math.round(haversineKm(pickup, drop) * 10) / 10)
}

/** Distance between two service areas in km, floored at 1 km and rounded. */

/** Road-time estimate for a distance inside the city. */
export function estimateEtaMinutes(distanceKm: number): number {
  return Math.max(8, Math.ceil(distanceKm * 4 + 6))
}

/** Suggested partner payout, rounded to the nearest ₹5. */
export function estimatePartnerEarnings(distanceKm: number): number {
  return Math.round((35 + distanceKm * 12) / 5) * 5
}

/**
 * Four-digit handover code for the buyer. The pilot console issues this code so
 * the Partner App can verify handover before a dedicated Buyer integration
 * exists. It is never an Admin login or delivery OTP.
 */
export function createBuyerHandoverCode(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const values = new Uint32Array(1)
    cryptoApi.getRandomValues(values)
    return String(1000 + (values[0] % 9000))
  }
  return String(1000 + Math.floor(Math.random() * 9000))
}
