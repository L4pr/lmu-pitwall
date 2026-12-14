/**
 * Class standings, opened from the Car Dash.
 *
 *   race                  position · driver · last lap · average of the last 5 laps · delta · per lap
 *   practice / qualifying position · driver · fastest lap · its S1 S2 S3 · delta
 *
 * Delta is to you: minus for cars ahead, plus for cars behind. In a race it is
 * the gap on track, the same one the dash's AHD/BHD shows; in practice and
 * qualifying it compares fastest laps. PER LAP (races) is how that gap changed
 * over the last lap: ▲ growing, ▼ shrinking; green when that's good for you,
 * red when it isn't, the same colours as the dash's AHD / BHD.
 *
 * The leader stays at the top; the rest of the class scrolls under it. On
 * opening, the list is scrolled so your own row sits in the middle.
 */
import { memo, useLayoutEffect, useRef } from 'react'
import { colors, fonts } from '../styles/theme'
import { useTelemetryStore } from '../stores/telemetryStore'
import { carLapLog } from '../stores/lapLogStore'
import { SAME_TIME, splitSectors } from '../utils/carLapLog'
import { gapBetween, trendForYou, type GapTracker } from '../utils/gapTracker'
import { classOrder, isRaceSession } from '../utils/session'
import BigButton from './BigButton'
import { SECTOR_SB } from '../utils/lapFormat'
import type { VehicleScoring } from '../types/telemetry'

const ROW_H = 64
/** Laps in the average. */
const AVG_LAPS = 5

/** Header and pinned leader keep the same room for a scroll bar as the list
 *  under them, so the columns line up on a PC too. */
const GUTTER: React.CSSProperties = { overflowY: 'hidden', scrollbarGutter: 'stable' }

const RACE_COLS = '64px minmax(0, 1fr) 150px 150px 130px 100px'
const BEST_COLS = '64px minmax(0, 1fr) 150px 105px 105px 105px 120px'

// ─── formatting ─────────────────────────────────────────────────────────────

