import React, { useState } from 'react';
import { GripHorizontal, Info, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { MarketSnapshot, WriterCard } from '../types/market';

interface WritersPanelProps {
  snapshot: MarketSnapshot;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

const formatPnL = (cr: number): string => {
  const sign = cr >= 0 ? '+' : '−';
  const abs = Math.abs(cr);
  if (abs < 1) {
    return `${sign}${(abs * 100).toFixed(1)}L`;
  }
  return `${sign}${abs.toFixed(2)}Cr`;
};

const WriterCardItem: React.FC<{ card: WriterCard }> = ({ card }) => {
  const [expanded, setExpanded] = useState(false);
  const isCE = card.side === 'CE';
  const isLoss = card.pnlCrore < 0;

  return (
    <div
      className={`rounded-lg border p-2.5 transition-colors cursor-pointer ${
        card.status === 'TRAPPED'
          ? 'border-rose-500/45 bg-rose-950/15 hover:bg-rose-950/25'
          : 'border-[#1f2c3d] bg-[#121923] hover:bg-[#161f2c]'
      }`}
      onClick={() => setExpanded((v) => !v)}
    >
      {/* Top row: Strike + Moneyness + Status pill */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <span
            className={`font-mono text-xs font-extrabold tabular-nums ${
              isCE ? 'text-rose-400' : 'text-emerald-400'
            }`}
          >
            {card.strike} {card.side}
          </span>
          <span className="rounded bg-[#1a2534] px-1.5 py-px font-mono text-[9.5px] text-slate-300">
            {card.moneyness}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {card.status === 'TRAPPED' && (
            <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-px text-[9.5px] font-bold text-rose-300">
              <AlertTriangle className="h-2.5 w-2.5" />
              TRAPPED
            </span>
          )}
          {card.status === 'AUR LIKH RAHA' && (
            <span className="rounded bg-[#1d2838] px-1.5 py-px text-[9.5px] font-semibold text-slate-200">
              AUR LIKH RAHA
            </span>
          )}
          {card.status === 'KAM KAR RAHA' && (
            <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-px text-[9.5px] font-semibold text-amber-300">
              KAM KAR RAHA{card.unwindPct ? ` (${card.unwindPct}% gaya)` : ''}
            </span>
          )}
          {expanded ? (
            <ChevronUp className="h-3 w-3 text-slate-500" />
          ) : (
            <ChevronDown className="h-3 w-3 text-slate-500" />
          )}
        </div>
      </div>

      {/* Metrics row (shows real day-open → live LTP & intraday P&L) */}
      <div className="mt-1.5 font-mono text-[11px] text-slate-300 leading-relaxed tabular-nums">
        <span className="font-semibold text-white">{card.remainingLots.toFixed(1)}k lots</span>
        {card.initialLots !== card.remainingLots && (
          <span className="text-slate-400"> (was {card.initialLots.toFixed(1)}k)</span>
        )}{' '}
        · open {card.entryPrice.toFixed(1)} → {card.currentPrice.toFixed(1)} ·{' '}
        <span className={isLoss ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
          {formatPnL(card.pnlCrore)}
        </span>
      </div>

      {/* Seen timestamp, breakeven buffer & spot */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 font-mono">
        <span>
          {card.breakeven !== undefined && (
            <span className={card.distancePts !== undefined && card.distancePts < 0 ? 'text-rose-400 font-semibold mr-2' : 'text-cyan-300/90 mr-2'}>
              BE {card.breakeven.toFixed(0)} ({card.distancePts !== undefined && card.distancePts >= 0 ? `+${card.distancePts}` : card.distancePts})
            </span>
          )}
          tracked {card.enteredAt} · {card.minutesAgo}m
        </span>
        <span className="inline-flex items-center gap-0.5 text-cyan-400/80">
          <Info className="h-2.5 w-2.5" /> theory
        </span>
      </div>

      {/* Expandable Market Theory Box */}
      {expanded && (
        <div className="mt-2 rounded-md border border-cyan-500/25 bg-[#0b121a] p-2 text-[11px] leading-relaxed text-slate-300">
          <div className="font-semibold text-cyan-300 mb-0.5">{card.theoryTitle}</div>
          <p className="text-slate-400">{card.theorySummary}</p>
        </div>
      )}
    </div>
  );
};

export const WritersPanel: React.FC<WritersPanelProps> = ({ snapshot, dragHandleProps }) => {
  const [tab, setTab] = useState<'CALL' | 'PUT' | 'BOTH'>('BOTH');

  const ceTrappedCount = snapshot.callWriters.filter((c) => c.status === 'TRAPPED').length;
  const peTrappedCount = snapshot.putWriters.filter((c) => c.status === 'TRAPPED').length;

  return (
    <section className="terminal-panel flex flex-col overflow-hidden h-full">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2736] bg-[#0e141d] px-3 py-2">
        <div className="flex items-center gap-2">
          <div
            {...dragHandleProps}
            title="Drag to move / swap writer panel"
            className="cursor-grab active:cursor-grabbing rounded p-1 text-slate-500 hover:bg-[#1a2534] hover:text-slate-200"
          >
            <GripHorizontal className="h-3.5 w-3.5" />
          </div>
          <div className="flex items-center gap-1 rounded border border-[#1e2a3a] bg-[#090d12] p-0.5">
            <button
              onClick={() => setTab('CALL')}
              className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wide cursor-pointer ${
                tab === 'CALL'
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              CALL WRITERS
            </button>
            <button
              onClick={() => setTab('PUT')}
              className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wide cursor-pointer ${
                tab === 'PUT'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              PUT WRITERS
            </button>
            <button
              onClick={() => setTab('BOTH')}
              className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wide cursor-pointer ${
                tab === 'BOTH'
                  ? 'bg-[#1f2c3f] text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              BOTH
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Writer Cards */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {(tab === 'CALL' || tab === 'BOTH') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold tracking-wider text-rose-400">CALL WRITERS (Resistance)</span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                aaj: {snapshot.callSummary.entered} aaye ·{' '}
                <span className="text-rose-400">{ceTrappedCount} phanse</span> ·{' '}
                {snapshot.callSummary.exited} nikle
              </span>
            </div>
            <div className="space-y-2">
              {snapshot.callWriters.map((card) => (
                <WriterCardItem key={card.id} card={card} />
              ))}
            </div>
          </div>
        )}

        {(tab === 'PUT' || tab === 'BOTH') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold tracking-wider text-emerald-400">PUT WRITERS (Support)</span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                aaj: {snapshot.putSummary.entered} aaye ·{' '}
                <span className="text-amber-300">{peTrappedCount} phanse</span> ·{' '}
                {snapshot.putSummary.exited} nikle
              </span>
            </div>
            <div className="space-y-2">
              {snapshot.putWriters.map((card) => (
                <WriterCardItem key={card.id} card={card} />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Footer legend */}
      <div className="border-t border-[#1b2736] bg-[#0a0f16] px-3 py-1.5 text-[10px] text-slate-400 flex items-center justify-between">
        <span>Click any card to read market theory &amp; trap logic</span>
        <span className="font-mono text-slate-500">
          {snapshot.callWriters.length + snapshot.putWriters.length} active zones
        </span>
      </div>
    </section>
  );
};
