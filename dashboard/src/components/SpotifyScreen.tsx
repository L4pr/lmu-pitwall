import { useEffect } from 'react'
import { colors, fonts } from '../styles/theme'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useSpotifyStore, type SpotifyPlaylist, type SpotifyState } from '../stores/spotifyStore'

const POLL_MS = 2000
const VOLUME_STEP = 10
const SPOTIFY_GREEN = '#1db954'

const send = (...a: Parameters<ReturnType<typeof useSpotifyStore.getState>['send']>) =>
  useSpotifyStore.getState().send(...a)

/** The music screen: controls Spotify on the gaming PC, through the bridge. */
export default function SpotifyScreen({ onClose }: { onClose: () => void }) {
  const state = useSpotifyStore((s) => s.state)
  const playlists = useSpotifyStore((s) => s.playlists)
  const busy = useSpotifyStore((s) => s.busy)
  const connected = useTelemetryStore((s) => s.connection.status) === 'connected'

  // Only while this screen is open: what's playing every 2 s, playlists once.
  useEffect(() => {
    send({ command: 'spotify_playlists' })
    const id = setInterval(() => send({ command: 'spotify_get' }), POLL_MS)
    return () => clearInterval(id)
  }, [connected])

  const ready = !!state?.connected
  const status = !connected ? 'Not connected to the bridge'
    : !state ? 'Asking Spotify…'
    : !state.setup || !state.connected ? 'Spotify isn’t connected yet'
    : state.error ? state.error
    : busy ? 'Sending to Spotify…'
    : state.user ? `Spotify · ${state.user}`
    : 'Spotify'
  const statusColor = ready && !state?.error ? colors.textMuted : colors.accent

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 1300, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2 }}>MUSIC</span>
          <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 16, color: statusColor }}>{status}</span>
          <BigButton onClick={onClose} style={{ minWidth: 200 }}>← BACK</BigButton>
        </div>

        {state && !ready && <SetupHint state={state} />}
        {state && ready && state.no_device && <NoDevice />}
        {state && ready && !state.no_device && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' }}>
            <div style={{ ...card, flex: '1 1 440px' }}>
              <NowPlaying state={state} />
              <Controls state={state} />
              <Volume volume={state.volume} />
            </div>
            <div style={{ ...card, flex: '1 1 440px' }}>
              <Playlists list={playlists} current={state.playing?.context_name ?? null} />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const card: React.CSSProperties = {
  background: colors.bgCard,
  border: `1px solid ${colors.border}`,
  borderRadius: 10,
  padding: 18,
  display: 'flex',
  flexDirection: 'column',
  gap: 18,
}

function BigButton({ onClick, children, style, disabled }: {
  onClick: () => void; children: React.ReactNode; style?: React.CSSProperties; disabled?: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        minHeight: 84,
        padding: '10px 24px',
        background: `${colors.primary}26`,
        border: `3px solid ${colors.primary}`,
        borderRadius: 8,
        color: colors.primary,
        fontFamily: fonts.heading,
        fontSize: 38,
        letterSpacing: 2,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      }}
    >
      {children}
    </button>
  )
}

function SetupHint({ state }: { state: SpotifyState }) {
  return (
    <div style={card}>
      <div style={{ fontFamily: fonts.heading, fontSize: 40, color: colors.text, letterSpacing: 1 }}>
        CONNECT SPOTIFY IN SETTINGS
      </div>
      <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted, lineHeight: 1.4 }}>
        {state.setup
          ? 'Your Client ID is saved. Press Connect in Settings → Spotify; the login opens on the PC.'
          : 'Settings → Spotify walks you through it once: a free Spotify app, its Client ID, then Connect.'}
        {state.error && <div style={{ color: colors.accent, marginTop: 8 }}>{state.error}</div>}
      </div>
    </div>
  )
}

function NoDevice() {
  return (
    <div style={card}>
      <div style={{ fontFamily: fonts.heading, fontSize: 40, color: colors.text, letterSpacing: 1 }}>
        SPOTIFY ISN’T OPEN ON THE PC
      </div>
      <BigButton onClick={() => send({ command: 'spotify_launch' })} style={{ alignSelf: 'flex-start' }}>
        START SPOTIFY
      </BigButton>
    </div>
  )
}

