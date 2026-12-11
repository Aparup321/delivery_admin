import { useEffect, useMemo, useState } from 'react'
import type { AdminSession, DeliveryBackendClient } from '../services/deliveryBackend'
import { deliveryBackend } from '../services/deliveryBackend'
import { checkDeliveryGatewaySession } from '../services/deliveryGateway'

export type DeliveryGatewayStatus = 'disabled' | 'checking' | 'live' | 'unavailable'

export interface DeliveryGatewayState {
  client: DeliveryBackendClient | null
  status: DeliveryGatewayStatus
  live: boolean
  session: AdminSession | null
  error: string | null
}

/**
 * Feature-detects the gateway from configuration and a successful
 * `GET /v1/admin/session`. A 404 or auth failure leaves every gateway action
 * hidden and the direct delivery_app path active.
 */
export function useDeliveryGateway(): DeliveryGatewayState {
  const client = useMemo(() => deliveryBackend(), [])
  const [status, setStatus] = useState<DeliveryGatewayStatus>(client ? 'checking' : 'disabled')
  const [session, setSession] = useState<AdminSession | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!client) {
      setStatus('disabled')
      setSession(null)
      setError(null)
      return
    }
    let active = true
    setStatus('checking')
    void checkDeliveryGatewaySession(client).then((result) => {
      if (!active) return
      setSession(result.session)
      setError(result.error)
      setStatus(result.live ? 'live' : 'unavailable')
    })
    return () => { active = false }
  }, [client])

  return {
    client,
    status,
    live: status === 'live',
    session,
    error,
  }
}
