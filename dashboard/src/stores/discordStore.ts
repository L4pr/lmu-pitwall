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

/** A sound output or microphone plugged into the PC. */
export interface SoundDevice {
  /** Windows' id; what `mixer_output` / `mixer_mic` take. */
  id: string
  name: string
  /** A microphone, not an output. */
  input: boolean
}

/** The device id the PC uses now for each job (null: none). */
export interface SoundDefaults {
  /** Sound for everything. */
  out_main: string | null
  /** Sound for calls (Discord). */
  out_comms: string | null
  mic_main: string | null
  mic_comms: string | null
}

/** One choice of the sound switch. Devices are (part of) the name Windows
 *  shows, e.g. "Arctis Pro Wireless Game" or just "Fifine". */
export interface SoundPreset {
  /** Name on the button; empty = the device below. */
  label: string
  /** Sound for everything. */
  main: string
  /** Sound for calls (Discord); empty = the same as `main`. */
  comms: string
}

/** One choice of the mic switch (for everything and for calls). */
export interface MicPreset {
  label: string
  device: string
}

/** The Voice screen's sound and mic switches, saved on the PC. */
export interface SoundSwitches {
  sound_on: boolean
  sound: [SoundPreset, SoundPreset]
  mic_on: boolean
  mic: [MicPreset, MicPreset]
}

/** The bridge's `MixerState` reply. */
export interface MixerState {
  apps: MixerApp[]
  error: string | null
  devices: SoundDevice[]
  defaults: SoundDefaults
  switches: SoundSwitches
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
  | { command: 'mixer_output'; main: string; comms: string }
  | { command: 'mixer_mic'; id: string }
  | { command: 'mixer_switches_set'; switches: SoundSwitches }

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

// The same for volume taps, per app, and for the sound/mic switches.
const mixerTaps = new Map<string, { until: number; volume: number }>()
const deviceTaps: { output?: { until: number; patch: Partial<SoundDefaults> }; mic?: { until: number; patch: Partial<SoundDefaults> } } = {}
const live = (t: { until: number; patch: Partial<SoundDefaults> } | undefined) =>
  t && Date.now() <= t.until ? t.patch : {}
// Switch settings just saved here win over a poll answer that left before they landed.
let switchesTap: { until: number; switches: SoundSwitches } | null = null
const withMixerTaps = (m: MixerState): MixerState => ({
  ...m,
  apps: m.apps.map((a) => {
    const t = mixerTaps.get(a.app)
    return t && Date.now() <= t.until ? { ...a, volume: t.volume } : a
  }),
  defaults: { ...m.defaults, ...live(deviceTaps.output), ...live(deviceTaps.mic) },
  switches: switchesTap && Date.now() <= switchesTap.until ? switchesTap.switches : m.switches,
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
    }
    if (cmd.command === 'mixer_output') {
      deviceTaps.output = { until: Date.now() + OPTIMISTIC_MS, patch: { out_main: cmd.main, out_comms: cmd.comms } }
    }
    if (cmd.command === 'mixer_mic') {
      deviceTaps.mic = { until: Date.now() + OPTIMISTIC_MS, patch: { mic_main: cmd.id, mic_comms: cmd.id } }
    }
    if (cmd.command === 'mixer_switches_set') switchesTap = { until: Date.now() + OPTIMISTIC_MS, switches: cmd.switches }
    if (cmd.command.startsWith('mixer_') && cmd.command !== 'mixer_get') {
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
