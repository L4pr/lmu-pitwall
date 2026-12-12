import { create } from 'zustand'
import type { PitMenuRow, PitStopEstimate } from '../utils/pitMenu'

interface PitMenuState {
  /** False until LMU's pit menu has been read successfully. */
  available: boolean
  rows: PitMenuRow[]
  error: string | null
  estimate: PitStopEstimate | null
  /** A change was sent and its reply hasn't arrived yet. */
  pending: boolean
  /** Whether any reply has arrived since the panel opened. */
  loaded: boolean
  setState: (s: { available: boolean; rows: PitMenuRow[]; error: string | null; estimate: PitStopEstimate | null }) => void
  setPending: (pending: boolean) => void
}

export const usePitMenuStore = create<PitMenuState>((set) => ({
  available: false,
  rows: [],
  error: null,
  estimate: null,
  pending: false,
  loaded: false,
  setState: (s) => set({ ...s, pending: false, loaded: true }),
  setPending: (pending) => set({ pending }),
}))
