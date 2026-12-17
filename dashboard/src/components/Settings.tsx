import { useCallback, useRef, useState, useEffect } from 'react'
import { useSettingsStore, SETTINGS_DEFAULTS } from '../stores/settingsStore'
import type { FpsLimit, InputChartFps, SpeedUnit, TempUnit, PressureUnit, FuelUnit, ClockFormat, DamageDetail, WeatherDetail, TrackMapDetail, BattleMode, BattleValueMode, StandingsClassFilter, StandingsGapMode } from '../stores/settingsStore'
import { colors, fonts } from '../styles/theme'
import { bridgeHttpBase } from '../utils/bridge'
import { useWakeLockStatus } from '../hooks/useWakeLock'
import { useTelemetryStore } from '../stores/telemetryStore'
import { fmtLap } from '../utils/lapFormat'
import { useSpotifyStore } from '../stores/spotifyStore'
import { useDiscordStore, type MicPreset, type SoundDevice, type SoundPreset, type SoundSwitches } from '../stores/discordStore'
import { findDevice } from '../utils/soundSwitch'

interface Props {
  open: boolean
  onClose: () => void
}

// ---------------------------------------------------------------------------
// Track Maps helpers
// ---------------------------------------------------------------------------

const TRACK_STORAGE_PREFIX = 'lmu-trackmap-'

interface SavedTrackInfo {
  storageKey: string
  trackName:  string
  pointCount: number
  complete:   boolean
}

function getSavedTracks(): SavedTrackInfo[] {
  const tracks: SavedTrackInfo[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(TRACK_STORAGE_PREFIX)) continue
    try {
      const data = JSON.parse(localStorage.getItem(key) ?? '')
      tracks.push({
        storageKey: key,
        trackName:  data.trackName ?? key.replace(TRACK_STORAGE_PREFIX, ''),
        pointCount: data.points?.length ?? 0,
        complete:   data.complete ?? false,
      })
    } catch {
      tracks.push({
        storageKey: key,
        trackName:  key.replace(TRACK_STORAGE_PREFIX, ''),
        pointCount: 0,
        complete:   false,
      })
    }
  }
  return tracks.sort((a, b) => a.trackName.localeCompare(b.trackName))
}

