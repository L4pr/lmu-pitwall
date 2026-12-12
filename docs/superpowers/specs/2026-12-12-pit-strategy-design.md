# Pit Strategy panel — design

## Intent
A **Pit Strategy** button in the dashboard toolbar opens a panel for setting up the
next pit stop while driving, without digging through LMU's in-game pit menu. It
shows what's needed to finish the race and has simple buttons for fuel, tyres and
repairs. Tapping a button changes LMU's own pit menu when the game accepts it.
Works on the PC and on the tablet (it's part of the normal dashboard).

## Goals
- Toolbar button labelled "Pit Strategy" opening a panel (like Fuel Calculator).
- Top: fuel/energy needed to finish, and a short comparison of pitting this lap vs
  the planned lap (fuel each needs, whether you reach the end).
- Fuel (or Virtual Energy on VE cars): − / + and **Set to finish**.
- Tyres: Change all / Fronts / Rears / No change, plus compound when LMU lists it.
- Repair: yes / no.
- Every tap writes to LMU's pit menu right away; the panel then shows what LMU
  reports back, so it never shows a setting the game didn't take.

## Non-goals
- No changes to the existing Fuel widget or Fuel Calculator.
- No driver-change, pressure, wing or other pit menu rows (can be added later).

## Anti-goals
- Showing values the game didn't actually accept.
- Anything that writes to LMU without the driver tapping a button.

## Constraints
- LMU's pit menu is only reachable through its unofficial local REST API
  (`http://localhost:6397`, PC only), which can change between game versions:
  - `GET /rest/garage/PitMenu/receivePitMenu` → array of rows
    `{ name, currentSetting, settings: [{ text, ... }], ... }`
  - `POST /rest/garage/PitMenu/loadPitMenu` with the full array back, only
    `currentSetting` changed.
  - Row names (from community tools, unverified): `FUEL:`, `VIRTUAL ENERGY:`,
    `FUEL RATIO:`, `TIRES:`, `FL TIRE:`…`RR TIRE:`, `DAMAGE:`, `REPLACE BRAKES:`.
  - One community tool saw LMU crash on a write endpoint (cause unknown).
- The tablet can't reach localhost:6397, so all calls go through the bridge.

## Approaches
1. **Bridge passes LMU's menu rows through; the dashboard decides (chosen).** The
   bridge has two commands: read the menu, and set given rows to given choices
   (read fresh, change only `currentSetting`, send the whole list back, read again
   to confirm). The panel finds rows by name and steps through LMU's own option
   list. Robust to unknown text formats because it always picks from LMU's options.
2. Bridge models fuel/tyres/repair as typed fields. Cleaner protocol, but every
   unknown text format or renamed row needs a bridge release.
3. Simulate keypresses into the game's pit menu. Fragile, needs focus, rejected.

## Decided
- Panel opens from a toolbar button labelled "Pit Strategy".
- Writes happen immediately on each tap; the panel shows LMU's confirmed state.
- When LMU's pit menu can't be reached, buttons are greyed out with a note, and the
  "needed to finish" numbers still show.

## Left to the builder (my calls)
- Panel polls the menu every 2 s while open; replies go to the asking dashboard.
- "Set to finish" picks LMU's option whose number is the smallest one at or above
  the target. For `VIRTUAL ENERGY:` the target is the energy % to finish; for
  `FUEL:` it's litres to add (to be confirmed against the live game).
- "Needed to finish" uses the same formula as the Fuel widget, as a shared helper.
- Tyre buttons set the four per-corner rows (or `TIRES:` if that's the only row).
