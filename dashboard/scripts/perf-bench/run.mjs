// Measures what the dashboard costs the PC while a race is on (Windows + Chrome).
//
//   npm run build
//   node scripts/perf-bench/run.mjs <label> [vsync|uncapped] [seconds=30] [all|map|chart|none]
//   (env BENCH_FPS_LIMIT=30|60|0 sets the dashboard's FPS Limit; BENCH_DIST=<folder> serves another build)
//
// Starts the fake bridge, the built dashboard and a separate Chrome (own
// profile, so your normal Chrome is untouched), lays out the Race widgets plus
// the Track Map and Input Chart, lets it settle, then measures:
//   - CPU: all of that Chrome's processes, as Task Manager shows it (% of the whole CPU)
//   - GPU: Windows' GPU engine load for those processes
//   - main thread: time spent running scripts / style / layout (Chrome's own counters)
// "uncapped" lets Chrome draw as fast as it can instead of at the display's
// refresh rate: a stand-in for a 144-240 Hz gaming monitor.
// Results are appended to scripts/perf-bench/results.jsonl.

import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { outline, TRACK_NAME } from './track.mjs'

const [label = 'run', mode = 'vsync', secondsArg = '30', widgets = 'all'] = process.argv.slice(2)
const SECONDS = Number(secondsArg)
const WARMUP_S = 8
const HERE = dirname(fileURLToPath(import.meta.url))
const DASH = join(HERE, '..', '..')
const BRIDGE_PORT = 9555
const WEB_PORT = 4199
const CDP_PORT = 9333
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const children = []
const profile = mkdtempSync(join(tmpdir(), 'pitwall-bench-'))

function start(cmd, args, opts = {}) {
  const p = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, ...opts })
  children.push(p)
  return p
}

function cleanup() {
  for (const p of children) {
    try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* already gone */ }
  }
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* Chrome may still hold a file */ }
}

