// The Car Dash's shift lights, lit the way the car in the game lights them.
//
// LMU doesn't tell other programs when its shift lights come on, so the RPM of
// each light comes from a per-car table (src/data/lmuShiftLights.json, built
// by scripts/build-shift-lights.py from Lovely Car Data, the table SimHub
// dashboards use). This file finds your car in it and works out which lights
// are on. A car that isn't in the table keeps the dash's generic lights.

export interface ShiftProfile {
  /** Redline flash speed, ms per on/off; 0 = no flashing. */
  blink: number
  /** [0] redline colour (null: lights keep their own colour), then one per light (null: a gap). */
  colors: (string | null)[]
  /** RPM: [0] redline, then one per light (0: a gap). Same in every gear... */
  rpm?: number[]
  /** ...or per gear: "R", "N", "1", "2", … */
  gears?: Record<string, number[]>
}

export interface ShiftLightData {
  profiles: ShiftProfile[]
  /** [carId, carName, carClass, profile index] */
  cars: [string, string, string, number][]
}

/** One light: a gap in the row, or a light with the colour it has when on. */
export type Slot = { gap: true } | { gap: false; color: string; on: boolean }

// ─── finding your car ───────────────────────────────────────────────────────

/**
 * Name to compare by: lower case, letters and digits only, LMU's "LMGT3"
 * written as "GT3" (the table says "Ferrari 296 LMGT3", LMU's model name
 * "Ferrari 296 GT3"), and a class repeated at the end dropped ("Porsche 911
 * GT3 R LMGT3" -> "porsche911gt3r").
 */
export function normName(s: string): string {
  let n = s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  n = n.replace(/\blmgt3\b/g, 'gt3').replace(/\blmgte\b/g, 'gte')
  n = n.replace(/[^a-z0-9]/g, '')
  for (const cls of ['gt3', 'gte']) {
    if (n.endsWith(cls) && n.slice(0, -cls.length).includes(cls)) n = n.slice(0, -cls.length)
  }
  return n
}

/** The table's carId without its class prefix and car-number suffix:
 *  "GT3_Vista AF Corse 2026_21" -> "Vista AF Corse 2026". */
export function bareId(carId: string): string {
  return carId
    .replace(/^(GT3|GTE|Hyper|LMP2_ELMS|LMP2|LMP3|Innovative)_/i, '')
    .replace(/_\d+(\s+\d{4})?$/, '')
    .trim()
}

/** LMU's class name as the table writes it; null when it doesn't say. */
export function tableClass(lmuClass: string): string | null {
  const c = lmuClass.toLowerCase()
  if (c.includes('hyper')) return 'hyp'
  if (c.includes('gt3')) return 'gt3'
  if (c.includes('gte')) return 'gte'
  if (c.includes('lmp2')) return 'lmp2'
  if (c.includes('lmp3')) return 'lmp3'
  return null
}

interface Hit {
  profile: number
  cls: string
  id: string
  /** The ELMS version of an LMP2 (its lights differ from the WEC car's). */
  elms: boolean
}

export class ShiftLightTable {
  private byName = new Map<string, Hit[]>()
  private data: ShiftLightData

  constructor(data: ShiftLightData) {
    this.data = data
    for (const [id, name, cls, profile] of data.cars) {
      const keys = new Set([normName(id), normName(name), normName(bareId(id))])
      for (const k of keys) {
        if (k.length < 3) continue
        const list = this.byName.get(k) ?? []
        list.push({ profile, cls, id, elms: /^LMP2_ELMS_/i.test(id) })
        this.byName.set(k, list)
      }
    }
  }

  /**
   * The lights for your car, from LMU's entry name ("Team WRT 2026 #32:WEC"),
   * model name ("BMW M4 GT3") and class. The team livery is tried first (one
   * team's car can differ from the base model), then the whole name, then the
   * model, then the model as the start of a table name ("…GT3 Evo").
   * null when nothing matches, or the matches disagree.
   */
  find(vehicleName: string, vehicleModel: string, lmuClass: string): { profile: ShiftProfile; id: string } | null {
    const cls = tableClass(lmuClass)
    // LMU ends an entry's name with its series ("… #3:ELMS26").
    const elms = /:\s*ELMS/i.test(vehicleName) || /elms/i.test(lmuClass)
    const team = vehicleName.includes('#') ? vehicleName.slice(0, vehicleName.indexOf('#')) : vehicleName
    for (const q of [team, vehicleName, vehicleModel]) {
      const hit = this.pick(this.byName.get(normName(q)) ?? [], cls, elms)
      if (hit) return hit
    }
    // "McLaren 720S GT3" vs "McLaren 720S LMGT3 Evo": the longest shared start wins.
    const m = normName(vehicleModel)
    if (m.length >= 6) {
      let best: Hit[] = []
      let bestLen = 0
      for (const [k, hits] of this.byName) {
        if (k.length < 6 || !(k.startsWith(m) || m.startsWith(k))) continue
        const len = Math.min(k.length, m.length)
        if (len > bestLen) { best = [...hits]; bestLen = len } else if (len === bestLen) best.push(...hits)
      }
      return this.pick(best, cls, elms)
    }
    return null
  }

  private pick(hits: Hit[], cls: string | null, elms: boolean): { profile: ShiftProfile; id: string } | null {
    if (!hits.length) return null
    const inClass = cls ? hits.filter((h) => h.cls === cls) : []
    let use = inClass.length ? inClass : hits
    const series = use.filter((h) => h.elms === elms)
    if (series.length) use = series
    if (new Set(use.map((h) => h.profile)).size !== 1) return null // the matches disagree: guess nothing
    return { profile: this.data.profiles[use[0].profile], id: use[0].id }
  }
}

// ─── which lights are on ────────────────────────────────────────────────────

/** RPM list for a gear: -1 R, 0 N, else the gear; a gear the table lacks uses the nearest lower one. */
function rpmsFor(p: ShiftProfile, gear: number): number[] {
  if (p.rpm) return p.rpm
  const g = p.gears ?? {}
  const key = gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear)
  if (g[key]) return g[key]
  for (let n = gear - 1; n >= 1; n--) if (g[String(n)]) return g[String(n)]
  return Object.values(g)[0] ?? []
}

/**
 * The lights at this RPM and gear. Each light comes on at its own RPM; at the
 * redline they all take the redline colour (or keep their own when the table
 * gives none) and flash when the car's lights flash.
 */
export function shiftLights(p: ShiftProfile, rpm: number, gear: number): { slots: Slot[]; redline: boolean; blinkMs: number } {
  const r = rpmsFor(p, gear)
  const redlineRpm = r[0] ?? 0
  const redline = redlineRpm > 0 && rpm >= redlineRpm
  const slots: Slot[] = r.slice(1).map((at, i) => {
    if (!(at > 0)) return { gap: true }
    const own = p.colors[i + 1] ?? '#ffffff'
    return { gap: false, color: redline ? p.colors[0] ?? own : own, on: redline || rpm >= at }
  })
  return { slots, redline, blinkMs: redline ? p.blink : 0 }
}
