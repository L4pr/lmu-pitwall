// Every car's completed laps, for the class standings on the Car Dash: the
// average of the last five laps (races) and the sector times of each car's
// fastest lap (practice and qualifying).
//
// LMU's scoring only carries each car's last and best lap, so the laps are
// collected here, from every scoring update, while the dashboard is open.

interface CarLike {
  id: number
  total_laps: number
  in_pits: boolean
  last_lap_time: number
  last_sector1: number // S1
  last_sector2: number // S1 + S2
}

interface LoggedLap {
  time: number
  /** S1, S2, S3; null when LMU gave no sector times for the lap. */
  sectors: [number, number, number] | null
  /** Driven on track all the way: no out lap, no in lap. */
  clean: boolean
}

interface CarLog {
  prevLaps: number
  /** The lap being driven touched the pit lane (or began before we saw it). */
  pitThisLap: boolean
  laps: LoggedLap[]
}

/** Laps kept per car; plenty for a long practice session. */
const KEEP_LAPS = 300
/** Lap times closer than this are the same lap. */
export const SAME_TIME = 0.0005

/** S1, S2, S3 from S1 and S1+S2; null unless they add up (0 < S1 < S1+S2 < lap). */
export function splitSectors(lap: number, s1: number, s12: number): [number, number, number] | null {
  return s1 > 0 && s12 > s1 && lap > s12 ? [s1, s12 - s1, lap - s12] : null
}

export class CarLapLog {
  private cars = new Map<number, CarLog>()
  private session = ''
  private lastT = -1

  reset(): void {
    this.cars.clear()
    this.lastT = -1
  }

  /** Feed one scoring update. */
  update(vehicles: readonly CarLike[], sessionType: string, sessionTime: number): void {
    if (sessionType !== this.session || sessionTime < this.lastT) {
      this.reset()
      this.session = sessionType
    }
    this.lastT = sessionTime
    for (const v of vehicles) {
      const c = this.cars.get(v.id)
      if (!c || v.total_laps < c.prevLaps) {
        // First sight of this car (or it was reset): the lap it is on began
        // before we were watching, so it doesn't count.
        this.cars.set(v.id, { prevLaps: v.total_laps, pitThisLap: true, laps: [] })
        continue
      }
      if (v.total_laps > c.prevLaps) {
        // One lap done. More than one at once means updates were missed, and
        // the time below belongs to the last of them only: skip it.
        if (v.total_laps === c.prevLaps + 1 && v.last_lap_time > 0) {
          const sectors = splitSectors(v.last_lap_time, v.last_sector1, v.last_sector2)
          c.laps.push({ time: v.last_lap_time, sectors, clean: !c.pitThisLap && !v.in_pits })
          if (c.laps.length > KEEP_LAPS) c.laps.shift()
        }
        c.prevLaps = v.total_laps
        c.pitThisLap = v.in_pits
      } else if (v.in_pits) {
        c.pitThisLap = true
      }
    }
  }

  /** Average of the car's last (up to) `count` clean laps, and how many that was. */
  average(id: number, count: number): { avg: number; laps: number } | null {
    const laps = this.cars.get(id)?.laps ?? []
    const times: number[] = [] // newest first
    for (let i = laps.length - 1; i >= 0 && times.length < count; i--) {
      if (laps[i].clean) times.push(laps[i].time)
    }
    if (!times.length) return null
    let sum = 0
    for (let i = times.length - 1; i >= 0; i--) sum += times[i] // oldest first
    return { avg: sum / times.length, laps: times.length }
  }

  /** Sector times of the lap that took `bestLap`; null if we didn't see that lap. */
  sectorsOf(id: number, bestLap: number): [number, number, number] | null {
    if (!(bestLap > 0)) return null
    const laps = this.cars.get(id)?.laps ?? []
    for (let i = laps.length - 1; i >= 0; i--) {
      if (laps[i].sectors && Math.abs(laps[i].time - bestLap) < SAME_TIME) return laps[i].sectors
    }
    return null
  }
}