export default function Settings({ open, onClose }: Props) {
  const s = useSettingsStore()
  const trackName = useTelemetryStore((st) => st.session.track_name)
  const trackBest = useTelemetryStore((st) => st.session.historical_best_lap)
  const wakeLock = useWakeLockStatus((w) => w.status)
  const importRef = useRef<HTMLInputElement>(null)

  // Track Maps
  const [savedTracks, setSavedTracks] = useState<SavedTrackInfo[]>([])

  useEffect(() => {
    if (open) setSavedTracks(getSavedTracks())
  }, [open])

  // Port "Save & Restart" state
  const [portInput, setPortInput] = useState<string>(() => s.wsPort > 0 ? String(s.wsPort) : '')
  const [portBusy, setPortBusy] = useState(false)
  const [portStatus, setPortStatus] = useState<string | null>(null)

  useEffect(() => {
    // Sync portInput if external wsPort changes (e.g. importSettings)
    setPortInput(s.wsPort > 0 ? String(s.wsPort) : '')
  }, [s.wsPort])

  async function saveAndRestart() {
    const newPort = portInput === '' ? 0 : parseInt(portInput, 10)
    if (portInput !== '' && (isNaN(newPort) || newPort < 1024 || newPort > 65535)) {
      setPortStatus('Port must be between 1024 and 65535.')
      return
    }
    const targetPort = newPort > 0 ? newPort : parseInt(window.location.port || '9000', 10)
    setPortBusy(true)
    setPortStatus(null)
    try {
      const res = await fetch(`${bridgeHttpBase()}/api/set-port`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: targetPort }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      // Keep wsPort at 0 (auto) — frontend follows the URL port.
      s.update({ wsPort: 0 })
      const url = new URL(window.location.href)
      url.port = String(targetPort)
      setTimeout(() => { window.location.href = url.toString() }, 1500)
      setPortStatus('Restarting…')
    } catch (e) {
      setPortStatus(`Error: ${e instanceof Error ? e.message : String(e)}`)
      setPortBusy(false)
    }
  }

  if (!open) return null

  function handleDeleteTrack(storageKey: string) {
    localStorage.removeItem(storageKey)
    setSavedTracks(getSavedTracks())
  }

  function handleCancel() {
    onClose()
  }

  // ---- General settings helpers ----
  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      const ok = s.importSettings(text)
      if (!ok) alert('Invalid settings file.')
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  function handleExport() {
    const json = s.exportSettings()
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'lmu-settings.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={handleCancel}
        style={{
          position: 'fixed', inset: 0,
          background: 'rgba(0,0,0,0.5)',
          zIndex: 100,
        }}
      />

      {/* Panel */}
      <div style={{
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        width: 480,
        background: '#1a1a1a',
        borderLeft: `1px solid ${colors.border}`,
        zIndex: 101,
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
      }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 16px',
          borderBottom: `1px solid ${colors.border}`,
          flexShrink: 0,
        }}>
          <span style={{ fontFamily: fonts.heading, fontSize: 30, fontWeight: 700, color: colors.primary, letterSpacing: 2 }}>
            SETTINGS
          </span>
          <button onClick={handleCancel} style={btnStyle}>✕</button>
        </div>

        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 20 }}>

          {/* Units */}
          <Section title="Units">
            <Row label="Speed">
              <SegmentControl
                value={s.speedUnit}
                options={[{ value: 'kmh', label: 'km/h' }, { value: 'mph', label: 'mph' }] as { value: SpeedUnit; label: string }[]}
                onChange={(v) => s.update({ speedUnit: v as SpeedUnit })}
              />
            </Row>
            <Row label="Temperature">
              <SegmentControl
                value={s.tempUnit}
                options={[{ value: 'celsius', label: '°C' }, { value: 'fahrenheit', label: '°F' }] as { value: TempUnit; label: string }[]}
                onChange={(v) => s.update({ tempUnit: v as TempUnit })}
              />
            </Row>
            <Row label="Pressure">
              <SegmentControl
                value={s.pressureUnit}
                options={[{ value: 'bar', label: 'bar' }, { value: 'psi', label: 'psi' }] as { value: PressureUnit; label: string }[]}
                onChange={(v) => s.update({ pressureUnit: v as PressureUnit })}
              />
            </Row>
            <Row label="Fuel">
              <SegmentControl
                value={s.fuelUnit}
                options={[{ value: 'liters', label: 'L' }, { value: 'gallons', label: 'gal' }] as { value: FuelUnit; label: string }[]}
                onChange={(v) => s.update({ fuelUnit: v as FuelUnit })}
              />
            </Row>
            <Row label="Lap Reserve">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="number"
                  value={s.lapReserve}
                  min={0}
                  max={5}
                  step={0.25}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (!isNaN(v) && v >= 0 && v <= 5) s.update({ lapReserve: v })
                  }}
                  style={{ ...inputStyle, width: 70 }}
                />
                <span style={{ fontFamily: fonts.body, fontSize: 15, color: colors.textMuted }}>laps</span>
              </div>
            </Row>
            {/* Until the session has a lap time, lap estimates use the best lap ever driven at this track in this class */}
            <Row label="Use Track Best Lap">
              <SegmentControl
                value={s.useHistoricalBestLap ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ useHistoricalBestLap: v === 'on' })}
              />
            </Row>
            {trackName && (
              <div style={{ fontFamily: fonts.body, fontSize: 14, color: colors.textMuted, marginTop: -4 }}>
                {trackBest !== null
                  ? `Track best for this car class at ${trackName}: ${fmtLap(trackBest)}`
                  : `No earlier laps found for this car class at ${trackName}.`}
              </div>
            )}
          </Section>

          {/* Connection */}
          <Section title="Connection">
            <Row label="Bridge Host">
              <input
                type="text"
                value={s.wsHost}
                placeholder={`auto (${window.location.hostname})`}
                onChange={(e) => s.update({ wsHost: e.target.value })}
                style={inputStyle}
              />
            </Row>
            <Row label="Bridge Port">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="number"
                  value={portInput}
                  min={1024}
                  max={65535}
                  placeholder="auto"
                  onChange={(e) => { setPortInput(e.target.value); setPortStatus(null) }}
                  style={{ ...inputStyle, width: 80 }}
                  disabled={portBusy}
                />
                <button
                  onClick={saveAndRestart}
                  disabled={portBusy}
                  style={{
                    ...btnStyle,
                    background: portBusy ? colors.border : colors.primary,
                    color: portBusy ? colors.textMuted : '#000',
                    fontFamily: fonts.body,
                    fontSize: 13,
                    padding: '4px 10px',
                    cursor: portBusy ? 'not-allowed' : 'pointer',
                    borderRadius: 4,
                    border: 'none',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {portBusy ? 'Restarting…' : 'Save & Restart'}
                </button>
              </div>
              {portStatus && (
                <p style={{
                  fontFamily: fonts.body,
                  fontSize: 13,
                  color: portStatus.startsWith('Error') ? '#f87171' : colors.textMuted,
                  margin: '4px 0 0',
                }}>
                  {portStatus}
                </p>
              )}
            </Row>
            <p style={{ fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: 0 }}>
              Leave port empty to auto-follow the bridge URL. "Save & Restart" writes the port to the bridge config and restarts.
            </p>
          </Section>

          {/* Theme */}
          <Section title="Theme">
            <Row label="Primary color">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="color"
                  value={s.primaryColor}
                  onChange={(e) => s.update({ primaryColor: e.target.value })}
                  style={{ width: 36, height: 28, border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}
                />
                <span style={{ fontFamily: fonts.mono, fontSize: 16, color: colors.textMuted }}>{s.primaryColor}</span>
              </div>
            </Row>
            <Row label="Accent color">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="color"
                  value={s.accentColor}
                  onChange={(e) => s.update({ accentColor: e.target.value })}
                  style={{ width: 36, height: 28, border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}
                />
                <span style={{ fontFamily: fonts.mono, fontSize: 16, color: colors.textMuted }}>{s.accentColor}</span>
              </div>
            </Row>
          </Section>

          {/* Screen (this browser only) */}
          <Section title="Screen">
            <Row label="Keep Screen On">
              <SegmentControl
                value={s.keepScreenOn ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ keepScreenOn: v === 'on' })}
              />
            </Row>
            <p style={{ fontFamily: fonts.body, fontSize: 15, color: wakeLock === 'active' || wakeLock === 'off' ? colors.textMuted : colors.accent, margin: 0 }}>
              {wakeLock === 'active' ? 'The screen stays on while the dashboard is open.'
                : wakeLock === 'off' ? 'The screen follows this device\'s normal timeout.'
                : wakeLock === 'failed' ? 'This browser or device refused to keep the screen on (battery saver?).'
                : `Not allowed on this address. In Chrome, add ${window.location.origin} to chrome://flags, "Insecure origins treated as secure".`}
            </p>
          </Section>

          <SpotifySection />

          <DiscordSection />

          <SoundSwitchSection />

          {/* Performance */}
          <Section title="Performance">
            <Row label="FPS Limit">
              <SegmentControl
                value={String(s.fpsLimit)}
                options={[
                  { value: '0', label: 'Unlocked' },
                  { value: '60', label: '60' },
                  { value: '30', label: '30' },
                ]}
                onChange={(v) => s.update({ fpsLimit: Number(v) as FpsLimit })}
              />
            </Row>
            <p style={{ fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: 0 }}>
              How often the track map cars and the input chart are redrawn. 60 is smooth and light;
              30 saves only a little more. Unlocked follows the monitor, which can be 144+ times a second.
            </p>
            <Row label="Input Chart FPS">
              <SegmentControl
                value={String(s.inputChartFps)}
                options={[
                  { value: '60', label: '60' },
                  { value: '30', label: '30' },
                  { value: '15', label: '15' },
                ]}
                onChange={(v) => s.update({ inputChartFps: Number(v) as InputChartFps })}
              />
            </Row>
          </Section>

          {/* Time Widget */}
          <Section title="Time Widget">
            <Row label="Computer Time">
              <SegmentControl
                value={s.timeWidgetShowComputerTime ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ timeWidgetShowComputerTime: v === 'on' })}
              />
            </Row>
            <Row label="Clock Format">
              <SegmentControl
                value={s.timeWidgetClockFormat}
                options={[{ value: '24h', label: '24h' }, { value: '12h', label: '12h' }] as { value: ClockFormat; label: string }[]}
                onChange={(v) => s.update({ timeWidgetClockFormat: v as ClockFormat })}
              />
            </Row>
            <Row label="Session Elapsed">
              <SegmentControl
                value={s.timeWidgetShowSessionElapsed ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ timeWidgetShowSessionElapsed: v === 'on' })}
              />
            </Row>
            <Row label="Time Remaining">
              <SegmentControl
                value={s.timeWidgetShowTimeRemaining ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ timeWidgetShowTimeRemaining: v === 'on' })}
              />
            </Row>
            <Row label="Current Lap Time">
              <SegmentControl
                value={s.timeWidgetShowCurrentLap ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ timeWidgetShowCurrentLap: v === 'on' })}
              />
            </Row>
          </Section>

          {/* Weather Widget */}
          <Section title="Weather Widget">
            <Row label="Detail Level">
              <SegmentControl
                value={s.weatherDetail}
                options={[
                  { value: 'compact', label: 'Compact' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'full', label: 'Full' },
                ] as { value: WeatherDetail; label: string }[]}
                onChange={(v) => s.update({ weatherDetail: v as WeatherDetail })}
              />
            </Row>
          </Section>

          {/* Damage Widget */}
          <Section title="Damage Widget">
            <Row label="Detail Level">
              <SegmentControl
                value={s.damageDetail}
                options={[
                  { value: 'compact', label: 'Compact' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'full', label: 'Full' },
                ] as { value: DamageDetail; label: string }[]}
                onChange={(v) => s.update({ damageDetail: v as DamageDetail })}
              />
            </Row>
          </Section>

          {/* Track Map Widget */}
          <Section title="Track Map Widget">
            <Row label="Detail Level">
              <SegmentControl
                value={s.trackMapDetail}
                options={[
                  { value: 'compact', label: 'Compact' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'full', label: 'Full' },
                ] as { value: TrackMapDetail; label: string }[]}
                onChange={(v) => s.update({ trackMapDetail: v as TrackMapDetail })}
              />
            </Row>
          </Section>

          {/* Standings Widget */}
          <Section title="Standings Widget">
            <Row label="Classes Shown">
              <SegmentControl
                value={s.standingsClassFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'own', label: 'My Class' },
                ] as { value: StandingsClassFilter; label: string }[]}
                onChange={(v) => s.update({ standingsClassFilter: v as StandingsClassFilter })}
              />
            </Row>
            <Row label="Gap To">
              <SegmentControl
                value={s.standingsGapMode}
                options={[
                  { value: 'overall', label: 'Leader' },
                  { value: 'class', label: 'Class Leader' },
                ] as { value: StandingsGapMode; label: string }[]}
                onChange={(v) => s.update({ standingsGapMode: v as StandingsGapMode })}
              />
            </Row>
            <Row label="Compound">
              <SegmentControl
                value={s.standingsShowCompound ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ standingsShowCompound: v === 'on' })}
              />
            </Row>
            <Row label="Car Type">
              <SegmentControl
                value={s.standingsShowCarType ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ standingsShowCarType: v === 'on' })}
              />
            </Row>
            <Row label="Virtual Energy">
              <SegmentControl
                value={s.standingsShowVE ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ standingsShowVE: v === 'on' })}
              />
            </Row>
            <Row label="Damage">
              <SegmentControl
                value={s.standingsShowDamage ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ standingsShowDamage: v === 'on' })}
              />
            </Row>
          </Section>

          {/* Proximity Widget (Battle / Relative) */}
          <Section title="Proximity Widget">
            <Row label="Mode">
              <SegmentControl
                value={s.battleMode}
                options={[
                  { value: 'battle', label: 'Battle' },
                  { value: 'relative', label: 'Relative' },
                ] as { value: BattleMode; label: string }[]}
                onChange={(v) => s.update({ battleMode: v as BattleMode })}
              />
            </Row>
            <Row label="Times">
              <SegmentControl
                value={s.battleValueMode}
                options={[
                  { value: 'absolute', label: 'Absolute' },
                  { value: 'delta', label: 'Δ Player' },
                ] as { value: BattleValueMode; label: string }[]}
                onChange={(v) => s.update({ battleValueMode: v as BattleValueMode })}
              />
            </Row>
            <Row label="Drivers ± Player">
              <SegmentControl
                value={String(s.battleCount)}
                options={[{ value: '1', label: '1' }, { value: '2', label: '2' }, { value: '3', label: '3' }]}
                onChange={(v) => s.update({ battleCount: Number(v) })}
              />
            </Row>
            <Row label="Position & No.">
              <SegmentControl
                value={s.battleShowPosName ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ battleShowPosName: v === 'on' })}
              />
            </Row>
            <Row label="Sector Times">
              <SegmentControl
                value={s.battleShowSectors ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ battleShowSectors: v === 'on' })}
              />
            </Row>
            <Row label="Best & Last Lap">
              <SegmentControl
                value={s.battleShowLaps ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ battleShowLaps: v === 'on' })}
              />
            </Row>
            <Row label="Gap">
              <SegmentControl
                value={s.battleShowGap ? 'on' : 'off'}
                options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
                onChange={(v) => s.update({ battleShowGap: v === 'on' })}
              />
            </Row>
          </Section>

          {/* Post Race Results */}
          <Section title="Post Race Results">
            <Row label="Results Folder">
              <input
                type="text"
                value={s.resultsPath}
                placeholder="Default (Steam install)"
                onChange={(e) => s.update({ resultsPath: e.target.value })}
                style={{ ...inputStyle, width: 280, fontSize: 13 }}
                title="Leave empty to use the default LMU Steam path"
              />
            </Row>
            <p style={{ fontFamily: fonts.body, fontSize: 14, color: colors.textMuted, margin: 0, lineHeight: 1.5 }}>
              Custom path to your LMU results folder.<br />
              Example: <span style={{ fontFamily: fonts.mono }}>D:\LMU\UserData\Log\Results</span>
            </p>
          </Section>

          {/* Track Maps */}
          <Section title="Track Maps">
            {savedTracks.length === 0 ? (
              <p style={{ fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, margin: 0, lineHeight: 1.5 }}>
                No track outlines recorded yet.<br />
                Drive a lap on any track to create one automatically.
              </p>
            ) : (
              <div style={{
                background: '#141414',
                border: `1px solid ${colors.border}`,
                borderRadius: 4,
                overflow: 'hidden',
              }}>
                {savedTracks.map((t, i) => (
                  <TrackRow
                    key={t.storageKey}
                    track={t}
                    last={i === savedTracks.length - 1}
                    onDelete={() => handleDeleteTrack(t.storageKey)}
                  />
                ))}
              </div>
            )}
            <p style={{ fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: '4px 0 0', lineHeight: 1.5 }}>
              Track outlines are recorded automatically while driving.<br />
              Delete one to re-record it on the next session.
            </p>
          </Section>

          {/* Export / Import */}
          <Section title="Backup">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <ActionBtn onClick={handleExport}>Export JSON</ActionBtn>
              <ActionBtn onClick={() => importRef.current?.click()}>Import JSON</ActionBtn>
              <input
                ref={importRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                style={{ display: 'none' }}
              />
            </div>
          </Section>

          {/* Reset */}
          <div style={{ borderTop: `1px solid ${colors.border}`, paddingTop: 16 }}>
            <ActionBtn
              onClick={() => { if (confirm('Reset all settings to defaults?')) s.reset() }}
              danger
            >
              Reset to Defaults
            </ActionBtn>
          </div>
        </div>
      </div>

    </>
  )
}

