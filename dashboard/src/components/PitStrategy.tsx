import { useEffect, useState } from 'react'
import { colors, fonts } from '../styles/theme'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useSettingsStore } from '../stores/settingsStore'
import { usePitMenuStore } from '../stores/pitMenuStore'
import { sendBridgeCommand } from '../hooks/useWebSocket'
import { estimateLapTime, veConsumptionPerLap } from '../utils/fuelMath'
import { isRaceSession } from '../utils/session'
import { computeStrategy, raceProgress, type StopPlan } from '../utils/pitStrategy'
import { ROW, findRow, isNoChange, pickOptionAtLeast, stepByValue, tyreLabel, usableCompounds, type PitMenuRow, type PitStopEstimate } from '../utils/pitMenu'

const POLL_MS = 2000

/** Shown at once; the store sends it to LMU, one write at a time. */
function setRows(changes: { name: string; index: number }[]) {
  usePitMenuStore.getState().change(changes)
}

// ── Strategy (what's needed to finish) ───────────────────────────────────────

function useStrategy() {
  const t = useTelemetryStore((s) => s.telemetry)
  const scoring = useTelemetryStore((s) => s.scoring)
  const session = useTelemetryStore((s) => s.session)
  const virtualEnergy = useTelemetryStore((s) => s.electronics.virtual_energy)
  const lmuFuelPerLap = useTelemetryStore((s) => s.vehicleStatus.expected_fuel_per_lap)
  const lmuVePerLap = useTelemetryStore((s) => s.vehicleStatus.expected_ve_per_lap)
  const lapReserve = useSettingsStore((s) => s.lapReserve)
  const historicalBest = useTelemetryStore((s) => s.session.historical_best_lap)
  const useHistorical = useSettingsStore((s) => s.useHistoricalBestLap)

  const me = scoring.vehicles.find((v) => v.id === scoring.player_vehicle_id) ?? null
  const avgLapTime = estimateLapTime({
    sessionAvg: t.fuel_avg_lap_time, trackBest: historicalBest, useTrackBest: useHistorical,
    last: me?.last_lap_time, best: me?.best_lap_time,
  })
  const isVe = t.ve_available === true || (t.ve_available === null && t.ve_history !== null)
  const remainingSec = session.session_minutes > 0
    ? Math.max(0, session.session_minutes * 60 - scoring.session_time) : 0

  // Measured usage needs a full flying lap; until then use LMU's own estimate.
  const measuredVe = t.ve_history ? veConsumptionPerLap(t.ve_history) : null
  const fuelPerLap = t.fuel_avg_consumption > 0 ? t.fuel_avg_consumption : Math.max(0, lmuFuelPerLap)
  const vePerLap = measuredVe ?? (lmuVePerLap > 0 ? lmuVePerLap : null)
  const usingLmuEstimate = (t.fuel_avg_consumption <= 0 && lmuFuelPerLap > 0)
    || (isVe && measuredVe === null && lmuVePerLap > 0)

  const strategy = computeStrategy({
    fuel: t.fuel,
    fuelCapacity: t.fuel_capacity,
    fuelPerLap,
    avgLapTime,
    sessionLaps: session.session_laps,
    laps: me?.total_laps ?? 0,
    remainingSec,
    lapReserve,
    energy: isVe ? { level: virtualEnergy, perLap: vePerLap } : null,
    race: raceProgress({
      isRace: isRaceSession(scoring.session_type),
      timed: session.session_laps <= 0 && session.session_minutes > 0,
      vehicles: scoring.vehicles,
      myId: scoring.player_vehicle_id,
      trackLength: session.track_length,
      myLapTime: avgLapTime,
    }),
  })
  return { strategy, isVe, currentLap: me?.total_laps ?? 0, usingLmuEstimate }
}

// ── Small building blocks ────────────────────────────────────────────────────

