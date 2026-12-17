// One animation loop for every widget that animates, held to Settings →
// Performance → FPS Limit. Without it each widget ran its own
// requestAnimationFrame at the display's refresh rate: 144-240 times a second
// on a gaming monitor, for data that changes 20 times a second.
//
// Between frames the loop sleeps on a timer instead of asking for every
// display frame: each frame asked for makes the browser do a round of work even
// when nothing is drawn, which on a fast monitor costs as much as the drawing.

import { useSettingsStore } from '../stores/settingsStore'

type FrameCallback = (now: number) => void

const callbacks = new Set<FrameCallback>()
let handle = 0
let timer = 0
let last = 0

/** A frame may come this much of an interval early. The loop stays on the
 *  limit's own beat (see `tick`), so the average rate is exactly the limit; this
 *  only lets it take the display frame nearest the beat — on a 144 Hz monitor a
 *  60 fps beat falls between display frames — instead of waiting one more. */
const EARLY = 0.25

function requestTick() {
  handle = requestAnimationFrame(tick)
}

/** Sleep until the next frame may be drawn, then ask for a display frame. */
function scheduleNext(interval: number) {
  // Timers never fire early, so the display frame after this one is never too soon.
  const wait = last + interval * (1 - EARLY) - performance.now()
  if (wait > 1) {
    timer = window.setTimeout(() => { timer = 0; requestTick() }, wait)
  } else {
    requestTick()
  }
}

function tick(now: number) {
  handle = 0
  if (callbacks.size === 0) return
  const limit = useSettingsStore.getState().fpsLimit
  if (limit <= 0) {
    last = now
    for (const cb of callbacks) cb(now)
    requestTick()
    return
  }
  const interval = 1000 / limit
  const elapsed = now - last
  if (elapsed >= interval * (1 - EARLY)) {
    // Stay on the limit's own beat rather than drifting with every late frame.
    last = elapsed > interval * 2 ? now : last + interval
    for (const cb of callbacks) cb(now)
  }
  scheduleNext(interval)
}

/** Call `cb` once per frame, at most FPS Limit times a second. Returns the stop function. */
export function onFrame(cb: FrameCallback): () => void {
  callbacks.add(cb)
  if (!handle && !timer) requestTick()
  return () => {
    callbacks.delete(cb)
    if (callbacks.size > 0) return
    if (handle) cancelAnimationFrame(handle)
    if (timer) clearTimeout(timer)
    handle = 0
    timer = 0
  }
}
