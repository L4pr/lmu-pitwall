import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * - `active`: the screen is kept on.
 * - `blocked`: the browser doesn't allow it here. Chrome only allows it on
 *   https:// or localhost, or on an address added to the "Insecure origins
 *   treated as secure" flag.
 * - `off`: the setting is off.
 * - `failed`: allowed, but the request was refused (e.g. battery saver).
 */
export type WakeLockStatus = 'active' | 'blocked' | 'off' | 'failed'

export const useWakeLockStatus = create<{ status: WakeLockStatus }>(() => ({ status: 'off' }))

const setStatus = (status: WakeLockStatus) => useWakeLockStatus.setState({ status })

/** Keep the screen on while the dashboard is open and visible. Browsers drop
 *  the lock whenever the page is hidden, so it is asked for again each time
 *  the page comes back. */
export function useWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) { setStatus('off'); return }
    if (!('wakeLock' in navigator) || !window.isSecureContext) { setStatus('blocked'); return }

    let lock: WakeLockSentinel | null = null
    let stopped = false

    const acquire = async () => {
      if (stopped || document.visibilityState !== 'visible' || (lock && !lock.released)) return
      try {
        lock = await navigator.wakeLock.request('screen')
        if (stopped) { void lock.release(); return }
        setStatus('active')
      } catch {
        setStatus('failed')
      }
    }

    const onVisible = () => { void acquire() }
    void acquire()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisible)
      if (lock && !lock.released) void lock.release()
      setStatus('off')
    }
  }, [enabled])
}
