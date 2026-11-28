import { useState } from 'react'
import type { PartnerAppConfig, PartnerAppDocumentFile } from '../domain/model'
import { fetchPartnerStorageFile, readPartnerAppToken } from '../services/partnerApp'
import { safeExternalUrl } from '../utils/url'
import { Button, Icon } from './ui'

/**
 * Prefers the Storage object path and downloads it with the signed-in
 * administrator's Firebase token. Legacy public URLs are only a fallback.
 */
export function SecureDocumentLink({
  file,
  config,
  label = 'Open file',
}: {
  file: PartnerAppDocumentFile
  config: PartnerAppConfig
  label?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canOpen = Boolean(file.storagePath || file.downloadUrl)

  async function openFile() {
    if (!canOpen) return
    setBusy(true)
    setError('')
    try {
      if (file.storagePath) {
        const blob = await fetchPartnerStorageFile(config, readPartnerAppToken(), file.storagePath)
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.target = '_blank'
        anchor.rel = 'noopener noreferrer'
        anchor.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      } else {
        const url = safeExternalUrl(file.downloadUrl)
        if (!url) throw new Error('The stored file link is not a valid web address.')
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The document could not be opened.')
    } finally {
      setBusy(false)
    }
  }

  return <span className="secure-file-link">
    <Button size="small" variant="quiet" onClick={() => { void openFile() }} disabled={!canOpen || busy} title={error || undefined}>
      <Icon name={file.storagePath ? 'lock' : 'external'} size={13} />{busy ? 'Opening…' : label}
    </Button>
    {error && <small className="text-danger" role="alert">{error}</small>}
  </span>
}
