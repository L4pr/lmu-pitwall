// The per-car shift-light table (see utils/shiftLights.ts), loaded once. JSON
// types its rows as plain arrays; the build script writes them in this shape.
import data from '../data/lmuShiftLights.json'
import { ShiftLightTable, type ShiftLightData } from './shiftLights'

export const shiftLightTable = new ShiftLightTable(data as unknown as ShiftLightData)
