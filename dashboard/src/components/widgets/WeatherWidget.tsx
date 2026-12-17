import {
  ComposedChart, Line, Area,
  XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { useTelemetryStore } from '../../stores/telemetryStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { colors, fonts } from '../../styles/theme'
import type { WeatherForecastNode } from '../../types/telemetry'
import type { WeatherSnapshot } from '../../stores/telemetryStore'
import { estimateLapTime } from '../../utils/fuelMath'
import {
  resolveWeatherIcon, computeWetState, computeTempTrend, WET_CONFIG, TEMP_CONFIG,
  nodeEtas, nowNodeIndex, forecastSlot, tempColor, type NodeEta,
} from '../../utils/weather'

// ---------------------------------------------------------------------------
// Trend chart — dual Y-axis (track temp + rain %), Recharts
// ---------------------------------------------------------------------------

interface ChartPoint {
  minutesAgo: number
  trackTemp: number | null
  rainPct: number | null
}

export function WeatherTrendChart({ history, toDisplayTemp, height = 90, fontSize = 9 }: {
  history: WeatherSnapshot[]
  toDisplayTemp: (c: number) => number
  height?: number
  fontSize?: number
}) {
  if (history.length < 3) {
    return (
      <div style={{
        height, display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: '#4b5563', fontSize: 11, fontFamily: fonts.body,
      }}>
        No data yet
      </div>
    )
  }

  const nowTs = history[history.length - 1].ts
  const data: ChartPoint[] = history.map(snap => ({
    // At its real time: rounded to whole minutes, two samples 30 s apart
    // landed on the same spot and the line jumped straight up there.
    minutesAgo: (snap.ts - nowTs) / 60000,
    trackTemp: toDisplayTemp(snap.track_temp),
    rainPct: snap.rain_intensity * 100,
  }))

  const trackTemps = data.map(d => d.trackTemp as number)
  const domainMin = Math.floor(Math.min(...trackTemps)) - 2
  const domainMax = Math.ceil(Math.max(...trackTemps))  + 2

  const xTickFormatter = (val: number) => val === 0 ? 'now' : `${val}m`

  // Generate sensible X ticks across the available history window
  const oldestMinute = data[0].minutesAgo  // negative number, e.g. -20
  const tickStep = oldestMinute <= -15 ? 5 : oldestMinute <= -8 ? 4 : 2
  const xTicks: number[] = []
  for (let t = Math.ceil(oldestMinute); t <= 0; t++) {
    if (t % tickStep === 0) xTicks.push(t)
  }
  if (!xTicks.includes(0)) xTicks.push(0)

  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
        <CartesianGrid stroke="#2a2a2a" strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="minutesAgo"
          type="number"
          domain={[oldestMinute, 0]}
          ticks={xTicks}
          tickFormatter={xTickFormatter}
          tick={{ fill: '#6b7280', fontSize, fontFamily: fonts.mono }}
          axisLine={false}
          tickLine={false}
        />
        <YAxis yAxisId="temp" hide domain={[domainMin, domainMax]} width={0} />
        <YAxis yAxisId="rain" orientation="right" hide domain={[0, 100]} width={0} />
        <Tooltip
          contentStyle={{
            background: '#0f0f0f', border: '1px solid #374151',
            fontFamily: fonts.mono, fontSize: 11, borderRadius: 4,
          }}
          labelFormatter={(val) => Math.round(Number(val)) === 0 ? 'now' : `${Math.round(Number(val))}m`}
          formatter={(value, name) => {
            const n = Number(value)
            if (name === 'trackTemp') return [`${n.toFixed(1)}°`, 'Track']
            if (name === 'rainPct')   return [`${n.toFixed(0)}%`, 'Rain']
            return [String(value), String(name)]
          }}
        />
        {/* Rain fill + line (rendered first so track line sits on top) */}
        <Area
          yAxisId="rain"
          type="monotone"
          dataKey="rainPct"
          stroke="#60a5fa"
          strokeWidth={2}
          fill="#60a5fa"
          fillOpacity={0.15}
          dot={false}
          connectNulls={false}
          // No drawing animation: this re-renders with every telemetry update,
          // which restarted it each time, so the line never appeared.
          isAnimationActive={false}
        />
        {/* Track temp line */}
        <Line
          yAxisId="temp"
          type="monotone"
          dataKey="trackTemp"
          stroke="#f97316"
          strokeWidth={2}
          dot={false}
          connectNulls={false}
          // No drawing animation: this re-renders with every telemetry update,
          // which restarted it each time, so the line never appeared.
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
  )
}

// ---------------------------------------------------------------------------
// Forecast panel
// ---------------------------------------------------------------------------

