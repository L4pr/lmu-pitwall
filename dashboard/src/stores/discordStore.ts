import { create } from 'zustand'
import { sendBridgeCommand } from '../hooks/useWebSocket'

/** A Discord voice chat. */
export interface DiscordChannel {
  id: string
  name: string
  /** null for a call outside a server (DM or group). */
  guild_id: string | null
  guild_name: string | null
}

/** The bridge's `DiscordState` reply. */
export interface DiscordState {
  setup: boolean
  connected: boolean
  running: boolean
  authorizing: boolean
  user: string | null
  client_id: string | null
  redirect_uri: string
  channel: DiscordChannel | null
  mute: boolean | null
  deaf: boolean | null
  recents: DiscordChannel[]
  error: string | null
}

export type DiscordCommand =
  | { command: 'discord_get' }
  | { command: 'discord_setup'; client_id: string; client_secret: string }
  | { command: 'discord_connect' }
  | { command: 'discord_disconnect' }
  | { command: 'discord_mute'; on: boolean }
  | { command: 'discord_deafen'; on: boolean }
  | { command: 'discord_join'; channel_id: string }
  | { command: 'discord_leave' }

/** How long a tap's result is shown before Discord's own answer may override it. */
const OPTIMISTIC_MS = 2500

interface DiscordStore {
  state: DiscordState | null
  /** A tap is on its way to Discord. */
  busy: boolean
  receive: (s: DiscordState) => void
  send: (cmd: DiscordCommand) => void
}

// Taps shown at once; a poll answer that left before the tap landed mustn't undo them.
let optimistic: { until: number; patch: Partial<DiscordState> } | null = null
let waiting = 0

const withOptimistic = (s: DiscordState): DiscordState =>
  optimistic && Date.now() <= optimistic.until ? { ...s, ...optimistic.patch } : s

export const useDiscordStore = create<DiscordStore>((set, get) => ({
  state: null,
  busy: false,

  receive: (s) => set({ state: withOptimistic(s) }),

  send: (cmd) => {
    const cur = get().state
    let patch: Partial<DiscordState> | null = null
    if (cmd.command === 'discord_mute') patch = { mute: cmd.on }
    // Discord mutes you too while deafened, and undeafening unmutes again.
    if (cmd.command === 'discord_deafen') patch = cmd.on ? { deaf: true, mute: true } : { deaf: false, mute: false }
    if (cmd.command === 'discord_leave') patch = { channel: null }
    if (cur && patch) {
      optimistic = { until: Date.now() + OPTIMISTIC_MS, patch }
      set({ state: { ...cur, ...patch } })
    }
    const isTap = cmd.command === 'discord_mute' || cmd.command === 'discord_deafen'
      || cmd.command === 'discord_join' || cmd.command === 'discord_leave'
    if (isTap) {
      waiting++
      set({ busy: true })
      setTimeout(() => { waiting = Math.max(0, waiting - 1); if (waiting === 0) set({ busy: false }) }, OPTIMISTIC_MS)
    }
    sendBridgeCommand(cmd)
  },
}))