/** "1:23.456"; dashes when there is no time. */
function fmtLap(s: number | null | undefined): string {
  if (s == null || !(s > 0) || !Number.isFinite(s)) return '-:--.---'
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, '0')}`
}

function fmtSector(s: number | null | undefined): string {
  return s != null && s > 0 && Number.isFinite(s) ? s.toFixed(3) : '--.---'
}

/** "-1.23", "+1:02.3", "+1L"; "--" when unknown. */
function fmtDelta(g: number | string | null, sign: '+' | '-', digits: number): string {
  if (g === null) return '--'
  if (typeof g === 'string') return `${sign}${g}`
  const abs = Math.abs(g)
  if (abs < 60) return `${sign}${abs.toFixed(digits)}`
  const m = Math.floor(abs / 60)
  return `${sign}${m}:${(abs - m * 60).toFixed(1).padStart(4, '0')}`
}

/** The race number, when LMU puts it in the car's name ("… #51"). */
function carNumber(v: VehicleScoring): string | null {
  return /#\s*(\d+)/.exec(v.car_name)?.[1] ?? null
}

interface Trend { text: string; color: string }

/** PER LAP from a gap's change over the last lap (see the top of this file); null when not known yet. */
function fmtTrend(t: number | null, youAreBehind: boolean): Trend | null {
  if (t === null) return null
  const good = trendForYou(t, youAreBehind)
  if (good === 0) return { text: '=', color: colors.textMuted }
  const abs = Math.abs(t)
  return {
    text: `${t > 0 ? '▲' : '▼'}${abs.toFixed(abs >= 10 ? 1 : 2)}`,
    color: good > 0 ? colors.success : colors.danger,
  }
}

/** DELTA and PER LAP from you to `v` (see the top of this file). */
function toYou(v: VehicleScoring, vIdx: number, me: VehicleScoring, meIdx: number, isRace: boolean, gaps: GapTracker): { delta: string; trend: Trend | null } {
  if (v.id === me.id) return { delta: '—', trend: null }
  const ahead = vIdx < meIdx
  const sign = ahead ? '-' : '+'
  const [front, back] = ahead ? [v, me] : [me, v]
  const g = gapBetween(front, back, isRace, gaps)
  const delta = g === null && isRace && v.laps_behind_leader !== me.laps_behind_leader
    ? `${sign}${Math.abs(v.laps_behind_leader - me.laps_behind_leader)}L`
    : fmtDelta(g, sign, isRace ? 2 : 3)
  return { delta, trend: isRace ? fmtTrend(gaps.trend(front.id, back.id), ahead) : null }
}

/**
 * S1, S2, S3 of the car's fastest lap: from the lap itself when the dashboard
 * saw it, otherwise from LMU's sector times of the best lap. (LMU's
 * best_sector1/2 are the best of each sector over all laps, so not these.)
 */
function bestLapSectors(v: VehicleScoring): [number, number, number] | null {
  return carLapLog.sectorsOf(v.id, v.best_lap_time)
    ?? splitSectors(v.best_lap_time, v.best_lap_sector1 ?? -1, v.best_lap_sector2 ?? -1)
}

const minOf = (xs: number[]) => {
  const ok = xs.filter((x) => x > 0 && Number.isFinite(x))
  return ok.length ? Math.min(...ok) : null
}
const same = (a: number, b: number | null) => b !== null && Math.abs(a - b) < SAME_TIME

// ─── pieces ─────────────────────────────────────────────────────────────────

function Cell({ children, color = colors.text, mono = false, align = 'right' }: {
  children: React.ReactNode; color?: string; mono?: boolean; align?: 'left' | 'right' | 'center'
}) {
  return (
    <span style={{
      fontFamily: mono ? fonts.mono : fonts.heading,
      fontSize: mono ? 24 : 34,
      color,
      textAlign: align,
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    }}>
      {children}
    </span>
  )
}

function HeaderRow({ cols, labels }: { cols: string; labels: string[] }) {
  return (
    <div style={{ ...GUTTER, display: 'grid', gridTemplateColumns: cols, gap: 12, padding: '0 16px', alignItems: 'end' }}>
      {labels.map((l, i) => (
        <span key={l} style={{
          fontFamily: fonts.heading, fontSize: 24, letterSpacing: 1, color: colors.primary,
          textAlign: i === 1 ? 'left' : i === 0 ? 'center' : 'right',
        }}>
          {l}
        </span>
      ))}
    </div>
  )
}

interface RowProps {
  ref?: React.Ref<HTMLDivElement>
  v: VehicleScoring
  pos: number
  isMe: boolean
  isRace: boolean
  cols: string
  delta: string
  /** Races only. */
  trend: Trend | null
  /** Practice / qualifying only: S1 S2 S3 of the fastest lap. */
  sectors: [number, number, number] | null
  classBest: { lap: number | null; sectors: (number | null)[] }
}

function Row({ ref, v, pos, isMe, isRace, cols, delta, trend, sectors: sec, classBest }: RowProps) {
  const num = carNumber(v)
  const muted = colors.textMuted
  let cells: React.ReactNode
  if (isRace) {
    const avg = carLapLog.average(v.id, AVG_LAPS)
    cells = (
      <>
        <Cell mono>{fmtLap(v.last_lap_time)}</Cell>
        {/* Grey until five clean laps are in it. */}
        <Cell mono color={avg && avg.laps >= AVG_LAPS ? colors.text : muted}>{fmtLap(avg?.avg)}</Cell>
      </>
    )
  } else {
    cells = (
      <>
        <Cell mono color={same(v.best_lap_time, classBest.lap) ? SECTOR_SB : colors.text}>{fmtLap(v.best_lap_time)}</Cell>
        {[0, 1, 2].map((i) => (
          <Cell key={i} mono color={!sec ? muted : same(sec[i], classBest.sectors[i]) ? SECTOR_SB : colors.text}>
            {fmtSector(sec?.[i])}
          </Cell>
        ))}
      </>
    )
  }
  return (
    <div ref={ref} style={{
      display: 'grid',
      gridTemplateColumns: cols,
      gap: 12,
      alignItems: 'center',
      minHeight: ROW_H,
      padding: '0 16px 0 12px',
      borderLeft: `4px solid ${isMe ? colors.primary : 'transparent'}`,
      background: isMe ? `${colors.primary}26` : 'transparent',
      borderBottom: `1px solid ${colors.border}`,
    }}>
      <Cell align="center" color={isMe ? colors.primary : colors.text}>{pos}</Cell>
      <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
        {num && <span style={{ flexShrink: 0, display: 'flex' }}><Cell align="left" color={muted}>#{num}</Cell></span>}
        <Cell align="left" color={isMe ? colors.primary : colors.text}>{v.driver_name || '—'}</Cell>
        {v.in_pits && (
          <span style={{
            flexShrink: 0, fontFamily: fonts.heading, fontSize: 22, padding: '0 8px', borderRadius: 4,
            color: '#000', background: colors.accent,
          }}>PIT</span>
        )}
      </span>
      {cells}
      <Cell mono color={delta === '--' || delta === '—' ? muted : colors.text}>{delta}</Cell>
      {isRace && <Cell mono color={trend?.color ?? muted}>{trend?.text ?? ''}</Cell>}
    </div>
  )
}

// ─── the screen ─────────────────────────────────────────────────────────────

function StandingsScreen({ onClose, gaps }: { onClose: () => void; gaps: GapTracker }) {
  const scoring = useTelemetryStore((s) => s.scoring)
  const connected = useTelemetryStore((s) => s.connection.status) === 'connected'

  const isRace = isRaceSession(scoring.session_type)
  // A class is a few dozen cars at most: cheap enough to do on every update.
  const { rows, meIdx } = classOrder(scoring.vehicles, scoring.player_vehicle_id)
  const me = meIdx >= 0 ? rows[meIdx] : undefined
  const myClass = me?.vehicle_class

  const secs = isRace ? [] : rows.map((v) => bestLapSectors(v))
  const classBest = {
    lap: isRace ? null : minOf(rows.map((v) => v.best_lap_time)),
    sectors: [0, 1, 2].map((i) => minOf(secs.map((s) => s?.[i] ?? -1))),
  }

  // On opening: your row in the middle of the list. Only once, so the list
  // doesn't jump while you scroll it.
  const scrollRef = useRef<HTMLDivElement>(null)
  const myRowRef = useRef<HTMLDivElement>(null)
  const centered = useRef(false)
  useLayoutEffect(() => {
    if (centered.current || meIdx < 0) return
    centered.current = true
    const box = scrollRef.current
    const row = myRowRef.current
    if (!box || !row) return // you lead: nothing to scroll
    box.scrollTop = row.offsetTop - box.clientHeight / 2 + row.offsetHeight / 2
  }, [meIdx])

  const cols = isRace ? RACE_COLS : BEST_COLS
  const labels = isRace
    ? ['POS', 'DRIVER', 'LAST LAP', `AVG ${AVG_LAPS}`, 'DELTA', 'PER LAP']
    : ['POS', 'DRIVER', 'FASTEST LAP', 'S1', 'S2', 'S3', 'DELTA']
  const status = !connected ? 'Not connected to the bridge'
    : isRace ? `Your class · average of the last ${AVG_LAPS} laps without a pit stop · delta to you · per lap: how that gap changed over the last lap`
    : 'Your class · fastest lap of each driver and its sectors · purple: class best · delta to you'

  const row = (v: VehicleScoring, i: number) => {
    const d = me ? toYou(v, i, me, meIdx, isRace, gaps) : { delta: '--', trend: null }
    return (
      <Row
        key={v.id} ref={i === meIdx && i > 0 ? myRowRef : undefined}
        v={v} pos={i + 1} isMe={i === meIdx} isRace={isRace} cols={cols} classBest={classBest}
        delta={d.delta} trend={d.trend} sectors={isRace ? null : secs[i]}
      />
    )
  }

  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12, padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2, whiteSpace: 'nowrap' }}>
          STANDINGS{myClass ? ` · ${myClass.toUpperCase()}` : ''}
        </span>
        <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 16, color: connected ? colors.textMuted : colors.accent }}>
          {status}
        </span>
        {/* Big on purpose: it's tapped on a tablet mid-race. */}
        <BigButton onClick={onClose} style={{ minWidth: 200, minHeight: 68, padding: '10px 28px' }}>← BACK</BigButton>
      </div>

      {rows.length === 0 ? (
        <div style={{
          flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontFamily: fonts.heading, fontSize: 34, color: colors.textMuted, textAlign: 'center',
        }}>
          {connected ? 'Your car isn’t in the session yet.' : 'Waiting for the bridge…'}
        </div>
      ) : (
        <div style={{
          flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
          background: colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '10px 0 0',
        }}>
          <HeaderRow cols={cols} labels={labels} />
          {/* The leader, pinned. */}
          <div style={{ ...GUTTER, borderBottom: `2px solid ${colors.primary}66`, marginTop: 6 }}>
            {row(rows[0], 0)}
          </div>
          <div ref={scrollRef} style={{ position: 'relative', flex: 1, minHeight: 0, overflowY: 'auto', scrollbarGutter: 'stable' }}>
            {rows.slice(1).map((v, j) => row(v, j + 1))}
          </div>
        </div>
      )}
    </div>
  )
}

// Renders on scoring updates only (it subscribes to them itself), not on
// every telemetry update of the Car Dash under it.
export default memo(StandingsScreen)
