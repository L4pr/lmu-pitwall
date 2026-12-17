import { useEffect, useState } from 'react'
import { colors, fonts } from '../styles/theme'
import { useTelemetryStore } from '../stores/telemetryStore'
import { useDiscordStore, type DiscordChannel, type DiscordMember, type DiscordState, type MixerApp, type MixerState } from '../stores/discordStore'
import { activeMic, activeSound, presetLabel, resolveMic, resolveSound } from '../utils/soundSwitch'
import BigButton from './BigButton'

const POLL_MS = 2000
/** Each − or + tap changes an app's volume this much. */
const VOLUME_STEP = 10
const RED = '#ef4444'
/** How long a switch problem (device not found) stays in the sound card's title. */
const PROBLEM_MS = 6000

const send = (...a: Parameters<ReturnType<typeof useDiscordStore.getState>['send']>) =>
  useDiscordStore.getState().send(...a)

/** The Discord screen: mute, deafen, leave and join recent voice chats on the PC,
 *  the volume of Le Mans Ultimate, Discord and Spotify, and which headset/mic
 *  the PC uses. */
export default function DiscordScreen({ onClose }: { onClose: () => void }) {
  const state = useDiscordStore((s) => s.state)
  const busy = useDiscordStore((s) => s.busy)
  const mixer = useDiscordStore((s) => s.mixer)
  const connected = useTelemetryStore((s) => s.connection.status) === 'connected'

  // Only while this screen is open.
  useEffect(() => {
    const ask = () => { send({ command: 'discord_get' }); send({ command: 'mixer_get' }) }
    ask()
    const id = setInterval(ask, POLL_MS)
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
      <div style={{ maxWidth: 1300, minHeight: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontFamily: fonts.heading, fontSize: 34, color: colors.primary, letterSpacing: 2 }}>VOICE</span>
          <span style={{ flex: 1, fontFamily: fonts.body, fontSize: 16, color: statusColor }}>{status}</span>
          <BigButton onClick={onClose} style={{ minWidth: 200, minHeight: 68 }}>← BACK</BigButton>
        </div>

        {/* Top: your voice chat and recents. Bottom: who's in it, and the PC's app volumes. */}
        <div style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gridTemplateRows: 'auto minmax(220px, 1fr)',
          gap: 12,
        }}>
          {state && !ready && <div style={{ gridColumn: '1 / -1' }}><SetupHint state={state} /></div>}
          {state && ready && !state.running && (
            <div style={{ gridColumn: '1 / -1' }}>
              <Message title="DISCORD ISN’T RUNNING ON THE PC" text="Start Discord on the gaming PC; this screen connects by itself." />
            </div>
          )}
          {state && ready && state.running && (
            <>
              <div style={card}>
                <InChannel channel={state.channel} />
                <VoiceToggles mute={state.mute} deaf={state.deaf} />
              </div>
              <div style={card}>
                <Recents list={state.recents} current={state.channel?.id ?? null} />
              </div>
              <Members list={state.channel ? state.members : []} inChannel={!!state.channel} />
            </>
          )}
          {mixer && (
            <div style={{ gridColumn: state && ready && state.running ? 2 : '1 / -1', display: 'flex' }}>
              <Mixer mixer={mixer} />
            </div>
          )}
        </div>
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

function OffIcon({ d, size = 48 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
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
        style={{ minHeight: 110 }}
      >
        {muted ? <OffIcon d={MIC} /> : icon(MIC)} {muted ? 'MUTED' : 'MUTE'}
      </BigButton>
      <BigButton
        onClick={() => send({ command: 'discord_deafen', on: !deafened })}
        disabled={deaf === null}
        color={deafened ? RED : colors.primary}
        style={{ minHeight: 110 }}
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
                  padding: '6px 12px',
                  background: on ? `${colors.primary}1a` : colors.bgWidget,
                  border: `2px solid ${on ? colors.primary : colors.border}`,
                  borderRadius: 8,
                  cursor: on ? 'default' : 'pointer',
                  textAlign: 'left',
                  minWidth: 0,
                }}
              >
                <span style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 21, lineHeight: 1.2, color: on ? colors.primary : colors.text, maxWidth: '100%' }}>
                  {c.name || 'Call'}
                </span>
                <span style={{ ...ellipsis, fontFamily: fonts.body, fontSize: 16, lineHeight: 1.2, color: colors.textMuted, maxWidth: '100%' }}>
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

