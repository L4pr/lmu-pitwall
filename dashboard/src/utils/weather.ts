// Weather rules shared by the Weather widget and the Car Dash weather screen:
// which icon a sky gets, whether the track is getting wetter or drying, where
// the temperature is heading, and when each forecast point comes.

import { Sun, CloudSun, Cloud, CloudRain, CloudLightning, CloudFog, CloudDrizzle } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { colors } from '../styles/theme'
import type { WeatherForecastNode } from '../types/telemetry'
import type { WeatherSnapshot } from '../stores/telemetryStore'

export interface WeatherIconDef { Icon: LucideIcon; color: string }

export function resolveWeatherIcon(rainValue: number, skyType?: number, darkCloud?: number): WeatherIconDef {
  if (skyType !== undefined && skyType >= 0 && skyType <= 10) {
    // WNV_SKY: 0=Clear, 1=Light Cloud, 2=Partly Cloudy, 3=Mostly Cloudy, 4=Overcast,
    //          5=Drizzle, 6=Light Rain, 7=Overcast+Light Rain, 8=Rain, 9=Heavy Rain, 10=Storm
    switch (skyType) {
      case 0:  return { Icon: Sun,            color: '#facc15' }
      case 1:  return { Icon: CloudSun,       color: '#94a3b8' }
      case 2:  return { Icon: CloudSun,       color: '#6b7280' }
      case 3:  return { Icon: Cloud,          color: '#9ca3af' }
      case 4:  return { Icon: CloudFog,       color: '#9ca3af' }
      case 5:  return { Icon: CloudDrizzle,   color: '#93c5fd' }
      case 6:  return { Icon: CloudDrizzle,   color: '#60a5fa' }
      case 7:  return { Icon: CloudRain,      color: '#60a5fa' }
      case 8:  return { Icon: CloudRain,      color: '#3b82f6' }
      case 9:  return { Icon: CloudLightning, color: '#f97316' }
      case 10: return { Icon: CloudLightning, color: '#ef4444' }
    }
  }
  if (rainValue > 0.6)  return { Icon: CloudLightning, color: '#f97316' }
  if (rainValue > 0.25) return { Icon: CloudRain,      color: '#60a5fa' }
  if (rainValue > 0.10) return { Icon: CloudDrizzle,   color: '#60a5fa' }
  if (rainValue > 0)    return { Icon: CloudDrizzle,   color: '#93c5fd' }

  const dc = darkCloud ?? 0
  if (dc > 0.70) return { Icon: Cloud,    color: '#6b7280' }  // overcast
  if (dc > 0.40) return { Icon: Cloud,    color: '#9ca3af' }  // mostly cloudy
  if (dc > 0.20) return { Icon: CloudSun, color: '#6b7280' }  // partly cloudy
  if (dc > 0.05) return { Icon: CloudSun, color: '#94a3b8' }  // light cloud
  return                 { Icon: Sun,     color: '#facc15' }  // clear
}

// Wetness state — actual water on track (mAvgPathWetness).
// WET = static threshold (≥40%), DAMP = stable moderate moisture.

export type WetState = 'dry' | 'drying' | 'damp' | 'wetting' | 'wet'

export function computeWetState(history: WeatherSnapshot[]): WetState {
  const COMPARE_WINDOW = 6
  const latest = history[history.length - 1]
  if (!latest) return 'dry'
  const avg = latest.avg_path_wetness
  if (avg >= 0.40) return 'wet'
  if (avg < 0.02)  return 'dry'
  if (history.length >= COMPARE_WINDOW) {
    const old   = history[history.length - COMPARE_WINDOW]
    const delta = avg - old.avg_path_wetness
    if (delta >  0.03) return 'wetting'
    if (delta < -0.03) return 'drying'
  }
  return 'damp'
}

export const WET_CONFIG: Record<WetState, { label: string; symbol: string; color: string }> = {
  dry:     { label: 'DRY',     symbol: '○', color: '#facc15' },
  drying:  { label: 'DRYING',  symbol: '↑', color: '#22c55e' },
  damp:    { label: 'DAMP',    symbol: '~', color: '#6b7280' },
  wetting: { label: 'WETTING', symbol: '↓', color: '#60a5fa' },
  wet:     { label: 'WET',     symbol: '●', color: '#38bdf8' },
}

// Temperature trend — track temp over 90s (grip / rubber / evaporation).

