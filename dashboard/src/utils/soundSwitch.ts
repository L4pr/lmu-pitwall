// The Voice screen's sound and mic switches: two settings each, chosen in
// Settings by (part of) a device's name, matched against what the PC has.

import type { MicPreset, SoundDefaults, SoundDevice, SoundPreset } from '../stores/discordStore'

/** The device a typed name means: the exact name (any case) if there is one,
 *  else the first whose name contains it. Null when nothing is typed or nothing matches. */
export function findDevice(devices: SoundDevice[], typed: string, input: boolean): SoundDevice | null {
  const want = typed.trim().toLowerCase()
  if (!want) return null
  const kind = devices.filter((d) => d.input === input)
  return kind.find((d) => d.name.toLowerCase() === want)
    ?? kind.find((d) => d.name.toLowerCase().includes(want))
    ?? null
}

/** What to send for a sound setting, or why it can't. Calls use the sound
 *  device when no calls device is typed. */
export function resolveSound(devices: SoundDevice[], p: SoundPreset): { main: string; comms: string } | { error: string } {
  if (!p.main.trim()) return { error: 'Choose the sound device in Settings → Sound switches' }
  const main = findDevice(devices, p.main, false)
  if (!main) return { error: `No sound output on the PC matches “${p.main.trim()}”` }
  if (!p.comms.trim()) return { main: main.id, comms: main.id }
  const comms = findDevice(devices, p.comms, false)
  if (!comms) return { error: `No sound output on the PC matches “${p.comms.trim()}”` }
  return { main: main.id, comms: comms.id }
}

/** What to send for a mic setting, or why it can't. */
export function resolveMic(devices: SoundDevice[], p: MicPreset): { id: string } | { error: string } {
  if (!p.device.trim()) return { error: 'Choose the microphone in Settings → Sound switches' }
  const mic = findDevice(devices, p.device, true)
  return mic ? { id: mic.id } : { error: `No microphone on the PC matches “${p.device.trim()}”` }
}

/** Which sound setting the PC is on now (0 or 1), or null for neither. */
export function activeSound(devices: SoundDevice[], now: SoundDefaults, presets: readonly SoundPreset[]): number | null {
  const i = presets.findIndex((p) => {
    const r = resolveSound(devices, p)
    return 'main' in r && r.main === now.out_main && r.comms === now.out_comms
  })
  return i < 0 ? null : i
}

/** Which mic setting the PC is on now (0 or 1), or null for neither. */
export function activeMic(devices: SoundDevice[], now: SoundDefaults, presets: readonly MicPreset[]): number | null {
  const i = presets.findIndex((p) => {
    const r = resolveMic(devices, p)
    return 'id' in r && r.id === now.mic_main && r.id === now.mic_comms
  })
  return i < 0 ? null : i
}

/** The name on the button: the one given in Settings, else what was typed for the device. */
export function presetLabel(label: string, device: string, i: number): string {
  return (label.trim() || device.trim() || `Choice ${i + 1}`).toUpperCase()
}