// ---------- Spotify ----------

/** One-time Spotify setup. The login itself opens in the browser on the PC. */
function SpotifySection() {
  const state = useSpotifyStore((s) => s.state)
  const send = useSpotifyStore((s) => s.send)
  const [clientId, setClientId] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => { send({ command: 'spotify_get' }) }, [send])
  useEffect(() => { if (state?.client_id) setClientId(state.client_id) }, [state?.client_id])

  // Check for the login finishing on the PC while this section is open.
  const waitingForLogin = !!state?.setup && !state.connected
  useEffect(() => {
    if (!waitingForLogin) return
    const id = setInterval(() => send({ command: 'spotify_get' }), 3000)
    return () => clearInterval(id)
  }, [waitingForLogin, send])

  const redirect = state?.redirect_uri ?? ''
  const copy = () => {
    navigator.clipboard?.writeText(redirect).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {})
  }
  const text: React.CSSProperties = { fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: 0, lineHeight: 1.45 }
  const button = (primary: boolean): React.CSSProperties => ({
    background: primary ? colors.primary : colors.border,
    color: primary ? '#000' : colors.text,
    fontFamily: fonts.body,
    fontSize: 15,
    padding: '6px 14px',
    border: 'none',
    borderRadius: 4,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  })

  return (
    <Section title="Spotify">
      {!state ? (
        <p style={text}>Asking the bridge…</p>
      ) : state.connected ? (
        <Row label={`Connected${state.user ? ` as ${state.user}` : ''}`}>
          <button onClick={() => send({ command: 'spotify_disconnect' })} style={button(false)}>Disconnect</button>
        </Row>
      ) : (
        <>
          <p style={text}>
            Control Spotify on the PC from the music button on the Car Dash. Needs Spotify Premium. Once only:
          </p>
          <p style={text}>
            1. On <span style={{ color: colors.text }}>developer.spotify.com/dashboard</span>, create an app. Tick
            “Web API” and add this Redirect URI:
          </p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {/* Plain text, not an input: it wraps, so the whole address is always visible. */}
            <span style={{
              ...inputStyle, flex: 1, width: 'auto', fontSize: 16, color: colors.primary,
              wordBreak: 'break-all', userSelect: 'all',
            }}>
              {redirect}
            </span>
            {navigator.clipboard && (
              <button onClick={copy} style={button(false)}>{copied ? 'Copied' : 'Copy'}</button>
            )}
          </div>
          <p style={text}>2. Paste the app’s Client ID here:</p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Client ID"
              style={{ ...inputStyle, flex: 1, width: 'auto' }}
            />
            <button
              onClick={() => send({ command: 'spotify_setup', client_id: clientId.trim() })}
              disabled={!clientId.trim() || clientId.trim() === state.client_id}
              style={{ ...button(false), opacity: !clientId.trim() || clientId.trim() === state.client_id ? 0.5 : 1 }}
            >
              Save
            </button>
          </div>
          <p style={text}>3. Connect, then log in to Spotify in the browser that opens on the PC.</p>
          <div>
            <button
              onClick={() => send({ command: 'spotify_connect' })}
              disabled={!state.setup}
              style={{ ...button(true), opacity: state.setup ? 1 : 0.5 }}
            >
              Connect
            </button>
          </div>
        </>
      )}
      {state?.error && <p style={{ ...text, color: colors.accent }}>{state.error}</p>}
    </Section>
  )
}

