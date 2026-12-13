// Live time gap between two cars on track, the way a pit wall measures it:
// how long ago the car in front was where the car behind is now.
//
// LMU's own time-behind-leader figures only move at the timing lines, and
// comparing best laps says nothing about the gap on the road. Here every car's
// progress (laps + fraction of a lap) is sampled with the session clock at
// each scoring update (5 Hz), so the gap is known everywhere on the lap.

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
    if (p < f[0].progress) return null // not sampled that far back yet
    let i = f.length - 1
    while (i > 0 && f[i - 1].progress > p) i--
    const a = f[i - 1] ?? f[i]
    const c = f[i]
    const t = c.progress === a.progress ? c.t : a.t + ((p - a.progress) / (c.progress - a.progress)) * (c.t - a.t)
    return Math.max(0, bNow.t - t)
  }
}
