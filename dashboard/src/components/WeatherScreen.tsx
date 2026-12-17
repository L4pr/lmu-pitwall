import { useEffect, useRef, useState } from 'react'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useSettingsStore } from '../stores/settingsStore'
import { colors, fonts } from '../styles/theme'
import { estimateLapTime } from '../utils/fuelMath'
import {
  resolveWeatherIcon, computeWetState, computeTempTrend, WET_CONFIG, TEMP_CONFIG,
  nodeEtas, nowNodeIndex, forecastSlot, tempColor,
} from '../utils/weather'
import { WeatherTrendChart } from './widgets/WeatherWidget'
import BigButton from './BigButton'

/**
 * Weather, full screen on the Car Dash: what it is doing now, the forecast for
 * the rest of the session, and the last 20 minutes. The same numbers and rules
 * as the Weather widget, only big enough to read at a glance on a tablet.
 */
export default function WeatherScreen({ onClose }: { onClose: () => void }) {
  const weather            = useTelemetryStore((s) => s.session.weather)
  const weatherHistory     = useTelemetryStore((s) => s.weatherHistory)
  const scoringSessionTime = useTelemetryStore((s) => s.scoring.session_time)
  const sessionMinutes     = useTelemetryStore((s) => s.session.session_minutes)
  const sessionAvgLap      = useTelemetryStore((s) => s.telemetry.fuel_avg_lap_time)
  const historicalBest     = useTelemetryStore((s) => s.session.historical_best_lap)
  const connected          = useTelemetryStore((s) => s.connection.status) === 'connected'
  const useHistorical      = useSettingsStore((s) => s.useHistoricalBestLap)
  const toDisplayTemp      = useSettingsStore((s) => s.toDisplayTemp)
  const tempUnitLabel      = useSettingsStore((s) => s.tempUnitLabel)

  const avgLapTime = estimateLapTime({ sessionAvg: sessionAvgLap, trackBest: historicalBest, useTrackBest: useHistorical })
  const tempLabel = tempUnitLabel()

  const airTempC       = weather?.air_temp         ?? 20
  const trackTempC     = weather?.track_temp       ?? 25
  const rainIntensity  = weather?.rain_intensity   ?? 0
  const darkCloud      = weather?.dark_cloud       ?? 0
  const avgPathWetness = weather?.avg_path_wetness ?? 0
  const forecast       = weather?.forecast         ?? []

  const { Icon: NowIcon, color: nowColor } = resolveWeatherIcon(rainIntensity, undefined, darkCloud)
  const wetCfg  = WET_CONFIG[computeWetState(weatherHistory)]
  const tempCfg = TEMP_CONFIG[computeTempTrend(weatherHistory)]

  const etas = nodeEtas(sessionMinutes, scoringSessionTime, avgLapTime)
  const nowIdx = nowNodeIndex(etas)
  // As in the widget: the cloud cover of the forecast point we are at.
  const cloudiness = forecast.length > 0
    ? (forecast[nowIdx]?.sky_type ?? 0) / 10
    : (weather?.cloudiness ?? 0)

  const status = !connected ? 'Not connected to the bridge'
    : !weather ? 'Waiting for the session…'
    : 'Now · forecast for the rest of the session · last 20 minutes'

  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14, padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2 }}>WEATHER</span>
        <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 16, color: connected ? colors.textMuted : colors.accent }}>
          {status}
        </span>
        {/* Big on purpose: it's tapped on a tablet mid-race. */}
        <BigButton onClick={onClose} style={{ minWidth: 200, minHeight: 68, padding: '10px 28px' }}>← BACK</BigButton>
      </div>

      {!weather ? (
        <div style={{
          flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
          fontFamily: fonts.heading, fontSize: 34, color: colors.textMuted,
        }}>
          {connected ? 'No weather from LMU yet.' : 'Waiting for the bridge…'}
        </div>
      ) : (
        <>
          {/* ── now ── */}
          <Card style={{ display: 'flex', alignItems: 'center', gap: 28, padding: '14px 24px' }}>
            <NowIcon size={110} color={nowColor} strokeWidth={1.4} style={{ flexShrink: 0 }} />
            <Stat label="Rain" value={`${(rainIntensity * 100).toFixed(0)}`} unit="%"
              color={rainIntensity > 0.3 ? '#60a5fa' : colors.text} />
            <Stat label="Track wet" value={`${(avgPathWetness * 100).toFixed(0)}`} unit="%"
              color={avgPathWetness > 0.3 ? '#38bdf8' : avgPathWetness > 0.05 ? '#7dd3fc' : colors.text}
              badge={wetCfg} />
            <Stat label="Air" value={toDisplayTemp(airTempC).toFixed(1)} unit={tempLabel}
              color={tempColor(airTempC, false)} />
            <Stat label="Track" value={toDisplayTemp(trackTempC).toFixed(1)} unit={tempLabel}
              color={tempColor(trackTempC, true)} badge={tempCfg} />
            <Stat label="Cloud" value={`${(cloudiness * 100).toFixed(0)}`} unit="%"
              color={cloudiness > 0.6 ? '#9ca3af' : '#facc15'} />
          </Card>

          {/* ── forecast ── */}
          {forecast.length > 0 && (
            <div style={{ display: 'flex', gap: 10 }}>
              {forecast.map((node, i) => {
                const { isNow, isPast, displayRain, icon: { Icon, color }, label } =
                  forecastSlot(node, etas[i], i, nowIdx, rainIntensity, darkCloud)
                const rainColor = displayRain > 0.5 ? '#60a5fa' : displayRain > 0.2 ? '#93c5fd' : colors.textMuted
                return (
                  <div key={i} style={{
                    flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6,
                    background: isNow ? '#1a1a2e' : isPast ? '#0a0a0a' : colors.bgCard,
                    border: `2px solid ${isNow ? colors.accent + '88' : colors.border}`,
                    borderRadius: 8, padding: '10px 6px', opacity: isPast ? 0.45 : 1,
                  }}>
                    <span style={{
                      fontFamily: fonts.heading, fontSize: 26, letterSpacing: 1, lineHeight: 1.1,
                      color: isNow ? colors.accent : colors.textMuted, textAlign: 'center',
                    }}>
                      {/* "12m\n5L" from the widget reads as one line here: "12m · 5L". */}
                      {label.replace('\n', ' · ')}
                    </span>
                    <Icon size={64} color={isPast ? '#4b5563' : color} strokeWidth={1.5} />
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
                      <span style={{ fontFamily: fonts.mono, fontSize: 26, color: '#9ca3af', fontWeight: 600 }}>
                        {toDisplayTemp(node.temperature).toFixed(0)}{tempLabel}
                      </span>
                      <span style={{ fontFamily: fonts.mono, fontSize: 30, color: rainColor, fontWeight: 700 }}>
                        {(displayRain * 100).toFixed(0)}%
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* ── last 20 minutes ── */}
          <Card style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
              <span style={{ fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 2, flex: 1 }}>
                Last 20 minutes
              </span>
              <span style={{ fontFamily: fonts.body, fontSize: 16, color: '#f97316' }}>— track temp</span>
              <span style={{ fontFamily: fonts.body, fontSize: 16, color: '#60a5fa' }}>— rain</span>
            </div>
            {weatherHistory.length < 3 ? (
              // The widget's own "No data yet" is too small to read here.
              <div style={{
                flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
                fontFamily: fonts.heading, fontSize: 28, color: colors.textMuted, letterSpacing: 1,
              }}>
                The trend appears about a minute and a half into the session.
              </div>
            ) : (
              <ChartBox>
                {(height) => (
                  <WeatherTrendChart history={weatherHistory} toDisplayTemp={toDisplayTemp} height={height} fontSize={15} />
                )}
              </ChartBox>
            )}
          </Card>
        </>
      )}
    </div>
  )
}

function Card({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{ background: colors.bgCard, border: `1px solid ${colors.border}`, borderRadius: 8, ...style }}>
      {children}
    </div>
  )
}

/** One reading of "now": a label, a big number and, for some, where it is heading. */
function Stat({ label, value, unit, color, badge }: {
  label: string; value: string; unit: string; color: string
  badge?: { label: string; symbol: string; color: string }
}) {
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontFamily: fonts.body, fontSize: 18, color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 2 }}>
        {label}
      </span>
      <span style={{ fontFamily: fonts.mono, fontSize: 54, fontWeight: 700, color, lineHeight: 1, whiteSpace: 'nowrap' }}>
        {value}<span style={{ fontSize: 26, fontWeight: 400 }}>{unit}</span>
      </span>
      {badge && (
        <span style={{
          alignSelf: 'flex-start', fontFamily: fonts.heading, fontSize: 22, letterSpacing: 1.5, color: badge.color,
          background: `${badge.color}18`, border: `2px solid ${badge.color}66`, borderRadius: 6, padding: '2px 10px',
        }}>
          {badge.symbol} {badge.label}
        </span>
      )}
    </div>
  )
}

/** Gives the chart the height that is left on the screen (the chart needs a number). */
function ChartBox({ children }: { children: (height: number) => React.ReactNode }) {
  const [height, setHeight] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setHeight(Math.floor(entry.contentRect.height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return <div ref={ref} style={{ flex: 1, minHeight: 0 }}>{height > 40 && children(height)}</div>
}