async function waitFor(fn, what, ms = 20000) {
  const until = Date.now() + ms
  for (;;) {
    try { const v = await fn(); if (v) return v } catch { /* not yet */ }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`)
    await sleep(250)
  }
}

// ------------------------------------------------------------ Chrome (CDP) --

let ws, nextId = 0
const pending = new Map()
function cdp(method, params = {}) {
  const id = ++nextId
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description))
  return r.result.value
}
async function metrics() {
  const { metrics: list } = await cdp('Performance.getMetrics')
  return Object.fromEntries(list.map((m) => [m.name, m.value]))
}

// ---------------------------------------------------------- Windows numbers --

function ps(script) {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' })
}

/** CPU seconds used so far by each of this Chrome's processes. */
function chromeCpu() {
  const out = ps(`Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${basename(profile)}*' } | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; cpu = ($_.KernelModeTime + $_.UserModeTime) / 1e7; kind = if ($_.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'browser' } } } | ConvertTo-Json -Compress`)
  const list = JSON.parse(out || '[]')
  return Array.isArray(list) ? list : [list]
}

/** Average GPU load (%) of these processes over `seconds`, sampled once a second. */
function gpuSampler(pids, seconds) {
  const filter = pids.map((p) => `$_.InstanceName -like 'pid_${p}_*'`).join(' -or ')
  const script = `$s = Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -SampleInterval 1 -MaxSamples ${seconds} -ErrorAction SilentlyContinue; `
    + `$sums = foreach ($x in $s) { ($x.CounterSamples | Where-Object { ${filter} } | Measure-Object -Property CookedValue -Sum).Sum }; `
    + `[pscustomobject]@{ avg = ($sums | Measure-Object -Average).Average; n = $sums.Count } | ConvertTo-Json -Compress`
  return new Promise((resolve) => {
    const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.on('close', () => { try { resolve(JSON.parse(out)) } catch { resolve({ avg: null, n: 0 }) } })
  })
}

// --------------------------------------------------------------------- main --

async function main() {
  start(process.execPath, [join(HERE, 'fake-bridge.mjs'), String(BRIDGE_PORT)])
  // BENCH_DIST: serve another build (e.g. one made from an older commit) instead of dist/.
  const dist = process.env.BENCH_DIST ? ['--outDir', process.env.BENCH_DIST] : []
  start(process.execPath, [join(DASH, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(WEB_PORT), '--strictPort', '--host', '127.0.0.1', ...dist], { cwd: DASH })
  await waitFor(() => fetch(`http://127.0.0.1:${WEB_PORT}/`).then((r) => r.ok), 'the dashboard')

  const flags = [
    `--user-data-dir=${profile}`, `--remote-debugging-port=${CDP_PORT}`, '--no-first-run', '--no-default-browser-check',
    '--window-size=1600,1000', '--window-position=0,0',
    // Keep measuring the same thing even if another window covers this one.
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
    ...(mode === 'uncapped' ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
    'about:blank',
  ]
  start(CHROME, flags)
  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json())
    return list.find((t) => t.type === 'page')
  }, 'Chrome')

  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result)
    }
  })
  await cdp('Page.enable')
  await cdp('Performance.enable')

  // The dashboard's own storage: connect to the fake bridge, show the widgets.
  await cdp('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/` })
  await sleep(1500)
  // all: the Race widgets plus map and chart; map / chart / none: only that one (none: an empty grid).
  const race = [
    ['gear-1', 'GearIndicator', 0, 6, 2, 4], ['speed-1', 'SpeedGauge', 2, 6, 3, 4], ['rpm-1', 'RPMBar', 5, 6, 5, 2],
    ['lap-1', 'LapTiming', 5, 8, 5, 2], ['tire-1', 'TireMonitor', 10, 6, 2, 4], ['fuel-1', 'FuelManager', 0, 10, 3, 4],
    ['input-1', 'InputBars', 3, 10, 3, 4], ['standings-1', 'Standings', 6, 10, 6, 4],
    ['trackmap-1', 'TrackMap', 0, 0, 6, 6], ['inputchart-1', 'InputChart', 6, 0, 6, 6],
  ].filter(([, type]) => widgets === 'all' || (widgets === 'map' && type === 'TrackMap') || (widgets === 'chart' && type === 'InputChart'))
  const layout = {
    state: {
      activePreset: 'Race',
      widgets: race.map(([id, widgetType]) => ({ id, widgetType })),
      layouts: { lg: race.map(([i, , x, y, w, h]) => ({ i, x, y, w, h, minW: 2, minH: 2 })) },
      scales: {}, presetScales: {}, presetLayouts: {}, presetWidgets: {}, locked: true,
    },
    version: 0,
  }
  // BENCH_FPS_LIMIT: the dashboard's Settings > FPS Limit (0 = Unlocked). Left
  // out, the dashboard uses its own default.
  const fpsLimit = process.env.BENCH_FPS_LIMIT ? { fpsLimit: Number(process.env.BENCH_FPS_LIMIT) } : {}
  const settings = { state: { wsHost: '127.0.0.1', wsPort: BRIDGE_PORT, viewMode: 'widgets', ...fpsLimit },
    // Version 0 is what builds from before the FPS limit worked understand; the
    // newer build moves a saved 0 (Unlocked) to 60 then, so only that needs 1.
    version: fpsLimit.fpsLimit === 0 ? 1 : 0 }
  const key = 'lmu-trackmap-' + TRACK_NAME.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()
  await evaluate(`localStorage.clear();
    localStorage.setItem('lmu-layout-store', ${JSON.stringify(JSON.stringify(layout))});
    localStorage.setItem('lmu-settings-store', ${JSON.stringify(JSON.stringify(settings))});
    localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(JSON.stringify(outline()))}); true`)
  await cdp('Page.reload')

  // Racing on screen: the bridge's data has arrived.
  await waitFor(() => evaluate(`document.body.innerText.includes('Live')`), 'the race on screen')
  await sleep(WARMUP_S * 1000)

  // What was measured, to check by eye: scripts/perf-bench/last-<label>.png
  const shot = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(HERE, `last-${label}.png`), Buffer.from(shot.data, 'base64'))

  if (process.env.BENCH_PROBE) {
    console.log('probe:', await evaluate(process.env.BENCH_PROBE))
  }

  const fps = await evaluate(`new Promise((r) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(n) }; requestAnimationFrame(f) })`)

  const procs0 = chromeCpu()
  const m0 = await metrics()
  const t0 = performance.now()
  const gpu = await gpuSampler(procs0.map((p) => p.pid), SECONDS)
  const wall = (performance.now() - t0) / 1000
  const m1 = await metrics()
  const procs1 = chromeCpu()

  const cores = cpus().length
  const byKind = {}
  for (const p of procs1) {
    const before = procs0.find((q) => q.pid === p.pid)?.cpu ?? p.cpu
    byKind[p.kind] = (byKind[p.kind] ?? 0) + (p.cpu - before)
  }
  const pct = (s) => +((s / wall / cores) * 100).toFixed(2)
  const perSec = (k) => +(((m1[k] - m0[k]) / wall) * 1000).toFixed(1)   // ms of main-thread time per second
  const result = {
    label, mode, widgets, fpsLimit: process.env.BENCH_FPS_LIMIT ?? null, at: new Date().toISOString(), seconds: +wall.toFixed(1), cores, rafPerSecond: fps,
    cpuPct: pct(Object.values(byKind).reduce((a, b) => a + b, 0)),
    cpuPctByProcess: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, pct(v)])),
    gpuPct: gpu.avg === null ? null : +gpu.avg.toFixed(2),
    mainThreadMsPerSec: { task: perSec('TaskDuration'), script: perSec('ScriptDuration'), style: perSec('RecalcStyleDuration'), layout: perSec('LayoutDuration') },
  }
  appendFileSync(join(HERE, 'results.jsonl'), JSON.stringify(result) + '\n')
  console.log(JSON.stringify(result, null, 2))
  ws.close()
}

main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(cleanup)