export type TempTrend = 'warming' | 'stable' | 'cooling'

export function computeTempTrend(history: WeatherSnapshot[]): TempTrend {
  const COMPARE_WINDOW = 6
  if (history.length < COMPARE_WINDOW) return 'stable'
  const recent = history[history.length - 1]
  const old    = history[history.length - COMPARE_WINDOW]
  const delta  = recent.track_temp - old.track_temp
  if (delta >  1.5) return 'warming'
  if (delta < -1.0) return 'cooling'
  return 'stable'
}

export const TEMP_CONFIG: Record<TempTrend, { label: string; symbol: string; color: string }> = {
  warming: { label: 'WARMING', symbol: '↑', color: '#f97316' },
  stable:  { label: 'STABLE',  symbol: '→', color: '#6b7280' },
  cooling: { label: 'COOLING', symbol: '↓', color: '#94a3b8' },
}

// Correct session fractions: START=0%, NODE_25=25%, NODE_50=50%, NODE_75=75%, FINISH=100%
export const NODE_FRACTIONS = [0.0, 0.25, 0.5, 0.75, 1.0]

export interface NodeEta {
  minutes: number       // minutes until this node; negative = already passed
  laps: number | null   // estimated laps remaining; null = no avg lap time yet
}

export function formatEta(eta: NodeEta): string {
  const { minutes, laps } = eta
  if (minutes < 1) return '< 1 min'
  const lapStr = laps !== null && laps > 0 ? `\n${laps}L` : ''
  if (minutes >= 60) return `${(minutes / 60).toFixed(1)}h${lapStr}`
  return `${Math.round(minutes)}m${lapStr}`
}

export function formatAgo(minutes: number): string {
  const abs = Math.abs(minutes)
  if (abs < 1) return 'just now'
  if (abs >= 60) return `${(abs / 60).toFixed(1)}h ago`
  return `${Math.round(abs)}m ago`
}

export function tempColor(temp: number, isTrack: boolean): string {
  const cold = isTrack ? 20 : 12
  const hot  = isTrack ? 50 : 35
  if (temp <= cold) return '#60a5fa'
  if (temp >= hot)  return colors.accent
  return colors.success
}

/** Minutes (and laps, with an average lap time) until each forecast point. */
export function nodeEtas(sessionMinutes: number, sessionTime: number, avgLapTime: number): NodeEta[] {
  const sessionTotalSeconds = sessionMinutes * 60
  return NODE_FRACTIONS.map(f => {
    const minutesAway = sessionTotalSeconds > 0
      ? (f * sessionTotalSeconds - sessionTime) / 60
      : 999  // session duration unknown → show all as future
    const laps = avgLapTime > 0
      ? Math.round(minutesAway * 60 / avgLapTime)
      : null
    return { minutes: minutesAway, laps }
  })
}

/** The forecast point we are at now: the last one whose time has passed (0 at the very start). */
export function nowNodeIndex(etas: NodeEta[]): number {
  let nowIdx = 0
  for (let i = 0; i < etas.length; i++) {
    if (etas[i].minutes <= 0) nowIdx = i
  }
  return nowIdx
}

/** What one forecast point shows: its rain chance and icon, and its label. */
export function forecastSlot(node: WeatherForecastNode, eta: NodeEta, i: number, nowIdx: number,
  liveRain: number, liveDarkCloud: number) {
  const isNow  = i === nowIdx
  const isPast = i < nowIdx

  // NOW: live mRaining; future: blend live→forecast over 30 min; past: REST data
  let displayRain: number
  let icon: WeatherIconDef
  if (isNow) {
    displayRain = liveRain
    icon = resolveWeatherIcon(liveRain, undefined, liveDarkCloud)
  } else if (!isPast) {
    const liveWeight = Math.max(0, 1 - eta.minutes / 30)
    displayRain = liveRain * liveWeight + node.rain_chance * (1 - liveWeight)
    icon = liveWeight > 0.1
      ? resolveWeatherIcon(displayRain)
      : resolveWeatherIcon(node.rain_chance, node.sky_type)
  } else {
    displayRain = node.rain_chance
    icon = resolveWeatherIcon(node.rain_chance, node.sky_type)
  }
  const label = isNow ? 'NOW' : isPast ? formatAgo(eta.minutes) : formatEta(eta)
  return { isNow, isPast, displayRain, icon, label }
}
