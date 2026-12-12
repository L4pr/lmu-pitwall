//! LMU REST API client — reads strategy VE history, wearables damage, and weather forecast.
//!
//! Endpoints:
//!   GET http://127.0.0.1:6397/rest/strategy/usage
//!   GET http://127.0.0.1:6397/rest/garage/UIScreen/RepairAndRefuel
//!   GET http://127.0.0.1:6397/rest/sessions/weather
//!   GET http://127.0.0.1:6397/rest/garage/UIScreen/TireManagement (expected usage per lap)
//!
//! On non-Windows builds these always return `None` — the API is only
//! available when LMU is running on Windows.

const STRATEGY_USAGE_URL: &str = "http://127.0.0.1:6397/rest/strategy/usage";
const REPAIR_AND_REFUEL_URL: &str = "http://127.0.0.1:6397/rest/garage/UIScreen/RepairAndRefuel";
const WEATHER_FORECAST_URL: &str = "http://127.0.0.1:6397/rest/sessions/weather";
const TIRE_MANAGEMENT_URL: &str = "http://127.0.0.1:6397/rest/garage/UIScreen/TireManagement";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

pub use crate::protocol::messages::WeatherForecastNode;

/// Wearables snapshot from `/rest/garage/UIScreen/RepairAndRefuel`.
/// All values are fractions 0.0 (no damage/wear) to 1.0 (destroyed).
/// -1.0 means the field was absent or the API is unavailable.
#[derive(Debug, Clone, Copy)]
pub struct WearablesSnapshot {
    /// Aerodynamic body damage (0.0–1.0).
    pub aero_damage: f64,
    /// Brake wear per wheel: [FL, FR, RL, RR] (0.0–1.0).
    pub brake_wear: [f64; 4],
    /// Suspension damage per wheel: [FL, FR, RL, RR] (0.0–1.0).
    pub suspension_damage: [f64; 4],
    /// LMU's own fuel use per lap in litres (TireManagement.expectedUsage); -1.0 = unavailable.
    pub expected_fuel_per_lap: f64,
    /// LMU's own virtual energy use per lap, 0.0–1.0 of the tank; -1.0 = unavailable.
    pub expected_ve_per_lap: f64,
}

impl Default for WearablesSnapshot {
    fn default() -> Self {
        Self {
            aero_damage: -1.0, brake_wear: [-1.0; 4], suspension_damage: [-1.0; 4],
            expected_fuel_per_lap: -1.0, expected_ve_per_lap: -1.0,
        }
    }
}

