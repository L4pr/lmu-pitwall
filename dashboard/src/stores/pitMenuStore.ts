import { create } from 'zustand'
import type { PitMenuRow, PitStopEstimate } from '../utils/pitMenu'
import { sendBridgeCommand } from '../hooks/useWebSocket'

/** Give up on a change whose reply never comes (e.g. the connection dropped). */
const IN_FLIGHT_TIMEOUT_MS = 6000

type Changes = Record<string, number>

interface PitMenuState {
  /** False until LMU's pit menu has been read successfully. */
  available: boolean
  /** LMU's rows with the not-yet-confirmed taps already applied. */
  rows: PitMenuRow[]
  error: string | null
  estimate: PitStopEstimate | null
  /** Taps shown already but not yet confirmed by LMU. */
  pending: boolean
  /** Whether any reply has arrived since the panel opened. */
  loaded: boolean
  /** A reply from the bridge; `replyToSet` marks the answer to our change. */
  receive: (s: { available: boolean; rows: PitMenuRow[]; error: string | null; estimate: PitStopEstimate | null; replyToSet: boolean }) => void
  /** Change rows: shown at once, sent to LMU one write at a time. */
  change: (changes: { name: string; index: number }[]) => void
}

// Outside the store state: nothing renders from these directly.
let lmuRows: PitMenuRow[] = []
let overrides: Changes = {}   // tapped but not yet confirmed (shown on top of LMU's rows)
let queued: Changes = {}      // tapped while a write was under way, not sent yet
let inFlight = false
let timer: ReturnType<typeof setTimeout> | null = null

function withOverrides(rows: PitMenuRow[]): PitMenuRow[] {
  return rows.map((r) => (r.name in overrides && overrides[r.name] < r.options.length
    ? { ...r, current: overrides[r.name] }
    : r))
}

export const usePitMenuStore = create<PitMenuState>((set) => {
  const refresh = () => set({ rows: withOverrides(lmuRows), pending: Object.keys(overrides).length > 0 })

  const giveUp = () => {
    inFlight = false
    overrides = {}
    queued = {}
    refresh()
  }

  // LMU's menu is written whole, so writes go one at a time. Taps made
  // meanwhile are merged (last tap per row wins) into the next write.
  const flush = () => {
    const changes = Object.entries(queued).map(([name, index]) => ({ name, index }))
    queued = {}
    if (changes.length === 0) return
    inFlight = true
    sendBridgeCommand({ command: 'pit_menu_set', changes })
    if (timer) clearTimeout(timer)
    timer = setTimeout(giveUp, IN_FLIGHT_TIMEOUT_MS)
  }

  return {
    available: false,
    rows: [],
    error: null,
    estimate: null,
    pending: false,
    loaded: false,

    receive: ({ available, rows, error, estimate, replyToSet }) => {
      lmuRows = rows
      if (replyToSet && inFlight) {
        inFlight = false
        if (timer) clearTimeout(timer)
        if (error) {
          // LMU refused: show its real menu and drop what was still waiting.
          overrides = {}
          queued = {}
        } else {
          // Only taps that haven't been sent yet stay on top of LMU's menu.
          overrides = { ...queued }
          flush()
        }
      }
      set({ available, error, estimate, loaded: true })
      refresh()
    },

    change: (changes) => {
      if (changes.length === 0) return
      for (const { name, index } of changes) {
        overrides[name] = index
        queued[name] = index
      }
      refresh()
      if (!inFlight) flush()
    },
  }
})
