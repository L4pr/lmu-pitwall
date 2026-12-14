import { useEffect } from 'react'
import { colors, fonts } from '../styles/theme'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useDiscordStore, type DiscordChannel, type DiscordState } from '../stores/discordStore'

const POLL_MS = 2000
const RED = '#ef4444'

const send = (...a: Parameters<ReturnType<typeof useDiscordStore.getState>['send']>) =>
  useDiscordStore.getState().send(...a)

/** The Discord screen: mute, deafen, leave and join recent voice chats on the PC. */
export default function DiscordScreen({ onClose }: { onClose: () => void }) {
  const state = useDiscordStore((s) => s.state)
  const busy = useDiscordStore((s) => s.busy)
  const connected = useTelemetryStore((s) => s.connection.status) === 'connected'

  // Only while this screen is open.
  useEffect(() => {
    send({ command: 'discord_get' })
    const id = setInterval(() => send({ command: 'discord_get' }), POLL_MS)
    return () => clearInterval(id)
  }, [connected])

  const ready = !!state?.setup && !!state.connected
  const status = !connected ? 'Not connected to the bridge'
    : !state ? 'Asking Discord…'
    : !ready ? 'Discord isn’t connected yet'
    : !state.running ? 'Discord isn’t running on the PC'
    : state.error ? state.error
    : busy ? 'Sending to Discord…'
    : state.user ? `Discord · ${state.user}`
    : 'Discord'
  const statusColor = ready && state?.running && !state.error ? colors.textMuted : colors.accent

  return (
    <div style={{ flex: 1, overflow: 'auto', padding: 16 }}>
      <div style={{ maxWidth: 1300, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2 }}>VOICE</span>
          <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 16, color: statusColor }}>{status}</span>
          <BigButton onClick={onClose} style={{ minWidth: 200 }}>← BACK</BigButton>
        </div>

        {state && !ready && <SetupHint state={state} />}
        {state && ready && !state.running && <Message title="DISCORD ISN’T RUNNING ON THE PC" text="Start Discord on the gaming PC; this screen connects by itself." />}
        {state && ready && state.running && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' }}>
            <div style={{ ...card, flex: '1 1 440px' }}>
              <InChannel channel={state.channel} />
              <VoiceToggles mute={state.mute} deaf={state.deaf} />
            </div>
            <div style={{ ...card, flex: '1 1 440px' }}>
              <Recents list={state.recents} current={state.channel?.id ?? null} />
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

function BigButton({ onClick, children, style, disabled, color = colors.primary }: {
  onClick: () => void; children: React.ReactNode; style?: React.CSSProperties; disabled?: boolean; color?: string
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        minHeight: 84,
        padding: '10px 24px',
        background: `${color}26`,
        border: `3px solid ${color}`,
        borderRadius: 8,
        color,
        fontFamily: fonts.heading,
        fontSize: 38,
        letterSpacing: 2,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        ...style,
      }}
    >
      {children}
    </button>
  )
}

function Message({ title, text }: { title: string; text: string }) {
  return (
    <div style={card}>
      <div style={{ fontFamily: fonts.heading, fontSize: 40, color: colors.text, letterSpacing: 1 }}>{title}</div>
      <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted, lineHeight: 1.4 }}>{text}</div>
    </div>
  )
}

function SetupHint({ state }: { state: DiscordState }) {
  return (
    <Message
      title="CONNECT DISCORD IN SETTINGS"
      text={(state.setup
        ? 'Your Discord app is saved. Press Connect in Settings → Discord, then click Authorize in Discord on the PC.'
        : 'Settings → Discord walks you through it once: a free Discord app, its Client ID and Secret, then Connect.')
        + (state.error ? ` ${state.error}` : '')}
    />
  )
}

const icon = (d: string, size = 48) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={d} /></svg>
)
// Simple pictograms: a microphone, headphones, a slash for "off", a door for leave.
const MIC = 'M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zm-7 9h2a5 5 0 0 0 10 0h2a7 7 0 0 1-6 6.9V21h3v2H8v-2h3v-3.1A7 7 0 0 1 5 11z'
const HEADPHONES = 'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z'
const SLASH = 'M3.3 2 22 20.7 20.7 22 2 3.3z'
const LEAVE = 'M10 3h9a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-9v-2h9V5h-9zm-1.6 4.6L9.8 9 7.8 11H15v2H7.8l2 2-1.4 1.4L4 12z'

function OffIcon({ d }: { d: string }) {
  return (
    <svg width={48} height={48} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={d} />
      <path d={SLASH} />
    </svg>
  )
}

function InChannel({ channel }: { channel: DiscordChannel | null }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, minHeight: 96 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, letterSpacing: 1 }}>
          {channel ? 'IN VOICE' : 'NOT IN A VOICE CHAT'}
        </div>
        {channel && (
          <>
            <div style={{ ...ellipsis, fontFamily: fonts.heading, fontSize: 44, color: colors.text, lineHeight: 1.05 }}>
              {channel.name || 'Call'}
            </div>
            {channel.guild_name && (
              <div style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 20, color: colors.textMuted }}>{channel.guild_name}</div>
            )}
          </>
        )}
      </div>
      <BigButton onClick={() => send({ command: 'discord_leave' })} disabled={!channel} color={RED} style={{ minWidth: 200 }}>
        {icon(LEAVE, 40)} LEAVE
      </BigButton>
    </div>
  )
}

const ellipsis: React.CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }

function VoiceToggles({ mute, deaf }: { mute: boolean | null; deaf: boolean | null }) {
  const deafened = !!deaf
  // Deafened means muted too; unmuting then undeafens, like in Discord.
  const muted = !!mute || deafened
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
      <BigButton
        onClick={() => send(deafened ? { command: 'discord_deafen', on: false } : { command: 'discord_mute', on: !muted })}
        disabled={mute === null}
        color={muted ? RED : colors.primary}
        style={{ minHeight: 130 }}
      >
        {muted ? <OffIcon d={MIC} /> : icon(MIC)} {muted ? 'MUTED' : 'MUTE'}
      </BigButton>
      <BigButton
        onClick={() => send({ command: 'discord_deafen', on: !deafened })}
        disabled={deaf === null}
        color={deafened ? RED : colors.primary}
        style={{ minHeight: 130 }}
      >
        {deafened ? <OffIcon d={HEADPHONES} /> : icon(HEADPHONES)} {deafened ? 'DEAFENED' : 'DEAFEN'}
      </BigButton>
    </div>
  )
}

function Recents({ list, current }: { list: DiscordChannel[]; current: string | null }) {
  return (
    <>
      <div style={{ fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, letterSpacing: 1 }}>RECENT VOICE CHATS</div>
      {list.length === 0 ? (
        <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted }}>
          Voice chats you join show up here.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
          {list.map((c) => {
            const on = c.id === current
            return (
              <button
                key={c.id}
                onClick={() => { if (!on) send({ command: 'discord_join', channel_id: c.id }) }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 2,
                  minHeight: 84,
                  padding: '8px 12px',
                  background: on ? `${colors.primary}1a` : colors.bgWidget,
                  border: `2px solid ${on ? colors.primary : colors.border}`,
                  borderRadius: 8,
                  cursor: on ? 'default' : 'pointer',
                  textAlign: 'left',
                  minWidth: 0,
                }}
              >
                <span style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 21, color: on ? colors.primary : colors.text, maxWidth: '100%' }}>
                  {c.name || 'Call'}
                </span>
                <span style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, maxWidth: '100%' }}>
                  {c.guild_name ?? (c.guild_id ? 'Server' : 'Direct call')}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}
