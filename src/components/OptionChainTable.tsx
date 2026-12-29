import React, { useState } from 'react';
import { MarketSnapshot, OrderBaseline } from '../types/market';

interface OptionChainTableProps {
  snapshot: MarketSnapshot;
  onAddBaseline: (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => void;
  maxHeightPx?: number;
}

const fmtL = (n: number) => `${(n / 100000).toFixed(2)}L`;

export const OptionChainTable: React.FC<OptionChainTableProps> = ({
  snapshot,
  onAddBaseline,
  maxHeightPx = 440,
}) => {
  const [showGreeks, setShowGreeks] = useState(true);
  const maxCallOI = Math.max(1, ...snapshot.optionChain.map((r) => r.callOI));
  const maxPutOI = Math.max(1, ...snapshot.optionChain.map((r) => r.putOI));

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
            onClick={() => setShowGreeks((v) => !v)}
            className={`rounded border px-2 py-0.5 font-medium cursor-pointer ${
              showGreeks
                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                : 'border-[#243244] bg-[#131b26] text-slate-400'
            }`}
          >
            {showGreeks ? 'Greeks: ON' : 'Greeks: OFF'}
          </button>
          <span className="text-[10px] text-slate-400 hidden sm:inline">
            Click CE/PE LTP to drop order baseline on chart
          </span>
        </div>
      </div>

      <div className="overflow-auto" style={{ maxHeight: `${maxHeightPx}px` }}>
        <table className="w-full min-w-[820px] border-collapse font-mono text-[11px] tabular-nums">
          <thead>
            <tr className="border-b border-[#1e2a3a] bg-[#0a0f16] text-[10px] text-slate-400 uppercase tracking-wider">
              <th className="py-2 px-2 text-right text-rose-300">CE OI</th>
              <th className="py-2 px-2 text-right text-rose-300">Chg OI</th>
              {showGreeks && <th className="py-2 px-2 text-right">Δ</th>}
              <th className="py-2 px-2 text-right">IV%</th>
              <th className="py-2 px-2 text-right text-white">CE LTP</th>
              <th className="py-2 px-3 text-center bg-[#141c27] text-amber-300">STRIKE</th>
              <th className="py-2 px-2 text-left text-white">PE LTP</th>
              <th className="py-2 px-2 text-left">IV%</th>
              {showGreeks && <th className="py-2 px-2 text-left">Δ</th>}
              <th className="py-2 px-2 text-left text-emerald-300">Chg OI</th>
              <th className="py-2 px-2 text-left text-emerald-300">PE OI</th>
              <th className="py-2 px-2 text-right text-slate-300">PCR</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.optionChain.map((row) => {
              const callWidth = Math.round((row.callOI / maxCallOI) * 100);
              const putWidth = Math.round((row.putOI / maxPutOI) * 100);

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
                    <span className="relative z-10">{fmtL(row.callOI)}</span>
                  </td>

                  <td
                    className={`py-1.5 px-2 text-right ${
                      row.callChgOI >= 0 ? 'text-rose-400' : 'text-emerald-400'
                    }`}
                  >
                    {row.callChgOI >= 0 ? '+' : ''}
                    {fmtL(row.callChgOI)}
                  </td>

                  {showGreeks && (
                    <td className="py-1.5 px-2 text-right text-slate-400">
                      {row.callDelta.toFixed(2)}
                    </td>
                  )}

                  <td className="py-1.5 px-2 text-right text-slate-400">{row.callIV.toFixed(1)}</td>

                  <td className="py-1.5 px-2 text-right">
                    <button
                      onClick={() =>
                        onAddBaseline({
                          price: row.strike,
                          side: 'SELL',
                          label: 'CE writer',
                          strike: row.strike,
                          state: 'GIVEN',
                          lots: Math.max(10, Math.round(Math.abs(row.callChgOI) / 1000)),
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
                          lots: Math.max(10, Math.round(Math.abs(row.putChgOI) / 1000)),
                        })
                      }
                      title="Drop green PE writer baseline on chart"
                      className="rounded px-1.5 py-0.5 font-semibold text-white hover:bg-emerald-500/25 hover:text-emerald-200 cursor-pointer"
                    >
                      {row.putLTP.toFixed(2)}
                    </button>
                  </td>

                  <td className="py-1.5 px-2 text-left text-slate-400">{row.putIV.toFixed(1)}</td>

                  {showGreeks && (
                    <td className="py-1.5 px-2 text-left text-slate-400">
                      {row.putDelta.toFixed(2)}
                    </td>
                  )}

                  <td
                    className={`py-1.5 px-2 text-left ${
                      row.putChgOI >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {row.putChgOI >= 0 ? '+' : ''}
                    {fmtL(row.putChgOI)}
                  </td>

                  {/* PE OI with visual bar */}
                  <td className="relative py-1.5 px-2 text-left text-slate-200">
                    <div
                      className="pointer-events-none absolute left-0 top-1 bottom-1 bg-emerald-500/15"
                      style={{ width: `${putWidth}%` }}
                    />
                    <span className="relative z-10">{fmtL(row.putOI)}</span>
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
      </div>
    </section>
  );
};