// ---------- Discord ----------

/** One-time Discord setup. "Authorize" then shows in the Discord app on the PC. */
function DiscordSection() {
  const state = useDiscordStore((s) => s.state)
  const send = useDiscordStore((s) => s.send)
  // What you typed; until then the saved Client ID.
  const [typedId, setClientId] = useState<string | null>(null)
  const clientId = typedId ?? state?.client_id ?? ''
  const [secret, setSecret] = useState('')

  useEffect(() => { send({ command: 'discord_get' }) }, [send])

  // Check for "Authorize" being clicked in Discord while this section is open.
  const waiting = !!state?.authorizing || (!!state?.setup && !state.connected)
  useEffect(() => {
    if (!waiting) return
    const id = setInterval(() => send({ command: 'discord_get' }), 3000)
    return () => clearInterval(id)
  }, [waiting, send])

  const text: React.CSSProperties = { fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: 0, lineHeight: 1.45 }
  const button = (primary: boolean): React.CSSProperties => ({
    background: primary ? colors.primary : colors.border,
    color: primary ? '#000' : colors.text,
    fontFamily: fonts.body,
    fontSize: 15,
    padding: '6px 14px',
    border: 'none',
    borderRadius: 4,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  })
  const canSave = !!clientId.trim() && (clientId.trim() !== state?.client_id || !!secret.trim())

  return (
    <Section title="Discord">
      {!state ? (
        <p style={text}>Asking the bridge…</p>
      ) : state.connected ? (
        <Row label={`Connected${state.user ? ` as ${state.user}` : ''}`}>
          <button onClick={() => send({ command: 'discord_disconnect' })} style={button(false)}>Disconnect</button>
        </Row>
      ) : (
        <>
          <p style={text}>
            Mute, deafen and join voice chats from the headset button on the Car Dash. Once only:
          </p>
          <p style={text}>
            1. On <span style={{ color: colors.text }}>discord.com/developers/applications</span>, create an
            application. Under OAuth2, add this Redirect:
          </p>
          <span style={{ ...inputStyle, width: 'auto', fontSize: 16, color: colors.primary, userSelect: 'all' }}>
            {state.redirect_uri}
          </span>
          <p style={text}>2. Paste its Client ID and Client Secret (OAuth2 page) here:</p>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID" style={{ ...inputStyle, width: 'auto' }} />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={state.setup ? 'Client Secret (saved)' : 'Client Secret'}
              style={{ ...inputStyle, flex: 1, width: 'auto' }}
            />
            <button
              onClick={() => { send({ command: 'discord_setup', client_id: clientId.trim(), client_secret: secret.trim() }); setSecret('') }}
              disabled={!canSave}
              style={{ ...button(false), opacity: canSave ? 1 : 0.5 }}
            >
              Save
            </button>
          </div>
          <p style={text}>3. Connect, then click Authorize in Discord on the PC.</p>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <button
              onClick={() => send({ command: 'discord_connect' })}
              disabled={!state.setup || state.authorizing}
              style={{ ...button(true), opacity: state.setup && !state.authorizing ? 1 : 0.5 }}
            >
              Connect
            </button>
            {state.authorizing && <span style={text}>Waiting for Authorize in Discord…</span>}
          </div>
        </>
      )}
      {state?.error && <p style={{ ...text, color: colors.accent }}>{state.error}</p>}
    </Section>
  )
}

