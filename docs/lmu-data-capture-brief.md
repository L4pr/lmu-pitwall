# Brief for Claude on the gaming PC: capture what LMU's REST API really sends

Paste everything below the line into Claude Code on the PC that runs Le Mans
Ultimate (LMU). Start Claude in an empty folder, or in the `lmu-pitwall` repo if
it's on that PC.

---

## Who you're helping and why

I build **LMU Pitwall**, a telemetry dashboard for Le Mans Ultimate. It reads
LMU's local REST API at `http://127.0.0.1:6397`. That API is unofficial and
undocumented, so far I've coded against descriptions from community projects.
I need **real responses from the game** to check three things:

1. **Damage data:** where suspension damage (per wheel) and body/aero damage
   live, and on what scale (0–1, or 0–100).
2. **Pit menu:** the exact rows, option texts, and per-option fields
   (`type`, `isUsed`, anything else), especially which tyre compounds a car
   can't use and how LMU marks them.
3. **Pit stop estimate:** what `pitstop-estimate` returns, and whether its
   total includes driving through the pit lane or only the time stopped in the box.

I'm at the PC and will drive the car into the situations you ask for. You
can't control the game yourself: tell me what to do, wait until I say it's
done, then capture.

## Hard rules

- **Read only.** Use HTTP **GET** requests only. Never send POST, PUT or
  DELETE to port 6397, including `/rest/garage/PitMenu/loadPitMenu`. A
  community project saw LMU crash on a write. Don't change any game settings.
- Use `127.0.0.1`, not `localhost`, for the captures (see step 1 for why).
- Don't install anything. PowerShell's `Invoke-WebRequest` or `curl.exe` is
  enough.
- Don't send any captured data anywhere: no uploads, no pastes to websites.
  Everything stays in the output folder on this PC.
- If a request hangs or LMU becomes unresponsive, stop and tell me.

## Output

Create a folder `lmu-data-capture\<yyyy-MM-dd_HHmm>\`. Save every response raw
as `<state>__<endpoint-name>.json`, e.g. `onTrackDamaged__RepairAndRefuel.json`.
Save them byte for byte, without reformatting, so nothing gets lost. Finish with
a `REPORT.md` in that folder (contents below).

## Step 1: connection check (LMU running, any screen)

Time a GET to `/rest/sessions/GetGameState` three ways:
`http://127.0.0.1:6397`, `http://localhost:6397`, and `http://[::1]:6397`.
Record the status and how long each takes. I suspect LMU only answers on IPv4,
so `localhost` loses ~2 s on IPv6 first. That would explain why the bridge's
damage requests (2 s timeout) never arrived.

## Step 2: capture in each state

Endpoints to GET in every state (a 404 is fine, just record it):

| name | path |
| --- | --- |
| RepairAndRefuel | `/rest/garage/UIScreen/RepairAndRefuel` |
| PitMenu | `/rest/garage/PitMenu/receivePitMenu` |
| PitstopEstimate | `/rest/strategy/pitstop-estimate` |
| StrategyUsage | `/rest/strategy/usage` |
| Weather | `/rest/sessions/weather` |
| GameState | `/rest/sessions/GetGameState` |
| TireManagement | `/rest/garage/UIScreen/TireManagement` |

States. Ask me to set each one up, and wait for my "done":

1. `garage`: in the garage, before driving.
2. `onTrackClean`: driving, no damage.
3. `onTrackDamaged`: after I've lightly hit a wall with one corner, so there's
   some suspension and body damage.
4. `pitMenuChanged`: after I've changed the in-game pit menu by hand: more
   fuel/energy, change only the two front tyres, select a repair option.
   Capture `PitMenu` and `PitstopEstimate`.
5. `pitStop`: I'll make a real pit stop with those settings. Before it, capture
   `PitstopEstimate`. Ask me for the real time stopped in the box and the
   total pit lane time (entry to exit), so you can compare them with the estimate.

If I have time, repeat states 2–4 with a **GT3** car and a **Hypercar**, so we
see two different compound lists and the fuel vs virtual energy rows.

## Step 3: if the lmu-pitwall repo is on this PC (optional)

Run the latest bridge build with LMU in a session and look at its console log.
Report any line containing `RepairAndRefuel`, `wearables` or `pit menu`.

## REPORT.md: answer these with evidence

Quote the exact JSON for each answer, with file names.

1. **Connection:** timings for 127.0.0.1 / localhost / [::1]. Does `localhost`
   take longer, and by how much?
2. **Damage:** the full `wearables` object from `onTrackClean` and from
   `onTrackDamaged`. What are the keys for body/aero and for suspension, is
   suspension per wheel, which order (FL, FR, RL, RR?), and what scale? Did the
   damaged corner's value actually change?
3. **Pit menu:** every row name. For each row, all option texts and every
   per-option field (`type`, `isUsed`, …), quoted from one example.
   - Fuel row: name and option text format (e.g. `"45.0L"`, `"+12 L"`). Is the
     number the amount to add or the tank total?
   - Virtual energy row: name, option format, step size (1 %? 5 %?).
   - Tyre rows: the compounds listed for GT3 vs Hypercar, and how options the
     car can't use are marked (text like "invalid", `isUsed`, a missing `type`…).
   - Repair row: the exact option texts.
4. **Pit stop estimate:** all fields and values, before vs after my pit menu
   changes. Compared to my real stop: does `total` match the time stopped in
   the box, or the whole pit lane time?
5. **Anything surprising:** fields that look useful (e.g. `pitStopLength`,
   `pitStopTimes`, `pitRecommendations`, `fuelInfo`), or endpoints that 404.

When done, tell me the folder path. I'll bring it back to my other PC.
