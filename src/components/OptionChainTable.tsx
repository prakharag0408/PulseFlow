import React, { useState } from 'react';
import { MarketSnapshot, OrderBaseline } from '../types/market';

interface OptionChainTableProps {
  snapshot: MarketSnapshot;
  onAddBaseline: (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => void;
  onUseNseFallback?: () => void;
  onSwitchToKite?: () => void;
  showNseFallback?: boolean;
  showKiteFallback?: boolean;
  switchingFeed?: boolean;
  maxHeightPx?: number;
  showGreeks?: boolean;
  onToggleGreeks?: () => void;
}

const fmtOI = (n: number) => {
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs < 10000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 100000).toFixed(2)}L`;
};

const fmtSignedOI = (n: number) => {
  if (n === 0) return '0';
  return `${n > 0 ? '+' : ''}${fmtOI(n)}`;
};

const fmtPool = (lakhs: number) => {
  if (!(lakhs > 0)) return '0.0L';
  if (lakhs >= 100) return `${(lakhs / 100).toFixed(2)}Cr`;
  return `${lakhs.toFixed(1)}L`;
};

export const OptionChainTable: React.FC<OptionChainTableProps> = ({
  snapshot,
  onAddBaseline,
  onUseNseFallback,
  onSwitchToKite,
  showNseFallback = false,
  showKiteFallback = false,
  switchingFeed = false,
  maxHeightPx = 440,
  showGreeks: controlledGreeks,
  onToggleGreeks,
}) => {
  const [localGreeks, setLocalGreeks] = useState(true);
  const showGreeks = controlledGreeks ?? localGreeks;
  const setShowGreeks = () => (onToggleGreeks ? onToggleGreeks() : setLocalGreeks((v) => !v));
  const maxCallOI = Math.max(1, ...snapshot.optionChain.map((r) => r.callOI));
  const maxPutOI = Math.max(1, ...snapshot.optionChain.map((r) => r.putOI));
  const maxThetaPool = Math.max(0.01, ...snapshot.optionChain.map((r) => r.thetaPoolLakhs || 0));

  return (
    <section className="terminal-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2736] bg-[#0e141d] px-3.5 py-2.5">
        <div className="flex items-center gap-3">
          <h3 className="text-xs font-bold tracking-wider text-slate-100">
            OPTION CHAIN ANALYZER · {snapshot.symbol.displayName}
          </h3>
          <span className="rounded border border-[#243244] bg-[#131b26] px-2 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
            Expiry {snapshot.symbol.expiryLabel} · Lot {snapshot.symbol.lotSize}
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <button
            onClick={setShowGreeks}
            className={`rounded border px-2 py-0.5 font-medium cursor-pointer ${
              showGreeks
                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                : 'border-[#243244] bg-[#131b26] text-slate-400'
            }`}
          >
            {showGreeks ? 'Greeks & Θ: ON' : 'Greeks & Θ: OFF'}
          </button>
          <span className="text-[10px] text-slate-400 hidden sm:inline">
            Click CE/PE LTP to drop order baseline · THETA CARRY shows daily decay pool per strike
          </span>
        </div>
      </div>

      <div className="overflow-auto" style={{ maxHeight: `${maxHeightPx}px` }}>
        {snapshot.optionChain.length === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-slate-500 font-mono space-y-3">
            <div>
              {snapshot.feedError
                ? `Live option chain unavailable: ${snapshot.feedError}`
                : snapshot.symbol.exchange === 'MCX' && snapshot.spot > 0 && (snapshot.symbol.symbol === 'COPPER' || snapshot.symbol.symbol === 'ZINC')
                  ? `Futures-only contract — MCX options are not listed for ${snapshot.symbol.symbol}. Live futures chart is active above.`
                  : 'Waiting for live exchange option chain...'}
            </div>
            {snapshot.feedError &&
              /option chain tool|no recognizable option chain/i.test(snapshot.feedError) &&
              ((showNseFallback && onUseNseFallback && snapshot.symbol.exchange === 'NSE') ||
                (showKiteFallback && onSwitchToKite)) && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {showNseFallback && onUseNseFallback && snapshot.symbol.exchange === 'NSE' && (
                    <button
                      disabled={switchingFeed}
                      onClick={onUseNseFallback}
                      className="rounded border border-cyan-500/40 bg-cyan-500/15 px-3 py-1 font-sans text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50 cursor-pointer"
                    >
                      Use NSE Public Chain
                    </button>
                  )}
                  {showKiteFallback && onSwitchToKite && (
                    <button
                      disabled={switchingFeed}
                      onClick={onSwitchToKite}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 font-sans text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
                    >
                      {switchingFeed ? 'Switching...' : 'Switch to Kite MCP'}
                    </button>
                  )}
                </div>
              )}
          </div>
        ) : (
          <table className="w-full min-w-[960px] border-collapse font-mono text-[11px] tabular-nums">
            <thead>
              <tr className="border-b border-[#1e2a3a] bg-[#0a0f16] text-[10px] text-slate-400 uppercase tracking-wider">
                <th className="py-2 px-2 text-right text-rose-300">CE OI</th>
                <th className="py-2 px-2 text-right text-rose-300">Chg OI</th>
                {showGreeks && <th className="py-2 px-1.5 text-right">Δ</th>}
                {showGreeks && <th className="py-2 px-1.5 text-right text-amber-300/80">CE Θ</th>}
                <th className="py-2 px-1.5 text-right">IV%</th>
                <th className="py-2 px-2 text-right text-white">CE LTP</th>
                <th className="py-2 px-3 text-center bg-[#141c27] text-amber-300">STRIKE</th>
                <th className="py-2 px-2 text-left text-white">PE LTP</th>
                <th className="py-2 px-1.5 text-left">IV%</th>
                {showGreeks && <th className="py-2 px-1.5 text-left text-amber-300/80">PE Θ</th>}
                {showGreeks && <th className="py-2 px-1.5 text-left">Δ</th>}
                <th className="py-2 px-2 text-left text-emerald-300">Chg OI</th>
                <th className="py-2 px-2 text-left text-emerald-300">PE OI</th>
                <th className="py-2 px-2 text-right text-amber-300">THETA CARRY / DAY</th>
                <th className="py-2 px-2 text-right text-slate-300">PCR</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.optionChain.map((row) => {
                const callWidth = Math.round((row.callOI / maxCallOI) * 100);
                const putWidth = Math.round((row.putOI / maxPutOI) * 100);
                const thetaPts =
                  row.totalThetaPts ??
                  Number((Math.abs(row.callTheta || 0) + Math.abs(row.putTheta || 0)).toFixed(2));
                const thetaPool =
                  row.thetaPoolLakhs ??
                  Number(
                    ((Math.abs(row.callTheta || 0) * row.callOI +
                      Math.abs(row.putTheta || 0) * row.putOI) /
                      100000).toFixed(2)
                  );
                const thetaBarW = Math.round((thetaPool / maxThetaPool) * 100);

                return (
                  <tr
                    key={row.strike}
                    className={`border-b border-[#15202e] transition-colors hover:bg-[#16202e] ${
                      row.isATM ? 'bg-amber-500/8' : ''
                    }`}
                  >
                    {/* CE OI with visual bar */}
                    <td className="relative py-1.5 px-2 text-right text-slate-200">
                      <div
                        className="pointer-events-none absolute right-0 top-1 bottom-1 bg-rose-500/15"
                        style={{ width: `${callWidth}%` }}
                      />
                      <span className="relative z-10">{fmtOI(row.callOI)}</span>
                    </td>

                    <td
                      className={`py-1.5 px-2 text-right font-semibold ${
                        row.callChgOI > 0
                          ? 'text-rose-400'
                          : row.callChgOI < 0
                            ? 'text-emerald-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {fmtSignedOI(row.callChgOI)}
                    </td>

                    {showGreeks && (
                      <td className="py-1.5 px-1.5 text-right text-slate-400">
                        {row.callDelta.toFixed(2)}
                      </td>
                    )}

                    {showGreeks && (
                      <td className="py-1.5 px-1.5 text-right text-amber-300/90">
                        {row.callTheta.toFixed(1)}
                      </td>
                    )}

                    <td className="py-1.5 px-1.5 text-right text-slate-400">
                      {row.callIV > 0 ? row.callIV.toFixed(1) : '—'}
                    </td>

                    <td className="py-1.5 px-2 text-right">
                      <button
                        onClick={() =>
                          onAddBaseline({
                            price: row.strike,
                            side: 'SELL',
                            label: 'CE writer',
                            strike: row.strike,
                            state: 'GIVEN',
                            lots: Math.max(1, Math.round(row.callOI / Math.max(1, snapshot.symbol.lotSize))),
                          })
                        }
                        title="Drop red CE writer baseline on chart"
                        className="rounded px-1.5 py-0.5 font-semibold text-white hover:bg-rose-500/25 hover:text-rose-200 cursor-pointer"
                      >
                        {row.callLTP.toFixed(2)}
                      </button>
                    </td>

                    {/* Center Strike Column */}
                    <td className="py-1.5 px-3 text-center bg-[#121923] font-bold">
                      <div className="inline-flex items-center gap-1.5">
                        <span className={row.isATM ? 'text-amber-300' : 'text-slate-100'}>
                          {row.strike}
                        </span>
                        {row.isATM && (
                          <span className="rounded bg-amber-400/20 px-1 py-px text-[8.5px] text-amber-300">
                            ATM
                          </span>
                        )}
                        {row.isMaxPain && (
                          <span className="rounded bg-cyan-400/20 px-1 py-px text-[8.5px] text-cyan-300">
                            MP
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-1.5 px-2 text-left">
                      <button
                        onClick={() =>
                          onAddBaseline({
                            price: row.strike,
                            side: 'BUY',
                            label: 'PE writer',
                            strike: row.strike,
                            state: 'GIVEN',
                            lots: Math.max(1, Math.round(row.putOI / Math.max(1, snapshot.symbol.lotSize))),
                          })
                        }
                        title="Drop green PE writer baseline on chart"
                        className="rounded px-1.5 py-0.5 font-semibold text-white hover:bg-emerald-500/25 hover:text-emerald-200 cursor-pointer"
                      >
                        {row.putLTP.toFixed(2)}
                      </button>
                    </td>

                    <td className="py-1.5 px-1.5 text-left text-slate-400">
                      {row.putIV > 0 ? row.putIV.toFixed(1) : '—'}
                    </td>

                    {showGreeks && (
                      <td className="py-1.5 px-1.5 text-left text-amber-300/90">
                        {row.putTheta.toFixed(1)}
                      </td>
                    )}

                    {showGreeks && (
                      <td className="py-1.5 px-1.5 text-left text-slate-400">
                        {row.putDelta.toFixed(2)}
                      </td>
                    )}

                    <td
                      className={`py-1.5 px-2 text-left font-semibold ${
                        row.putChgOI > 0
                          ? 'text-emerald-400'
                          : row.putChgOI < 0
                            ? 'text-rose-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {fmtSignedOI(row.putChgOI)}
                    </td>

                    {/* PE OI with visual bar */}
                    <td className="relative py-1.5 px-2 text-left text-slate-200">
                      <div
                        className="pointer-events-none absolute left-0 top-1 bottom-1 bg-emerald-500/15"
                        style={{ width: `${putWidth}%` }}
                      />
                      <span className="relative z-10">{fmtOI(row.putOI)}</span>
                    </td>

                    {/* THETA CARRY column: daily pts decay + total writer decay pool at this strike */}
                    <td
                      title={`CE+PE Time Decay: -${thetaPts.toFixed(2)} pts/day | Extrinsic: ${(row.totalExtrinsic || 0).toFixed(1)} pts | Daily Writer Theta Pool: ${fmtPool(thetaPool)}`}
                      className="relative py-1.5 px-2 text-right"
                    >
                      <div
                        className="pointer-events-none absolute right-0 top-1 bottom-1 bg-amber-400/12"
                        style={{ width: `${thetaBarW}%` }}
                      />
                      <div className="relative z-10 inline-flex items-center justify-end gap-1">
                        {row.isMaxTheta && (
                          <span className="rounded bg-amber-400/25 border border-amber-400/45 px-1 py-px text-[8px] font-bold text-amber-200">
                            MAX Θ
                          </span>
                        )}
                        <span className="text-amber-300 font-semibold">{fmtPool(thetaPool)}</span>
                        <span className="text-[9.5px] text-slate-400">(-{thetaPts.toFixed(1)}p)</span>
                      </div>
                    </td>

                    <td
                      className={`py-1.5 px-2 text-right font-semibold ${
                        row.strikePCR >= 1.15
                          ? 'text-emerald-400'
                          : row.strikePCR <= 0.8
                            ? 'text-rose-400'
                            : 'text-slate-300'
                      }`}
                    >
                      {row.strikePCR.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
};
