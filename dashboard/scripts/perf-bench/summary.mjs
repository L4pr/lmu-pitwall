// Averages the runs in results.jsonl into a before/after table (markdown).
//
//   node scripts/perf-bench/summary.mjs <before-label> <after-label>

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [beforeLabel = 'before', afterLabel = 'after'] = process.argv.slice(2)
const runs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'results.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l))

const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
const pick = (label, mode) => runs.filter((r) => r.label === label && r.mode === mode && (r.widgets ?? 'all') === 'all')
const change = (b, a) => `${a < b ? '−' : '+'}${Math.abs(Math.round(((a - b) / b) * 100))}%`

const rows = [
  ['CPU, all of Chrome (% of whole CPU)', (r) => r.cpuPct],
  ['GPU (%)', (r) => r.gpuPct],
  ['Main thread busy (ms per second)', (r) => r.mainThreadMsPerSec.task],
]

for (const mode of ['vsync', 'uncapped']) {
  const b = pick(beforeLabel, mode)
  const a = pick(afterLabel, mode)
  if (!b.length || !a.length) continue
  console.log(`\n${mode === 'vsync' ? '60 Hz display' : 'Uncapped (stand-in for a 144-240 Hz monitor)'} — ${b.length} + ${a.length} runs\n`)
  console.log('| | Before | After | Change |')
  console.log('|---|---|---|---|')
  for (const [name, get] of rows) {
    const vb = avg(b.map(get))
    const va = avg(a.map(get))
    console.log(`| ${name} | ${vb.toFixed(1)} | ${va.toFixed(1)} | ${change(vb, va)} |`)
  }
}
