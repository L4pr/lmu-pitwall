// A stand-in for the bridge, for measuring the dashboard without the game:
// 40 cars lapping a made-up circuit, sent in the bridge's own message format
// at its default rates (telemetry and scoring 20 times a second).
//
//   node scripts/perf-bench/fake-bridge.mjs [port=9555]
//
// Only what the dashboard needs to draw a race. No dependencies: the few lines
// of WebSocket below are enough to send text frames.

import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { CARS, TRACK_LENGTH, TRACK_NAME, trackPoint } from './track.mjs'

const PORT = Number(process.argv[2] ?? 9555)
const TELEMETRY_HZ = 20
const SCORING_HZ = 20

// ---------------------------------------------------------------- WebSocket --

const clients = new Set()

function frame(text) {
  const data = Buffer.from(text)
  const len = data.length
  const head = len < 126 ? Buffer.from([0x81, len])
    : len < 65536 ? Buffer.from([0x81, 126, len >> 8, len & 255])
    : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([len >>> 24, (len >> 16) & 255, (len >> 8) & 255, len & 255])])
  return Buffer.concat([head, data])
}

function broadcast(msg) {
  const f = frame(JSON.stringify(msg))
  for (const s of clients) s.write(f)
}

const server = createServer((_, res) => { res.writeHead(404); res.end() })
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  socket.setNoDelay(true)
  clients.add(socket)
  socket.on('data', (buf) => { if ((buf[0] & 0x0f) === 8) socket.end() })   // close frame
  socket.on('close', () => clients.delete(socket))
  socket.on('error', () => clients.delete(socket))
  for (const m of [connectionStatus(), sessionInfo(), electronics(0), vehicleStatus()]) socket.write(frame(JSON.stringify(m)))
})

// --------------------------------------------------------------------- race --

const start = Date.now()
const et = () => (Date.now() - start) / 1000

// Each car: its own pace (s per lap) and starting gap; the player is car 0.
const cars = Array.from({ length: CARS }, (_, i) => ({
  id: i,
  lapTime: 100 + (i % 3) * 8 + (i * 0.37) % 2,
  offset: i * 0.021,
  cls: ['Hypercar', 'LMP2', 'GT3'][i % 3],
}))

function carState(c, t) {
  const laps = t / c.lapTime + 1 - c.offset
  const total = Math.floor(laps)
  const frac = laps - total
  const p = trackPoint(frac)
  return { total, frac, p }
}

// Fuel and virtual energy drop a little on every update, as in a real race.
const fuelLeft = (t) => Math.max(5, 90 - t * 0.03)
const energyLeft = (t) => Math.max(0.05, 0.9 - t * 0.0008)

// Rain sets in slowly and the track gets wetter, so every weather view has
// something to show; the forecast says it will get worse, then clear up.
function weather(t) {
  const rain = Math.min(0.6, Math.max(0, (t - 10) / 300))
  const wet = Math.min(0.5, Math.max(0, (t - 20) / 400))
  return {
    air_temp: 22 - rain * 4, track_temp: 31 - rain * 9, rain_intensity: rain, dark_cloud: 0.3 + rain,
    avg_path_wetness: wet, min_path_wetness: wet * 0.7, max_path_wetness: wet * 1.2, cloudiness: 0.4,
    forecast: [
      { sky_type: 2, temperature: 22, rain_chance: 0 }, { sky_type: 6, temperature: 20, rain_chance: 0.4 },
      { sky_type: 8, temperature: 18, rain_chance: 0.8 }, { sky_type: 4, temperature: 19, rain_chance: 0.3 },
      { sky_type: 1, temperature: 21, rain_chance: 0.05 },
    ],
  }
}

function connectionStatus() {
  return { type: 'ConnectionStatus', game_connected: true, plugin_version: 'bench', telemetry_valid: true, telemetry_warning: null }
}

function sessionInfo(t = et()) {
  return {
    type: 'SessionInfo', track_name: TRACK_NAME, track_length: TRACK_LENGTH,
    weather: weather(t),
    session_laps: 0, session_minutes: 60, historical_best_lap: 98.5,
  }
}

function electronics(t) {
  return {
    type: 'ElectronicsUpdate', tc: 4, tc_max: 11, tc_cut: 3, tc_cut_max: 11, tc_slip: 2, tc_slip_max: 11, abs: 5, abs_max: 11,
    engine_map: 2, engine_map_max: 5, front_arb: 3, front_arb_max: 6, rear_arb: 2, rear_arb_max: 6, brake_bias: 56.5,
    regen: Math.max(0, Math.sin(t) * 150), brake_migration: 1, brake_migration_max: 5, battery_pct: 0.6, soc: 0.6,
    virtual_energy: energyLeft(t), tc_active: false, abs_active: false,
  }
}

