/**
 * Car Dash — a full-screen, steering-wheel-display style layout for a tablet.
 *
 * Drawn on a fixed 1400×800 canvas and scaled to fit the screen, so it looks
 * the same on every device. Chosen per device (Settings are stored in each
 * browser), so the PC can keep the widget grid while the tablet shows this.
 *
 *   top      shift lights · MAP · TC · ABS · BB · time left
 *   sides    flag lights (yellow / blue)
 *   left     predicted lap · lap time · last lap · best lap · delta · gaps · position · lap
 *   centre   RPM · gear · speed
 *   right    tyre and brake temperatures, damage zones on a car outline
 *   bottom   session · low fuel · pit limiter · headlights
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { lapShownInvalid, lastLapInvalid, useTelemetryStore } from '../stores/telemetryStore'
import { useSettingsStore } from '../stores/settingsStore'
import { fonts } from '../styles/theme'
import { tempColorC, brakeColorC } from '../utils/tireColors'
import type { TireData } from '../types/telemetry'
import PitStrategy from './PitStrategy'
import SpotifyScreen from './SpotifyScreen'
import DiscordScreen from './DiscordScreen'
import StandingsScreen from './StandingsScreen'
import WeatherScreen from './WeatherScreen'
import { resolveWeatherIcon } from '../utils/weather'
import { LapDeltaTracker } from '../utils/lapDelta'
import { GapTracker, gapBetween, trendForYou } from '../utils/gapTracker'
import { isValidLapTime } from '../utils/fuelMath'
import { shiftLights, type ShiftProfile, type Slot } from '../utils/shiftLights'
import { classOrder, isRaceSession } from '../utils/session'
import { shiftLightTable } from '../utils/shiftLightTable'

const W = 1400
const H = 800

const YELLOW = '#facc15'
const WHITE = '#f5f5f5'
const ORANGE = '#f97316'
const GREEN = '#22c55e'
const RED = '#ef4444'
const BLUE = '#3b82f6'
const DIM = '#262626'

// ─── formatting ─────────────────────────────────────────────────────────────

/** "01:25.05" — the dash's lap-time format; dashes when there is no time. */
function fmtDashLap(s: number): string {
  if (!(s > 0) || !Number.isFinite(s)) return '--:--.--'
  const m = Math.floor(s / 60)
  const r = s - m * 60
  return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`
}

function fmtSigned(v: number, digits = 2): string {
  return `${v < 0 ? '-' : '+'}${Math.abs(v).toFixed(digits)}`
}

function fmtDuration(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

// ─── gaps ───────────────────────────────────────────────────────────────────

/** A GapTracker fed with every scoring update while the dash is open. */
function useGapTracker(): GapTracker {
  const [tracker] = useState(() => new GapTracker())
  useEffect(() => {
    const feed = (s: ReturnType<typeof useTelemetryStore.getState>) =>
      tracker.update(s.scoring.vehicles, s.scoring.session_time, s.session.track_length)
    feed(useTelemetryStore.getState())
    return useTelemetryStore.subscribe((s, old) => {
      if (s.scoring !== old.scoring) feed(s)
    })
  }, [tracker])
  return tracker
}

/**
 * Colour for BHD / AHD by how the gap changed over the last lap (see
 * trendForYou): green when it moves your way, red when it moves theirs.
 * Races only; elsewhere the gaps compare best laps.
 */
function gapColor(trend: number | null, youAreBehind: boolean): string {
  const v = trendForYou(trend, youAreBehind)
  return v > 0 ? GREEN : v < 0 ? RED : WHITE
}

function fmtGap(g: number | string | null, sign: '+' | '-'): string {
  if (g === null) return '--'
  if (typeof g === 'string') return `${sign}${g}`
  return `${sign}${Math.abs(g).toFixed(2)}`
}

// ─── own delta ──────────────────────────────────────────────────────────────

/**
 * The dashboard's own delta to the best lap (see utils/lapDelta.ts), updated
 * on every telemetry tick. Starts over when the followed car changes.
 */
function useOwnDelta(): number | null {
  const [delta, setDelta] = useState<number | null>(null)

  useEffect(() => {
    const tracker = new LapDeltaTracker()
    let carId = -2

    return useTelemetryStore.subscribe((s, old) => {
      if (s.telemetry === old.telemetry) return
      const id = s.scoring.player_vehicle_id
      if (id !== carId) {
        tracker.reset()
        carId = id
      }
      const me = s.scoring.vehicles.find((v) => v.id === id)
      const next = me
        ? tracker.update({
            et: s.telemetry.current_et,
            lapStartEt: s.telemetry.lap_start_et,
            lapDist: me.lap_dist,
            speedMs: s.telemetry.speed_ms,
            bestLapTime: me.best_lap_time,
            trackLength: s.session.track_length,
          })
        : null
      setDelta(next)
    })
  }, [])

  return delta
}

// ─── pieces ─────────────────────────────────────────────────────────────────

function Label({ children, x, y, size = 30, anchor = 'start' }: {
  children: React.ReactNode; x: number; y: number; size?: number; anchor?: 'start' | 'middle' | 'end'
}) {
  return (
    <text x={x} y={y} fill={YELLOW} fontFamily={fonts.heading} fontSize={size} fontWeight={500}
      textAnchor={anchor} letterSpacing={1}>
      {children}
    </text>
  )
}

function Value({ children, x, y, size = 56, color = WHITE, anchor = 'start' }: {
  children: React.ReactNode; x: number; y: number; size?: number; color?: string; anchor?: 'start' | 'middle' | 'end'
}) {
  return (
    <text x={x} y={y} fill={color} fontFamily={fonts.heading} fontSize={size} fontWeight={500}
      textAnchor={anchor}>
      {children}
    </text>
  )
}

/** The row of shift lights across the top; gap slots stay empty, and the row flashes when blinkMs > 0. */
function LedRow({ slots, blinkMs = 0 }: { slots: Slot[]; blinkMs?: number }) {
  const x0 = 300, x1 = 1100
  const step = (x1 - x0) / Math.max(1, slots.length)
  return (
    <g style={blinkMs > 0 ? { animation: `cardash-led-blink ${blinkMs * 2}ms linear infinite` } : undefined}>
      {slots.map((s, i) => s.gap ? null : (
        <rect key={i} x={x0 + i * step + 4} y={14} width={step - 8} height={10} rx={2}
          fill={s.on ? s.color : DIM} />
      ))}
    </g>
  )
}

/**
 * Shift lights of a car in the table (utils/shiftLights.ts): each comes on at
 * its own RPM in its own colour, the way the car's lights do in the game; at
 * the redline they all take the redline colour, flashing if the car's flash.
 */
function CarShiftLights({ profile, rpm, gear }: { profile: ShiftProfile; rpm: number; gear: number }) {
  const { slots, blinkMs } = shiftLights(profile, rpm, gear)
  return <LedRow slots={slots} blinkMs={blinkMs} />
}

/** Generic shift lights, for a car not in the table: blue, then yellow, then red; all red at the limit. */
function ShiftLights({ pct, flash }: { pct: number; flash: boolean }) {
  const N = 15
  const START = 0.72
  const END = 0.97
  const lit = pct <= START ? 0 : Math.ceil(((pct - START) / (END - START)) * N)
  const slots: Slot[] = Array.from({ length: N }, (_, i) => ({
    gap: false,
    on: flash || i < lit,
    color: flash ? RED : i < 6 ? BLUE : i < 11 ? YELLOW : RED,
  }))
  return <LedRow slots={slots} />
}

/** A text button in the bottom row (STRATEGY, STANDINGS). */
function DashTextButton({ x, width, label, onClick }: { x: number; width: number; label: string; onClick: () => void }) {
  return (
    <g onClick={(e) => { e.stopPropagation(); onClick() }} style={{ cursor: 'pointer' }}>
      <rect x={x} y={728} width={width} height={62} rx={10} fill="#111" stroke={YELLOW} strokeWidth={3} />
      <text x={x + width / 2} y={772} textAnchor="middle" fontFamily={fonts.heading} fontSize={40} letterSpacing={3} fill={YELLOW}>
        {label}
      </text>
    </g>
  )
}

/** The weather button: today's sky, live (rain, cloud), so a glance is enough; tap for the forecast. */
function WeatherButton({ x, onClick }: { x: number; onClick: () => void }) {
  const weather = useTelemetryStore((s) => s.session.weather)
  const { Icon, color } = resolveWeatherIcon(weather?.rain_intensity ?? 0, undefined, weather?.dark_cloud ?? 0)
  return (
    <g onClick={(e) => { e.stopPropagation(); onClick() }} style={{ cursor: 'pointer' }}>
      <rect x={x} y={728} width={110} height={62} rx={10} fill="#111" stroke={YELLOW} strokeWidth={3} />
      <Icon x={x + 31} y={735} width={48} height={48} color={weather ? color : DIM} strokeWidth={2} />
    </g>
  )
}

/** Four bars down each side, lit by the flag that applies to you. */
function FlagBars({ color, side }: { color: string | null; side: 'left' | 'right' }) {
  const x = side === 'left' ? 10 : W - 10 - 34
  return (
    <g className={color ? 'cardash-flag' : undefined}>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={x} y={130 + i * 70} width={34} height={12} rx={2}
          fill={color ?? '#3a0d0d'} />
      ))}
    </g>
  )
}

// Damage colour per dent severity (0 none, 1 dented, 2 badly dented).
const DENT_FILL = ['none', '#f97316', '#ef4444']

/**
 * Top-down outline of a front-engined GT3 car, after the Mercedes-AMG GT3:
 * wide rounded nose, long bonnet, cabin set back behind the middle, broad rear
 * haunches, wing on swan necks behind the tail. Width/length ≈ 0.48, as on
 * the real car. Shape only, no badges.
 */
const BODY_PATH = [
  'M 0 -196',
  'C 40 -196 70 -192 80 -178', 'C 88 -164 90 -146 90 -126', 'C 90 -104 86 -92 82 -80',
  'C 80 -50 80 -10 82 20', 'C 90 40 94 70 94 100', 'C 94 140 92 162 86 176', 'C 76 188 40 192 0 192',
  'C -40 192 -76 188 -86 176', 'C -92 162 -94 140 -94 100', 'C -94 70 -90 40 -82 20',
  'C -80 -10 -80 -50 -82 -80', 'C -86 -92 -90 -104 -90 -126', 'C -90 -146 -88 -164 -80 -178',
  'C -70 -192 -40 -196 0 -196', 'Z',
].join(' ')

/** Glasshouse — about 57 % of the body width, starting just behind the middle. */
const WINDSCREEN_PATH = 'M -46 -22 Q 0 -32 46 -22 L 54 10 Q 0 2 -54 10 Z'
const ROOF_PATH = 'M -54 10 Q 0 2 54 10 Q 57 60 50 106 Q 0 112 -50 106 Q -57 60 -54 10 Z'
const REAR_SCREEN_PATH = 'M -50 106 Q 0 112 50 106 L 36 156 Q 0 160 -36 156 Z'

/**
 * Top-down car: the body is split into LMU's eight damage zones, each glowing
 * by how badly it is dented. The wheels are hidden under the bodywork on a
 * GT3, so each tyre is shown as a patch over its arch, coloured by
 * temperature, with the tread left (wear) as a number on it. A flat tyre is
 * outlined red; a detached one is crossed out.
 */
function CarDamage({ dents, tireColors, wear, flat, detached, partOff }: {
  dents: readonly number[]; tireColors: string[]; flat: readonly boolean[]; detached: readonly boolean[]
  /** Tread left per tyre, 0–100 %; null hides the number (no data). */
  wear: readonly (number | null)[]
  /** LMU reports a body part came off. It doesn't say which; on a GT3 that is
   *  nearly always the rear wing, so the wing turns red. */
  partOff: boolean
}) {
  const wing = partOff ? RED : YELLOW
  // 3×3 grid over the body, clipped to its outline; the centre is the cabin.
  const cols = [-100, -34, 34, 100]
  const rows = [-200, -60, 110, 200]
  // [zone index, col, row] — zone order from utils/damage.ts
  const zones: [number, number, number][] = [
    [1, 0, 0], [0, 1, 0], [7, 2, 0],
    [2, 0, 1], [3, 2, 1],
    [4, 0, 2], [6, 1, 2], [5, 2, 2],
  ]
  // x, y, width, height — over the arches, rears wider; wide enough to carry the wear number
  const wheels: [number, number, number, number][] = [
    [-100, -170, 44, 82], [56, -170, 44, 82], [-102, 58, 46, 88], [56, 58, 46, 88],
  ]
  const louvres = (x: number, y: number, w: number, n: number, gap: number, slant = 0) =>
    Array.from({ length: n }, (_, i) => `M ${x} ${y + i * gap} l ${w} ${slant}`).join(' ')
  return (
    <g transform="translate(1155 440) scale(1.05)">
      <defs>
        <clipPath id="cardash-body"><path d={BODY_PATH} /></clipPath>
        <filter id="cardash-soft" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="10" />
        </filter>
        <linearGradient id="cardash-paint" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#1a1a1a" />
          <stop offset="0.5" stopColor="#333" />
          <stop offset="1" stopColor="#1a1a1a" />
        </linearGradient>
        <linearGradient id="cardash-glass" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#40566b" />
          <stop offset="1" stopColor="#111820" />
        </linearGradient>
      </defs>

      {/* swan-neck mounts and rear wing, behind the tail */}
      <path d="M -36 150 L -36 186 M 36 150 L 36 186" stroke={wing} strokeWidth={3} />

      {/* body with damage glow */}
      <path d={BODY_PATH} fill="url(#cardash-paint)" />
      <g clipPath="url(#cardash-body)">
        <g filter="url(#cardash-soft)">
          {zones.map(([idx, c, r]) => (
            <rect key={idx} x={cols[c]} y={rows[r]} width={cols[c + 1] - cols[c]} height={rows[r + 1] - rows[r]}
              fill={DENT_FILL[dents[idx] ?? 0] ?? 'none'} />
          ))}
        </g>
        {/* bonnet: power dome, big centre vent, wing vents behind the front wheels */}
        <g stroke="#ffffff30" strokeWidth={2} fill="none" strokeLinecap="round">
          <path d="M -30 -186 Q -34 -110 -40 -26 M 30 -186 Q 34 -110 40 -26" />
          <path d={louvres(-58, -84, 22, 5, 7, 6)} />
          <path d={louvres(36, -78, 22, 5, 7, -6)} />
          <path d="M -78 -40 L -78 80 M 78 -40 L 78 80" />
        </g>
        <path d="M -24 -168 Q 0 -174 24 -168 L 22 -140 Q 0 -144 -22 -140 Z" fill="#0b0b0b" stroke="#ffffff30" strokeWidth={2} />
        <path d="M -70 -176 L -54 -184 L -50 -164 L -68 -158 Z M 70 -176 L 54 -184 L 50 -164 L 68 -158 Z" fill="#0b0b0b" />
      </g>

      {/* tyres, over the arches */}
      {wheels.map(([x, y, w, h], i) => (
        <g key={i}>
          <rect x={x} y={y} width={w} height={h} rx={7}
            fill={detached[i] ? 'none' : tireColors[i]} fillOpacity={0.9}
            stroke={flat[i] || detached[i] ? RED : '#000'} strokeWidth={flat[i] || detached[i] ? 4 : 2}
            strokeDasharray={detached[i] ? '6 5' : undefined} />
          {detached[i] && (
            <path d={`M ${x} ${y} L ${x + w} ${y + h} M ${x + w} ${y} L ${x} ${y + h}`} stroke={RED} strokeWidth={3} />
          )}
        </g>
      ))}

      <path d={BODY_PATH} fill="none" stroke={YELLOW} strokeWidth={3} strokeLinejoin="round" />

      {/* glasshouse */}
      <path d={WINDSCREEN_PATH} fill="url(#cardash-glass)" stroke={YELLOW} strokeWidth={2} strokeLinejoin="round" />
      <path d={ROOF_PATH} fill="url(#cardash-paint)" stroke={YELLOW} strokeWidth={2} strokeLinejoin="round" />
      <path d={REAR_SCREEN_PATH} fill="url(#cardash-glass)" stroke={YELLOW} strokeWidth={2} strokeLinejoin="round" />
      <path d="M -14 22 L -14 96 M 14 22 L 14 96" stroke="#ffffff22" strokeWidth={2} />

      {/* headlights, mirrors, tail lights */}
      <path d="M -78 -170 L -56 -188 M 78 -170 L 56 -188" stroke="#e5e5e5" strokeWidth={5} strokeLinecap="round" />
      <path d="M -80 -12 L -100 -6 L -98 6 L -80 4 Z M 80 -12 L 100 -6 L 98 6 L 80 4 Z" fill={YELLOW} />
      <path d="M -82 178 Q -50 188 -20 190 M 82 178 Q 50 188 20 190" stroke={RED} strokeWidth={4} fill="none" strokeLinecap="round" />

      {/* rear wing, full width, past the tail */}
      <g className={partOff ? 'cardash-flag' : undefined}>
        <path d="M -96 184 Q 0 176 96 184 L 96 202 Q 0 194 -96 202 Z"
          fill={partOff ? '#ef444466' : '#111'} stroke={wing} strokeWidth={partOff ? 3 : 2}
          strokeDasharray={partOff ? '8 5' : undefined} strokeLinejoin="round" />
        <rect x={-102} y={174} width={6} height={36} rx={2} fill={wing} />
        <rect x={96} y={174} width={6} height={36} rx={2} fill={wing} />
      </g>

      {/* wear numbers last, so no body line runs through them */}
      {wheels.map(([x, y, w, h], i) => !detached[i] && wear[i] !== null && (
        <g key={`wear${i}`}>
          <rect x={x + 3} y={y + h / 2 - 19} width={w - 6} height={38} rx={6} fill="#000" />
          <text x={x + w / 2} y={y + h / 2 + 11} textAnchor="middle" fontFamily={fonts.heading}
            fontSize={Math.round(wear[i]!) >= 100 ? 27 : 33} fontWeight={700} fill={wearColor(wear[i]!)}>
            {Math.round(wear[i]!)}
          </text>
        </g>
      ))}
    </g>
  )
}

/** Colour for the tread left: white while fine, yellow when getting worn, red when nearly gone. */
function wearColor(pct: number): string {
  const p = Math.round(pct)
  return p >= 40 ? WHITE : p >= 20 ? YELLOW : RED
}

/** Tyre temperature (big) and brake temperature (below) for one corner. */
function CornerTemps({ tire, x, y, anchor, tempFmt }: {
  tire: TireData; x: number; y: number; anchor: 'start' | 'end'; tempFmt: (c: number) => string
}) {
  const hasTyre = tire.carcass_temp > 0
  const hasBrake = tire.brake_temp > 0
  return (
    <g>
      <Value x={x} y={y} size={58} anchor={anchor} color={hasTyre ? tempColorC(tire.carcass_temp) : WHITE}>
        {hasTyre ? tempFmt(tire.carcass_temp) : '--'}
      </Value>
      <Label x={x} y={y + 40} size={24} anchor={anchor}>BRAKE</Label>
      <Value x={x} y={y + 84} size={44} anchor={anchor} color={hasBrake ? brakeColorC(tire.brake_temp) : WHITE}>
        {hasBrake ? tempFmt(tire.brake_temp) : '--'}
      </Value>
    </g>
  )
}

// Simple line icons for the bottom row.
function HeadlightIcon({ x, y, on }: { x: number; y: number; on: boolean }) {
  const c = on ? GREEN : '#1f5130'
  return (
    <g transform={`translate(${x} ${y})`} stroke={c} strokeWidth={3} fill="none" strokeLinecap="round">
      <path d="M 8 -18 Q -14 -18 -14 0 Q -14 18 8 18 Z" fill={on ? c : 'none'} />
      {[-12, -4, 4, 12].map((dy) => <line key={dy} x1={14} y1={dy} x2={30} y2={dy} />)}
    </g>
  )
}

function PitLimiterIcon({ x, y, on }: { x: number; y: number; on: boolean }) {
  const c = on ? ORANGE : '#5a3412'
  return (
    <g transform={`translate(${x} ${y})`} className={on ? 'cardash-flag' : undefined}>
      <rect x={-30} y={-18} width={60} height={36} rx={6} fill={on ? c : 'none'} stroke={c} strokeWidth={3} />
      <text x={0} y={11} textAnchor="middle" fontFamily={fonts.heading} fontSize={30} fontWeight={600}
        fill={on ? '#000' : c}>PIT</text>
    </g>
  )
}

function FuelWarnIcon({ x, y, on }: { x: number; y: number; on: boolean }) {
  const c = on ? YELLOW : '#4d3f0a'
  return (
    <g transform={`translate(${x} ${y})`} stroke={c} strokeWidth={3} fill="none" strokeLinejoin="round"
      className={on ? 'cardash-flag' : undefined}>
      <rect x={-16} y={-18} width={22} height={36} rx={3} fill={on ? c : 'none'} />
      <path d="M 6 -10 L 14 -6 L 14 12 Q 14 16 18 16 Q 22 16 22 12 L 22 -4 L 16 -12" />
    </g>
  )
}

// ─── the dash ───────────────────────────────────────────────────────────────

export default function CarDash({ onExit }: { onExit: () => void }) {
  const t = useTelemetryStore((s) => s.telemetry)
  const scoring = useTelemetryStore((s) => s.scoring)
  const session = useTelemetryStore((s) => s.session)
  const el = useTelemetryStore((s) => s.electronics)
  const vs = useTelemetryStore((s) => s.vehicleStatus)
  const settings = useSettingsStore()
  const ownDelta = useOwnDelta()

  // Fit the fixed canvas to the screen.
  const [scale, setScale] = useState(() => Math.min(window.innerWidth / W, window.innerHeight / H))
  useEffect(() => {
    const onResize = () => setScale(Math.min(window.innerWidth / W, window.innerHeight / H))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // The bottom-row buttons open a screen over the dash: STRATEGY the pit
  // strategy, the music button Spotify, the headset Discord, the sky the
  // weather, STANDINGS your class's standings.
  const [overlay, setOverlay] = useState<'strategy' | 'music' | 'voice' | 'weather' | 'standings' | null>(null)
  const closeOverlay = useCallback(() => setOverlay(null), [])

  // Tap anywhere: show the exit / fullscreen buttons for a few seconds.
  const [showControls, setShowControls] = useState(false)
  const [tap, setTap] = useState(0)
  useEffect(() => {
    if (tap === 0) return
    const id = setTimeout(() => setShowControls(false), 4000)
    return () => clearTimeout(id)
  }, [tap])

  const isRace = isRaceSession(scoring.session_type)
  // Position, car ahead and car behind are all within your own class.
  const { rows: myClass, meIdx } = useMemo(
    () => classOrder(scoring.vehicles, scoring.player_vehicle_id),
    [scoring.vehicles, scoring.player_vehicle_id],
  )
  const me = meIdx >= 0 ? myClass[meIdx] : undefined
  const ahead = meIdx > 0 ? myClass[meIdx - 1] : undefined
  const behind = meIdx >= 0 ? myClass[meIdx + 1] : undefined
  // Your car's own shift lights, when it is in the table.
  const carName = me?.car_name ?? ''
  const carClass = me?.vehicle_class ?? ''
  const shiftCar = useMemo(
    () => shiftLightTable.find(carName, t.vehicle_model, carClass),
    [carName, t.vehicle_model, carClass],
  )
  useEffect(() => {
    if (!carName && !t.vehicle_model) return
    console.info('[CarDash] shift lights:', shiftCar ? `table entry "${shiftCar.id}"` : 'generic (car not in the table)',
      `for "${carName}" / "${t.vehicle_model}" / "${carClass}"`)
  }, [shiftCar, carName, t.vehicle_model, carClass])
  const gaps = useGapTracker()

  const best = me?.best_lap_time ?? -1
  // No lap time of your own yet: show the best lap ever here (greyed) instead.
  const trackBest = best <= 0 && settings.useHistoricalBestLap && isValidLapTime(session.historical_best_lap ?? 0)
    ? session.historical_best_lap! : null
  // LMU's delta while the lap counts; once it is invalidated, the dashboard's
  // own delta, so the delta and the prediction keep running.
  const invalid = t.lap_invalidated
  const lapHistory = useTelemetryStore((s) => s.lapHistory)
  const lastInvalid = lastLapInvalid(lapHistory, me?.total_laps ?? 0)
  // Shown as invalid only once LMU has kept the flag on (see INVALID_HOLD_SEC).
  const shownInvalid = useTelemetryStore((s) => lapShownInvalid(s._lapTracking))
  const delta = best <= 0 ? null : invalid && ownDelta !== null ? ownDelta : t.delta_best
  const predicted = delta === null ? -1 : best + delta
  // Time into this lap; it runs whether the lap counts or not.
  const lapTime = t.current_et > 0 && t.lap_start_et >= 0 ? t.current_et - t.lap_start_et : -1

  const lowFuel = Number.isFinite(t.fuel_laps_remaining) && t.fuel_laps_remaining < 2 && t.fuel_avg_consumption > 0

  const remaining = session.session_minutes > 0 ? session.session_minutes * 60 - scoring.session_time : null

  // Flag lights: blue flag, else yellow (local sector yellow, under-yellow, or full course yellow).
  const sectorIdx: number = vs.player_sector === 1 ? 0 : vs.player_sector === 2 ? 1 : vs.player_sector === 0 ? 2 : -1
  const yellow = vs.individual_phase === 10 || vs.game_phase === 6
    || (sectorIdx >= 0 && (vs.sector_flags as readonly number[])[sectorIdx] === 1)
  const flagColor = vs.player_flag === 6 ? BLUE : yellow ? YELLOW : null

  const limiter = t.rpm_pct >= 0.98
  const tires = t.tires
  const tireColors = (tires ?? []).map((x) => tempColorC(x.carcass_temp))
  // All four at exactly 0 is no data (no car yet, or a teammate driving), not
  // four worn-out tyres: show no numbers then.
  const noWear = !tires || tires.every((x) => x.wear === 0)
  // The colour follows the number shown: a leftover 0.0002 is "0%", grey.
  const aeroPct = vs.aero_damage >= 0 ? Math.round(vs.aero_damage * 100) : null
  const wearPct = [0, 1, 2, 3].map((i) => (noWear ? null : tires![i].wear * 100))
  const tempFmt = (c: number) => Math.round(settings.toDisplayTemp(c)).toString()

  const speed = Math.round(settings.toDisplaySpeed(t.speed_kmh))
  const gearColor = limiter ? RED : YELLOW

  const aid = (v: number, max: number) => (max > 0 || v > 0 ? String(v) : '-')

  return (
    <div
      onClick={() => { setShowControls(true); setTap((n) => n + 1) }}
      style={{
        position: 'fixed', inset: 0, background: '#000',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        overflow: 'hidden', userSelect: 'none', touchAction: 'manipulation',
      }}
    >
      <style>{`
        @keyframes cardash-blink { 0%, 49.9% { opacity: 1 } 50%, 100% { opacity: 0.2 } }
        .cardash-flag { animation: cardash-blink 0.8s linear infinite; }
        @keyframes cardash-led-blink { 0%, 49.9% { opacity: 1 } 50%, 100% { opacity: 0 } }
      `}</style>

      <svg width={W * scale} height={H * scale} viewBox={`0 0 ${W} ${H}`}>
        <rect width={W} height={H} fill="#000" />

        {/* ── top ── */}
        {shiftCar
          ? <CarShiftLights profile={shiftCar.profile} rpm={t.rpm} gear={t.gear} />
          : <ShiftLights pct={t.rpm_pct} flash={limiter} />}
        <text x={40} y={66} fill={YELLOW} fontFamily={fonts.heading} fontSize={44} fontWeight={700} letterSpacing={3}>
          PITWALL
        </text>
        {([
          ['MAP', aid(el.engine_map, el.engine_map_max), 420, false],
          ['TC', aid(el.tc, el.tc_max), 590, el.tc_active],
          ['ABS', aid(el.abs, el.abs_max), 790, el.abs_active],
          ['BB', el.brake_bias > 0 ? el.brake_bias.toFixed(1) : '-', 980, false],
        ] as const).map(([label, value, x, active]) => (
          <g key={label}>
            <Label x={x} y={62} anchor="middle">{label}</Label>
            <Value x={x} y={104} size={42} anchor="middle" color={active ? ORANGE : WHITE}>{value}</Value>
          </g>
        ))}
        {remaining !== null && (
          <g>
            <Label x={W - 40} y={50} size={24} anchor="end">TIME LEFT</Label>
            <Value x={W - 40} y={96} size={44} anchor="end">{fmtDuration(remaining)}</Value>
          </g>
        )}

        {/* frame lines */}
        <g stroke={YELLOW} strokeWidth={3}>
          <line x1={300} y1={118} x2={1100} y2={118} />
          <line x1={500} y1={130} x2={500} y2={720} />
          <line x1={900} y1={130} x2={900} y2={720} />
          <line x1={40} y1={725} x2={W - 40} y2={725} />
        </g>

        <FlagBars color={flagColor} side="left" />
        <FlagBars color={flagColor} side="right" />

        {/* ── left: timing ── */}
        <Label x={70} y={170}>PREDICTED LAPTIME</Label>
        <Value x={70} y={250} size={92} color={shownInvalid ? RED : WHITE}>{fmtDashLap(predicted)}</Value>

        {shownInvalid && (
          <Value x={460} y={170} size={30} anchor="end" color={RED}>INVALID</Value>
        )}

        <Label x={70} y={310}>LAP TIME</Label>
        <Label x={290} y={310}>LAST LAP</Label>
        <Value x={70} y={370} size={56} color={shownInvalid ? RED : WHITE}>{fmtDashLap(lapTime)}</Value>
        <Value x={290} y={370} size={56} color={lastInvalid ? RED : WHITE}>{fmtDashLap(me?.last_lap_time ?? -1)}</Value>

        <Label x={70} y={430}>{trackBest !== null ? 'TRACK BEST' : 'BEST LAP'}</Label>
        <Label x={290} y={430}>DELTA</Label>
        <Value x={70} y={490} size={56} color={trackBest !== null ? '#9ca3af' : WHITE}>{fmtDashLap(trackBest ?? best)}</Value>
        <Value x={290} y={490} size={56} color={delta === null ? WHITE : delta <= 0 ? GREEN : ORANGE}>
          {delta === null ? '--' : fmtSigned(delta)}
        </Value>

        {([
          ['BHD', fmtGap(gapBetween(me, behind, isRace, gaps), '+'), 85,
            isRace && me && behind ? gapColor(gaps.trend(me.id, behind.id), false) : WHITE],
          ['AHD', fmtGap(gapBetween(ahead, me, isRace, gaps), '-'), 215,
            isRace && me && ahead ? gapColor(gaps.trend(ahead.id, me.id), true) : WHITE],
          ['POS', me ? String(meIdx + 1) : '-', 335, WHITE],
          ['LAP', me ? String(me.total_laps + 1) : '-', 435, WHITE],
        ] as const).map(([label, value, x, color]) => (
          <g key={label}>
            <Label x={x} y={580} anchor="middle">{label}</Label>
            <Value x={x} y={640} size={42} anchor="middle" color={color}>{value}</Value>
          </g>
        ))}

        {/* ── centre: rpm, gear, speed ── */}
        <Label x={700} y={175} size={36} anchor="middle">RPM</Label>
        <Value x={700} y={232} size={64} anchor="middle">{Math.round(t.rpm)}</Value>
        <text x={700} y={560} fill={gearColor} fontFamily={fonts.heading} fontSize={400} fontWeight={600}
          textAnchor="middle">
          {t.gear_label}
        </text>
        <Value x={700} y={650} size={76} anchor="middle">{speed}</Value>
        <Label x={700} y={700} size={36} anchor="middle">{settings.speedUnit === 'mph' ? 'MPH' : 'SPEED'}</Label>

        {/* ── right: tyre / brake temps and damage ── */}
        <Label x={1155} y={175} size={36} anchor="middle">TYRES · BRAKES</Label>
        <CarDamage
          dents={vs.dent_severity}
          tireColors={tireColors.length === 4 ? tireColors : [DIM, DIM, DIM, DIM]}
          wear={wearPct}
          flat={vs.tire_flat}
          detached={vs.tire_detached}
          partOff={vs.any_detached}
        />
        {tires && (
          <g>
            <CornerTemps tire={tires[0]} x={1040} y={300} anchor="end" tempFmt={tempFmt} />
            <CornerTemps tire={tires[1]} x={1270} y={300} anchor="start" tempFmt={tempFmt} />
            <CornerTemps tire={tires[2]} x={1040} y={560} anchor="end" tempFmt={tempFmt} />
            <CornerTemps tire={tires[3]} x={1270} y={560} anchor="start" tempFmt={tempFmt} />
          </g>
        )}
        {/* Shown whenever LMU sends it (0 % included); -1 means no data. */}
        {aeroPct !== null && (
          <Value x={1155} y={705} size={32} anchor="middle"
            color={aeroPct > 30 ? RED : aeroPct > 0 ? ORANGE : '#9ca3af'}>
            {`AERO ${aeroPct}%`}
          </Value>
        )}

        {/* ── bottom row ── */}
        <Value x={70} y={778} size={40} color={YELLOW}>
          {(scoring.session_type || 'NO SESSION').toUpperCase()}
        </Value>
        <g
          onClick={(e) => { e.stopPropagation(); setOverlay('voice') }}
          style={{ cursor: 'pointer' }}
        >
          <rect x={262} y={728} width={118} height={62} rx={10} fill="#111" stroke={YELLOW} strokeWidth={3} />
          {/* A headset: headband arc, two ear cups and a microphone arm. */}
          <g fill="none" stroke={YELLOW} strokeWidth={4} strokeLinecap="round">
            <path d="M302 768 L302 758 A19 19 0 0 1 340 758 L340 768" />
            <path d="M338 780 Q338 786 326 786" />
          </g>
          <g fill={YELLOW}>
            <rect x={296} y={762} width={11} height={19} rx={4} />
            <rect x={335} y={762} width={11} height={19} rx={4} />
            <circle cx={323} cy={786} r={3.5} />
          </g>
        </g>
        <g
          onClick={(e) => { e.stopPropagation(); setOverlay('music') }}
          style={{ cursor: 'pointer' }}
        >
          <rect x={390} y={728} width={130} height={62} rx={10} fill="#111" stroke={YELLOW} strokeWidth={3} />
          {/* A music note: two stems joined by a beam, with round heads. */}
          <g fill={YELLOW}>
            <path d="M440 744 L484 736 L484 774 L478 774 L478 746 L446 752 L446 780 L440 780 Z" />
            <ellipse cx={433} cy={780} rx={10} ry={8} />
            <ellipse cx={471} cy={774} rx={10} ry={8} />
          </g>
        </g>
        <WeatherButton x={530} onClick={() => setOverlay('weather')} />
        <DashTextButton x={652} width={200} label="STRATEGY" onClick={() => setOverlay('strategy')} />
        <DashTextButton x={864} width={196} label="STANDINGS" onClick={() => setOverlay('standings')} />
        <FuelWarnIcon x={1080} y={762} on={lowFuel} />
        <PitLimiterIcon x={1180} y={762} on={t.pit_limiter} />
        <HeadlightIcon x={1280} y={762} on={t.headlights} />
      </svg>

      {overlay && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{ position: 'fixed', inset: 0, background: '#0f0f0f', display: 'flex', overflow: 'hidden' }}
        >
          {overlay === 'strategy' ? <PitStrategy onClose={closeOverlay} />
            : overlay === 'music' ? <SpotifyScreen onClose={closeOverlay} />
            : overlay === 'voice' ? <DiscordScreen onClose={closeOverlay} />
            : overlay === 'weather' ? <WeatherScreen onClose={closeOverlay} />
            : <StandingsScreen gaps={gaps} onClose={closeOverlay} />}
        </div>
      )}

      {showControls && !overlay && (
        <div style={{ position: 'fixed', top: 12, left: 12, display: 'flex', gap: 8 }}>
          <button
            onClick={(e) => { e.stopPropagation(); onExit() }}
            style={controlBtn}
          >
            ← Widgets
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
              else document.documentElement.requestFullscreen().catch(() => {})
            }}
            style={controlBtn}
          >
            ⛶ Fullscreen
          </button>
        </div>
      )}
    </div>
  )
}

const controlBtn: React.CSSProperties = {
  background: '#1a1a1aee',
  border: `1px solid ${YELLOW}`,
  color: YELLOW,
  fontFamily: fonts.body,
  fontSize: 20,
  padding: '10px 16px',
  borderRadius: 6,
  cursor: 'pointer',
}
