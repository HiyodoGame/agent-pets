// In-memory demo fixtures for the console. Demo mode is presentation-only: every
// mutating call is rejected by runtime-client before it can touch a real bridge.

let demoActive = false

export function setRuntimeDemo(active: boolean): void {
  demoActive = active
}

export function runtimeDemo(): boolean {
  return demoActive
}

try {
  demoActive = typeof localStorage !== 'undefined' && localStorage.getItem('petdeck.demo') === 'true'
} catch {
  demoActive = false
}
