// Tyre temperature colour — thresholds in °C, applied before any unit conversion.
export function tempColorC(tempC: number): string {
  if (tempC <= 0) return '#333'
  if (tempC < 60)  return '#3b82f6'  // cold
  if (tempC < 80)  return '#22c55e'  // optimal
  if (tempC < 100) return '#facc15'  // warm
  return '#ef4444'                   // hot
}

// Brake temperature colour — thresholds in °C.
export function brakeColorC(tempC: number): string {
  if (tempC <= 0)  return '#333'
  if (tempC < 200) return '#3b82f6'  // cold
  if (tempC < 600) return '#22c55e'  // optimal
  if (tempC < 800) return '#facc15'  // hot
  return '#ef4444'                   // critical
}
