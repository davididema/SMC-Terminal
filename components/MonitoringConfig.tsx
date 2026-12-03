import React from 'react';

export interface MonitoringPairView {
  id: string;
  symbolId: string;
  displayName: string;
  timeframe: string;
  enabled: boolean;
}

export interface MonitoringSymbolView {
  id: string;
  displayName: string;
}

export interface MonitoringConfigActions {
  add(formData: FormData): Promise<void>;
  setEnabled(formData: FormData): Promise<void>;
  remove(formData: FormData): Promise<void>;
}

interface MonitoringConfigProps {
  pairs: MonitoringPairView[];
  symbols: MonitoringSymbolView[];
  timeframes: readonly string[];
  actions: MonitoringConfigActions;
  error?: string | null;
  status?: string | null;
}

export function MonitoringConfig({
  pairs,
  symbols,
  timeframes,
  actions,
  error = null,
  status = null,
}: MonitoringConfigProps) {
  return (
    <section className="monitoring-panel">
      <div className="monitoring-intro">
        <h2>BACKGROUND SIGNAL MONITORING</h2>
        <p>
          Choose the instrument and timeframe pairs this account is authorized to
          monitor. These settings control background signal access only; signal
          generation and the terminal dashboard are unchanged.
        </p>
      </div>

      {error ? (
        <div className="auth-alert auth-alert-error" role="alert">
          {error}
        </div>
      ) : null}
      {status ? (
        <div className="auth-alert auth-alert-notice" role="status">
          {status}
        </div>
      ) : null}

      <form action={actions.add} className="monitoring-add-form">
        <label className="monitoring-field">
          <span>Instrument</span>
          <select name="symbolId" defaultValue={symbols[0]?.id ?? ''} required>
            {symbols.map((symbol) => (
              <option key={symbol.id} value={symbol.id}>
                {symbol.displayName} ({symbol.id})
              </option>
            ))}
          </select>
        </label>

        <label className="monitoring-field">
          <span>Timeframe</span>
          <select name="timeframe" defaultValue={timeframes[0] ?? '1m'} required>
            {timeframes.map((timeframe) => (
              <option key={timeframe} value={timeframe}>
                {timeframe}
              </option>
            ))}
          </select>
        </label>

        <button type="submit" className="auth-submit monitoring-add-button">
          ADD MONITORED PAIR
        </button>
      </form>

      <div className="monitoring-list" aria-live="polite">
        {pairs.length === 0 ? (
          <p className="monitoring-empty">
            No monitored pairs yet. Add an instrument and timeframe above.
          </p>
        ) : (
          pairs.map((pair) => (
            <article key={pair.id} className="monitoring-row">
              <div className="monitoring-row-main">
                <strong>{pair.displayName}</strong>
                <span className="mono">
                  {pair.symbolId} · {pair.timeframe}
                </span>
              </div>

              <span
                className={`monitoring-state ${
                  pair.enabled ? 'is-enabled' : 'is-paused'
                }`}
              >
                {pair.enabled ? 'ENABLED' : 'PAUSED'}
              </span>

              <div className="monitoring-row-actions">
                <form action={actions.setEnabled}>
                  <input type="hidden" name="pairId" value={pair.id} />
                  <input
                    type="hidden"
                    name="enabled"
                    value={pair.enabled ? 'false' : 'true'}
                  />
                  <button type="submit" className="header-btn">
                    {pair.enabled ? 'PAUSE' : 'ENABLE'}
                  </button>
                </form>

                <form action={actions.remove}>
                  <input type="hidden" name="pairId" value={pair.id} />
                  <button type="submit" className="header-btn monitoring-remove">
                    REMOVE
                  </button>
                </form>
              </div>
            </article>
          ))
        )}
      </div>

      <p className="monitoring-footnote">
        Only enabled pairs can expose their signal-event history to this account.
        Push delivery is not enabled in this phase.
      </p>
    </section>
  );
}
