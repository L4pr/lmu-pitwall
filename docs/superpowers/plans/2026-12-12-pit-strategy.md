# Pit Strategy Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Pit Strategy" toolbar panel that shows fuel/energy needed to finish and reads/writes LMU's pit menu (fuel, tyres, repair).

**Architecture:** The bridge gets a `pit_menu` module that proxies LMU's REST pit menu (read; write = read fresh, change `currentSetting` of named rows, POST full list, re-read). Two client commands reach it through the existing `dispatch_command` path; the reply goes to the asking dashboard. The dashboard keeps the latest menu in a small zustand store, and a `PitStrategy` panel finds rows by name and steps through LMU's own options.

**Tech Stack:** Rust (ureq, serde_json, tokio), React + zustand + TypeScript, Vite.

**Spec:** `docs/superpowers/specs/2026-12-12-pit-strategy-design.md`

## Global Constraints
- LMU REST base: `http://localhost:6397/rest/garage/PitMenu/`; `receivePitMenu` (GET), `loadPitMenu` (POST, JSON body = full row array, headers `Content-Type: application/json`, `Accept: application/json`).
- Only `currentSetting` may change on write; every other field round-trips untouched.
- Row names: `FUEL:`, `VIRTUAL ENERGY:`, `FUEL RATIO:`, `TIRES:`, `FL TIRE:`, `FR TIRE:`, `RL TIRE:`, `RR TIRE:`, `DAMAGE:`.
- Nothing writes to LMU except a button tap.
- Non-Windows builds: pit menu reports unavailable (like `garage_api`).

## Review Focus
- LMU not running / REST unreachable → panel shows "Pit menu not available", buttons disabled, finish numbers still shown. (Task 1 test: `apply_changes` on unknown row errors; Task 3 renders disabled state.)
- A write naming an index outside the row's options → rejected, nothing sent. (Task 1 test.)
- Option text without a number (e.g. "No change") → ignored by "Set to finish" parsing. (Task 2 test.)
- Target above the largest option → picks the largest. (Task 2 test.)
- Row missing (non-VE car has no `VIRTUAL ENERGY:`) → that control is hidden, not broken. (Task 3.)

---

### Task 1: Bridge pit menu proxy

**Files:**
- Create: `bridge/src/pit_menu.rs`
- Modify: `bridge/src/main.rs` (add `mod pit_menu;`), `bridge/src/protocol/messages.rs`, `bridge/src/websocket/server.rs` (`dispatch_command`)

**Interfaces — Produces:**
- `ClientCommand::PitMenuGet` (`{"command":"pit_menu_get"}`)
- `ClientCommand::PitMenuSet { changes: Vec<PitMenuChange> }` with `PitMenuChange { name: String, index: i64 }`
- `ServerMessage::PitMenuState { available: bool, rows: Vec<PitMenuRow>, error: Option<String> }`, `PitMenuRow { name: String, current: i64, options: Vec<String> }`
- `pub fn apply_changes(menu: &mut serde_json::Value, changes: &[PitMenuChange]) -> Result<(), String>` (pure)
- `pub fn handle(cmd: ClientCommand) -> ServerMessage` (blocking)

- [ ] Tests in `pit_menu.rs`: `apply_changes_sets_current_setting_only` (other fields unchanged), `apply_changes_rejects_out_of_range_index`, `apply_changes_rejects_unknown_row`, `rows_from_json_reads_name_current_and_option_texts`.
- [ ] Run `cargo test pit_menu` → fail; implement; → pass.
- [ ] Write path: GET, `apply_changes`, POST, sleep 400 ms, GET, return state. Errors become `available: false/true` + `error`.

### Task 2: Dashboard helpers

**Files:**
- Create: `dashboard/src/utils/pitMenu.ts`, `dashboard/src/stores/pitMenuStore.ts`
- Modify: `dashboard/src/hooks/useWebSocket.ts` (route `PitMenuState` to the store)

**Interfaces — Produces:**
- `parseOptionNumber(text: string): number | null`
- `pickOptionAtLeast(options: string[], target: number): number | null` (index of smallest number ≥ target, else largest number)
- `findRow(rows: PitMenuRow[], name: string): PitMenuRow | undefined` (case-insensitive, trims)
- `usePitMenuStore` with `{ available, rows, error, pending, setState, setPending }`

- [ ] Checks (node script): `parseOptionNumber('45.0 L') === 45`, `parseOptionNumber('No change') === null`, `pickOptionAtLeast(['0%','50%','75%','100%'], 60) === 2`, `pickOptionAtLeast(['10 L','20 L'], 99) === 1`.

### Task 3: Pit Strategy panel + toolbar button

**Files:**
- Create: `dashboard/src/components/PitStrategy.tsx`
- Modify: `dashboard/src/components/Toolbar.tsx`, `dashboard/src/App.tsx`, `shared/protocol.md`

- [ ] Toolbar button labelled "Pit Strategy"; opens like Fuel Calculator (closes the others).
- [ ] Panel polls `pit_menu_get` every 2 s while open.
- [ ] Sections: Needed to finish (laps left, fuel/VE to finish, pit-now vs planned comparison), Fuel/Energy (− / value / + / Set to finish), Tyres (Change all / Fronts / Rears / No change, compound), Repair (yes/no). Disabled with note when `!available`.
- [ ] `npm run build` passes; preview with mock store data.