function ForecastPanel({ nodes, toDisplayTemp, tempLabel, nodeEta, liveRain, liveDarkCloud }: {
  nodes: WeatherForecastNode[]
  toDisplayTemp: (c: number) => number
  tempLabel: string
  nodeEta: NodeEta[]
  liveRain: number
  liveDarkCloud: number
}) {
  if (nodes.length === 0) return null

  const nowIdx = nowNodeIndex(nodeEta)

  return (
    <div>
      <div style={{
        fontFamily: fonts.body, fontSize: 11, color: colors.textMuted,
        textTransform: 'uppercase', letterSpacing: 2, marginBottom: 5,
      }}>Forecast</div>
      <div style={{ display: 'flex', gap: 3 }}>
        {nodes.map((node, i) => {
          const eta    = nodeEta[i]
          const { isNow, isPast, displayRain, icon: { Icon, color }, label } =
            forecastSlot(node, eta, i, nowIdx, liveRain, liveDarkCloud)
          const rainColor = displayRain > 0.5 ? '#60a5fa' : displayRain > 0.2 ? '#93c5fd' : colors.textMuted


          return (
            <div key={i} style={{
              flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
              background: isNow ? '#1a1a2e' : isPast ? '#0a0a0a' : '#111',
              borderRadius: 4, padding: '6px 4px',
              border: `1px solid ${isNow ? colors.accent + '66' : colors.border}`,
              minWidth: 0,
              opacity: isPast ? 0.45 : 1,
            }}>
              <span style={{
                fontFamily: fonts.mono, fontSize: 10,
                color: isNow ? colors.accent : colors.textMuted,
                letterSpacing: 0.3, textAlign: 'center', lineHeight: 1.3,
                whiteSpace: 'pre-line',
              }}>
                {label}
              </span>
              <Icon size={28} color={isPast ? '#4b5563' : color} strokeWidth={1.6} />
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 4 }}>
                <span style={{ fontFamily: fonts.mono, fontSize: 13, color: '#9ca3af', fontWeight: 600 }}>
                  {toDisplayTemp(node.temperature).toFixed(0)}{tempLabel}
                </span>
                <span style={{ fontFamily: fonts.mono, fontSize: 13, color: rainColor, fontWeight: 700 }}>
                  {(displayRain * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function Divider() {
  return <div style={{ height: 1, background: colors.border, flexShrink: 0 }} />
}

// ---------------------------------------------------------------------------
// Main widget
// ---------------------------------------------------------------------------

export default function WeatherWidget() {
  const weather            = useTelemetryStore((s) => s.session.weather)
  const weatherHistory     = useTelemetryStore((s) => s.weatherHistory)
  const scoringSessionTime = useTelemetryStore((s) => s.scoring.session_time)
  const sessionMinutes     = useTelemetryStore((s) => s.session.session_minutes)
  const sessionAvgLap      = useTelemetryStore((s) => s.telemetry.fuel_avg_lap_time)
  const historicalBest     = useTelemetryStore((s) => s.session.historical_best_lap)
  const useHistorical      = useSettingsStore((s) => s.useHistoricalBestLap)
  // Until this session has a lap of its own, the best lap ever here stands in.
  const avgLapTime         = estimateLapTime({ sessionAvg: sessionAvgLap, trackBest: historicalBest, useTrackBest: useHistorical })
  const toDisplayTemp      = useSettingsStore((s) => s.toDisplayTemp)
  const tempUnitLabel      = useSettingsStore((s) => s.tempUnitLabel)
  const weatherDetail      = useSettingsStore((s) => s.weatherDetail)

  const airTempC       = weather?.air_temp          ?? 20
  const trackTempC     = weather?.track_temp        ?? 25
  const rainIntensity  = weather?.rain_intensity    ?? 0
  const darkCloud      = weather?.dark_cloud        ?? 0
  const avgPathWetness = weather?.avg_path_wetness  ?? 0
  const forecast       = weather?.forecast          ?? []

  const airTemp   = toDisplayTemp(airTempC)
  const trackTemp = toDisplayTemp(trackTempC)
  const tempLabel = tempUnitLabel()

  const { Icon: CurrentIcon, color: iconColor } = resolveWeatherIcon(rainIntensity, undefined, darkCloud)
  const hasHistory = weatherHistory.length >= 3

  const wetState  = computeWetState(weatherHistory)
  const tempTrend = computeTempTrend(weatherHistory)
  const wetCfg    = WET_CONFIG[wetState]
  const tempCfg   = TEMP_CONFIG[tempTrend]

  // Compute ETA for each forecast node based on actual session fractions
  const nodeEta: NodeEta[] = nodeEtas(sessionMinutes, scoringSessionTime, avgLapTime)

  // Derive cloudiness from the current forecast node's sky_type (0–10 → 0.0–1.0).
  // The backend always sends the START node value which reflects session-begin conditions,
  // not current conditions. Fall back to the backend value only when no forecast exists.
  const nowForecastIdx = nodeEta.reduce((idx, eta, i) => eta.minutes <= 0 ? i : idx, 0)
  const cloudiness = forecast.length > 0
    ? (forecast[nowForecastIdx]?.sky_type ?? 0) / 10
    : (weather?.cloudiness ?? 0)

  return (
    <div style={{
      width: '100%', height: '100%',
      display: 'flex', flexDirection: 'column',
      padding: '8px 12px', gap: 7,
      boxSizing: 'border-box', overflowY: 'auto',
    }}>

      {/* ── Row 1: icon + rain % + track wet % + wetness badge ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <CurrentIcon size={32} color={iconColor} strokeWidth={1.5} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
          <span style={{ fontFamily: fonts.body, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>Rain</span>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: rainIntensity > 0.3 ? '#60a5fa' : colors.textMuted, fontWeight: 700, lineHeight: 1 }}>
            {(rainIntensity * 100).toFixed(0)}<span style={{ fontSize: 12, fontWeight: 400 }}>%</span>
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
          <span style={{ fontFamily: fonts.body, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>Track wet</span>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: avgPathWetness > 0.3 ? '#38bdf8' : avgPathWetness > 0.05 ? '#7dd3fc' : colors.textMuted, fontWeight: 700, lineHeight: 1 }}>
            {(avgPathWetness * 100).toFixed(0)}<span style={{ fontSize: 12, fontWeight: 400 }}>%</span>
          </span>
        </div>
        {/* Wetness state badge */}
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, flexShrink: 0,
          background: `${wetCfg.color}18`, border: `1px solid ${wetCfg.color}55`,
          borderRadius: 6, padding: '4px 8px', minWidth: 58,
        }}>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: wetCfg.color, lineHeight: 1, fontWeight: 700 }}>{wetCfg.symbol}</span>
          <span style={{ fontFamily: fonts.body, fontSize: 9, color: wetCfg.color, letterSpacing: 1, textTransform: 'uppercase' }}>{wetCfg.label}</span>
        </div>
      </div>

      <Divider />

      {/* ── Row 2: temperatures + cloud + temp trend badge ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontFamily: fonts.body, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>Air</span>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: tempColor(airTempC, false), fontWeight: 700, lineHeight: 1 }}>
            {airTemp.toFixed(1)}<span style={{ fontSize: 12, fontWeight: 400 }}>{tempLabel}</span>
          </span>
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontFamily: fonts.body, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>Track</span>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: tempColor(trackTempC, true), fontWeight: 700, lineHeight: 1 }}>
            {trackTemp.toFixed(1)}<span style={{ fontSize: 12, fontWeight: 400 }}>{tempLabel}</span>
          </span>
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontFamily: fonts.body, fontSize: 11, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>Cloud</span>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: cloudiness > 0.6 ? '#9ca3af' : '#facc15', fontWeight: 700, lineHeight: 1 }}>
            {(cloudiness * 100).toFixed(0)}<span style={{ fontSize: 12, fontWeight: 400 }}>%</span>
          </span>
        </div>
        {/* Temperature trend badge */}
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1, flexShrink: 0,
          background: `${tempCfg.color}18`, border: `1px solid ${tempCfg.color}55`,
          borderRadius: 6, padding: '4px 8px', minWidth: 58,
        }}>
          <span style={{ fontFamily: fonts.mono, fontSize: 18, color: tempCfg.color, lineHeight: 1, fontWeight: 700 }}>{tempCfg.symbol}</span>
          <span style={{ fontFamily: fonts.body, fontSize: 9, color: tempCfg.color, letterSpacing: 1, textTransform: 'uppercase' }}>{tempCfg.label}</span>
        </div>
      </div>

      {/* ── Row 3: forecast ── */}
      {weatherDetail !== 'compact' && forecast.length > 0 && (
        <>
          <Divider />
          <ForecastPanel
            nodes={forecast}
            toDisplayTemp={toDisplayTemp}
            tempLabel={tempLabel}
            nodeEta={nodeEta}
            liveRain={rainIntensity}
            liveDarkCloud={darkCloud}
          />
        </>
      )}

      {/* ── Row 4: 20 min trend chart ── */}
      {weatherDetail === 'full' && hasHistory && (
        <>
          <Divider />
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
              <span style={{ fontFamily: fonts.body, fontSize: 10, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 1 }}>
                20 min trend
              </span>
              <div style={{ display: 'flex', gap: 10 }}>
                <span style={{ fontFamily: fonts.body, fontSize: 10, color: '#f97316' }}>— track temp</span>
                <span style={{ fontFamily: fonts.body, fontSize: 10, color: '#60a5fa' }}>— rain</span>
              </div>
            </div>
            <WeatherTrendChart history={weatherHistory} toDisplayTemp={toDisplayTemp} />
          </div>
        </>
      )}
    </div>
  )
}
