import React from 'react';
import { MarketSnapshot, TrendGaugeSide } from '../types/market';

interface TrendMeterPanelProps {
  snapshot: MarketSnapshot;
}

const SEGMENTS = [
  { startDeg: 180, endDeg: 156, color: '#ef4444' },
  { startDeg: 153, endDeg: 129, color: '#ef4444' },
  { startDeg: 126, endDeg: 103, color: '#f87171' },
  { startDeg: 100, endDeg: 80, color: '#334155' },
  { startDeg: 77, endDeg: 54, color: '#34d399' },
  { startDeg: 51, endDeg: 27, color: '#10b981' },
  { startDeg: 24, endDeg: 0, color: '#10b981' },
];

function polarToXY(cx: number, cy: number, r: number, degFromRightCCW: number) {
  const rad = (degFromRightCCW * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy - r * Math.sin(rad),
  };
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
  const p1 = polarToXY(cx, cy, r, startDeg);
  const p2 = polarToXY(cx, cy, r, endDeg);
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

function trendTextColor(label: TrendGaugeSide['label']) {
  if (label.includes('BULLISH')) return 'text-emerald-400';
  if (label.includes('BEARISH')) return 'text-rose-400';
  return 'text-slate-300';
}

function trendBarColor(label: TrendGaugeSide['label']) {
  if (label.includes('BULLISH')) return 'bg-emerald-400';
  if (label.includes('BEARISH')) return 'bg-rose-500';
  return 'bg-slate-500';
}

function deltaColor(delta: TrendGaugeSide['deltaLabel']) {
  if (delta === '▲ RISE') return '#34d399';
  if (delta === '▲ WEAK') return '#6ee7b7';
  if (delta === '▼ RISE') return '#f87171';
  if (delta === '▼ WEAK') return '#fda4af';
  return '#94a3b8';
}

const SemiGauge: React.FC<{ side: TrendGaugeSide }> = ({ side }) => {
  const cx = 90;
  const cy = 80;
  const r = 60;
  const needleLen = 47;

  // Map score (-1..+1) -> angle in degrees CCW from positive X axis (180 = far left, 90 = straight up, 0 = far right)
  const scoreToDeg = (s: number) => 90 - Math.max(-1, Math.min(1, s)) * 86;

  const liveDeg = scoreToDeg(side.score);
  const prevDeg = scoreToDeg(side.score5mAgo);
  const liveTip = polarToXY(cx, cy, needleLen, liveDeg);
  const prevTip = polarToXY(cx, cy, needleLen - 2, prevDeg);

  const liveColor =
    side.score >= 0.16 ? '#34d399' : side.score <= -0.16 ? '#f87171' : '#e2e8f0';

  return (
    <svg viewBox="0 0 180 104" className="w-full max-w-[185px] mx-auto select-none">
      {SEGMENTS.map((seg, i) => (
        <path
          key={i}
          d={arcPath(cx, cy, r, seg.startDeg, seg.endDeg)}
          fill="none"
          stroke={seg.color}
          strokeWidth={11}
          strokeLinecap="butt"
          opacity={0.9}
        />
      ))}

      {/* End markers */}
      <text x="27" y="92" textAnchor="middle" fill="#ef4444" fontSize="8" fontWeight="700">
        ▼
      </text>
      <text x="153" y="92" textAnchor="middle" fill="#10b981" fontSize="8" fontWeight="700">
        ▲
      </text>

      {/* Faint ghost needle (5 min ago) */}
      <line
        x1={cx}
        y1={cy}
        x2={prevTip.x}
        y2={prevTip.y}
        stroke="#cbd5e1"
        strokeWidth={2.2}
        strokeLinecap="round"
        opacity={0.26}
      />

      {/* Live needle (now) */}
      <line
        x1={cx}
        y1={cy}
        x2={liveTip.x}
        y2={liveTip.y}
        stroke={liveColor}
        strokeWidth={2.6}
        strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r={4.2} fill="#1e293b" stroke={liveColor} strokeWidth={2} />

      {/* Center delta label */}
      <text
        x={cx}
        y="99"
        textAnchor="middle"
        fill={deltaColor(side.deltaLabel)}
        fontSize="9.5"
        fontWeight="700"
        fontFamily="JetBrains Mono, monospace"
      >
        {side.deltaLabel}
      </text>
    </svg>
  );
};

export const TrendMeterPanel: React.FC<TrendMeterPanelProps> = ({ snapshot }) => {
  const tm = snapshot.trendMeter || {
    mainTrend: { label: 'NEUTRAL' as const, score: 0, score5mAgo: 0, deltaLabel: 'NEUTRAL' as const },
    shortTrend: { label: 'NEUTRAL' as const, score: 0, score5mAgo: 0, deltaLabel: 'NEUTRAL' as const },
    callAction: 'CALL WRITING' as const,
    callSpeed: 0,
    callDeltaLots15m: 0,
    putAction: 'PUT WRITING' as const,
    putSpeed: 0,
    putDeltaLots15m: 0,
    netSpeedScore: 0,
  };

  const speedPct = Math.round(((Math.max(-1, Math.min(1, tm.netSpeedScore)) + 1) / 2) * 100);
  const barLeft = tm.netSpeedScore < 0 ? speedPct : 50;
  const barWidth = Math.abs(speedPct - 50);

  return (
    <section className="terminal-panel px-3 py-2.5 shrink-0 space-y-2">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold tracking-wider text-slate-300">TREND</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#223042] bg-[#10161f] px-2 py-0.5 text-[10px] font-medium text-slate-300">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              snapshot.isLiveFeed ? 'bg-emerald-400 animate-live-dot' : 'bg-slate-500'
            }`}
          />
          {snapshot.isLiveFeed ? 'live' : snapshot.marketOpen ? 'syncing' : 'EOD'}
        </span>
      </div>

      {/* MAIN TREND & SHORT TREND boxes */}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex items-stretch overflow-hidden rounded-md border border-[#1d2939] bg-[#101620]">
          <div className={`w-1 shrink-0 ${trendBarColor(tm.mainTrend.label)}`} />
          <div className="px-2.5 py-1.5 min-w-0">
            <div className="text-[9px] font-semibold tracking-wider text-slate-400">MAIN TREND</div>
            <div className={`truncate text-xs font-extrabold tracking-wide ${trendTextColor(tm.mainTrend.label)}`}>
              {tm.mainTrend.label}
            </div>
          </div>
        </div>

        <div className="flex items-stretch overflow-hidden rounded-md border border-[#1d2939] bg-[#101620]">
          <div className={`w-1 shrink-0 ${trendBarColor(tm.shortTrend.label)}`} />
          <div className="px-2.5 py-1.5 min-w-0">
            <div className="text-[9px] font-semibold tracking-wider text-slate-400">SHORT TREND</div>
            <div className={`truncate text-xs font-extrabold tracking-wide ${trendTextColor(tm.shortTrend.label)}`}>
              {tm.shortTrend.label}
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9.5px] text-slate-400">
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-0.5 bg-emerald-400" /> bullish
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-0.5 bg-rose-500" /> bearish
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-0.5 bg-slate-500" /> neutral
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-0.5 bg-slate-300/35" /> faint = 5 min ago
        </span>
      </div>

      {/* Dual Semi-Circular Gauges */}
      <div className="grid grid-cols-2 gap-2 pt-0.5">
        <SemiGauge side={tm.mainTrend} />
        <SemiGauge side={tm.shortTrend} />
      </div>

      {/* Bottom Call/Put Writing (Options) or Sell/Buy Flow (Futures) Speed Row */}
      <div className="flex items-end justify-between gap-2 pt-0.5">
        <div className="shrink-0">
          <div className="text-[9.5px] font-bold tracking-wider text-rose-400">
            {tm.leftLabel || (snapshot.marketMode === 'FUTURES' ? 'SELL FLOW' : tm.callAction)}
          </div>
          <div
            title={tm.leftTooltip || (snapshot.marketMode === 'FUTURES' ? '3-bar sell flow' : `15m CE OI change: ${tm.callDeltaLots15m >= 0 ? '+' : ''}${tm.callDeltaLots15m}k lots`)}
            className="font-mono text-lg font-extrabold leading-tight text-rose-400 tabular-nums"
          >
            {tm.callSpeed.toFixed(1)}x
          </div>
        </div>

        <div className="flex-1 pb-1 px-1">
          <div className="mb-1 text-center text-[9.5px] text-slate-400">speed</div>
          <div className="relative h-2.5 w-full rounded-sm bg-[#161f2c]">
            <div
              className={`absolute top-0 bottom-0 transition-all duration-500 ${
                tm.netSpeedScore >= 0 ? 'bg-emerald-400/90 rounded-r-sm' : 'bg-rose-500/85 rounded-l-sm'
              }`}
              style={{
                left: `${barLeft}%`,
                width: `${barWidth}%`,
              }}
            />
            <div className="absolute left-1/2 -top-0.5 -bottom-0.5 w-0.5 -translate-x-1/2 bg-white shadow" />
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="text-[9.5px] font-bold tracking-wider text-emerald-400">
            {tm.rightLabel || (snapshot.marketMode === 'FUTURES' ? 'BUY FLOW' : tm.putAction)}
          </div>
          <div
            title={tm.rightTooltip || (snapshot.marketMode === 'FUTURES' ? '3-bar buy flow' : `15m PE OI change: ${tm.putDeltaLots15m >= 0 ? '+' : ''}${tm.putDeltaLots15m}k lots`)}
            className="font-mono text-lg font-extrabold leading-tight text-emerald-400 tabular-nums"
          >
            {tm.putSpeed.toFixed(1)}x
          </div>
        </div>
      </div>
    </section>
  );
};
