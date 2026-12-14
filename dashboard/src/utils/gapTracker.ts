// Live time gap between two cars on track, the way a pit wall measures it:
// how long ago the car in front was where the car behind is now.
//
// LMU's own time-behind-leader figures only move at the timing lines, and
// comparing best laps says nothing about the gap on the road. Here every car's
// progress (laps + fraction of a lap) is sampled with the session clock at
// each scoring update (5 Hz), so the gap is known everywhere on the lap.

import type { VehicleScoring } from '../types/telemetry'

interface Sample {
  progress: number // laps, fractional
  t: number        // session time (s)
}

interface CarLike {
  id: number
  total_laps: number
  lap_dist: number
  in_pits: boolean
}

/** Samples older than this are dropped: about two laps of the slowest car. */
const KEEP_SEC = 600

export class GapTracker {
  private cars = new Map<number, Sample[]>()
  private lastT = -1

  reset(): void {
    this.cars.clear()
    this.lastT = -1
  }

  /** Feed one scoring update. */
  update(vehicles: readonly CarLike[], sessionTime: number, trackLength: number): void {
    if (!(trackLength > 0)) return
    if (sessionTime < this.lastT) this.reset() // new session or restart
    if (sessionTime === this.lastT) return
    this.lastT = sessionTime
    for (const v of vehicles) {
      // In the pit lane lap_dist isn't a place on the track (it can be negative).
      if (v.in_pits || v.lap_dist < 0) continue
      const progress = v.total_laps + Math.min(v.lap_dist, trackLength) / trackLength
      let s = this.cars.get(v.id)
      if (!s) this.cars.set(v.id, (s = []))
      const last = s[s.length - 1]
      // Progress only goes up; a drop means a reset or a jump back to the pits.
      if (last && progress < last.progress) s.length = 0
      s.push({ progress, t: sessionTime })
      while (s.length > 2 && sessionTime - s[0].t > KEEP_SEC) s.shift()
    }
  }

  /**
   * Gap in seconds from `frontId` to `backId` (behind it), or the whole laps
   * between them as a string like "1L". null when it can't be measured yet.
   */
  gap(frontId: number, backId: number): number | string | null {
    const f = this.cars.get(frontId)
    const b = this.cars.get(backId)
    if (!f?.length || !b?.length) return null
    const bNow = b[b.length - 1]
    const fNow = f[f.length - 1]
    const laps = Math.floor(fNow.progress - bNow.progress)
    if (laps >= 1) return `${laps}L`
    // When was the front car where the back car is now?
    const p = bNow.progress
    if (p > fNow.progress) return null // the "front" car is behind on the road
    const t = timeAt(f, p)
    if (t === null) return null // not sampled that far back yet
    return Math.max(0, bNow.t - t)
  }

  /**
   * How the gap from `frontId` to `backId` changed over the last lap: the gap
   * now minus the gap at this same place on the track one lap ago. Positive:
   * the back car lost time; negative: it gained. Comparing the same place
   * keeps out the corners where one car is always quicker than the other.
   * null until both cars have a lap of samples, or when the two swapped
   * places on the road during that lap.
   */
  trend(frontId: number, backId: number): number | null {
    const now = this.gap(frontId, backId)
    if (typeof now !== 'number') return null
    const f = this.cars.get(frontId)!
    const b = this.cars.get(backId)!
    const p = b[b.length - 1].progress - 1
    const tb = timeAt(b, p)
    const tf = timeAt(f, p)
    if (tb === null || tf === null || tf > tb) return null
    return now - (tb - tf)
  }
}

/** Session time at which a car was at `p` laps (interpolated); null if not sampled. */
function timeAt(s: readonly Sample[], p: number): number | null {
  if (!s.length || p < s[0].progress || p > s[s.length - 1].progress) return null
  // Progress never goes down within a car's samples (update() starts over
  // when it would), so binary search for the first sample past p.
  let lo = 0, hi = s.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (s[mid].progress > p) hi = mid
    else lo = mid + 1
  }
  const i = Math.min(lo, s.length - 1)
  const a = s[i - 1] ?? s[i]
  const c = s[i]
  return c.progress === a.progress ? c.t : a.t + ((p - a.progress) / (c.progress - a.progress)) * (c.t - a.t)
}

/**
 * Gap from `front` to `back` (back is behind): seconds, or "1L" when a lap or
 * more down. Races use the live gap on track (see GapTracker), falling back on
 * LMU's timing while that isn't measured yet; other sessions compare best laps.
 */
export function gapBetween(front: VehicleScoring | undefined, back: VehicleScoring | undefined, isRace: boolean, live: GapTracker): number | string | null {
  if (!front || !back) return null
  if (isRace) {
    const g = live.gap(front.id, back.id)
    if (g !== null) return g
    if (back.laps_behind_leader !== front.laps_behind_leader) return null
    const t = back.time_behind_leader - front.time_behind_leader
    return t >= 0 ? t : null
  }
  if (front.best_lap_time <= 0 || back.best_lap_time <= 0) return null
  return back.best_lap_time - front.best_lap_time
}

/** A gap that changed less than this over the last lap counts as steady. */
export const GAP_TREND_MIN = 0.05

/**
 * Whether a gap's change over the last lap (GapTracker.trend) is good for
 * you: 1 good, -1 bad, 0 steady or unknown. To a car behind you a growing gap
 * is good; to a car ahead a shrinking one is.
 */
export function trendForYou(trend: number | null, youAreBehind: boolean): 1 | -1 | 0 {
  if (trend === null || Math.abs(trend) < GAP_TREND_MIN) return 0
  return (trend > 0) !== youAreBehind ? 1 : -1
}
