import { useEffect, useState } from 'react'
import { AlertTriangle, BarChart3, Loader2, RefreshCw } from 'lucide-react'
import { getUsage, type UsageSummary } from '../../adapters/runtime-client.ts'
import { t } from '../../i18n/index.ts'
import { runtimeErrorText } from './runtime-error.ts'

function money(value: number, reported: boolean): string {
  if (!reported && value === 0) return '—'
  return '$' + value.toFixed(value < 1 ? 3 : 2)
}

function count(value: number): string {
  return new Intl.NumberFormat().format(value)
}

export function UsageCard() {
  const [days, setDays] = useState(7)
  const [tick, setTick] = useState(0)
  const [usage, setUsage] = useState<UsageSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let disposed = false
    setLoading(true)
    getUsage(days)
      .then((next) => { if (!disposed) { setUsage(next); setError(null) } })
      .catch((cause) => { if (!disposed) setError(runtimeErrorText(cause)) })
      .finally(() => { if (!disposed) setLoading(false) })
    return () => { disposed = true }
  }, [days, tick])

  return (
    <section className="panel-card usage-card">
      <header className="panel-card-head">
        <h2><BarChart3 aria-hidden="true" />{t('console.usage.title')}</h2>
        <span className="usage-tools">
          <select value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label={t('console.usage.range')}>
            <option value={7}>{t('console.usage.last7')}</option>
            <option value={30}>{t('console.usage.last30')}</option>
          </select>
          <button type="button" className="icon-button" aria-label={t('console.settings.healthRefresh')} onClick={() => setTick((value) => value + 1)}>
            {loading ? <Loader2 className="spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
          </button>
        </span>
      </header>
      {error ? (
        <p className="console-banner error" role="alert"><AlertTriangle aria-hidden="true" />{error}</p>
      ) : loading && !usage ? (
        <div className="page-loading"><Loader2 className="spin" aria-hidden="true" />{t('common.loading')}</div>
      ) : usage ? (
        <div className="usage-body">
          <dl className="usage-totals">
            <div><dt>{t('console.usage.cost')}</dt><dd>{money(usage.totals.costUsd, usage.costReported)}</dd></div>
            <div><dt>{t('console.usage.tokens')}</dt><dd>{count(usage.totals.tokensIn + usage.totals.tokensOut)}</dd></div>
            <div><dt>{t('console.usage.cache')}</dt><dd>{count(usage.totals.tokensCache)}</dd></div>
            <div><dt>{t('console.usage.runs')}</dt><dd>{count(usage.totals.runs)}</dd></div>
          </dl>
          {usage.byAgent.length === 0 ? <p className="preview-muted">{t('console.usage.empty')}</p> : (
            <table className="usage-table">
              <thead><tr><th>{t('console.usage.agent')}</th><th>{t('console.usage.cost')}</th><th>{t('console.usage.tokens')}</th><th>{t('console.usage.runs')}</th></tr></thead>
              <tbody>
                {usage.byAgent.map((row) => (
                  <tr key={row.agent}>
                    <td>{row.agent}</td>
                    <td className="tabular-nums">{money(row.costUsd, row.costReported)}</td>
                    <td className="tabular-nums">{count(row.tokensIn + row.tokensOut)}</td>
                    <td className="tabular-nums">{count(row.runs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="settings-note">{t('console.usage.note')}</p>
        </div>
      ) : null}
    </section>
  )
}