function Cover({ url, size }: { url: string | null; size: number }) {
  return url
    ? <img src={url} alt="" width={size} height={size} style={{ borderRadius: 6, objectFit: 'cover', flexShrink: 0 }} />
    : <div style={{ width: size, height: size, borderRadius: 6, background: colors.border, flexShrink: 0 }} />
}

function NowPlaying({ state }: { state: SpotifyState }) {
  const p = state.playing
  return (
    <div style={{ display: 'flex', gap: 18, alignItems: 'center', minHeight: 160 }}>
      <Cover url={p?.cover ?? null} size={160} />
      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ ...ellipsis, fontFamily: fonts.heading, fontSize: 44, color: colors.text, lineHeight: 1.05 }}>
          {p ? p.title : 'Nothing playing'}
        </div>
        {p && <div style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 24, color: colors.textMuted }}>{p.artist}</div>}
        {p?.context_name && (
          <div style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 18, color: SPOTIFY_GREEN }}>{p.context_name}</div>
        )}
        {p && !p.on_pc && (
          <div style={{ fontFamily: fonts.body, fontSize: 18, color: colors.accent }}>
            {`${p.is_playing ? 'Playing' : 'Paused'} on ${p.device ?? 'another device'}. Tap ▶ to play it on the PC.`}
          </div>
        )}
      </div>
    </div>
  )
}

const ellipsis: React.CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }

function Controls({ state }: { state: SpotifyState }) {
  // On another device, ▶ moves the music to the PC; skipping there is left alone.
  const elsewhere = !!state.playing && !state.playing.on_pc
  const playing = !!state.playing?.is_playing && !elsewhere
  const icon = (d: string) => (
    <svg width="56" height="56" viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={d} /></svg>
  )
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr 1fr', gap: 12 }}>
      <BigButton onClick={() => send({ command: 'spotify_control', action: 'previous' })} disabled={elsewhere} style={{ minHeight: 110 }}>
        {icon('M6 6h2v12H6zm3.5 6 8.5 6V6z')}
      </BigButton>
      <BigButton
        onClick={() => send({ command: 'spotify_control', action: playing ? 'pause' : 'play' })}
        style={{ minHeight: 110 }}
      >
        {playing ? icon('M6 5h4v14H6zm8 0h4v14h-4z') : icon('M8 5v14l11-7z')}
      </BigButton>
      <BigButton onClick={() => send({ command: 'spotify_control', action: 'next' })} disabled={elsewhere} style={{ minHeight: 110 }}>
        {icon('M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z')}
      </BigButton>
    </div>
  )
}

function Volume({ volume }: { volume: number | null }) {
  const v = volume ?? 0
  const step = (d: number) => send({ command: 'spotify_volume', percent: Math.max(0, Math.min(100, Math.round((v + d) / VOLUME_STEP) * VOLUME_STEP)) })
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <BigButton onClick={() => step(-VOLUME_STEP)} disabled={volume === null || v <= 0} style={{ minWidth: 96, fontSize: 52 }}>−</BigButton>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ height: 22, background: colors.border, borderRadius: 11, overflow: 'hidden' }}>
          <div style={{ width: `${v}%`, height: '100%', background: colors.primary, transition: 'width 150ms' }} />
        </div>
        <div style={{ fontFamily: fonts.body, fontSize: 18, color: colors.textMuted, textAlign: 'center' }}>
          {volume === null ? 'Volume —' : `Volume ${v}%`}
        </div>
      </div>
      <BigButton onClick={() => step(VOLUME_STEP)} disabled={volume === null || v >= 100} style={{ minWidth: 96, fontSize: 52 }}>+</BigButton>
    </div>
  )
}

function Playlists({ list, current }: { list: SpotifyPlaylist[]; current: string | null }) {
  if (list.length === 0) {
    return <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted }}>Nothing played recently.</div>
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
      {list.map((p) => {
        const on = p.name === current
        return (
          <button
            key={p.uri}
            onClick={() => send({ command: 'spotify_play', uri: p.uri })}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              minHeight: 84,
              padding: 8,
              background: on ? `${SPOTIFY_GREEN}22` : colors.bgWidget,
              border: `2px solid ${on ? SPOTIFY_GREEN : colors.border}`,
              borderRadius: 8,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <Cover url={p.cover} size={64} />
            <span style={{
              fontFamily: fonts.body, fontSize: 20, color: on ? SPOTIFY_GREEN : colors.text,
              overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
            }}>
              {p.name}
            </span>
          </button>
        )
      })}
    </div>
  )
}
