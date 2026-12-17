// The made-up circuit the benchmark races on, shared by the fake bridge (car
// positions) and the runner (the stored track outline the map draws).

export const TRACK_NAME = 'Bench Ring'
export const CARS = 40

/** Position at fraction `f` (0..1) of a lap: a wobbly loop of about 5 km. */
export function trackPoint(f) {
  const w = f * Math.PI * 2
  return {
    x: 700 * Math.cos(w) + 160 * Math.cos(3 * w) + 40 * Math.sin(7 * w),
    y: 20 * Math.sin(2 * w),
    z: 450 * Math.sin(w) + 120 * Math.sin(2 * w),
  }
}

/** The loop's length (m), measured along 2000 steps. */
export const TRACK_LENGTH = (() => {
  let len = 0
  let prev = trackPoint(0)
  for (let i = 1; i <= 2000; i++) {
    const p = trackPoint(i / 2000)
    len += Math.hypot(p.x - prev.x, p.z - prev.z)
    prev = p
  }
  return len
})()

/** The outline as the dashboard stores a recorded one: a point every ~5 m. */
export function outline() {
  const n = Math.round(TRACK_LENGTH / 5)
  const points = Array.from({ length: n }, (_, i) => {
    const p = trackPoint(i / n)
    return { x: p.x, y: p.y, z: p.z, d: (i / n) * TRACK_LENGTH }
  })
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const p of points) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
  }
  return {
    version: 2, trackName: TRACK_NAME, points, bounds: { minX, maxX, minZ, maxZ }, complete: true,
    sector1Dist: TRACK_LENGTH / 3, sector2Dist: (2 * TRACK_LENGTH) / 3,
  }
}
