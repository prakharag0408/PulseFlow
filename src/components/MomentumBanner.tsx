import React from 'react';
import { MarketSnapshot } from '../types/market';

interface MomentumBannerProps {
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

export const MomentumBanner: React.FC<MomentumBannerProps> = ({
  snapshot,
  onSelectSymbol,
}) => {
  const { maxPain, biasScore } = snapshot;
  // Convert biasScore (-1..+1) to marker position percentage (0..100)
  const meterPct = Math.round(((biasScore + 1) / 2) * 100);
  const fillLeft = biasScore < 0 ? meterPct : 50;
  const fillWidth = Math.abs(meterPct - 50);

  return (
    <section className="terminal-panel px-3.5 py-3 sm:px-4 space-y-3">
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
              live · last 15 min · {snapshot.regimeSubtitle}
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
          {/* Center divider */}
          <div className="absolute left-1/2 top-0 bottom-0 w-px bg-slate-500/70 z-10" />
          <div
            className={`absolute top-0 bottom-0 transition-all duration-500 rounded-full ${
              biasScore >= 0 ? 'bg-emerald-400' : 'bg-rose-500'
            }`}
            style={{
              left: `${fillLeft}%`,
              width: `${Math.max(fillWidth, 1.5)}%`,
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10.5px] font-mono text-slate-400 tabular-nums">
          <span>
            speed {snapshot.speedMultiple >= 0 ? '+' : ''}
            {snapshot.speedMultiple.toFixed(1)}x normal (normal = {snapshot.normalBandPct}% of band
            OI per 15 min ≈ {snapshot.normalLotsApprox}k lots now)
          </span>
          <span className="text-slate-400">
            <span className="text-rose-400">bearish ◀</span>{' '}
            <span className="text-emerald-400">▶ bullish</span>
          </span>
        </div>
      </div>

      {/* MAX PAIN row */}
      <div className="border-t border-[#1b2736] pt-2.5 space-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-semibold tracking-wider text-slate-400">
              MAX PAIN
            </span>
            <span className="font-mono text-sm font-bold text-white tabular-nums">
              {maxPain.current.toLocaleString('en-IN')}
            </span>
            <span className="font-mono text-[10px] text-cyan-300 tabular-nums">
              ({snapshot.spot >= maxPain.current ? '+' : ''}
              {(snapshot.spot - maxPain.current).toFixed(0)} pts)
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-semibold tracking-wider text-slate-400">
              PICHHLA
            </span>
            <span className="font-mono text-sm font-semibold text-slate-300 tabular-nums">
              {maxPain.previous.toLocaleString('en-IN')}
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-semibold tracking-wider text-slate-400">
              AANE WALA
            </span>
            <span className="font-mono text-sm font-bold text-white tabular-nums">
              {maxPain.upcoming.toLocaleString('en-IN')}
            </span>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[10px] font-semibold tracking-wider text-slate-400">
              CHANCE
            </span>
            <span className="font-mono text-sm font-bold text-slate-100 tabular-nums">
              {maxPain.chancePct}%
            </span>
          </div>
        </div>

        {/* Segmented probability bar */}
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
          <span className="text-emerald-400">▲ upar {maxPain.upPct}%</span>
          <span className="mx-1.5 text-slate-600">·</span>
          <span>wahi {maxPain.samePct}%</span>
          <span className="mx-1.5 text-slate-600">·</span>
          <span className="text-rose-400">▼ neeche {maxPain.downPct}%</span>
        </div>
      </div>

      {/* F&O Stocks Scanner Row (exact 2-column layout from screenshots) */}
      <div className="border-t border-[#1b2736] pt-2.5">
        <div className="mb-2 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-slate-200">F&amp;O stocks</span>
          <span className="font-mono text-slate-400 tabular-nums">
            live · {snapshot.liquidCount} liquid / {snapshot.totalFO}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
          {/* BULLISH column */}
          <div className="space-y-1">
            <div className="text-[10px] font-bold tracking-wider text-emerald-400">
              ▲ BULLISH
            </div>
            {snapshot.bullishMovers.slice(0, 3).map((m) => (
              <button
                key={m.symbol}
                onClick={() => onSelectSymbol(m.symbol)}
                className="group flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-[#16202e] transition-colors cursor-pointer"
              >
                <span className="w-24 shrink-0 text-[11px] font-semibold text-slate-200 group-hover:text-emerald-300">
                  {m.symbol}
                </span>
                <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-[#1a2534]">
                  <div
                    className="h-full rounded-full bg-emerald-400"
                    style={{ width: `${m.score}%` }}
                  />
                </div>
                <span
                  className={`w-12 text-right font-mono text-[10.5px] tabular-nums ${
                    m.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {m.changePct >= 0 ? '+' : ''}
                  {m.changePct.toFixed(2)}%
                </span>
                <span className="rounded bg-[#1a2634] px-1 py-px font-mono text-[9.5px] font-semibold text-emerald-300">
                  {m.buildup}
                </span>
                <span className="w-6 text-right font-mono text-[10px] text-slate-500 tabular-nums">
                  {m.durationMin}m
                </span>
                <span className="w-5 text-right font-mono text-[10.5px] font-semibold text-slate-300 tabular-nums">
                  {m.score}
                </span>
              </button>
            ))}
          </div>

          {/* BEARISH column */}
          <div className="space-y-1">
            <div className="text-[10px] font-bold tracking-wider text-rose-400">
              ▼ BEARISH
            </div>
            {snapshot.bearishMovers.slice(0, 3).map((m) => (
              <button
                key={m.symbol}
                onClick={() => onSelectSymbol(m.symbol)}
                className="group flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-[#16202e] transition-colors cursor-pointer"
              >
                <span className="w-24 shrink-0 text-[11px] font-semibold text-slate-200 group-hover:text-rose-300">
                  {m.symbol}
                </span>
                <div className="relative h-1 flex-1 overflow-hidden rounded-full bg-[#1a2534]">
                  <div
                    className="h-full rounded-full bg-rose-500"
                    style={{ width: `${m.score}%` }}
                  />
                </div>
                <span
                  className={`w-12 text-right font-mono text-[10.5px] tabular-nums ${
                    m.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {m.changePct >= 0 ? '+' : ''}
                  {m.changePct.toFixed(2)}%
                </span>
                <span className="rounded bg-[#1a2634] px-1 py-px font-mono text-[9.5px] font-semibold text-rose-300">
                  {m.buildup}
                </span>
                <span className="w-6 text-right font-mono text-[10px] text-slate-500 tabular-nums">
                  {m.durationMin}m
                </span>
                <span className="w-5 text-right font-mono text-[10.5px] font-semibold text-slate-300 tabular-nums">
                  {m.score}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="mt-2 text-[10px] text-slate-500">
          decision aid, not a trade call · click any stock to load its chart &amp; option chain
        </div>
      </div>
    </section>
  );
};
