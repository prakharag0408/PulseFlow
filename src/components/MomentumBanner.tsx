import React from 'react';
import { MarketSnapshot } from '../types/market';

interface MomentumBannerProps {
  snapshot: MarketSnapshot;
  onSelectSymbol: (sym: string) => void;
}

const REGIME_STYLE: Record<string, string> = {
  'CALL WRITERS TRAPPED': 'text-emerald-300',
  'PUT WRITERS TRAPPED': 'text-rose-400',
  'STRONG BULLISH': 'text-emerald-400',
  'MILD BULLISH': 'text-emerald-400',
  BALANCED: 'text-slate-200',
  'MILD BEARISH': 'text-rose-400',
  'STRONG BEARISH': 'text-rose-500',
};

const PANEL_BORDER: Record<string, string> = {
  'CALL WRITERS TRAPPED': 'border-emerald-500/50 shadow-[0_0_20px_rgba(16,185,129,0.12)]',
  'PUT WRITERS TRAPPED': 'border-rose-500/50 shadow-[0_0_20px_rgba(244,63,94,0.12)]',
};

export const MomentumBanner: React.FC<MomentumBannerProps> = ({
  snapshot,
  onSelectSymbol,
}) => {
  const { maxPain, biasScore } = snapshot;
  const meterPct = Math.round(((Math.max(-1, Math.min(1, biasScore)) + 1) / 2) * 100);
  const fillLeft = biasScore < 0 ? meterPct : 50;
  const fillWidth = Math.abs(meterPct - 50);

  const absSpeed = Math.abs(snapshot.speedMultiple);
  const speedTier = absSpeed >= 1.8 ? 'speed fast' : absSpeed <= 0.65 ? 'speed slow' : 'speed active';

  return (
    <section
      className={`terminal-panel px-3.5 py-3 sm:px-4 space-y-3 ${
        PANEL_BORDER[snapshot.regime] || ''
      }`}
    >
      {/* Top Grid: Left = Momentum Regime, Speed Bar & Max Pain | Right = Live F&O Stocks */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-7 space-y-2.5">
          {/* Headline + OI race bar */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2
                  className={`text-lg sm:text-xl font-extrabold tracking-wide leading-none ${
                    REGIME_STYLE[snapshot.regime] || 'text-slate-100'
                  }`}
                >
                  {snapshot.regime}
                </h2>
                <p className="mt-1 text-[11px] text-slate-400">
                  {snapshot.isLiveFeed ? 'live' : 'snapshot'} · last 15 min · {snapshot.regimeSubtitle}
                </p>
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                <span className="text-slate-400">
                  PCR{' '}
                  <strong
                    className={
                      snapshot.pcr >= 1.05
                        ? 'text-emerald-400'
                        : snapshot.pcr <= 0.85
                          ? 'text-rose-400'
                          : 'text-amber-300'
                    }
                  >
                    {snapshot.pcr.toFixed(2)}
                  </strong>
                </span>
                <span className="text-slate-400">
                  VIX <strong className="text-slate-200">{snapshot.vix.toFixed(2)}</strong>
                </span>
              </div>
            </div>

            {/* Speed / Bias Horizontal Race Bar */}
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
              <span className="text-rose-400">◀ bearish</span>
              <span className="text-slate-200 font-semibold">
                {speedTier}{' '}
                <span className="text-slate-400 font-normal">
                  ({snapshot.speedMultiple >= 0 ? '+' : ''}
                  {snapshot.speedMultiple.toFixed(1)}x · 15m base ≈ {snapshot.normalLotsApprox}k lots)
                </span>
              </span>
              <span className="text-emerald-400">bullish ▶</span>
            </div>
          </div>

          {/* MAX PAIN row */}
          <div className="border-t border-[#1b2736] pt-2 space-y-1.5">
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">
                  MAX PAIN
                </span>
                <span className="font-mono text-sm font-bold text-white tabular-nums">
                  {maxPain.current > 0 ? maxPain.current.toLocaleString('en-IN') : '—'}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">
                  PREVIOUS
                </span>
                <span className="font-mono text-sm font-semibold text-slate-300 tabular-nums">
                  {maxPain.previous > 0 ? maxPain.previous.toLocaleString('en-IN') : '—'}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">
                  NEXT
                </span>
                <span
                  className={`font-mono text-sm font-bold tabular-nums ${
                    maxPain.upcoming > maxPain.current
                      ? 'text-emerald-400'
                      : maxPain.upcoming < maxPain.current
                        ? 'text-rose-400'
                        : 'text-white'
                  }`}
                >
                  {maxPain.upcoming > 0 ? maxPain.upcoming.toLocaleString('en-IN') : '—'}
                  {maxPain.upcoming > maxPain.current
                    ? ' ▲'
                    : maxPain.upcoming < maxPain.current
                      ? ' ▼'
                      : ''}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400">
                  CHANCE
                </span>
                <span className="font-mono text-sm font-bold text-cyan-300 tabular-nums">
                  {maxPain.chancePct}%
                </span>
              </div>
            </div>

            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#192330]">
              <div
                className="bg-emerald-500 transition-all duration-500"
                style={{ width: `${maxPain.upPct}%` }}
              />
              <div
                className="bg-slate-600 transition-all duration-500"
                style={{ width: `${maxPain.samePct}%` }}
              />
              <div
                className="bg-rose-500 transition-all duration-500"
                style={{ width: `${maxPain.downPct}%` }}
              />
            </div>
            <div className="text-[10.5px] font-mono text-slate-400 tabular-nums">
              <span className="text-emerald-400">▲ up {maxPain.upPct}%</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span>same {maxPain.samePct}%</span>
              <span className="mx-1.5 text-slate-600">·</span>
              <span className="text-rose-400">▼ down {maxPain.downPct}%</span>
            </div>
          </div>
        </div>

        {/* F&O Stocks Scanner Column (strictly real movers — shows "no stocks right now" when empty) */}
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
              {/* BULLISH column */}
              <div className="space-y-1">
                <div className="text-[10px] font-bold tracking-wider text-emerald-400">
                  ▲ BULLISH
                </div>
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
                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                        {m.buildup && (
                          <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1 py-px text-[9px] font-semibold text-emerald-300">
                            {m.buildup}
                          </span>
                        )}
                        <span
                          className={`text-[10.5px] ${
                            m.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {m.changePct >= 0 ? '+' : ''}
                          {m.changePct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>

              {/* BEARISH column */}
              <div className="space-y-1">
                <div className="text-[10px] font-bold tracking-wider text-rose-400">
                  ▼ BEARISH
                </div>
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
                      <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                        {m.buildup && (
                          <span className="rounded bg-rose-500/15 border border-rose-500/30 px-1 py-px text-[9px] font-semibold text-rose-300">
                            {m.buildup}
                          </span>
                        )}
                        <span
                          className={`text-[10.5px] ${
                            m.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {m.changePct >= 0 ? '+' : ''}
                          {m.changePct.toFixed(2)}%
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="mt-2 text-[10px] text-slate-500">
            decision aid, not a trade call · click any stock to load its chart &amp; option chain
          </div>
        </div>
      </div>
    </section>
  );
};