// ---------- Sound switches ----------

/** Wait this long after the last keystroke before saving on the PC. */
const SWITCH_SAVE_MS = 400
const switchText: React.CSSProperties = { fontFamily: fonts.body, fontSize: 15, color: colors.textMuted, margin: 0, lineHeight: 1.45 }

/** The Voice screen's sound and mic switches. Saved on the PC, so whatever is
 *  set here (on the PC or a tablet) shows on every screen. */
function SoundSwitchSection() {
  const mixer = useDiscordStore((s) => s.mixer)
  const send = useDiscordStore((s) => s.send)
  // What you changed here; until then what the PC has saved.
  const [draft, setDraft] = useState<SoundSwitches | null>(null)
  const pending = useRef<SoundSwitches | null>(null)
  const timer = useRef<number | undefined>(undefined)

  // Ask now and every few seconds, so a device plugged in shows up.
  useEffect(() => {
    send({ command: 'mixer_get' })
    const id = setInterval(() => send({ command: 'mixer_get' }), 3000)
    return () => clearInterval(id)
  }, [send])

  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    if (pending.current) send({ command: 'mixer_switches_set', switches: pending.current })
    pending.current = null
  }, [send])
  // Closing Settings saves what's still waiting.
  useEffect(() => flush, [flush])

  const sw = draft ?? mixer?.switches ?? null
  const devices = mixer?.devices ?? null

  const change = (next: SoundSwitches) => {
    setDraft(next)
    pending.current = next
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(flush, SWITCH_SAVE_MS)
  }

  return (
    <Section title="Sound switches">
      <p style={switchText}>
        Buttons on the Voice screen that move the PC's sound or microphone between two devices, e.g. a
        headset and a speaker. Type a device's name, or part of it ("Arctis"). Saved on the PC, so every
        screen gets them.
      </p>
      {!sw ? (
        <p style={switchText}>Asking the bridge…</p>
      ) : (
        <>
          <Row label="Sound switch"><OnOff on={sw.sound_on} onChange={(on) => change({ ...sw, sound_on: on })} /></Row>
          {sw.sound_on && sw.sound.map((p, i) => {
            const set = (patch: Partial<SoundPreset>) =>
              change({ ...sw, sound: pairWith(sw.sound, i, { ...p, ...patch }) })
            return (
              <ChoiceBox key={i} title={`Choice ${i + 1}`}>
                <SwitchField label="Button name" value={p.label} placeholder={p.main.trim() || 'e.g. Headset'} onChange={(label) => set({ label })} />
                <DeviceField label="Sound" value={p.main} devices={devices} input={false} placeholder="e.g. Arctis Pro Wireless Game" onChange={(main) => set({ main })} />
                <DeviceField label="Calls" value={p.comms} devices={devices} input={false} placeholder="Same as Sound" onChange={(comms) => set({ comms })} />
              </ChoiceBox>
            )
          })}
          <Row label="Mic switch"><OnOff on={sw.mic_on} onChange={(on) => change({ ...sw, mic_on: on })} /></Row>
          {sw.mic_on && sw.mic.map((p, i) => {
            const set = (patch: Partial<MicPreset>) =>
              change({ ...sw, mic: pairWith(sw.mic, i, { ...p, ...patch }) })
            return (
              <ChoiceBox key={i} title={`Choice ${i + 1}`}>
                <SwitchField label="Button name" value={p.label} placeholder={p.device.trim() || 'e.g. Headset'} onChange={(label) => set({ label })} />
                <DeviceField label="Microphone" value={p.device} devices={devices} input placeholder="e.g. Fifine" onChange={(device) => set({ device })} />
              </ChoiceBox>
            )
          })}
          {/* Suggestions for the device fields: what the PC has now. */}
          <datalist id="pitwall-sound-outputs">
            {devices?.filter((d) => !d.input).map((d) => <option key={d.id} value={d.name} />)}
          </datalist>
          <datalist id="pitwall-sound-mics">
            {devices?.filter((d) => d.input).map((d) => <option key={d.id} value={d.name} />)}
          </datalist>
        </>
      )}
      {mixer?.error && <p style={{ ...switchText, color: colors.accent }}>{mixer.error}</p>}
    </Section>
  )
}

