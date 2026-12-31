import React, { useState } from 'react';
import { GripVertical } from 'lucide-react';
import { MarketSnapshot, OrderBaseline } from '../types/market';

interface FuturesOrderFlowPanelProps {
  snapshot: MarketSnapshot;
  onAddBaseline: (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

const fmtQty = (n: number) => {
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs >= 100000) return `${(n / 100000).toFixed(2)}L`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
};

const fmtSigned = (n: number) => (n > 0 ? `+${fmtQty(n)}` : fmtQty(n));

export const FuturesOrderFlowPanel: React.FC<FuturesOrderFlowPanelProps> = ({
  snapshot,
  onAddBaseline,
  dragHandleProps,
}) => {
  const [tab, setTab] = useState<'BOOK' | 'TAPE'>('BOOK');
  const ff = snapshot.futuresFlow;
  const lotSize = Math.max(1, snapshot.symbol.lotSize || 1);

  const depthBuy = ff?.depthBuy || [];
  const depthSell = ff?.depthSell || [];
  const maxDepthQty = Math.max(
    1,
    ...depthBuy.map((l) => l.quantity),
    ...depthSell.map((l) => l.quantity)
  );
  const totalBook = (ff?.totalBuyQty || 0) + (ff?.totalSellQty || 0);
  const bidSharePct = totalBook > 0 ? Math.round(((ff?.totalBuyQty || 0) / totalBook) * 100) : 50;

  const recentBars = ff?.recentBars || [];
  const maxBarDelta = Math.max(1, ...recentBars.map((b) => Math.abs(b.delta)));

  return (
    <aside className="terminal-panel flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Header with Drag Grip & Order Book / Tape Switch */}
      <div className="flex items-center justify-between gap-2 border-b border-[#1b2736] bg-[#0e141d] px-3 py-2">
        <div
          {...dragHandleProps}
          title="Drag to dock Order Flow panel left or right of the chart"
          className="flex items-center gap-1.5 cursor-grab active:cursor-grabbing select-none"
        >
          <GripVertical className="h-3.5 w-3.5 text-slate-500 hover:text-emerald-400" />
          <span className="text-[11px] font-bold tracking-wider text-slate-200">ORDER FLOW</span>
          {ff?.contractLabel && (
            <span className="rounded bg-[#16202e] px-1.5 py-0.5 font-mono text-[9.5px] text-cyan-300">
              {ff.contractLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 rounded border border-[#1e2a3a] bg-[#0a0f16] p-0.5 text-[10px]">
          <button
            onClick={() => setTab('BOOK')}
            className={`rounded px-2 py-0.5 font-semibold cursor-pointer ${
              tab === 'BOOK'
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            DOM + Flow
          </button>
          <button
            onClick={() => setTab('TAPE')}
            className={`rounded px-2 py-0.5 font-semibold cursor-pointer ${
              tab === 'TAPE'
                ? 'bg-cyan-500/20 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Tape / CVD
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        {!ff ? (
          <div className="py-10 px-3 text-center text-xs font-mono text-slate-500">
            {snapshot.feedError
              ? `Futures order flow unavailable: ${snapshot.feedError}`
              : 'Waiting for live Futures order book & flow...'}
          </div>
        ) : tab === 'BOOK' ? (
          <>
            {/* Live 5-Level Order Book (DOM) */}
            <div className="rounded-md border border-[#1b2736] bg-[#0b1118] overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#1b2736] bg-[#0f1620] px-2.5 py-1.5 text-[10px]">
                <span className="font-bold tracking-wider text-slate-300">5-LEVEL ORDER BOOK</span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {ff.spread > 0 ? `Spread ${ff.spread.toFixed(2)}` : 'Click level to plot line'}
                </span>
              </div>

              {depthBuy.length === 0 && depthSell.length === 0 ? (
                <div className="py-4 px-3 text-center text-[11px] font-mono text-slate-500">
                  Order book empty ({snapshot.marketOpen ? 'awaiting quotes' : 'market closed'})
                </div>
              ) : (
                <div className="grid grid-cols-2 divide-x divide-[#1b2736] font-mono text-[10.5px] tabular-nums">
                  {/* BID SIDE */}
                  <div>
                    <div className="flex items-center justify-between px-2 py-1 text-[9.5px] text-emerald-400/80 border-b border-[#15202e]">
                      <span>ORD · QTY</span>
                      <span>BID</span>
                    </div>
                    {Array.from({ length: 5 }).map((_, i) => {
                      const lvl = depthBuy[i];
                      if (!lvl) {
                        return (
                          <div key={`b-${i}`} className="flex justify-between px-2 py-1 text-slate-600">
                            <span>—</span>
                            <span>—</span>
                          </div>
                        );
                      }
                      const w = Math.round((lvl.quantity / maxDepthQty) * 100);
                      return (
                        <button
                          key={`b-${i}`}
                          onClick={() =>
                            onAddBaseline({
                              price: lvl.price,
                              side: 'BUY',
                              label: `BID ${fmtQty(lvl.quantity)}`,
                              strike: lvl.price,
                              state: 'GIVEN',
                              lots: Math.max(1, Math.round(lvl.quantity / lotSize)),
                            })
                          }
                          title="Click to drop green BUY baseline on chart"
                          className="relative flex w-full items-center justify-between px-2 py-1 hover:bg-emerald-500/15 cursor-pointer"
                        >
                          <div
                            className="pointer-events-none absolute right-0 top-0.5 bottom-0.5 bg-emerald-500/18"
                            style={{ width: `${w}%` }}
                          />
                          <span className="relative z-10 text-slate-300">
                            <span className="text-slate-500">{lvl.orders}·</span>
                            {fmtQty(lvl.quantity)}
                          </span>
                          <span className="relative z-10 font-bold text-emerald-300">
                            {lvl.price.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* ASK SIDE */}
                  <div>
                    <div className="flex items-center justify-between px-2 py-1 text-[9.5px] text-rose-400/80 border-b border-[#15202e]">
                      <span>ASK</span>
                      <span>QTY · ORD</span>
                    </div>
                    {Array.from({ length: 5 }).map((_, i) => {
                      const lvl = depthSell[i];
                      if (!lvl) {
                        return (
                          <div key={`a-${i}`} className="flex justify-between px-2 py-1 text-slate-600">
                            <span>—</span>
                            <span>—</span>
                          </div>
                        );
                      }
                      const w = Math.round((lvl.quantity / maxDepthQty) * 100);
                      return (
                        <button
                          key={`a-${i}`}
                          onClick={() =>
                            onAddBaseline({
                              price: lvl.price,
                              side: 'SELL',
                              label: `ASK ${fmtQty(lvl.quantity)}`,
                              strike: lvl.price,
                              state: 'GIVEN',
                              lots: Math.max(1, Math.round(lvl.quantity / lotSize)),
                            })
                          }
                          title="Click to drop red SELL baseline on chart"
                          className="relative flex w-full items-center justify-between px-2 py-1 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <div
                            className="pointer-events-none absolute left-0 top-0.5 bottom-0.5 bg-rose-500/18"
                            style={{ width: `${w}%` }}
                          />
                          <span className="relative z-10 font-bold text-rose-300">
                            {lvl.price.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                          <span className="relative z-10 text-slate-300">
                            {fmtQty(lvl.quantity)}
                            <span className="text-slate-500">·{lvl.orders}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Total Book Depth Bar */}
              <div className="border-t border-[#1b2736] bg-[#0e141d] px-2.5 py-1.5 space-y-1">
                <div className="flex justify-between font-mono text-[10px] tabular-nums">
                  <span className="text-emerald-400">
                    Buy Book {fmtQty(ff.totalBuyQty)} ({bidSharePct}%)
                  </span>
                  <span className="text-rose-400">
                    Sell Book {fmtQty(ff.totalSellQty)} ({100 - bidSharePct}%)
                  </span>
                </div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#192330]">
                  <div className="bg-emerald-500 transition-all duration-300" style={{ width: `${bidSharePct}%` }} />
                  <div className="bg-rose-500 transition-all duration-300" style={{ width: `${100 - bidSharePct}%` }} />
                </div>
              </div>
            </div>

            {/* Session Order Flow Summary + Recent Delta Bars */}
            <div className="rounded-md border border-[#1b2736] bg-[#0b1118] overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#1b2736] bg-[#0f1620] px-2.5 py-1.5 text-[10px]">
                <span className="font-bold tracking-wider text-slate-300">RECENT DELTA FLOW</span>
                <span className={`font-mono font-bold tabular-nums ${ff.cvd15m >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  3-bar {fmtSigned(ff.cvd15m)}
                </span>
              </div>

              {recentBars.length === 0 ? (
                <div className="py-4 text-center text-[11px] font-mono text-slate-500">
                  No session candles yet
                </div>
              ) : (
                <div className="divide-y divide-[#15202e] font-mono text-[10.5px] tabular-nums">
                  {recentBars.slice(0, 8).map((bar) => {
                    const isPos = bar.delta >= 0;
                    const barW = Math.max(4, Math.round((Math.abs(bar.delta) / maxBarDelta) * 100));
                    return (
                      <div key={bar.time} className="relative flex items-center justify-between gap-2 px-2.5 py-1">
                        <div
                          className={`pointer-events-none absolute top-0.5 bottom-0.5 ${
                            isPos ? 'left-0 bg-emerald-500/12' : 'right-0 bg-rose-500/12'
                          }`}
                          style={{ width: `${barW}%` }}
                        />
                        <span className="relative z-10 text-slate-400 w-10">{bar.label}</span>
                        <span className="relative z-10 text-slate-100 font-semibold">
                          {bar.close.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                        <span className={`relative z-10 font-bold ${isPos ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {fmtSigned(bar.delta)}
                        </span>
                        <span className="relative z-10 text-[9.5px] text-slate-400 w-12 text-right">
                          {bar.volMultiple >= 1.5 ? (
                            <span className="text-amber-300 font-bold">{bar.volMultiple.toFixed(1)}x</span>
                          ) : (
                            `${bar.volMultiple.toFixed(1)}x`
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          /* Expanded Tape / CVD Footprint Table */
          <div className="rounded-md border border-[#1b2736] bg-[#0b1118] overflow-hidden">
            <div className="grid grid-cols-5 border-b border-[#1b2736] bg-[#0f1620] px-2 py-1.5 font-mono text-[9.5px] text-slate-400 uppercase">
              <span>Time</span>
              <span className="text-right">Close</span>
              <span className="text-right text-emerald-400">Buy</span>
              <span className="text-right text-rose-400">Sell</span>
              <span className="text-right text-cyan-300">CVD</span>
            </div>
            <div className="divide-y divide-[#15202e] font-mono text-[10px] tabular-nums">
              {recentBars.length === 0 ? (
                <div className="py-6 text-center text-slate-500">No session bars yet</div>
              ) : (
                recentBars.map((bar) => (
                  <div key={bar.time} className="grid grid-cols-5 px-2 py-1 hover:bg-[#141e2b]">
                    <span className="text-slate-400">{bar.label}</span>
                    <span className="text-right text-slate-100 font-semibold">{bar.close.toFixed(1)}</span>
                    <span className="text-right text-emerald-400">{fmtQty(bar.buyVol)}</span>
                    <span className="text-right text-rose-400">{fmtQty(bar.sellVol)}</span>
                    <span
                      className={`text-right font-bold ${
                        bar.cvd >= 0 ? 'text-emerald-300' : 'text-rose-300'
                      }`}
                    >
                      {fmtSigned(bar.cvd)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
