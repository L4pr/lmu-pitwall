// Helpers for LMU's pit menu rows (see bridge/src/pit_menu.rs).

export interface PitMenuRow {
  name: string
  /** Index into `options` of the current choice. */
  current: number
  options: string[]
  /** LMU's `type` per option (e.g. a compound); may be missing or "". */
  types?: string[]
  /** Options LMU marks as not usable for this car. */
  unusable?: boolean[]
}

/** LMU's estimate of the stop, in seconds per job. */
export interface PitStopEstimate {
  total: number
  fuel: number
  ve: number
  tires: number
  damage: number
  brakes: number
  brake_ducts: number
  driver_swap: number
  penalties: number
  /** Most LMU's random delays can add for the jobs in this stop (bridge adds it). */
  random_delay_max?: number
}

/** Compounds this car can fit: the row's options minus "no change" and
 *  anything LMU marks unusable, each name once. */
export function usableCompounds(row: PitMenuRow): string[] {
  const out: string[] = []
  row.options.forEach((o, i) => {
    if (isNoChange(o) || row.unusable?.[i]) return
    if (!out.includes(o)) out.push(o)
  })
  return out
}

/** How to show a tyre option: LMU sends "New Medium " (trailing space);
 *  show "Medium". Other texts (e.g. "Used Medium …") are only trimmed. */
export function tyreLabel(text: string): string {
  return text.trim().replace(/^new\s+/i, '')
}

/** Row names in LMU's pit menu. */
export const ROW = {
  fuel: 'FUEL:',
  energy: 'VIRTUAL ENERGY:',
  tires: 'TIRES:',
  fl: 'FL TIRE:',
  fr: 'FR TIRE:',
  rl: 'RL TIRE:',
  rr: 'RR TIRE:',
  damage: 'DAMAGE:',
} as const

/** Row by name, ignoring case and surrounding spaces. */
export function findRow(rows: PitMenuRow[], name: string): PitMenuRow | undefined {
  const want = name.trim().toUpperCase()
  return rows.find((r) => r.name.trim().toUpperCase() === want)
}

/** First number in an option's text ("45.0 L", "+12,5L", "75%"), or null. */
export function parseOptionNumber(text: string): number | null {
  const m = /-?\d+(?:[.,]\d+)?/.exec(text)
  return m ? Number(m[0].replace(',', '.')) : null
}

/** Index of the option with the smallest number at or above `target`; the
 *  largest number when none reaches it. Options without a number are skipped. */
export function pickOptionAtLeast(options: string[], target: number): number | null {
  let best: number | null = null
  let bestVal = Infinity
  let maxIdx: number | null = null
  let maxVal = -Infinity
  options.forEach((text, i) => {
    const v = parseOptionNumber(text)
    if (v === null) return
    if (v >= target && v < bestVal) { best = i; bestVal = v }
    if (v > maxVal) { maxIdx = i; maxVal = v }
  })
  return best ?? maxIdx
}

/** Index of the option about `delta` units (e.g. +10 %) away from the current
 *  one, by the numbers in the option texts: the nearest option at or past the
 *  target, else the furthest one in that direction. null when it can't move. */
export function stepByValue(options: string[], current: number, delta: number): number | null {
  const now = parseOptionNumber(options[current] ?? '')
  if (now === null || delta === 0) return null
  const target = now + delta
  let best: number | null = null
  let bestVal = delta > 0 ? Infinity : -Infinity
  let far: number | null = null
  let farVal = now
  options.forEach((text, i) => {
    const v = parseOptionNumber(text)
    if (v === null) return
    if (delta > 0) {
      if (v >= target && v < bestVal) { best = i; bestVal = v }
      if (v > farVal) { far = i; farVal = v }
    } else {
      if (v <= target && v > bestVal) { best = i; bestVal = v }
      if (v < farVal) { far = i; farVal = v }
    }
  })
  return best ?? far
}

/** True when an option means "leave the tyre as it is". */
export function isNoChange(text: string): boolean {
  return /no\s*change|don'?t|keep|none/i.test(text)
}
