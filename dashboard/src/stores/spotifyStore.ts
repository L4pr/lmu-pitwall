import { create } from 'zustand'
import { sendBridgeCommand } from '../hooks/useWebSocket'

/** The song Spotify plays on the PC. */
export interface SpotifyNow {
  title: string
  artist: string
  cover: string | null
  context_name: string | null
  is_playing: boolean
  /** Name of the device playing. */
  device: string | null
  /** It plays on the Spotify app on the gaming PC. */
  on_pc: boolean
}

export interface SpotifyPlaylist {
  uri: string
  name: string
  cover: string | null
}

/** The bridge's `SpotifyState` reply. */
export interface SpotifyState {
  setup: boolean
  connected: boolean
  user: string | null
  client_id: string | null
  redirect_uri: string
  playing: SpotifyNow | null
  volume: number | null
  no_device: boolean
  playlists: SpotifyPlaylist[] | null
  error: string | null
}

export type SpotifyCommand =
  | { command: 'spotify_get' }
  | { command: 'spotify_playlists' }
  | { command: 'spotify_setup'; client_id: string }
  | { command: 'spotify_connect' }
  | { command: 'spotify_disconnect' }
  | { command: 'spotify_control'; action: 'play' | 'pause' | 'next' | 'previous' }
  | { command: 'spotify_volume'; percent: number }
  | { command: 'spotify_play'; uri: string }
  | { command: 'spotify_launch' }

/** How long a tap's result is shown before Spotify's own answer may override it. */
const OPTIMISTIC_MS = 2500

interface SpotifyStore {
  state: SpotifyState | null
  /** Last playlists received (only `spotify_playlists` replies carry them). */
  playlists: SpotifyPlaylist[]
  /** A tap is on its way to Spotify. */
  busy: boolean
  receive: (s: SpotifyState) => void
  send: (cmd: SpotifyCommand) => void
}

// Taps shown at once; a poll answer that left before the tap landed mustn't undo them.
let optimistic: { until: number; patch: Partial<SpotifyState> } | null = null
let waiting = 0

function withOptimistic(s: SpotifyState): SpotifyState {
  if (!optimistic || Date.now() > optimistic.until) return s
  const p = optimistic.patch
  return {
    ...s,
    volume: p.volume ?? s.volume,
    playing: s.playing && p.playing ? { ...s.playing, is_playing: p.playing.is_playing } : s.playing,
  }
}

export const useSpotifyStore = create<SpotifyStore>((set, get) => ({
  state: null,
  playlists: [],
  busy: false,

  receive: (s) => set((prev) => ({
    state: withOptimistic(s),
    playlists: s.playlists ?? prev.playlists,
  })),

  send: (cmd) => {
    const cur = get().state
    const isTap = cmd.command === 'spotify_control' || cmd.command === 'spotify_volume' || cmd.command === 'spotify_play'
    if (cur && cmd.command === 'spotify_volume') {
      optimistic = { until: Date.now() + OPTIMISTIC_MS, patch: { volume: cmd.percent } }
      set({ state: { ...cur, volume: cmd.percent } })
    } else if (cur?.playing && cmd.command === 'spotify_control' && (cmd.action === 'play' || cmd.action === 'pause')) {
      const playing = { ...cur.playing, is_playing: cmd.action === 'play' }
      optimistic = { until: Date.now() + OPTIMISTIC_MS, patch: { playing } }
      set({ state: { ...cur, playing } })
    }
    if (isTap) {
      waiting++
      set({ busy: true })
      setTimeout(() => { waiting = Math.max(0, waiting - 1); if (waiting === 0) set({ busy: false }) }, OPTIMISTIC_MS)
    }
    sendBridgeCommand(cmd)
  },
}))