/// LMU's per-lap usage estimate from a TireManagement response:
/// `expectedUsage.fuelConsumption` (litres) and
/// `expectedUsage.virtualEnergyFractionPerLap` (0–1). -1.0 for a missing or
/// implausible value.
pub fn expected_usage_from_json(json: &serde_json::Value) -> (f64, f64) {
    let u = json.get("expectedUsage");
    let num = |key: &str, max: f64| {
        u.and_then(|u| u.get(key)).and_then(|v| v.as_f64())
            .filter(|v| *v > 0.0 && *v < max)
            .unwrap_or(-1.0)
    };
    (num("fuelConsumption", 50.0), num("virtualEnergyFractionPerLap", 1.0))
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Fetch the full VE (virtual energy) history for the given player from
/// `strategy/usage` (blocking, 2 s timeout).
///
/// Returns the per-lap VE values as a `Vec<f64>` (0.0–1.0 each).
/// Returns `None` if LMU is not running, the API is unreachable, the
/// player name is not found, or the history is empty.
pub fn fetch_strategy_ve(player_name: &str) -> Option<Vec<f64>> {
    imp::fetch_strategy_ve(player_name)
}

/// Fetch wearables damage from RepairAndRefuel endpoint (blocking, 2 s timeout).
pub fn fetch_wearables() -> Option<WearablesSnapshot> {
    imp::fetch_wearables()
}

/// Fetch weather forecast for the current session type (blocking, 2 s timeout).
/// `session` is the rF2 mSession integer (0=testday, 1-4=practice, 5-8=qual, 9=warmup, 10-13=race).
/// Returns 5 nodes covering 0%, 25%, 50%, 75%, 100% of session length.
pub fn fetch_weather_forecast(session: i32) -> Option<Vec<WeatherForecastNode>> {
    imp::fetch_weather_forecast(session)
}

// ---------------------------------------------------------------------------
// Windows implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod imp {
    use super::{STRATEGY_USAGE_URL, REPAIR_AND_REFUEL_URL, WEATHER_FORECAST_URL, TIRE_MANAGEMENT_URL, WearablesSnapshot, WeatherForecastNode};

    pub fn fetch_strategy_ve(player_name: &str) -> Option<Vec<f64>> {
        let response = ureq::get(STRATEGY_USAGE_URL)
            .timeout(std::time::Duration::from_secs(2))
            .call()
            .map_err(|e| tracing::debug!("Strategy API unavailable: {}", e))
            .ok()?;

        let json: serde_json::Value = response
            .into_json()
            .map_err(|e| tracing::warn!("Strategy API JSON parse error: {}", e))
            .ok()?;

        // Response: { "DriverName": [{ "ve": 1.0, ... }, ...] }
        let entries = json.get(player_name)?.as_array()?;
        let history: Vec<f64> = entries.iter()
            .filter_map(|e| e.get("ve")?.as_f64())
            .collect();

        if history.is_empty() {
            return None;
        }

        tracing::debug!(
            "Strategy API: {} VE entries for '{}', last={:.3}",
            history.len(), player_name, history.last().unwrap()
        );
        Some(history)
    }

    pub fn fetch_wearables() -> Option<WearablesSnapshot> {
        let response = ureq::get(REPAIR_AND_REFUEL_URL)
            .timeout(std::time::Duration::from_secs(2))
            .call()
            .map_err(|e| tracing::debug!("RepairAndRefuel API unavailable: {}", e))
            .ok()?;

        let json: serde_json::Value = response
            .into_json()
            .map_err(|e| tracing::warn!("RepairAndRefuel API JSON parse error: {}", e))
            .ok()?;

        let Some(w) = json.get("wearables") else {
            // Say once which keys LMU did send, so a changed layout is easy to spot.
            static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
                let keys: Vec<&str> = json.as_object().map(|o| o.keys().map(String::as_str).collect()).unwrap_or_default();
                tracing::warn!("RepairAndRefuel has no 'wearables' (keys: {:?}); damage % unavailable", keys);
            }
            return None;
        };

        let aero_damage = w
            .get("body").and_then(|b| b.get("aero")).and_then(|v| v.as_f64())
            .unwrap_or(-1.0);

        let brake_wear = parse_wheel_array(w.get("brakes"));
        let suspension_damage = parse_wheel_array(w.get("suspension"));

        tracing::debug!(
            "Wearables: aero={:.3} brakes={:?} susp={:?}",
            aero_damage, brake_wear, suspension_damage
        );

        let (expected_fuel_per_lap, expected_ve_per_lap) = fetch_expected_usage();
        Some(WearablesSnapshot {
            aero_damage, brake_wear, suspension_damage, expected_fuel_per_lap, expected_ve_per_lap,
        })
    }

    /// LMU's own per-lap fuel and energy estimate, available from the first
    /// lap, before the bridge has measured any laps itself.
    fn fetch_expected_usage() -> (f64, f64) {
        ureq::get(TIRE_MANAGEMENT_URL)
            .timeout(std::time::Duration::from_secs(2))
            .call()
            .map_err(|e| tracing::debug!("TireManagement API unavailable: {}", e))
            .ok()
            .and_then(|r| r.into_json::<serde_json::Value>().ok())
            .map(|j| super::expected_usage_from_json(&j))
            .unwrap_or((-1.0, -1.0))
    }

    fn parse_wheel_array(val: Option<&serde_json::Value>) -> [f64; 4] {
        val.and_then(|v| v.as_array())
            .and_then(|arr| {
                if arr.len() >= 4 {
                    Some([
                        arr[0].as_f64().unwrap_or(-1.0),
                        arr[1].as_f64().unwrap_or(-1.0),
                        arr[2].as_f64().unwrap_or(-1.0),
                        arr[3].as_f64().unwrap_or(-1.0),
                    ])
                } else {
                    None
                }
            })
            .unwrap_or([-1.0; 4])
    }

    pub fn fetch_weather_forecast(session: i32) -> Option<Vec<WeatherForecastNode>> {
        let session_key = match session {
            0..=4 => "PRACTICE",
            5..=8 => "QUALIFY",
            _     => "RACE",  // 9=warmup, 10-13=race → all use RACE forecast
        };

        let response = ureq::get(WEATHER_FORECAST_URL)
            .timeout(std::time::Duration::from_secs(2))
            .call()
            .map_err(|e| tracing::warn!("Weather forecast API unavailable: {}", e))
            .ok()?;

        let json: serde_json::Value = response
            .into_json()
            .map_err(|e| tracing::warn!("Weather forecast JSON parse error: {}", e))
            .ok()?;

        tracing::debug!("Weather forecast raw JSON: {}", json);

        // LMU REST API always uses UPPERCASE keys (confirmed against TinyPedal source).
        let session_data = match json.get(session_key) {
            Some(d) => d,
            None => {
                let available = json.as_object()
                    .map(|o| o.keys().cloned().collect::<Vec<_>>().join(", "))
                    .unwrap_or_else(|| "<not a JSON object>".to_string());
                tracing::warn!(
                    "Weather forecast: session key '{}' not found. Top-level keys: [{}]",
                    session_key, available
                );
                return None;
            }
        };

        // Node names are always UPPERCASE in the LMU REST API (confirmed against TinyPedal source).
        const NODE_NAMES: [&str; 5] = ["START", "NODE_25", "NODE_50", "NODE_75", "FINISH"];
        let nodes: Vec<WeatherForecastNode> = NODE_NAMES.iter()
            .filter_map(|name| {
                let node = session_data.get(*name)?;
                let sky_type    = node.get("WNV_SKY")?.get("currentValue")?.as_f64()? as i32;
                let temperature = node.get("WNV_TEMPERATURE")?.get("currentValue")?.as_f64()?;
                let rain_raw    = node.get("WNV_RAIN_CHANCE")?.get("currentValue")?.as_f64()?;
                // LMU returns rain chance as a percentage (0–100); normalise to 0.0–1.0.
                let rain_chance = (rain_raw * 0.01).clamp(0.0, 1.0);
                // Optional fields — present in the API but not yet shown in the UI.
                let humidity = node.get("WNV_HUMIDITY")
                    .and_then(|v| v.get("currentValue"))
                    .and_then(|v| v.as_f64());
                let wind_direction = node.get("WNV_WINDDIRECTION")
                    .and_then(|v| v.get("currentValue"))
                    .and_then(|v| v.as_f64())
                    .map(|v| v as i32);
                let wind_speed = node.get("WNV_WINDSPEED")
                    .and_then(|v| v.get("currentValue"))
                    .and_then(|v| v.as_f64());
                Some(WeatherForecastNode { sky_type, temperature, rain_chance, humidity, wind_direction, wind_speed })
            })
            .collect();

        if nodes.is_empty() {
            let available = session_data.as_object()
                .map(|o| o.keys().cloned().collect::<Vec<_>>().join(", "))
                .unwrap_or_else(|| "<not a JSON object>".to_string());
            tracing::warn!(
                "Weather forecast: no nodes parsed for session '{}'. Node-level keys: [{}]",
                session_key, available
            );
            return None;
        }

        tracing::debug!("Weather forecast: {} nodes for session key '{}'", nodes.len(), session_key);
        Some(nodes)
    }
}

// ---------------------------------------------------------------------------
// Non-Windows stub
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::{WearablesSnapshot, WeatherForecastNode};

    pub fn fetch_strategy_ve(_player_name: &str) -> Option<Vec<f64>> {
        None
    }

    pub fn fetch_wearables() -> Option<WearablesSnapshot> {
        None
    }

    pub fn fetch_weather_forecast(_session: i32) -> Option<Vec<WeatherForecastNode>> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::expected_usage_from_json;
    use serde_json::json;

    #[test]
    fn expected_usage_reads_lmu_keys() {
        let j = json!({ "expectedUsage": { "fuelConsumption": 2.5244, "virtualEnergyFractionPerLap": 0.0234 } });
        assert_eq!(expected_usage_from_json(&j), (2.5244, 0.0234));
    }

    #[test]
    fn expected_usage_is_unavailable_when_missing_or_zero() {
        assert_eq!(expected_usage_from_json(&json!({})), (-1.0, -1.0));
        let j = json!({ "expectedUsage": { "fuelConsumption": 0.0, "virtualEnergyFractionPerLap": 3.0 } });
        assert_eq!(expected_usage_from_json(&j), (-1.0, -1.0));
    }
}
