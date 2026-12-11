import { useEffect, useMemo, useState } from 'react'
import type { OperationsSettings, OperationsState } from '../domain/model'
import { Button, formatDate, Icon, Panel, PanelHeading } from '../components/ui'
import { PartnerAppSettings } from '../components/PartnerAppSettings'
import { userCan } from '../domain/admin'
import { useOperations } from '../state/OperationsProvider'

const tabs = ['General', 'Partner sync'] as const
type SettingsTab = (typeof tabs)[number]

function tabFrom(initialTab?: string): SettingsTab {
  if (initialTab === 'partner-app' || initialTab === 'partner') return 'Partner sync'

  return 'General'
}

function cloneSettings(settings: OperationsSettings) {
  return structuredClone(settings)
}

export function SettingsPage({ data, initialTab }: { data: OperationsState; initialTab?: string }) {
  const { frame, dispatch, sharedState } = useOperations()
  const [tab, setTab] = useState<SettingsTab>(() => tabFrom(initialTab))
  const [draft, setDraft] = useState(() => cloneSettings(data.settings))

  const settingsSnapshot = JSON.stringify(data.settings)
  const isDirty = useMemo(() => JSON.stringify(draft) !== settingsSnapshot, [draft, settingsSnapshot])
  const canManage = userCan(frame.data.user, 'settings')

  useEffect(() => setDraft(cloneSettings(data.settings)), [settingsSnapshot])
  useEffect(() => {
    const key = 'picdrop-demo-settings-dirty'
    if (isDirty) window.sessionStorage.setItem(key, '1')
    else window.sessionStorage.removeItem(key)
    const warn = (event: BeforeUnloadEvent) => {
      if (!isDirty) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [isDirty])

  function update<K extends keyof OperationsSettings>(key: K, value: OperationsSettings[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  return <div className="page-stack settings-page">
    <div className="settings-layout">
      <Panel className="settings-sidebar">
        <span className="settings-sidebar-label">CONFIGURATION</span>
        {tabs.map((item) => <button key={item} className={tab === item ? 'active' : ''} onClick={() => setTab(item)}>
          <Icon name={item === 'General' ? 'settings' : item === 'Partner sync' ? 'external' : 'refresh'} size={16} />{item}
        </button>)}
        <div className="settings-side-note"><Icon name="info" size={14} />Operations configuration for assignment and partner sync.</div>
      </Panel>

      <Panel className="settings-content">
        <PanelHeading
          title={tab}
          detail={tab === 'General' ? 'Offer rules and fallback behavior.' : 'Partner records load automatically after Firebase sign-in.'}
          action={isDirty && tab === 'General' && <span className="unsaved-indicator"><i />Unsaved changes</span>}
        />

        {tab === 'General' && <>
          <div className="settings-section">
            <div className="settings-section-title"><strong>Assignment offers</strong><span>These settings control offer expiry and local fallback behavior.</span></div>
            <div className="setting-row"><div><strong>Partner accept timer (minutes)</strong><span>Minutes the assigned partner has to accept before the offer expires.</span></div><label className="setting-control"><input aria-label="Partner accept timer in minutes" type="number" min="1" max="60" value={draft.offerTimeoutMinutes} onChange={(event) => update('offerTimeoutMinutes', Number(event.target.value))} disabled={!canManage} /><small>minutes</small></label></div>
            <div className="setting-row"><div><strong>Maximum attempts</strong><span>Offer attempts before the delivery returns to dispatch.</span></div><label className="setting-control"><input aria-label="Maximum assignment attempts" type="number" min="1" max="10" value={draft.maxAssignmentAttempts} onChange={(event) => update('maxAssignmentAttempts', Number(event.target.value))} disabled={!canManage} /><small>attempts</small></label></div>
            <div className="setting-row"><div><strong>Next-partner fallback</strong><span>Allow a timed-out offer to move to the next eligible partner.</span></div><button className={`toggle ${draft.fallbackEnabled ? 'toggle-on' : ''}`} role="switch" aria-checked={draft.fallbackEnabled} aria-label="Enable next partner fallback" disabled={!canManage} onClick={() => update('fallbackEnabled', !draft.fallbackEnabled)}><i /></button></div>
          </div>
          <div className="settings-note"><Icon name="shield" size={15} /><span>Availability, vehicle compatibility, service-area matching, and document checks are enforced when assigning a partner.</span></div>
          <div className={`settings-note ${sharedState.status === 'error' ? 'settings-note-error' : ''}`}>
            <Icon name={sharedState.status === 'error' ? 'alert' : 'info'} size={15} />
            <span>
              <strong>Workflow storage:</strong>{' '}
              {sharedState.status === 'local' ? 'Browser only. Sign in with Firebase to share workflow state across administrators.' : null}
              {sharedState.status === 'loading' ? 'Loading shared state from Firestore…' : null}
              {sharedState.status === 'saving' ? 'Saving workflow state to Firestore…' : null}
              {sharedState.status === 'synced' ? `Shared via Firestore${sharedState.lastSyncedAt ? ` · last saved ${formatDate(sharedState.lastSyncedAt)}` : ''}${sharedState.updatedBy ? ` by ${sharedState.updatedBy}` : ''}.` : null}
              {sharedState.status === 'error' ? sharedState.error : null}
            </span>
          </div>
          <div className="settings-footer"><div><span>{canManage ? isDirty ? 'Changes have not been saved.' : 'Changes are saved to the shared Firestore workflow.' : `${frame.data.user.role} has read-only access.`}</span></div><div><Button onClick={() => setDraft(cloneSettings(data.settings))} disabled={!canManage || !isDirty}>Discard</Button><Button variant="primary" disabled={!canManage || !isDirty} onClick={() => dispatch({ type: 'settings.save', settings: draft })}>Save changes</Button></div></div>
        </>}

        {tab === 'Partner sync' && <div className="settings-section"><PartnerAppSettings /></div>}


      </Panel>
    </div>

  </div>
}