function OnOff({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <SegmentControl
      value={on ? 'on' : 'off'}
      options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
      onChange={(v) => onChange(v === 'on')}
    />
  )
}

/** The pair with item `i` replaced. */
function pairWith<T>(pair: [T, T], i: number, item: T): [T, T] {
  return i === 0 ? [item, pair[1]] : [pair[0], item]
}

function ChoiceBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ border: `1px solid ${colors.border}`, borderRadius: 6, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontFamily: fonts.body, fontSize: 14, letterSpacing: 1, color: colors.textMuted }}>{title.toUpperCase()}</span>
      {children}
    </div>
  )
}

function SwitchField({ label, value, placeholder, onChange, list }: {
  label: string; value: string; placeholder: string; onChange: (v: string) => void; list?: string
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ fontFamily: fonts.body, fontSize: 16, color: colors.text, width: 104, flexShrink: 0 }}>{label}</span>
      <input
        value={value}
        list={list}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...inputStyle, fontFamily: fonts.body, fontSize: 16, flex: 1, minWidth: 0, width: 'auto' }}
      />
    </div>
  )
}

/** A device name field, with which PC device it matches underneath. */
function DeviceField({ label, value, devices, input, placeholder, onChange }: {
  label: string; value: string; devices: SoundDevice[] | null; input: boolean; placeholder: string; onChange: (v: string) => void
}) {
  const found = devices && value.trim() ? findDevice(devices, value, input) : null
  return (
    <>
      <SwitchField label={label} value={value} placeholder={placeholder} onChange={onChange}
        list={input ? 'pitwall-sound-mics' : 'pitwall-sound-outputs'} />
      {devices && value.trim() && (
        <span style={{ ...switchText, fontSize: 14, marginLeft: 112, color: found ? colors.textMuted : colors.accent }}>
          {found ? `✓ ${found.name}` : 'Not found on the PC'}
        </span>
      )}
    </>
  )
}

