// Feeds every scoring update into one CarLapLog (see utils/carLapLog.ts), from
// the moment the dashboard loads, so the class standings know each car's
// recent laps even when the screen was closed while they were driven.
//
// The Car Dash imports this (through StandingsScreen) and App imports the Car
// Dash, so it starts with the app.

import { CarLapLog } from '../utils/carLapLog'
import { useTelemetryStore } from './telemetryStore'

export const carLapLog = new CarLapLog()

type State = ReturnType<typeof useTelemetryStore.getState>
const feed = (s: State) => carLapLog.update(s.scoring.vehicles, s.scoring.session_type, s.scoring.session_time)

feed(useTelemetryStore.getState())
useTelemetryStore.subscribe((s, old) => {
  if (s.scoring !== old.scoring) feed(s)
})
