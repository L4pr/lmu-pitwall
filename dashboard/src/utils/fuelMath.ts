// Fuel and energy maths shared by the Fuel widget and the Pit Strategy panel.

export function isValidLapTime(t: number): boolean {
  return t > 10 && t < 600
}

/**
 * Lap time to base estimates on. The session's own average (which leaves out
 * out- and in-laps) comes first; until it exists, the best lap ever driven at
 * this track in this class, when that setting is on. Only then this session's
 * last or best lap: right after the outlap those hold the slow outlap time.
 * 0 when nothing is known yet.
 */
export function estimateLapTime(o: {
  sessionAvg: number
  trackBest: number | null
  useTrackBest: boolean
  last?: number
  best?: number
}): number {
  if (isValidLapTime(o.sessionAvg)) return o.sessionAvg
  if (o.useTrackBest && isValidLapTime(o.trackBest ?? 0)) return o.trackBest!
  if (isValidLapTime(o.best ?? 0)) return o.best!
  if (isValidLapTime(o.last ?? 0)) return o.last!
  return 0
}

export function arrayMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** Compute median VE drop per lap from the history array.
 *  Ignores transitions where VE rises (pit stop / refuel). */
export function veConsumptionPerLap(history: number[]): number | null {
  if (history.length < 2) return null
  const drops: number[] = []
  for (let i = 0; i < history.length - 1; i++) {
    const diff = history[i] - history[i + 1]
    if (diff > 0.001) drops.push(diff)
  }
  if (drops.length === 0) return null
  return arrayMedian(drops)
}
