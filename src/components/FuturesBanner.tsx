import React from 'react';
import { MarketSnapshot } from '../types/market';

interface FuturesBannerProps {
  snapshot: MarketSnapshot;
  onSelectSymbol: (sym: string) => void;
}

const REGIME_STYLE: Record<string, string> = {
  'STRONG BULLISH': 'text-emerald-400',
  'MILD BULLISH': 'text-emerald-400',
  BALANCED: 'text-slate-200',
  'MILD BEARISH': 'text-rose-400',
  'STRONG BEARISH': 'text-rose-500',
};

const fmtQty = (n: number) => {
  const abs = Math.abs(n);
  if (abs >= 100000) return `${(n / 100000).toFixed(2)}L`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
};

export const FuturesBanner: React.FC<FuturesBannerProps> = ({ snapshot, onSelectSymbol }) => {
  const { biasScore } = snapshot;
  const ff = snapshot.futuresFlow;
  const meterPct = Math.round(((Math.max(-1, Math.min(1, biasScore)) + 1) / 2) * 100);
  const fillLeft = biasScore < 0 ? meterPct : 50;
  const fillWidth = Math.abs(meterPct - 50);

  const absSpeed = Math.abs(snapshot.speedMultiple);
  const speedTier = absSpeed >= 1.8 ? 'flow fast' : absSpeed <= 0.65 ? 'flow slow' : 'flow active';

  const buyPct = ff ? ff.buyPctSession : 50;
  const sellPct = Number((100 - buyPct).toFixed(1));

  return (
    <section className="terminal-panel px-3.5 py-3 sm:px-4 space-y-3">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-7 space-y-2.5">
          {/* Headline + Contract & Volume */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    className={`text-lg sm:text-xl font-extrabold tracking-wide leading-none ${
                      REGIME_STYLE[snapshot.regime] || 'text-slate-100'
                    }`}
                  >
                    {snapshot.regime}
                  </h2>
                  {ff?.contractLabel && (
                    <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-cyan-200">
                      {ff.contractLabel}
                    </span>
                  )}
                  {ff?.buildupLabel && ff.buildupLabel !== 'NEUTRAL' && (
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        ff.buildupLabel.includes('LONG BUILDUP') || ff.buildupLabel.includes('SHORT COVERING')
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {ff.buildupLabel}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  {snapshot.isLiveFeed ? 'live futures' : 'futures snapshot'} · {snapshot.regimeSubtitle}
                </p>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                <span className="text-slate-400">
                  VOL <strong className="text-slate-200">{ff ? fmtQty(ff.volume) : '—'}</strong>
                </span>
                <span className="text-slate-400">
                  CVD{' '}
                  <strong
                    className={
                      (ff?.cvd ?? 0) > 0
                        ? 'text-emerald-400'
                        : (ff?.cvd ?? 0) < 0
                          ? 'text-rose-400'
                          : 'text-slate-300'
                    }
                  >
                    {ff ? `${ff.cvd >= 0 ? '+' : ''}${fmtQty(ff.cvd)}` : '—'}
                  </strong>
                </span>
              </div>
            </div>

            {/* Order Flow Bias Bar */}
            <div className="relative h-2 w-full overflow-hidden rounded-full bg-[#192330]">
              <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-white/80 z-10" />
              <div
                className={`absolute top-0 bottom-0 transition-all duration-500 rounded-full ${
                  biasScore >= 0 ? 'bg-emerald-400' : 'bg-rose-500'
                }`}
                style={{
                  left: `${fillLeft}%`,
                  width: `${Math.max(fillWidth, 1)}%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-slate-400 tabular-nums">
              <span className="text-rose-400">◀ sell pressure</span>
              <span className="text-slate-200 font-semibold">
                {speedTier}{' '}
                <span className="text-slate-400 font-normal">
                  ({snapshot.speedMultiple >= 0 ? '+' : ''}
                  {snapshot.speedMultiple.toFixed(1)}x · avg bar {ff ? fmtQty(ff.avgBarVol) : '0'})
                </span>
              </span>
              <span className="text-emerald-400">buy pressure ▶</span>
            </div>
          </div>

          {/* Futures Key Tape Metrics Row: BASIS · VWAP · BOOK IMBALANCE · BUY/SELL SPLIT */}
          <div className="border-t border-[#1b2736] pt-2 space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">VWAP</span>
                <span className="font-mono text-sm font-bold text-white tabular-nums">
                  {ff && ff.vwap > 0 ? ff.vwap.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}
                </span>
                {ff && ff.vwap > 0 && (
                  <span className={`font-mono text-[10.5px] tabular-nums ${ff.vwapDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    ({ff.vwapDiff >= 0 ? '+' : ''}{ff.vwapDiff.toFixed(2)})
                  </span>
                )}
              </div>

              {ff && ff.spotLtp > 0 && (
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-400">BASIS</span>
                  <span className={`font-mono text-sm font-bold tabular-nums ${ff.basis >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {ff.basis >= 0 ? '+' : ''}{ff.basis.toFixed(2)}
                  </span>
                  <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                    ({ff.basisPct >= 0 ? '+' : ''}{ff.basisPct.toFixed(2)}%)
                  </span>
                </div>
              )}

              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">BOOK IMBAL</span>
                <span
                  className={`font-mono text-sm font-bold tabular-nums ${
                    (ff?.bookImbalancePct ?? 0) >= 8
                      ? 'text-emerald-400'
                      : (ff?.bookImbalancePct ?? 0) <= -8
                        ? 'text-rose-400'
                        : 'text-slate-200'
                  }`}
                >
                  {ff && ff.totalBuyQty + ff.totalSellQty > 0
                    ? `${ff.bookImbalancePct >= 0 ? '+' : ''}${ff.bookImbalancePct.toFixed(1)}%`
                    : '—'}
                </span>
              </div>

              {ff && ff.spread > 0 && (
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[10px] font-semibold tracking-wider text-slate-400">SPREAD</span>
                  <span className="font-mono text-sm font-semibold text-cyan-300 tabular-nums">
                    {ff.spread.toFixed(2)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#192330]">
              <div className="bg-emerald-500 transition-all duration-500" style={{ width: `${buyPct}%` }} />
              <div className="bg-rose-500 transition-all duration-500" style={{ width: `${sellPct}%` }} />
            </div>
            <div className="text-[10.5px] font-mono text-slate-400 tabular-nums">
              <span className="text-emerald-400">▲ buy vol {buyPct.toFixed(1)}%</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className="text-rose-400">▼ sell vol {sellPct.toFixed(1)}%</span>
              {ff && ff.spotLtp > 0 && (
                <>
                  <span className="mx-1.5 text-slate-600">·</span>
                  <span>spot {ff.spotLtp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Live F&O Movers Column (click any stock to switch its Futures chart!) */}
        <div className="xl:col-span-5 xl:border-l xl:border-[#1b2736] xl:pl-4 flex flex-col justify-between">
          <div>
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-200">F&amp;O stocks</span>
              <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                {snapshot.totalFO > 0
                  ? `live · ${snapshot.liquidCount} liquid / ${snapshot.totalFO}`
                  : 'syncing F&O feed...'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="text-[10px] font-bold tracking-wider text-emerald-400">▲ BULLISH</div>
                {snapshot.bullishMovers.length === 0 ? (
                  <div className="py-1 text-[11px] text-slate-500">no stocks right now</div>
                ) : (
                  snapshot.bullishMovers.slice(0, 3).map((m) => (
                    <button
                      key={m.symbol}
                      onClick={() => onSelectSymbol(m.symbol)}
                      className="group flex w-full items-center justify-between gap-1.5 rounded px-1 py-0.5 text-left hover:bg-[#16202e] transition-colors cursor-pointer"
                    >
                      <span className="truncate text-[11px] font-semibold text-slate-200 group-hover:text-emerald-300">
                        {m.symbol}
                      </span>
                      <span className="font-mono text-[10.5px] text-emerald-400 tabular-nums">
                        {m.changePct >= 0 ? '+' : ''}
                        {m.changePct.toFixed(2)}%
                      </span>
                    </button>
                  ))
                )}
              </div>

              <div className="space-y-1">
                <div className="text-[10px] font-bold tracking-wider text-rose-400">▼ BEARISH</div>
                {snapshot.bearishMovers.length === 0 ? (
                  <div className="py-1 text-[11px] text-slate-500">no stocks right now</div>
                ) : (
                  snapshot.bearishMovers.slice(0, 3).map((m) => (
                    <button
                      key={m.symbol}
                      onClick={() => onSelectSymbol(m.symbol)}
                      className="group flex w-full items-center justify-between gap-1.5 rounded px-1 py-0.5 text-left hover:bg-[#16202e] transition-colors cursor-pointer"
                    >
                      <span className="truncate text-[11px] font-semibold text-slate-200 group-hover:text-rose-300">
                        {m.symbol}
                      </span>
                      <span className="font-mono text-[10.5px] text-rose-400 tabular-nums">
                        {m.changePct >= 0 ? '+' : ''}
                        {m.changePct.toFixed(2)}%
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="mt-2 text-[10px] text-slate-500">
            decision aid, not a trade call · click any stock to load its Futures chart &amp; order flow
          </div>
        </div>
      </div>
    </section>
  );
};