function vehicleStatus() {
  return {
    type: 'VehicleStatusUpdate', overheating: false, any_detached: false, dent_severity: [0, 0, 0, 0, 0, 0, 0, 0],
    last_impact_magnitude: 0, last_impact_et: 0, tire_flat: [false, false, false, false], tire_detached: [false, false, false, false],
    aero_damage: 0, brake_wear: [0.1, 0.1, 0.1, 0.1], suspension_damage: [0, 0, 0, 0], expected_fuel_per_lap: 3.1, expected_ve_per_lap: 0.08,
    yellow_flag_state: 0, sector_flags: [11, 11, 11], start_light: 0, game_phase: 5, player_flag: 0, individual_phase: 0,
    player_under_yellow: false, player_sector: 1, safety_car_active: false,
  }
}

function telemetry(t) {
  const c = cars[0]
  const { frac } = carState(c, t)
  const w = frac * Math.PI * 2
  const tire = (k) => ({ temp_inner: 85 + k, temp_mid: 84 + k, temp_outer: 82 + k, carcass_temp: 80, pressure: 172, wear: 0.92, brake_temp: 450 })
  const throttle = Math.max(0, Math.sin(w * 7))
  const brake = Math.max(0, -Math.sin(w * 7)) * 0.9
  return {
    type: 'TelemetryUpdate', speed_ms: 40 + throttle * 30, rpm: 6000 + throttle * 2500, max_rpm: 9000, gear: 3 + Math.round(throttle * 3),
    throttle, brake, clutch: 0, steering: Math.sin(w * 11) * 0.6, fuel: fuelLeft(t), fuel_capacity: 100, water_temp: 88, oil_temp: 95,
    tires: [tire(0), tire(1), tire(2), tire(3)], position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
    local_accel: { x: Math.sin(w * 11) * 15, y: 0, z: (throttle - brake) * 12 }, delta_best: Math.sin(t / 7) * 0.4,
    current_et: t, lap_start_et: t - frac * c.lapTime, fuel_avg_consumption: 3.1, fuel_avg_sample_count: 5, fuel_laps_remaining: 19,
    fuel_stint_number: 1, fuel_stint_laps: 4, fuel_stint_consumption: 12.4, fuel_recommended: 0, fuel_pit_detected: false,
    fuel_avg_lap_time: 101, ve_history: null, ve_available: false, heading_deg: (frac * 360) % 360,
    headlights: false, pit_limiter: false, lap_invalidated: false, vehicle_model: 'Bench GT3',
  }
}

function scoring(t) {
  const states = cars.map((c) => ({ c, ...carState(c, t) }))
  const order = [...states].sort((a, b) => (b.total + b.frac) - (a.total + a.frac))
  const vehicles = order.map(({ c, total, frac, p }, i) => ({
    id: c.id, driver_name: `Driver ${c.id + 1}`, team_name: `Team ${c.id + 1}`, vehicle_class: c.cls, position: i + 1,
    lap_dist: frac * TRACK_LENGTH, total_laps: total, best_lap_time: c.lapTime - 0.5, last_lap_time: c.lapTime,
    in_pits: false, count_lap_flag: 2, last_sector1: 33, last_sector2: 67, cur_sector1: frac > 0.33 ? 33 : -1,
    cur_sector2: frac > 0.66 ? 67 : -1, best_sector1: 32.8, best_sector2: 66.5, best_lap_sector1: 32.8, best_lap_sector2: 66.5,
    lap_start_et: t - frac * c.lapTime, car_number: c.id + 1, car_name: 'Bench car', last_sector3: c.lapTime - 67,
    best_sector3: 32.5, pos_x: p.x, pos_y: p.y, pos_z: p.z, time_behind_leader: i * 1.3, laps_behind_leader: 0, virtual_energy: energyLeft(t),
  }))
  return {
    type: 'ScoringUpdate', session_type: 'Race', session_time: t, num_vehicles: vehicles.length, vehicles,
    player_vehicle_id: 0, spectating: false, car_pick_allowed: false,
  }
}

setInterval(() => broadcast(telemetry(et())), 1000 / TELEMETRY_HZ)
setInterval(() => broadcast(scoring(et())), 1000 / SCORING_HZ)
setInterval(() => { broadcast(electronics(et())); broadcast(vehicleStatus()) }, 200)
setInterval(() => broadcast(sessionInfo()), 1000)

server.listen(PORT, '127.0.0.1', () => console.log(`fake bridge on ws://127.0.0.1:${PORT}`))