// ---------- helpers ----------

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{
        fontFamily: fonts.body,
        fontSize: 15,
        letterSpacing: 2,
        color: colors.textMuted,
        textTransform: 'uppercase',
        marginBottom: 8,
        borderBottom: `1px solid ${colors.border}`,
        paddingBottom: 4,
      }}>
        {title}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {children}
      </div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span style={{ fontFamily: fonts.body, fontSize: 18, color: colors.text, flexShrink: 0 }}>{label}</span>
      {children}
    </div>
  )
}

function SegmentControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div style={{ display: 'flex', border: `1px solid ${colors.border}`, borderRadius: 4, overflow: 'hidden' }}>
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          style={{
            fontFamily: fonts.body,
            fontSize: 16,
            padding: '4px 12px',
            background: value === opt.value ? `${colors.primary}22` : colors.bgWidget,
            color: value === opt.value ? colors.primary : colors.textMuted,
            border: 'none',
            borderLeft: `1px solid ${colors.border}`,
            cursor: 'pointer',
            fontWeight: value === opt.value ? 600 : 400,
          }}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

function TrackRow({ track, last, onDelete }: { track: SavedTrackInfo; last: boolean; onDelete: () => void }) {
  const [hoverDelete, setHoverDelete] = useState(false)
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '5px 8px',
      borderBottom: last ? 'none' : `1px solid ${colors.border}`,
    }}>
      {/* Track name */}
      <span style={{
        fontFamily: fonts.body,
        fontSize: 16,
        color: colors.text,
        flex: 1,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        {track.trackName}
      </span>

      {/* Point count */}
      <span style={{ fontFamily: fonts.mono, fontSize: 15, color: colors.textMuted, flexShrink: 0 }}>
        {track.pointCount.toLocaleString()} pts
      </span>

      {/* Status icon */}
      <span style={{ fontSize: 18, flexShrink: 0, color: track.complete ? '#22c55e' : colors.textMuted }}
        title={track.complete ? 'Complete' : 'Incomplete'}>
        {track.complete ? '✓' : '…'}
      </span>

      {/* Delete button */}
      <button
        onClick={onDelete}
        onMouseEnter={() => setHoverDelete(true)}
        onMouseLeave={() => setHoverDelete(false)}
        title="Delete outline"
        style={{
          background: 'transparent',
          border: `1px solid ${hoverDelete ? '#ef4444' : colors.border}`,
          color: hoverDelete ? '#ef4444' : colors.textMuted,
          borderRadius: 3,
          cursor: 'pointer',
          padding: '2px 8px',
          fontSize: 20,
          lineHeight: 1,
          flexShrink: 0,
          transition: 'border-color 0.15s, color 0.15s',
        }}
      >
        🗑
      </button>
    </div>
  )
}

function ActionBtn({ onClick, children, danger }: { onClick: () => void; children: React.ReactNode; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      style={{
        fontFamily: fonts.body,
        fontSize: 18,
        padding: '7px 16px',
        background: danger ? '#ef444422' : colors.bgWidget,
        border: `1px solid ${danger ? '#ef4444' : colors.border}`,
        color: danger ? '#ef4444' : colors.text,
        borderRadius: 4,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  )
}

const btnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: colors.textMuted,
  fontSize: 24,
  cursor: 'pointer',
  lineHeight: 1,
  padding: '2px 8px',
}

const inputStyle: React.CSSProperties = {
  background: colors.bgWidget,
  border: `1px solid ${colors.border}`,
  color: colors.text,
  fontFamily: fonts.mono,
  fontSize: 18,
  padding: '4px 8px',
  borderRadius: 3,
  width: 200,
}


// Keep compiler happy
void SETTINGS_DEFAULTS
