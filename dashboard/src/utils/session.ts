import type { VehicleScoring } from '../types/telemetry'

/** Whether LMU's session type is a race ("Race", "Race 2", …). */
export function isRaceSession(type: string | null | undefined): boolean {
  return (type ?? '').toLowerCase().includes('race')
}

/**
 * Your class in race order, and where you are in it (-1 when your car isn't
 * in the session). The car ahead is rows[meIdx - 1], the one behind rows[meIdx + 1].
 */
export function classOrder(vehicles: readonly VehicleScoring[], playerId: number): { rows: VehicleScoring[]; meIdx: number } {
  const me = vehicles.find((v) => v.id === playerId)
  if (!me) return { rows: [], meIdx: -1 }
  const rows = vehicles.filter((v) => v.vehicle_class === me.vehicle_class).sort((a, b) => a.position - b.position)
  return { rows, meIdx: rows.indexOf(me) }
}
