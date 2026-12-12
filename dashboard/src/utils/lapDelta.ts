/**
 * A delta to your best lap that the dashboard works out itself, so it keeps
 * running when LMU stops giving one (an invalidated lap).
 *
 * Every lap is recorded as time-at-distance. When LMU's best lap changes to a
 * lap we recorded, that recording becomes the reference; the delta is then the
 * current lap's elapsed time minus the reference's time at the same distance.
 *
 * LMU only rewrites lap distance 5 times a second, so between updates the
 * distance is carried forward with the car's speed — otherwise the delta
 * would saw-tooth by a couple of tenths.
 */

interface LapTrace {
  dist: number[]   // metres, increasing
  time: number[]   // seconds into the lap at that distance
  lapTime: number
}

export interface LapDeltaInput {
  et: number            // session time now (s)
  lapStartEt: number    // session time this lap started (s)
  lapDist: number       // distance into the lap from scoring (m)
  speedMs: number
  bestLapTime: number   // LMU's best lap (s); <= 0 = none
  trackLength: number   // m; 0 = unknown
}

const MATCH_TOLERANCE_S = 0.05   // a recorded lap "is" the best lap within this
const MAX_EXTRAPOLATE_S = 0.5    // carry distance forward at most this long
const KEEP_CANDIDATES = 3

export class LapDeltaTracker {
  private lapStart = -1
  private cur: LapTrace = { dist: [], time: [], lapTime: 0 }
  private candidates: LapTrace[] = []
  private ref: LapTrace | null = null
  private rawDist = -1
  private rawDistEt = 0

  reset(): void {
    this.lapStart = -1
    this.cur = { dist: [], time: [], lapTime: 0 }
    this.candidates = []
    this.ref = null
    this.rawDist = -1
  }

  /** Feed one telemetry tick. Returns the delta to the best lap, or null. */
  update(i: LapDeltaInput): number | null {
    if (i.lapStartEt < 0 || i.et <= 0) return null

    if (i.lapStartEt !== this.lapStart) {
      if (this.lapStart >= 0 && i.lapStartEt > this.lapStart) {
        // A lap just finished: keep its trace in case it is the new best.
        this.cur.lapTime = i.lapStartEt - this.lapStart
        if (this.cur.dist.length > 10) {
          this.candidates.push(this.cur)
          if (this.candidates.length > KEEP_CANDIDATES) this.candidates.shift()
        }
      } else if (this.lapStart >= 0) {
        // Time went backwards: a new session or a restart.
        this.reset()
      }
      this.lapStart = i.lapStartEt
      this.cur = { dist: [], time: [], lapTime: 0 }
    }

    // Adopt the recording that matches LMU's best lap.
    if (i.bestLapTime > 0 && (!this.ref || Math.abs(this.ref.lapTime - i.bestLapTime) > MATCH_TOLERANCE_S)) {
      const match = this.candidates.find((c) => Math.abs(c.lapTime - i.bestLapTime) <= MATCH_TOLERANCE_S)
      if (match) this.ref = match
    }

    const elapsed = i.et - i.lapStartEt

    // Distance now, carried forward between the 5 Hz scoring updates.
    if (i.lapDist !== this.rawDist) {
      this.rawDist = i.lapDist
      this.rawDistEt = i.et
    }
    let dist = this.rawDist + i.speedMs * Math.min(MAX_EXTRAPOLATE_S, Math.max(0, i.et - this.rawDistEt))
    // Just past the line, scoring can still hold the old lap's distance.
    if (elapsed < 5 && i.trackLength > 0 && dist > i.trackLength * 0.5) dist = 0
    if (i.trackLength > 0) dist = Math.min(dist, i.trackLength)

    const d = this.cur.dist
    if (d.length === 0 || dist > d[d.length - 1]) {
      d.push(dist)
      this.cur.time.push(elapsed)
    }

    if (!this.ref) return null
    const refTime = timeAt(this.ref, dist)
    return refTime === null ? null : elapsed - refTime
  }
}

/** Reference lap's time at `dist`, linearly interpolated. */
function timeAt(t: LapTrace, dist: number): number | null {
  const d = t.dist
  if (d.length < 2 || dist < d[0] || dist > d[d.length - 1]) return null
  let lo = 0, hi = d.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (d[mid] <= dist) lo = mid
    else hi = mid
  }
  const span = d[hi] - d[lo]
  const f = span > 0 ? (dist - d[lo]) / span : 0
  return t.time[lo] + f * (t.time[hi] - t.time[lo])
}
