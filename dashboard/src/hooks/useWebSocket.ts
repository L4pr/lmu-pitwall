import { useEffect, useRef, useCallback } from 'react'
import { decode } from '@msgpack/msgpack'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useSettingsStore } from '../stores/settingsStore'
import { bridgeWsUrl } from '../utils/bridge'
import { usePitMenuStore } from '../stores/pitMenuStore'
import { useSpotifyStore, type SpotifyState } from '../stores/spotifyStore'
import { useDiscordStore, type DiscordState, type MixerState } from '../stores/discordStore'
import type { PitMenuRow, PitStopEstimate } from '../utils/pitMenu'
import type { ServerMessage } from '../types/telemetry'

export type ConnectionStatus = 'connected' | 'disconnected' | 'reconnecting'

// The live telemetry socket, for the few commands sent back on it.
let activeSocket: WebSocket | null = null

/** Send a command to the bridge over the live socket; dropped while disconnected. */
export function sendBridgeCommand(cmd: object): void {
  if (activeSocket?.readyState === WebSocket.OPEN) {
    activeSocket.send(JSON.stringify(cmd))
  }
}

/** A bridge reply without its `type` tag, as the store that takes it expects. */
function payload<T>(msg: unknown): T {
  const { type: _type, ...rest } = msg as { type: string }
  void _type
  return rest as T
}

const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 30_000
const JITTER_MS = 500
/** After waking up, an open connection that stays silent this long is dead. */
const WAKE_SILENCE_MS = 2000

export function useWebSocket() {
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectAttemptRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const lastMessageRef = useRef(0)

  const setConnection = useTelemetryStore((s) => s.setConnection)
  const applyMessage = useTelemetryStore((s) => s.applyMessage)

  // Subscribe to host/port so a settings change triggers a reconnect.
  const wsHost = useSettingsStore((s) => s.wsHost)
  const wsPort = useSettingsStore((s) => s.wsPort)

  const connect = useCallback(() => {
    if (!mountedRef.current) return

    const url = bridgeWsUrl()
    const ws = new WebSocket(url)
    wsRef.current = ws
    activeSocket = ws
    ws.binaryType = 'arraybuffer'

    ws.onopen = () => {
      if (!mountedRef.current) { ws.close(); return }
      reconnectAttemptRef.current = 0
      setConnection('connected')
    }

    ws.onmessage = (event) => {
      lastMessageRef.current = Date.now()
      if (!mountedRef.current) return
      try {
        let msg: ServerMessage
        if (event.data instanceof ArrayBuffer) {
          // Binary frame → MessagePack
          msg = decode(new Uint8Array(event.data)) as ServerMessage
        } else {
          // Text frame → JSON fallback (debug mode)
          msg = JSON.parse(event.data as string) as ServerMessage
        }
        // Pit menu replies feed the Pit Strategy panel, not the telemetry store.
        const m = msg as unknown as { type?: string; available?: boolean; rows?: PitMenuRow[]; error?: string | null; estimate?: PitStopEstimate | null; reply_to_set?: boolean }
        if (m.type === 'PitMenuState') {
          usePitMenuStore.getState().receive({
            available: !!m.available,
            rows: m.rows ?? [],
            error: m.error ?? null,
            estimate: m.estimate ?? null,
            replyToSet: !!m.reply_to_set,
          })
          return
        }
        if (m.type === 'SpotifyState') {
          useSpotifyStore.getState().receive(payload<SpotifyState>(msg))
          return
        }
        if (m.type === 'DiscordState') {
          useDiscordStore.getState().receive(payload<DiscordState>(msg))
          return
        }
        if (m.type === 'MixerState') {
          useDiscordStore.getState().receiveMixer(payload<MixerState>(msg))
          return
        }
        applyMessage(msg)
      } catch {
        // Malformed message — ignore
      }
    }

    ws.onerror = () => {
      // onclose will fire immediately after, handle reconnect there
    }

    ws.onclose = () => {
      if (!mountedRef.current) return
      wsRef.current = null
      if (activeSocket === ws) activeSocket = null
      reconnectAttemptRef.current += 1
      const attempt = reconnectAttemptRef.current

      // Exponential backoff: 1s, 2s, 4s, 8s, …, max 30s + jitter
      const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), MAX_DELAY_MS)
        + Math.random() * JITTER_MS

      setConnection(attempt === 1 ? 'disconnected' : 'reconnecting')

      timerRef.current = setTimeout(() => {
        if (!mountedRef.current) return
        setConnection('reconnecting')
        connect()
      }, delay)
    }
  }, [setConnection, applyMessage, wsHost, wsPort])

  useEffect(() => {
    mountedRef.current = true
    reconnectAttemptRef.current = 0
    connect()

    return () => {
      mountedRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
      if (wsRef.current) {
        wsRef.current.onclose = null  // prevent reconnect on unmount
        wsRef.current.close()
        if (activeSocket === wsRef.current) activeSocket = null
      }
    }
  }, [connect])

  // A tablet that was asleep: connect the moment its screen comes back on,
  // instead of sitting out the wait between two tries (up to 30 s).
  useEffect(() => {
    let check: ReturnType<typeof setTimeout> | undefined

    function reconnectNow() {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (wsRef.current) {
        wsRef.current.onclose = null  // it is being replaced: no retry of its own
        wsRef.current.onmessage = null
        wsRef.current.close()
      }
      reconnectAttemptRef.current = 0
      setConnection('reconnecting')
      connect()
    }

    function onWake() {
      if (document.visibilityState !== 'visible') return
      clearTimeout(check)
      if (wsRef.current?.readyState !== WebSocket.OPEN) {
        reconnectNow()
        return
      }
      // The connection may have died in its sleep without the browser noticing.
      const wokeAt = Date.now()
      check = setTimeout(() => {
        if (lastMessageRef.current < wokeAt) reconnectNow()
      }, WAKE_SILENCE_MS)
    }

    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('online', onWake)
    return () => {
      clearTimeout(check)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('online', onWake)
    }
  }, [connect, setConnection])
}
