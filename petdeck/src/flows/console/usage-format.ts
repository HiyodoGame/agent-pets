/**
 * Format the API cost shown in the usage card.
 * Cost is only "reported" when the runtime actually received a finite,
 * non-negative number for at least one run. Unknown cost must read as "—",
 * while a genuinely reported $0 stays visible as "$0.000".
 */
export function formatUsageCost(value: number, reported: boolean): string {
  if (!reported || !Number.isFinite(value) || value < 0) return '—'
  return '$' + value.toFixed(value < 1 ? 3 : 2)
}
