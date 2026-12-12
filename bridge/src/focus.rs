//! Which car the dashboard shows.
//!
//! While you drive, it is your car. In an endurance race your teammate takes
//! over the same car, and LMU then reports no player car for you at all —
//! shared memory has no field for the car the camera follows either. The
//! dashboard used to fall back to whatever car sat in slot 0, so it showed a
//! random car's numbers.
//!
//! Instead, the tracker remembers the car you last drove and keeps following
//! it: in a driver swap that is your team's car, whoever is driving it now.
//!
//! Before you have driven at all (you join while a teammate does the first
//! stint) there is nothing to remember, so the dashboard lets you pick a car
//! ([`PICKED_CAR`]). The pick only fills that gap: as soon as you drive, your
//! own car wins and the pick no longer counts, so a wrong pick corrects itself.

use std::sync::atomic::{AtomicI32, Ordering};

use crate::shared_memory::reader::{ScoringFrame, TelemetryFrame};
use crate::shared_memory::types::{bytes_to_str, rF2VehicleScoring, rF2VehicleTelemetry};

/// The car to show, decided once per scoring frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Focus {
    /// Slot ID (`mID`) of the car; -1 = no car to show.
    pub id: i32,
    /// `true` while you are driving it yourself. `false` means someone else is
    /// driving the car we follow, and the game may withhold data it only
    /// publishes for the local player's car (fuel, tyre wear).
    pub own_car: bool,
    /// `true` when the tracker does not know your car (you have not driven
    /// yet, or the car you drove is gone), so a car picked on the dashboard is
    /// used. The dashboard offers the pick only while this is set.
    pub pickable: bool,
}

impl Focus {
    pub const NONE: Focus = Focus { id: -1, own_car: false, pickable: false };

    fn own(id: i32) -> Self {
        Focus { id, own_car: true, pickable: false }
    }

    fn team(id: i32) -> Self {
        Focus { id, own_car: false, pickable: false }
    }

    /// Following a car someone else is driving.
    pub fn spectating(&self) -> bool {
        self.id >= 0 && !self.own_car
    }

    /// This car's scoring row.
    pub fn scoring_row<'a>(&self, sc: &'a ScoringFrame) -> Option<&'a rF2VehicleScoring> {
        if self.own_car {
            if let Some(v) = sc.player() {
                return Some(v);
            }
        }
        sc.mVehicles.iter().find(|v| v.mID == self.id)
    }

    /// This car's telemetry row. Never another car's: no row is better than
    /// the wrong row.
    pub fn telemetry_row<'a>(&self, tel: &'a TelemetryFrame) -> Option<&'a rF2VehicleTelemetry> {
        if self.own_car {
            if let Some(v) = tel.player() {
                return Some(v);
            }
        }
        if self.id < 0 {
            return None;
        }
        tel.mVehicles.iter().find(|v| v.mID == self.id)
    }
}

/// Car picked on the dashboard (`mID`); -1 = none. Written by the WebSocket
/// server when a dashboard sends `focus_select_car`, read by the polling task,
/// which clears it as soon as you drive.
pub static PICKED_CAR: AtomicI32 = AtomicI32::new(-1);

pub fn picked_car() -> i32 {
    PICKED_CAR.load(Ordering::Relaxed)
}

pub fn pick_car(id: i32) {
    PICKED_CAR.store(id.max(-1), Ordering::Relaxed);
}

impl Default for Focus {
    fn default() -> Self {
        Self::NONE
    }
}

/// Remembers your car across driver swaps.
#[derive(Default)]
pub struct FocusTracker {
    /// Slot ID and vehicle name of the car you last drove.
    last_own: Option<(i32, String)>,
}

