# LMU REST API: what the game really sends

Checked against a live game on 2026-12-12 (single-player practice, Mercedes-AMG
GT3, read-only GET requests). The API is unofficial and can change between
game versions; re-check after a big LMU update.

## Connection

- LMU listens on **`127.0.0.1:6397` only**: no IPv6. Always use `127.0.0.1`,
  never `localhost`. On Windows, clients that try `::1` first lose about 2 s
  per new connection, which made the bridge's 2 s requests time out.
- The first request while the game is loading can return **503**; retry.
- Responses are UTF-8 (a mis-decoded degree sign shows up as `Â°`).

## `GET /rest/garage/UIScreen/RepairAndRefuel`

The richest endpoint. Top-level keys: `currentWeather`, `fuelInfo`, `pitMenu`,
`pitRecommendations`, `pitStopLength`, `pitStopTimes`, `racePosition`,
`sessionTime`, `teamInfo`, `wearables`, `weatherForecast`.

- `wearables.body.aero`: one number, **0 = undamaged**, rising to 1.
- `wearables.suspension`: 4 numbers, **FL, FR, RL, RR**, 0 = intact.
- `wearables.tires`: 4 numbers, **1 = new, 0 = worn out** (the opposite of
  damage).
- `wearables.brakes`: 4 numbers, **wear used up, 0 = new** (about 0.03 after a
  few laps; the capture report called it 1 = new, but the numbers say otherwise).
- `wearables.body.detachableParts`: 18 booleans (unchanged by the hits we tried).
- `fuelInfo`: `currentFuel`/`maxFuel` (litres), `currentVirtualEnergy`/
  `maxVirtualEnergy` (raw units, e.g. 770000000).
- `pitStopLength.timeInSeconds` equals `pitstop-estimate.total`.
- `pitStopTimes.times`: LMU's service times, e.g. `FixAeroDamage` 30,
  `FixAllDamage` (depends on damage), `TwoTireChange` 4.5, `FourTireChange` 12,
  `FuelFillRate` 3.4, `virtualEnergyFillRate` 0.025, `DriverChange` 25,
  `BrakeChange` 120, and random delays `FixRandomDelay` 5, `FuelRandomDelay` 2,
  `RandomTireDelay` 1.

## `GET /rest/garage/PitMenu/receivePitMenu` / `POST …/loadPitMenu`

- A bare array of rows: `{ "PMC Value", currentSetting, default, name, settings: [{ text, … }] }`.
- Rows seen on a GT3: `DAMAGE:`, `DRIVER:`, `VIRTUAL ENERGY:`, `FUEL RATIO:`,
  `TIRES:`, `FL/FR/RL/RR TIRE:`, `R WING:`, `GRILLE:`, `FL/FR/RL/RR PRESS:`,
  `F BRAKE DUCT:`, `R BRAKE DUCT:`, `REPLACE BRAKES:`. **No `FUEL:` row** on a
  VE car (not yet checked on a Hypercar or a non-VE car).
- `VIRTUAL ENERGY:`: 101 options, 1 % steps, text like `"53% 22 laps"`. It is the
  **level to fill to**, not the amount to add.
- Tyre options carry `type` and `isUsed`: `{"isUsed":false,"text":"New Medium ","type":"Medium"}`
  (note the trailing space). Compounds the car can't use aren't listed at all.
  `"INVALID"` (isUsed true) is an empty used-set slot; `TIRES:` shows
  `"Mixed Tyres"` when the wheels differ.
- `DAMAGE:`: `Do Not Repair`, `Repair Body`, and `Repair All` only once the
  suspension is damaged (LMU then selects it). Repair Body fixes aero only.
- Option texts show the change from the current value in brackets, e.g. `"137 (+1)"`.

## `GET /rest/strategy/pitstop-estimate`

`{ brakeDucts, brakes, damage, driverSwap, fuel, penalties, tires, total, ve }`
in seconds, for the **next** stop with the current pit menu.

- `total = damage + tires + fuel` (+ other jobs); `ve` is **not** added, it runs
  during refuelling.
- `total` is the **time stopped in the box**, without the pit lane and without
  LMU's random delays: a real stop took 41 s against an estimate of 38.5 s.
- In the garage `total` read 40 with every part at 0 (unexplained).

## Other endpoints

- `GET /rest/strategy/usage`: keyed by driver name (all cars); entries
  `{ lap, pit, stint, ve }`, the player's also `fuel` and `tyres` (0–100).
- `GET /rest/sessions/GetGameState`: `PitState` (`NONE` → `EXITING`),
  `PitEntryDist` (negative past pit entry), `MultiStintState`.
- `GET /rest/garage/UIScreen/TireManagement`: `expectedUsage`
  (fuel and VE per lap), `optimalCompoundConditions`, `tireInventory`, per-wheel
  temperatures in Kelvin.
