// Pit stop options for the Pit Strategy panel: what to put in if you pit now,
// or as late as the tank allows. Same lap/fuel model as the Fuel widget.

export interface StrategyInput {
  fuel: number            // litres in the tank
  fuelCapacity: number    // litres
  fuelPerLap: number      // litres per lap; 0 = unknown
  avgLapTime: number      // seconds; 0 = unknown
  sessionLaps: number     // > 0 for a lap-based race
  laps: number            // laps you've completed (game lap counter)
  remainingSec: number    // session time left, for a timed race
  lapReserve: number      // extra laps of margin (setting)
  /** Timed race: where you and the overall leader are, so the finish can wait
   *  for the leader to take the flag. Leave out for other sessions. */
  race?: RaceProgress | null
  /** VE car: current energy 0–1 and energy per lap 0–1; null for fuel-only cars. */
  energy: { level: number; perLap: number | null } | null
}

/** What to put in at a stop: litres to add, or the energy % to fill to. */
export interface StopPlan {
  /** Laps from now until the stop (0 = this lap). */
  inLaps: number
  fuelToAdd: number | null
  energyTargetPct: number | null
  /** Stops still needed after this one, because the tank can't hold it all. */
  extraStops: number
}

export interface Strategy {
  lapsToFinish: number | null
  /** Laps the tank (or energy, whichever runs out first) lasts. */
  lapsOnTank: number | null
  noStopNeeded: boolean
  pitNow: StopPlan | null
  pitLatest: StopPlan | null
}

/** Where you and the overall leader are in a timed race. */
export interface RaceProgress {
  /** Your progress through the current lap, 0–1. */
  myFrac: number
  /** The overall leader's progress through its lap (0–1). */
  leaderFrac: number
  /** Lap times the leader might do from here (its last and best lap), in
   *  seconds; the one that needs the most fuel is used. */
  leaderLapTimes: number[]
}

/**
 * Times you still cross the line in a timed race, the current lap included.
 *
 * The chequered flag comes out for the overall leader, who may be in a faster
 * class: the first time the leader crosses the line once the clock has run
 * out. You then finish at your own next crossing after that. Counting only
 * "time left / lap time" misses both the leader's last lap and your own lap
 * to the flag, which leaves you short of fuel at the end.
 */
export function timedRaceCrossings(remainingSec: number, myLapTime: number, p: RaceProgress): number {
  const clamp = (f: number) => Math.min(1, Math.max(0, f))
  const myToLine = (1 - clamp(p.myFrac)) * myLapTime
  const crossings = (leaderLapTime: number) => {
    const leaderToLine = (1 - clamp(p.leaderFrac)) * leaderLapTime
    const leaderLaps = Math.max(0, ceilClean((remainingSec - leaderToLine) / leaderLapTime))
    const flagAt = leaderToLine + leaderLaps * leaderLapTime
    return Math.max(0, ceilClean((flagAt - myToLine) / myLapTime)) + 1
  }
  // Running short is worse than a lap too much: take the leader pace that
  // keeps you out longest.
  return Math.max(...p.leaderLapTimes.map(crossings))
}

/**
 * Laps of driving left to the finish, the lap reserve included. In a timed race
 * with {@link RaceProgress} this is exact distance: the part of the current lap
 * already driven doesn't need fuel any more.
 */
export function lapsToFinish(i: Pick<StrategyInput, 'avgLapTime' | 'sessionLaps' | 'laps' | 'remainingSec' | 'lapReserve' | 'race'>): number | null {
  if (!(i.avgLapTime > 10 && i.avgLapTime < 600)) return null
  if (i.sessionLaps > 0) return Math.max(0, i.sessionLaps - i.laps) + i.lapReserve
  if (i.race && i.race.leaderLapTimes.length > 0) {
    const driven = Math.min(1, Math.max(0, i.race.myFrac))
    return Math.max(0, timedRaceCrossings(i.remainingSec, i.avgLapTime, i.race) - driven) + i.lapReserve
  }
  if (i.remainingSec > 0) return Math.ceil(i.remainingSec / i.avgLapTime) + i.lapReserve
  return null
}

