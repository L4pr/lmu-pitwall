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

export function lapsToFinish(i: Pick<StrategyInput, 'avgLapTime' | 'sessionLaps' | 'laps' | 'remainingSec' | 'lapReserve'>): number | null {
  if (!(i.avgLapTime > 10 && i.avgLapTime < 600)) return null
  if (i.sessionLaps > 0) return Math.max(0, i.sessionLaps - i.laps) + i.lapReserve
  if (i.remainingSec > 0) return Math.ceil(i.remainingSec / i.avgLapTime) + i.lapReserve
  return null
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
