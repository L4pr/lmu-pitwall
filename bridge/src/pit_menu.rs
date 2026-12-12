//! LMU pit menu: read it, and change rows in it, through LMU's local REST API.
//!
//!   GET  http://127.0.0.1:6397/rest/garage/PitMenu/receivePitMenu
//!        → JSON array of rows: { name, currentSetting, settings: [{ text, .. }], .. }
//!   POST http://127.0.0.1:6397/rest/garage/PitMenu/loadPitMenu
//!        ← the same array back, with only `currentSetting` changed
//!
//! The API is unofficial and undocumented, so rows are kept as raw JSON and
//! only `currentSetting` is ever touched: every other field goes back to LMU
//! exactly as it came. Nothing here runs unless a dashboard asks for it.

use serde_json::Value;

use crate::protocol::messages::{ClientCommand, PitMenuChange, PitMenuRow, PitStopEstimate, ServerMessage};

const RECEIVE_URL: &str = "http://127.0.0.1:6397/rest/garage/PitMenu/receivePitMenu";
const LOAD_URL: &str = "http://127.0.0.1:6397/rest/garage/PitMenu/loadPitMenu";
const ESTIMATE_URL: &str = "http://127.0.0.1:6397/rest/strategy/pitstop-estimate";
const REPAIR_AND_REFUEL_URL: &str = "http://127.0.0.1:6397/rest/garage/UIScreen/RepairAndRefuel";

/// Handle `PitMenuGet` / `PitMenuSet` (blocking: call from `spawn_blocking`).
pub fn handle(cmd: ClientCommand) -> ServerMessage {
    let reply_to_set = matches!(cmd, ClientCommand::PitMenuSet { .. });
    let result = match cmd {
        ClientCommand::PitMenuSet { changes } => imp::set(&changes),
        _ => imp::get(),
    };
    match result {
        Ok(menu) => state_from(&menu, None, reply_to_set),
        Err(Failure::Unreachable(e)) => ServerMessage::PitMenuState {
            available: false,
            rows: Vec::new(),
            error: Some(e),
            estimate: None,
            reply_to_set,
        },
        // LMU answered, but the change didn't go through: still show the menu.
        Err(Failure::Rejected { menu, error }) => state_from(&menu, Some(error), reply_to_set),
    }
}

enum Failure {
    /// LMU (or its pit menu) can't be reached or returned something unusable.
    #[allow(dead_code)]
    Unreachable(String),
    /// The menu was read, but the requested change wasn't applied.
    #[allow(dead_code)]
    Rejected { menu: Value, error: String },
}

fn state_from(menu: &Value, error: Option<String>, reply_to_set: bool) -> ServerMessage {
    ServerMessage::PitMenuState {
        available: true,
        rows: rows_from_json(menu),
        error,
        estimate: imp::estimate(),
        reply_to_set,
    }
}

/// The most LMU's random delays can add to this stop, from RepairAndRefuel's
/// `pitStopTimes.times`: one delay per kind of job the stop includes. LMU's
/// estimate leaves them out (a real stop took 41 s against 38.5 s estimated).
pub fn random_delay_max(repair_and_refuel: &Value, est: &PitStopEstimate) -> f64 {
    let times = repair_and_refuel.get("pitStopTimes").and_then(|p| p.get("times"));
    let t = |key: &str| times.and_then(|t| t.get(key)).and_then(|v| v.as_f64()).filter(|v| *v > 0.0).unwrap_or(0.0);
    let mut sum = 0.0;
    if est.damage > 0.0 { sum += t("FixRandomDelay"); }
    if est.fuel > 0.0 || est.ve > 0.0 { sum += t("FuelRandomDelay"); }
    if est.tires > 0.0 { sum += t("RandomTireDelay"); }
    sum
}

/// Parse LMU's pit stop estimate; `None` when it isn't an object.
pub fn estimate_from_json(v: Value) -> Option<PitStopEstimate> {
    if !v.is_object() {
        return None;
    }
    serde_json::from_value(v).ok()
}

