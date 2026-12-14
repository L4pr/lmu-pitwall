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

/** Someone in your voice chat. */
export interface DiscordMember {
  id: string
  name: string
  muted: boolean
  deafened: boolean
}

/** One app in the PC's volume mixer. */
export interface MixerApp {
  app: 'lmu' | 'discord' | 'spotify'
  name: string
  /** 0-100 */
  volume: number
}

/** The bridge's `MixerState` reply. */
export interface MixerState {
  apps: MixerApp[]
  error: string | null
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
  members: DiscordMember[]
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
  | { command: 'mixer_get' }
  | { command: 'mixer_volume'; app: MixerApp['app']; percent: number }

/** How long a tap's result is shown before Discord's own answer may override it. */
const OPTIMISTIC_MS = 2500

interface DiscordStore {
  state: DiscordState | null
  mixer: MixerState | null
  /** A tap is on its way to Discord. */
  busy: boolean
  receive: (s: DiscordState) => void
  receiveMixer: (m: MixerState) => void
  send: (cmd: DiscordCommand) => void
}

// Taps shown at once; a poll answer that left before the tap landed mustn't undo them.
let optimistic: { until: number; patch: Partial<DiscordState> } | null = null
let waiting = 0

const withOptimistic = (s: DiscordState): DiscordState =>
  optimistic && Date.now() <= optimistic.until ? { ...s, ...optimistic.patch } : s

// The same for volume taps, per app.
const mixerTaps = new Map<string, { until: number; volume: number }>()
const withMixerTaps = (m: MixerState): MixerState => ({
  ...m,
  apps: m.apps.map((a) => {
    const t = mixerTaps.get(a.app)
    return t && Date.now() <= t.until ? { ...a, volume: t.volume } : a
  }),
})

export const useDiscordStore = create<DiscordStore>((set, get) => ({
  state: null,
  mixer: null,
  busy: false,

  receive: (s) => set({ state: withOptimistic(s) }),
  receiveMixer: (m) => set({ mixer: withMixerTaps(m) }),

  send: (cmd) => {
    if (cmd.command === 'mixer_volume') {
      mixerTaps.set(cmd.app, { until: Date.now() + OPTIMISTIC_MS, volume: cmd.percent })
      const m = get().mixer
      if (m) set({ mixer: withMixerTaps(m) })
    }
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