impl FocusTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Decide the car for this frame. `picked` is the dashboard's pick (-1 =
    /// none); it is only used while the tracker has no car of its own to show.
    pub fn update(&mut self, sc: &ScoringFrame, picked: i32) -> Focus {
        if let Some(me) = sc.player() {
            let name = bytes_to_str(&me.mVehicleName);
            match &mut self.last_own {
                Some((id, n)) if *id == me.mID && n == name => {}
                slot => *slot = Some((me.mID, name.to_string())),
            }
            return Focus::own(me.mID);
        }

        if let Some(f) = self.remembered(sc) {
            return f;
        }

        // Nothing known: the dashboard's pick, if that car is in the session.
        let id = if picked >= 0 && sc.mVehicles.iter().any(|v| v.mID == picked) {
            picked
        } else {
            -1
        };
        Focus { id, own_car: false, pickable: true }
    }

    /// The car you last drove, if it can still be found.
    fn remembered(&mut self, sc: &ScoringFrame) -> Option<Focus> {
        let (id, name) = self.last_own.as_mut()?;

        // Same slot, same car: the normal case during a driver swap.
        if sc.mVehicles.iter().any(|v| v.mID == *id && bytes_to_str(&v.mVehicleName) == name) {
            return Some(Focus::team(*id));
        }

        // The slot ID can change, e.g. in the next session. The vehicle name
        // finds the car again — but only if exactly one car carries it, since
        // several entries of the same model may share a name.
        let mut same_name = sc.mVehicles.iter().filter(|v| bytes_to_str(&v.mVehicleName) == name);
        if let (Some(v), None) = (same_name.next(), same_name.next()) {
            *id = v.mID;
            return Some(Focus::team(v.mID));
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn car(id: i32, name: &str, is_player: bool) -> rF2VehicleScoring {
        // Safety: a packed POD of numbers and byte arrays; all-zero is valid.
        let mut v: rF2VehicleScoring = unsafe { std::mem::zeroed() };
        v.mID = id;
        v.mVehicleName[..name.len()].copy_from_slice(name.as_bytes());
        v.mIsPlayer = is_player as u8;
        v
    }

    fn frame(cars: Vec<rF2VehicleScoring>) -> ScoringFrame {
        ScoringFrame { mScoringInfo: unsafe { std::mem::zeroed() }, mVehicles: cars }
    }

    #[test]
    fn your_own_car_while_you_drive() {
        let mut t = FocusTracker::new();
        let f = t.update(&frame(vec![car(1, "Rival #8", false), car(4, "Team #7", true)]), -1);
        assert_eq!(f, Focus::own(4));
        assert!(!f.spectating());
    }

    #[test]
    fn your_team_car_after_a_driver_swap() {
        let mut t = FocusTracker::new();
        t.update(&frame(vec![car(1, "Rival #8", false), car(4, "Team #7", true)]), -1);
        // Teammate takes over: no player car any more.
        let f = t.update(&frame(vec![car(1, "Rival #8", false), car(4, "Team #7", false)]), -1);
        assert_eq!(f, Focus::team(4));
        assert!(f.spectating());
    }

    #[test]
    fn back_to_your_car_when_you_take_over_again() {
        let mut t = FocusTracker::new();
        t.update(&frame(vec![car(4, "Team #7", true)]), -1);
        t.update(&frame(vec![car(4, "Team #7", false)]), -1);
        let f = t.update(&frame(vec![car(4, "Team #7", true)]), -1);
        assert_eq!(f, Focus::own(4));
    }

    #[test]
    fn found_again_by_name_when_the_slot_changes() {
        let mut t = FocusTracker::new();
        t.update(&frame(vec![car(4, "Team #7", true)]), -1);
        let f = t.update(&frame(vec![car(9, "Team #7", false), car(4, "Rival #8", false)]), -1);
        assert_eq!(f, Focus::team(9));
    }

    #[test]
    fn an_ambiguous_name_shows_nothing_rather_than_a_guess() {
        let mut t = FocusTracker::new();
        t.update(&frame(vec![car(4, "Oreca 07", true)]), -1);
        let f = t.update(&frame(vec![car(9, "Oreca 07", false), car(11, "Oreca 07", false)]), -1);
        assert_eq!(f.id, -1);
        assert!(f.pickable, "a lost car lets you pick one");
    }

    #[test]
    fn never_drove_means_no_car_instead_of_slot_zero() {
        let mut t = FocusTracker::new();
        let f = t.update(&frame(vec![car(1, "Rival #8", false)]), -1);
        assert_eq!(f.id, -1);
        assert!(f.pickable && !f.spectating());
    }

    #[test]
    fn before_you_drive_the_picked_car_is_shown() {
        let mut t = FocusTracker::new();
        let f = t.update(&frame(vec![car(1, "Rival #8", false), car(4, "Team #7", false)]), 4);
        assert_eq!(f, Focus { id: 4, own_car: false, pickable: true });
        assert!(f.spectating());
    }

    #[test]
    fn a_pick_of_a_car_not_in_the_session_shows_nothing() {
        let mut t = FocusTracker::new();
        let f = t.update(&frame(vec![car(1, "Rival #8", false)]), 4);
        assert_eq!(f.id, -1);
    }

    #[test]
    fn driving_overrides_a_wrong_pick_for_good() {
        let mut t = FocusTracker::new();
        let cars = |me: bool| frame(vec![car(1, "Rival #8", false), car(4, "Team #7", me)]);
        // Picked the rival by mistake.
        assert_eq!(t.update(&cars(false), 1).id, 1);
        // You get in: your own car, whatever was picked.
        assert_eq!(t.update(&cars(true), 1), Focus::own(4));
        // Teammate takes over again: still your car, the pick no longer counts.
        let f = t.update(&cars(false), 1);
        assert_eq!(f, Focus::team(4));
        assert!(!f.pickable);
    }

    #[test]
    fn telemetry_row_is_never_another_cars() {
        let mut a: rF2VehicleTelemetry = unsafe { std::mem::zeroed() };
        a.mID = 1;
        let tel = TelemetryFrame { mVehicles: vec![a], player_idx: None };
        assert!(Focus::NONE.telemetry_row(&tel).is_none());
        assert!(Focus::team(4).telemetry_row(&tel).is_none());
        assert_eq!(Focus::team(1).telemetry_row(&tel).map(|v| v.mID), Some(1));
    }
}