function Members({ list, inChannel }: { list: DiscordMember[]; inChannel: boolean }) {
  return (
    <div style={{ ...card, gap: 10, minHeight: 0 }}>
      <div style={{ fontFamily: fonts.body, fontSize: 16, color: colors.textMuted, letterSpacing: 1 }}>
        {inChannel ? `IN THIS VOICE CHAT · ${list.length}` : 'IN THIS VOICE CHAT'}
      </div>
      {list.length === 0 ? (
        <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted }}>
          {inChannel ? 'Nobody else here.' : 'Join a voice chat to see who’s in it.'}
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {list.map((m) => (
            <div
              key={m.id || m.name}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                minHeight: 44,
                padding: '0 14px',
                background: colors.bgWidget,
                border: `1px solid ${colors.border}`,
                borderRadius: 8,
                fontFamily: fonts.body,
                fontSize: 20,
                color: colors.text,
              }}
            >
              <span style={{ ...ellipsis, flex: 1 }}>{m.name}</span>
              {m.muted && !m.deafened && <span style={{ color: RED, display: 'flex' }} title="Muted"><OffIcon d={MIC} size={22} /></span>}
              {m.deafened && <span style={{ color: RED, display: 'flex' }} title="Deafened"><OffIcon d={HEADPHONES} size={22} /></span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function Mixer({ mixer }: { mixer: MixerState }) {
  const { apps, error, devices, defaults, switches } = mixer
  // Why a switch tap couldn't be sent (device not found), shown for a while.
  const [problem, setProblem] = useState<string | null>(null)
  const tell = (msg: string) => {
    setProblem(msg)
    setTimeout(() => setProblem((p) => (p === msg ? null : p)), PROBLEM_MS)
  }
  const pickSound = (i: number) => {
    const r = resolveSound(devices, switches.sound[i])
    if ('error' in r) tell(r.error)
    else { setProblem(null); send({ command: 'mixer_output', ...r }) }
  }
  const pickMic = (i: number) => {
    const r = resolveMic(devices, switches.mic[i])
    if ('error' in r) tell(r.error)
    else { setProblem(null); send({ command: 'mixer_mic', ...r }) }
  }
  const shown = Number(switches.sound_on) + Number(switches.mic_on)
  return (
    <div style={{ ...card, flex: 1, gap: 10 }}>
      <div style={{ fontFamily: fonts.body, fontSize: 16, color: problem || error ? colors.accent : colors.textMuted, letterSpacing: 1 }}>
        {problem ?? error ?? 'APP SOUND ON THE PC'}
      </div>
      {apps.length === 0 ? (
        <div style={{ fontFamily: fonts.body, fontSize: 20, color: colors.textMuted }}>
          Le Mans Ultimate, Discord and Spotify show up here once they make sound.
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', justifyContent: 'space-around', gap: 12, minHeight: 0 }}>
          {apps.map((a) => <AppVolume key={a.app} app={a} />)}
        </div>
      )}
      {shown > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${shown}, minmax(0, 1fr))`, gap: 12 }}>
          {switches.sound_on && (
            <DeviceSwitch
              what="SOUND"
              iconPath={HEADPHONES}
              names={switches.sound.map((p, i) => presetLabel(p.label, p.main, i))}
              active={activeSound(devices, defaults, switches.sound)}
              onPick={pickSound}
            />
          )}
          {switches.mic_on && (
            <DeviceSwitch
              what="MIC"
              iconPath={MIC}
              names={switches.mic.map((p, i) => presetLabel(p.label, p.device, i))}
              active={activeMic(devices, defaults, switches.mic)}
              onPick={pickMic}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** Shows which of its two choices the PC's sound (or mic) is on; a tap moves
 *  it to the other one (from neither: to the first). */
function DeviceSwitch({ what, iconPath, names, active, onPick }: {
  what: string; iconPath: string; names: string[]; active: number | null; onPick: (i: number) => void
}) {
  const next = active === 0 ? 1 : 0
  return (
    <BigButton onClick={() => onPick(next)} style={{ minHeight: 76, padding: '6px 14px', gap: 12, minWidth: 0 }}>
      {icon(iconPath, 36)}
      <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, lineHeight: 1.05 }}>
        <span style={{ ...ellipsis, maxWidth: '100%', fontFamily: fonts.body, fontSize: 15, letterSpacing: 1, color: colors.textMuted }}>
          {what} · TAP FOR {names[next]}
        </span>
        <span style={{ ...ellipsis, maxWidth: '100%', fontSize: 32 }}>{active === null ? 'OTHER' : names[active]}</span>
      </span>
    </BigButton>
  )
}

/** One app: a vertical bar (tap to jump there) with + and − beside it. */
function AppVolume({ app }: { app: MixerApp }) {
  const v = app.volume
  const setTo = (p: number) => send({ command: 'mixer_volume', app: app.app, percent: Math.max(0, Math.min(100, Math.round(p))) })
  const step = (d: number) => setTo(Math.round((v + d) / VOLUME_STEP) * VOLUME_STEP)
  const small: React.CSSProperties = { minWidth: 60, minHeight: 56, fontSize: 38, padding: 0 }
  return (
    <div style={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
      <span style={{ fontFamily: fonts.body, fontSize: 20, color: v === 0 ? RED : colors.text }}>{v}%</span>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 10 }}>
        <div
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setTo(((r.bottom - e.clientY) / r.height) * 100)
          }}
          style={{ padding: '0 14px', display: 'flex', cursor: 'pointer' }}
        >
          <div style={{ width: 28, minHeight: 80, background: colors.border, borderRadius: 14, overflow: 'hidden', display: 'flex', alignItems: 'flex-end' }}>
            <div style={{ width: '100%', height: `${v}%`, background: colors.primary, transition: 'height 150ms' }} />
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 8 }}>
          <BigButton onClick={() => step(VOLUME_STEP)} disabled={v >= 100} style={small}>+</BigButton>
          <BigButton onClick={() => step(-VOLUME_STEP)} disabled={v <= 0} style={small}>−</BigButton>
        </div>
      </div>
      <span style={{ ...ellipsis, maxWidth: '100%', fontFamily: fonts.body, fontSize: 17, color: colors.textMuted, textAlign: 'center' }}>
        {app.name}
      </span>
    </div>
  )
}