/**
 * {@link RaceProgress} from the scoring rows, for a timed race; null otherwise
 * or when the cars can't be placed. The leader's pace is its last and its best
 * lap (else yours).
 */
export function raceProgress(o: {
  isRace: boolean
  timed: boolean
  vehicles: readonly { id: number; position: number; lap_dist: number; last_lap_time: number; best_lap_time: number }[]
  myId: number
  trackLength: number
  myLapTime: number
}): RaceProgress | null {
  if (!o.isRace || !o.timed || !(o.trackLength > 0)) return null
  const me = o.vehicles.find((v) => v.id === o.myId)
  const leader = o.vehicles.find((v) => v.position === 1)
  if (!me || !leader) return null
  const valid = (t: number) => t > 10 && t < 600
  // Both the leader's last and best lap: whichever puts the flag at the
  // worst moment for you wins (see timedRaceCrossings).
  const leaderLapTimes = [leader.last_lap_time, leader.best_lap_time].filter(valid)
  if (leaderLapTimes.length === 0 && valid(o.myLapTime)) leaderLapTimes.push(o.myLapTime)
  // A car in the pit lane has a lap distance that isn't on the track (it can be
  // negative); count it as at the line, which can only add fuel.
  const frac = (d: number) => (d >= 0 ? (d % o.trackLength) / o.trackLength : 0)
  return { myFrac: frac(me.lap_dist), leaderFrac: frac(leader.lap_dist), leaderLapTimes }
}

/** Round up, ignoring floating-point dust (24.5 × 0.04 is 0.9800000000000001). */
function ceilClean(x: number): number {
  return Math.ceil(Math.round(x * 1e6) / 1e6)
}

function planStop(i: StrategyInput, toFinish: number, inLaps: number): StopPlan {
  const lapsAfter = Math.max(0, toFinish - inLaps)
  let fuelToAdd: number | null = null
  let extraStops = 0
  if (i.fuelPerLap > 0 && i.fuelCapacity > 0) {
    const fuelThen = Math.max(0, i.fuel - inLaps * i.fuelPerLap)
    const need = lapsAfter * i.fuelPerLap
    fuelToAdd = Math.max(0, Math.min(ceilClean((need - fuelThen) * 10) / 10, i.fuelCapacity - fuelThen))
    extraStops = Math.max(0, ceilClean(need / i.fuelCapacity) - 1)
  }
  let energyTargetPct: number | null = null
  if (i.energy?.perLap) {
    const need = lapsAfter * i.energy.perLap
    energyTargetPct = Math.min(100, ceilClean(need * 100))
    extraStops = Math.max(extraStops, Math.max(0, ceilClean(need) - 1))
  }
  return { inLaps, fuelToAdd, energyTargetPct, extraStops }
}

export function computeStrategy(i: StrategyInput): Strategy {
  const toFinish = lapsToFinish(i)
  const fuelLaps = i.fuelPerLap > 0 ? Math.round((i.fuel / i.fuelPerLap) * 1e6) / 1e6 : null
  const energyLaps = i.energy?.perLap ? Math.round((i.energy.level / i.energy.perLap) * 1e6) / 1e6 : null
  const lapsOnTank = fuelLaps !== null && energyLaps !== null
    ? Math.min(fuelLaps, energyLaps)
    : fuelLaps ?? energyLaps

  if (toFinish === null || lapsOnTank === null) {
    return { lapsToFinish: toFinish, lapsOnTank, noStopNeeded: false, pitNow: null, pitLatest: null }
  }
  const noStopNeeded = lapsOnTank >= toFinish
  const latest = Math.max(0, Math.floor(lapsOnTank) - 1)
  return {
    lapsToFinish: toFinish,
    lapsOnTank,
    noStopNeeded,
    pitNow: planStop(i, toFinish, 0),
    pitLatest: noStopNeeded ? null : planStop(i, toFinish, latest),
  }
}