/// The rows as the dashboard sees them: name, chosen index, option texts.
/// Rows without a name are skipped.
pub fn rows_from_json(menu: &Value) -> Vec<PitMenuRow> {
    menu.as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|r| {
                    let name = r.get("name")?.as_str()?.to_string();
                    let current = r.get("currentSetting").and_then(Value::as_i64).unwrap_or(0);
                    let settings: &[Value] = r.get("settings").and_then(Value::as_array).map_or(&[], Vec::as_slice);
                    let field = |o: &Value, k: &str| o.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                    let options: Vec<String> = settings.iter().map(|o| field(o, "text")).collect();
                    let types = settings.iter().map(|o| field(o, "type")).collect();
                    let unusable = options
                        .iter()
                        .map(|t| {
                            let t = t.to_lowercase();
                            t.contains("invalid") || t.contains("unavailable")
                        })
                        .collect();
                    Some(PitMenuRow { name, current, options, types, unusable })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Set `currentSetting` on each named row. Validates every change before
/// touching anything, so a bad request leaves the menu as it was.
pub fn apply_changes(menu: &mut Value, changes: &[PitMenuChange]) -> Result<(), String> {
    let rows = menu.as_array_mut().ok_or("pit menu is not a list")?;
    let mut targets = Vec::with_capacity(changes.len());
    for c in changes {
        let pos = rows
            .iter()
            .position(|r| r.get("name").and_then(Value::as_str).map(str::trim) == Some(c.name.trim()))
            .ok_or_else(|| format!("no pit menu row named {:?}", c.name))?;
        let count = rows[pos].get("settings").and_then(Value::as_array).map_or(0, Vec::len);
        if c.index < 0 || c.index as usize >= count {
            return Err(format!("{:?} has no option {} (it has {})", c.name, c.index, count));
        }
        targets.push((pos, c.index));
    }
    for (pos, index) in targets {
        if let Some(obj) = rows[pos].as_object_mut() {
            obj.insert("currentSetting".to_string(), Value::from(index));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{apply_changes, Failure, ESTIMATE_URL, LOAD_URL, RECEIVE_URL, REPAIR_AND_REFUEL_URL};
    use crate::protocol::messages::{PitMenuChange, PitStopEstimate};
    use serde_json::Value;
    use std::time::Duration;

    pub fn estimate() -> Option<PitStopEstimate> {
        let v: Value = ureq::get(ESTIMATE_URL)
            .timeout(Duration::from_secs(2))
            .call()
            .ok()?
            .into_json()
            .ok()?;
        let mut est = super::estimate_from_json(v)?;
        let rr: Option<Value> = ureq::get(REPAIR_AND_REFUEL_URL)
            .timeout(Duration::from_secs(2))
            .call()
            .ok()
            .and_then(|r| r.into_json().ok());
        if let Some(rr) = rr {
            est.random_delay_max = super::random_delay_max(&rr, &est);
        }
        Some(est)
    }

    pub fn get() -> Result<Value, Failure> {
        let menu: Value = ureq::get(RECEIVE_URL)
            .timeout(Duration::from_secs(2))
            .call()
            .map_err(|e| Failure::Unreachable(format!("LMU pit menu not reachable: {e}")))?
            .into_json()
            .map_err(|e| Failure::Unreachable(format!("LMU pit menu unreadable: {e}")))?;
        if menu.as_array().map_or(true, Vec::is_empty) {
            return Err(Failure::Unreachable("LMU has no pit menu right now".into()));
        }
        Ok(menu)
    }

    pub fn set(changes: &[PitMenuChange]) -> Result<Value, Failure> {
        let mut menu = get()?;
        let before = menu.clone();
        if let Err(error) = apply_changes(&mut menu, changes) {
            return Err(Failure::Rejected { menu: before, error });
        }
        let sent = ureq::post(LOAD_URL)
            .timeout(Duration::from_secs(3))
            .set("Content-Type", "application/json")
            .set("Accept", "application/json")
            .send_string(&menu.to_string());
        if let Err(e) = sent {
            tracing::warn!("LMU pit menu write failed: {}", e);
            return Err(Failure::Rejected { menu: before, error: format!("LMU didn't take the change: {e}") });
        }
        // Give LMU a moment, then report what it actually has.
        std::thread::sleep(Duration::from_millis(400));
        let after = get()?;
        let applied = changes.iter().all(|c| {
            super::rows_from_json(&after)
                .iter()
                .any(|r| r.name.trim() == c.name.trim() && r.current == c.index)
        });
        if applied {
            Ok(after)
        } else {
            Err(Failure::Rejected { menu: after, error: "LMU didn't take the change".into() })
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::Failure;
    use crate::protocol::messages::{PitMenuChange, PitStopEstimate};
    use serde_json::Value;

    pub fn estimate() -> Option<PitStopEstimate> {
        None
    }

    pub fn get() -> Result<Value, Failure> {
        Err(Failure::Unreachable("LMU pit menu is only available on Windows".into()))
    }

    pub fn set(_changes: &[PitMenuChange]) -> Result<Value, Failure> {
        get()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn menu() -> Value {
        json!([
            { "name": "VIRTUAL ENERGY:", "currentSetting": 2, "default": 0, "PMC Value": 7,
              "settings": [{ "text": "0%" }, { "text": "50%" }, { "text": "75%" }, { "text": "100%" }] },
            { "name": "DAMAGE:", "currentSetting": 0,
              "settings": [{ "text": "Do Not Repair" }, { "text": "Repair Body" }, { "text": "Repair All" }] }
        ])
    }

    fn change(name: &str, index: i64) -> PitMenuChange {
        PitMenuChange { name: name.into(), index }
    }

    #[test]
    fn apply_changes_sets_current_setting_only() {
        let mut m = menu();
        apply_changes(&mut m, &[change("DAMAGE:", 2), change("VIRTUAL ENERGY:", 3)]).unwrap();
        let mut expected = menu();
        expected[0]["currentSetting"] = json!(3);
        expected[1]["currentSetting"] = json!(2);
        assert_eq!(m, expected);
    }

    #[test]
    fn apply_changes_rejects_out_of_range_index() {
        let mut m = menu();
        assert!(apply_changes(&mut m, &[change("DAMAGE:", 1), change("DAMAGE:", 3)]).is_err());
        assert!(apply_changes(&mut m, &[change("DAMAGE:", -1)]).is_err());
        assert_eq!(m, menu(), "nothing changes when any change is invalid");
    }

    #[test]
    fn apply_changes_rejects_unknown_row() {
        let mut m = menu();
        assert!(apply_changes(&mut m, &[change("FUEL:", 0)]).is_err());
        assert_eq!(m, menu());
    }

    #[test]
    fn rows_from_json_reads_name_current_and_option_texts() {
        let rows = rows_from_json(&menu());
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "VIRTUAL ENERGY:");
        assert_eq!(rows[0].current, 2);
        assert_eq!(rows[0].options, vec!["0%", "50%", "75%", "100%"]);
        assert_eq!(rows[1].options[2], "Repair All");
        assert!(rows_from_json(&json!({ "not": "a list" })).is_empty());
    }

    #[test]
    fn rows_from_json_reads_types_and_marks_unusable_options() {
        let m = json!([{ "name": "FL TIRE:", "currentSetting": 0, "settings": [
            { "text": "No Change" }, { "text": "Medium", "type": "Medium" },
            { "text": "Soft (invalid)", "type": "Soft" }, { "text": "Wet", "type": "Wet" } ] }]);
        let r = &rows_from_json(&m)[0];
        assert_eq!(r.types, vec!["", "Medium", "Soft", "Wet"]);
        assert_eq!(r.unusable, vec![false, false, true, false]);
    }

    #[test]
    fn estimate_from_json_reads_lmu_keys() {
        let e = estimate_from_json(json!({ "brakeDucts": 0.0, "brakes": 0.0, "damage": 12.5,
            "driverSwap": 0.0, "fuel": 2.073, "penalties": 0.0, "tires": 0.0, "total": 14.573, "ve": 0.0 })).unwrap();
        assert_eq!(e.damage, 12.5);
        assert_eq!(e.total, 14.573);
        assert!(estimate_from_json(json!([1, 2])).is_none());
    }

    #[test]
    fn random_delay_max_adds_one_delay_per_job_in_the_stop() {
        let rr = json!({ "pitStopTimes": { "times": {
            "FixRandomDelay": 5.0, "FuelRandomDelay": 2.0, "RandomTireDelay": 1.0 } } });
        let est = |damage: f64, fuel: f64, tires: f64| PitStopEstimate { damage, fuel, tires, ..Default::default() };
        assert_eq!(random_delay_max(&rr, &est(30.0, 4.0, 4.5)), 8.0);
        assert_eq!(random_delay_max(&rr, &est(0.0, 4.0, 0.0)), 2.0);
        assert_eq!(random_delay_max(&rr, &est(0.0, 0.0, 0.0)), 0.0);
        assert_eq!(random_delay_max(&json!({}), &est(30.0, 4.0, 4.5)), 0.0);
    }
}