function Card({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div style={{ background: colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 6, padding: '14px 18px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ fontFamily: fonts.body, fontSize: 12, fontWeight: 700, letterSpacing: 1.5, color: colors.textMuted, textTransform: 'uppercase' }}>
          {title}
        </span>
        {right}
      </div>
      {children}
    </div>
  )
}

function Btn({ children, onClick, active, disabled, wide }: {
  children: React.ReactNode; onClick: () => void; active?: boolean; disabled?: boolean; wide?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        flex: wide ? 1 : undefined,
        minWidth: 64,
        minHeight: 68,
        padding: '8px 16px',
        background: active ? `${colors.primary}26` : colors.bgWidget,
        border: `2px solid ${active ? colors.primary : colors.border}`,
        borderRadius: 6,
        color: disabled ? colors.textMuted : active ? colors.primary : colors.text,
        fontFamily: fonts.heading,
        fontSize: 28,
        letterSpacing: 1,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {children}
    </button>
  )
}

function Big({ children, color }: { children: React.ReactNode; color?: string }) {
  return <span style={{ fontFamily: fonts.heading, fontSize: 40, lineHeight: 1, color: color ?? colors.text }}>{children}</span>
}

function Small({ children }: { children: React.ReactNode }) {
  return <span style={{ fontFamily: fonts.body, fontSize: 14, color: colors.textMuted }}>{children}</span>
}

// ── Sections ─────────────────────────────────────────────────────────────────

function fmtLaps(n: number | null): string {
  return n === null ? '—' : n.toFixed(1)
}

function StopColumn({ label, plan, isVe, fuelText }: {
  label: string; plan: StopPlan; isVe: boolean; fuelText: (l: number) => string
}) {
  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Small>{label}</Small>
      <Big color={colors.primary}>
        {isVe
          ? (plan.energyTargetPct !== null ? `${plan.energyTargetPct}%` : '—')
          : (plan.fuelToAdd !== null ? `+${fuelText(plan.fuelToAdd)}` : '—')}
      </Big>
      <Small>
        {isVe ? 'energy to fill to' : 'fuel to add'}
        {plan.extraStops > 0 ? ` · ${plan.extraStops} more stop${plan.extraStops > 1 ? 's' : ''} needed` : ' · reaches the finish'}
      </Small>
    </div>
  )
}

function FinishCard() {
  const { strategy, isVe, currentLap, usingLmuEstimate } = useStrategy()
  const toDisplayFuel = useSettingsStore((s) => s.toDisplayFuel)
  const unit = useSettingsStore((s) => s.fuelUnitLabel)()
  const fuelText = (l: number) => `${toDisplayFuel(l).toFixed(unit === 'gal' ? 2 : 1)} ${unit}`

  return (
    <Card title="To the finish" right={usingLmuEstimate && strategy.lapsOnTank !== null
      ? <Small>LMU&apos;s usage estimate until you complete a flying lap</Small> : undefined}>
      <div style={{ display: 'flex', gap: 24, marginBottom: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Small>Laps to go</Small>
          <Big>{fmtLaps(strategy.lapsToFinish)}</Big>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Small>Laps on tank</Small>
          <Big color={strategy.noStopNeeded ? colors.success : undefined}>{fmtLaps(strategy.lapsOnTank)}</Big>
        </div>
      </div>
      {strategy.noStopNeeded ? (
        <Big color={colors.success}>No stop needed</Big>
      ) : strategy.pitNow ? (
        <div style={{ display: 'flex', gap: 24 }}>
          <StopColumn label="Pit this lap" plan={strategy.pitNow} isVe={isVe} fuelText={fuelText} />
          {strategy.pitLatest && (
            <StopColumn
              label={`Pit as late as possible · lap ${currentLap + strategy.pitLatest.inLaps}`}
              plan={strategy.pitLatest}
              isVe={isVe}
              fuelText={fuelText}
            />
          )}
        </div>
      ) : (
        <Small>
          {strategy.lapsOnTank !== null && strategy.lapsToFinish === null
            ? 'Laps to go needs one timed lap first.'
            : 'Needs a lap or two of data first.'}
        </Small>
      )}
    </Card>
  )
}

function FuelCard({ rows, disabled }: { rows: PitMenuRow[]; disabled: boolean }) {
  const { strategy, isVe } = useStrategy()
  const energyRow = findRow(rows, ROW.energy)
  const row = (isVe && energyRow) ? energyRow : findRow(rows, ROW.fuel) ?? energyRow
  if (!row) return null
  const usesEnergy = row === energyRow
  const target = usesEnergy ? strategy.pitNow?.energyTargetPct : strategy.pitNow?.fuelToAdd
  const finishIdx = target != null ? pickOptionAtLeast(row.options, target) : null
  const step = (d: number) => {
    const next = row.current + d
    if (next >= 0 && next < row.options.length) setRows([{ name: row.name, index: next }])
  }
  // ±10 (% for energy, litres for fuel) by value, whatever LMU's step size is.
  const down10 = stepByValue(row.options, row.current, -10)
  const up10 = stepByValue(row.options, row.current, 10)
  const jump = (i: number | null) => { if (i !== null) setRows([{ name: row.name, index: i }]) }

  return (
    <Card title={usesEnergy ? 'Virtual energy' : 'Fuel'}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Btn onClick={() => jump(down10)} disabled={disabled || down10 === null}>−10</Btn>
        <Btn onClick={() => step(-1)} disabled={disabled || row.current <= 0}>−</Btn>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <Big>{row.options[row.current] ?? '—'}</Big>
        </div>
        <Btn onClick={() => step(1)} disabled={disabled || row.current >= row.options.length - 1}>+</Btn>
        <Btn onClick={() => jump(up10)} disabled={disabled || up10 === null}>+10</Btn>
      </div>
      <div style={{ display: 'flex', marginTop: 12 }}>
        <Btn
          wide
          onClick={() => finishIdx !== null && setRows([{ name: row.name, index: finishIdx }])}
          disabled={disabled || finishIdx === null}
          active={finishIdx !== null && finishIdx === row.current}
        >
          Set to finish{finishIdx !== null ? ` (${row.options[finishIdx]})` : ''}
        </Btn>
      </div>
    </Card>
  )
}

function TyresCard({ rows, disabled }: { rows: PitMenuRow[]; disabled: boolean }) {
  const corners = [ROW.fl, ROW.fr, ROW.rl, ROW.rr].map((n) => findRow(rows, n))
  const [compound, setCompound] = useState<string | null>(null)

  if (corners.every(Boolean)) {
    const all = corners as PitMenuRow[]
    const [fl, fr, rl, rr] = all
    const compounds = usableCompounds(fl)
    const changing = (r: PitMenuRow) => !isNoChange(r.options[r.current] ?? '')
    const currentCompound = all.filter(changing).map((r) => r.options[r.current]).find((o) => compounds.includes(o))
    const chosen = compound && compounds.includes(compound) ? compound : currentCompound ?? compounds[0] ?? null

    // Set exactly the corners in `change` to `comp`; every other corner to "no change".
    const apply = (change: PitMenuRow[], comp: string | null) => {
      setRows(all.map((r) => {
        const keep = r.options.findIndex(isNoChange)
        const fit = comp ? r.options.indexOf(comp) : -1
        const index = change.includes(r) && fit >= 0 ? fit : keep >= 0 ? keep : r.current
        return { name: r.name, index }
      }).filter((c, i) => c.index !== all[i].current))
    }
    const sel = all.filter(changing)
    const toggle = (r: PitMenuRow) => apply(changing(r) ? sel.filter((x) => x !== r) : [...sel, r], chosen)

    const corner = (r: PitMenuRow, label: string) => (
      <Btn wide onClick={() => toggle(r)} disabled={disabled || !chosen} active={changing(r)}>
        {label} {changing(r) ? `· ${tyreLabel(r.options[r.current])}` : ''}
      </Btn>
    )

    return (
      <Card title="Tyres" right={<Small>tap a tyre to change it</Small>}>
        <div style={{ display: 'flex', gap: 10 }}>
          <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {corner(fl, 'FL')}{corner(fr, 'FR')}
            {corner(rl, 'RL')}{corner(rr, 'RR')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: 130 }}>
            <Btn wide onClick={() => apply(all, chosen)} disabled={disabled || !chosen} active={sel.length === 4}>All</Btn>
            <Btn wide onClick={() => apply([], null)} disabled={disabled} active={sel.length === 0}>None</Btn>
          </div>
        </div>
        {compounds.length > 1 && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            {compounds.map((c) => (
              <Btn key={c} onClick={() => { setCompound(c); if (sel.length) apply(sel, c) }} disabled={disabled} active={c === chosen}>
                {tyreLabel(c)}
              </Btn>
            ))}
          </div>
        )}
      </Card>
    )
  }

  // Cars with one TIRES: row: its usable options are the buttons.
  const tires = findRow(rows, ROW.tires)
  if (!tires) return null
  return <OptionsCard title="Tyres" row={tires} disabled={disabled} label={tyreLabel} />
}

function OptionsCard({ title, row, disabled, label, hint }: {
  title: string; row: PitMenuRow; disabled: boolean; label?: (text: string) => string; hint?: string | null
}) {
  return (
    <Card title={title} right={hint ? <span style={{ fontFamily: fonts.body, fontSize: 14, color: colors.accent }}>{hint}</span> : undefined}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {row.options.map((o, i) => (row.unusable?.[i] && i !== row.current) ? null : (
          <Btn key={i} wide onClick={() => setRows([{ name: row.name, index: i }])} disabled={disabled} active={i === row.current}>
            {label ? label(o) : o}
          </Btn>
        ))}
      </div>
    </Card>
  )
}

/** Repair card. "Repair Body" only fixes aero; suspension needs "Repair All",
 *  which LMU only lists once the suspension is damaged. */
function RepairCard({ row, disabled }: { row: PitMenuRow; disabled: boolean }) {
  const susp = useTelemetryStore((s) => s.vehicleStatus.suspension_damage)
  const suspDamaged = susp.some((v) => v > 0.005)
  const fixesAll = /repair\s*all/i.test(row.options[row.current] ?? '')
  const hint = suspDamaged && !fixesAll ? 'Suspension damaged: only Repair All fixes it' : null
  return <OptionsCard title="Repair" row={row} disabled={disabled} hint={hint} />
}

function pctColor(p: number): string {
  return p >= 30 ? colors.danger : p > 0 ? colors.accent : colors.success
}

/** LMU's own estimate of the stop for the current settings, plus the damage
 *  that drives the repair time. */
function PitTimeCard({ estimate, updating }: { estimate: PitStopEstimate | null; updating: boolean }) {
  const vs = useTelemetryStore((s) => s.vehicleStatus)
  // LMU's total is the time stopped in the box. Energy fills during refuelling,
  // so its time is not part of the total and isn't listed as an extra.
  const parts: [string, number][] = estimate ? ([
    ['Refuel', estimate.fuel], ['Tyres', estimate.tires],
    ['Repair', estimate.damage], ['Brakes', estimate.brakes], ['Brake ducts', estimate.brake_ducts],
    ['Driver swap', estimate.driver_swap], ['Penalty', estimate.penalties],
  ] as [string, number][]).filter(([, v]) => v > 0.05) : []
  const aero = vs.aero_damage >= 0 ? Math.round(vs.aero_damage * 100) : null
  const susp = vs.suspension_damage.map((v) => (v >= 0 ? Math.round(v * 100) : null))
  const hasSusp = susp.some((v) => v !== null)

  return (
    <Card title="Time stopped in the box" right={<Small>LMU&apos;s own estimate for these settings</Small>}>
      <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 130 }}>
          {/* While taps are on their way, LMU's numbers are for the old settings. */}
          <Big color={updating ? colors.textMuted : colors.primary}>{estimate ? `${estimate.total.toFixed(1)} s` : '—'}</Big>
          {updating
            ? <Small>Updating…</Small>
            : parts.map(([k, v]) => <Small key={k}>{k} {v.toFixed(1)} s</Small>)}
          {!updating && estimate && parts.length === 0 && <Small>Nothing selected</Small>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
          <Small>Damage</Small>
          <span style={{ fontFamily: fonts.heading, fontSize: 24, color: aero === null ? colors.textMuted : pctColor(aero) }}>
            Body / aero {aero === null ? '—' : `${aero}%`}
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr 1fr', gridTemplateRows: 'auto auto', gap: '0 14px', alignItems: 'center' }}>
            <span style={{ fontFamily: fonts.heading, fontSize: 24, color: colors.text, gridRow: '1 / span 2', gridColumn: 1 }}>Suspension</span>
            {(['FL', 'FR', 'RL', 'RR'] as const).map((c, i) => (
              <span key={c} style={{ fontFamily: fonts.heading, fontSize: 24, color: susp[i] === null ? colors.textMuted : pctColor(susp[i]!) }}>
                {c} {hasSusp && susp[i] !== null ? `${susp[i]}%` : '—'}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Card>
  )
}

// ── Panel ────────────────────────────────────────────────────────────────────

export default function PitStrategy({ onClose }: { onClose: () => void }) {
  const { available, rows, error, pending, loaded, estimate } = usePitMenuStore()
  const connected = useTelemetryStore((s) => s.connection.status) === 'connected'

  useEffect(() => {
    const ask = () => { if (!usePitMenuStore.getState().pending) sendBridgeCommand({ command: 'pit_menu_get' }) }
    ask()
    const id = setInterval(ask, POLL_MS)
    return () => clearInterval(id)
  }, [connected])

  // Buttons stay usable while LMU catches up: taps queue up in the store.
  const disabled = !available
  const damage = findRow(rows, ROW.damage)
  const status = !connected ? 'Not connected to the bridge'
    : !loaded ? 'Reading the pit menu…'
    : !available ? 'Pit menu not available. Is LMU running and are you in a session?'
    : pending ? 'Sending to LMU…'
    : error ? error
    : 'Changes go straight to LMU’s pit menu'
  const statusColor = available && !error ? colors.textMuted : colors.accent

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 1300, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2 }}>PIT STRATEGY</span>
          <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 14, color: statusColor }}>{status}</span>
          {/* Big on purpose: it's tapped on a tablet mid-race. */}
          <button
            onClick={onClose}
            style={{
              minWidth: 200,
              minHeight: 84,
              padding: '10px 28px',
              background: `${colors.primary}26`,
              border: `3px solid ${colors.primary}`,
              borderRadius: 8,
              color: colors.primary,
              fontFamily: fonts.heading,
              fontSize: 38,
              letterSpacing: 2,
              cursor: 'pointer',
            }}
          >
            ← BACK
          </button>
        </div>
        {/* Two columns on a landscape tablet or PC; they stack on a narrow screen. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 440px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <FinishCard />
            {available && <TyresCard rows={rows} disabled={disabled} />}
          </div>
          {available && (
            <div style={{ flex: '1 1 440px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <FuelCard rows={rows} disabled={disabled} />
              {damage && <RepairCard row={damage} disabled={disabled} />}
              <PitTimeCard estimate={estimate} updating={pending} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
