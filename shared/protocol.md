# LMU Dashboard — WebSocket Protocol

## Transport

- **Protocol:** WebSocket (`ws://HOST:9000`)
- **Format:** MessagePack (binary, compact)
- **Debug mode:** JSON via query param `?format=json`

## Message Types

All messages are tagged with a `type` field.

### `TelemetryUpdate` (~30Hz)

High-frequency per-frame telemetry data.

| Field | Type | Description |
|-------|------|-------------|
| `speed_ms` | f64 | Speed in m/s |
| `rpm` | f64 | Engine RPM |
| `max_rpm` | f64 | Rev limiter RPM |
| `gear` | i32 | -1=Reverse, 0=Neutral, 1-8 |
| `throttle` | f64 | 0.0–1.0 |
| `brake` | f64 | 0.0–1.0 |
| `clutch` | f64 | 0.0–1.0 |
| `steering` | f64 | -1.0 to +1.0 |
| `fuel` | f64 | Liters remaining |
| `fuel_capacity` | f64 | Tank capacity in liters |
| `water_temp` | f64 | °C |
| `oil_temp` | f64 | °C |
| `tires` | TireData[4] | FL, FR, RL, RR |
| `delta_best` | f64 | Delta to best lap (seconds) |

### TireData

| Field | Type | Description |
|-------|------|-------------|
| `temp_inner` | f64 | Inner temperature °C |
| `temp_mid` | f64 | Middle temperature °C |
| `temp_outer` | f64 | Outer temperature °C |
| `pressure` | f64 | kPa |
| `wear` | f64 | 0.0–1.0 (1.0 = new) |
| `brake_temp` | f64 | °C |

### `ScoringUpdate` (~20Hz)

Session and standings data.

Most of it comes from LMU's scoring block, which the game rewrites at 5 Hz — so
those fields repeat between changes no matter how often this message is sent.

`pos_x` / `pos_y` / `pos_z` are the exception. They are read from the telemetry
rows, which tick at 100 Hz, so a position is fresh on every send. A car whose
telemetry row is missing, zeroed, or more than 150 m from where scoring puts it
falls back to the scoring position for that field; consumers cannot tell which
source a given car used, and do not need to — the two are the same quantity.

`player_vehicle_id` is the car the dashboard shows: yours while you drive, and
during an endurance driver swap the car you last drove (your team's car), found
by slot ID or, if that changed, by a vehicle name only one car carries; `-1` =
none, never a random car. `spectating` (bool) is `true` while that car is driven
by someone else; LMU may then send zeros for its fuel and tyre wear, which the
widgets show as "—".

`car_pick_allowed` (bool) is `true` while the bridge doesn't know your car (you
haven't driven yet, or the car you drove left the session). A dashboard may then
send `{"command":"focus_select_car","id":<mID>}` (`-1` = none) to follow that
car; the Standings widget does this on a row click. The pick is shared by all
dashboards and only fills the gap: the moment you drive, your own car wins and
the pick is dropped for good.

### `SessionInfo` (~1Hz)

Track info, weather, session type/duration.

`historical_best_lap` (f64 | null) is the player's fastest lap ever at this
track in this car class, read from the results database once per session on a
background thread, again after a session restart, and retried with backoff if
it fails. The Fuel Manager and Weather widget use it for lap estimates until the
session produces a lap time of its own, unless *Settings → Use Track Best Lap*
is off. `null` = no history, or the lookup is still running.

### `ConnectionStatus` (event-based)

Sent when LMU connects or disconnects, and whenever `telemetry_valid` changes.

| Field | Type | Notes |
|---|---|---|
| `game_connected` | bool | |
| `plugin_version` | string | LMU's build number as `1.4.0.0`; `unknown` if unreadable. Named for the plugin era, when it carried a third-party DLL's version |
| `telemetry_valid` | bool | `false` = shared-memory layout drift detected |
| `telemetry_warning` | string \| null | reason, only set when `telemetry_valid` is `false` |

`telemetry_valid` goes `false` when the per-wheel block fails a plausibility
check, which means a game update moved the wheel block inside
`rF2VehicleTelemetry`. Tire and brake readings are garbage in that state.

Consumers must treat the tire block in `Telemetry` as unusable while
`telemetry_valid` is `false` — the bridge keeps sending it rather than dropping
fields, so the flag is the only signal. In this repo: `TireMonitor` greys the
cells out, and the race engineer's tire rules stay silent.

### `PitMenuState` (on request)

Reply to the client commands below, sent only to the dashboard that asked. It
mirrors LMU's own pit menu, read from LMU's local REST API
(`GET 127.0.0.1:6397/rest/garage/PitMenu/receivePitMenu`, Windows only).

- `available` (bool): false when LMU's pit menu can't be reached.
- `rows`: `[{ "name": "VIRTUAL ENERGY:", "current": 10, "options": ["0%", "5%", …] }]`,
  where `current` indexes `options`.
- `rows[].types`: LMU's `type` per option (e.g. a tyre compound), `""` when absent.
- `rows[].unusable`: per option, true when its text says "invalid" or "unavailable"
  (the dashboard hides those, so only compounds the car can fit are offered).
- `error` (string | null): why it's unavailable, or why a change didn't go through.
- `estimate` (object | null): LMU's own pit stop estimate for the current settings,
  from `GET 127.0.0.1:6397/rest/strategy/pitstop-estimate`, in seconds:
  `total`, `fuel`, `ve`, `tires`, `damage`, `brakes`, `brake_ducts`, `driver_swap`,
  `penalties`.

Commands:

- `{"command":"pit_menu_get"}` reads the menu.
- `{"command":"pit_menu_set","changes":[{"name":"DAMAGE:","index":2}]}` reads the
  menu fresh, sets `currentSetting` on the named rows (every other field is sent
  back untouched), posts the whole list to `loadPitMenu`, then reads it again and
  replies with what LMU actually has. A change naming an unknown row or an index
  outside the row's options is rejected and nothing is sent.
