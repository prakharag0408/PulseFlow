import React, { useState } from 'react';
import { GripHorizontal, Info, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { MarketSnapshot, WriterCard } from '../types/market';

interface WritersPanelProps {
  snapshot: MarketSnapshot;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  tab?: 'CALL' | 'PUT' | 'BOTH';
  onChangeTab?: (tab: 'CALL' | 'PUT' | 'BOTH') => void;
}

const formatPnL = (cr: number): string => {
  const sign = cr >= 0 ? '+' : '−';
  const abs = Math.abs(cr);
  if (abs < 1) {
    return `${sign}${(abs * 100).toFixed(1)}L`;
  }
  return `${sign}${abs.toFixed(2)}Cr`;
};

const fmtLotsK = (k: number): string => {
  if (k >= 100) return `${(k / 100).toFixed(2)}L`;
  return `${k.toFixed(1)}k`;
};

const WriterCardItem: React.FC<{ card: WriterCard; symbolName: string }> = ({ card, symbolName }) => {
  const [expanded, setExpanded] = useState(false);
  const isCE = card.side === 'CE';
  const isLoss = card.pnlCrore < 0;
  const isTrapped = card.status === 'TRAPPED' || card.status === 'TRAPPED · STILL WRITING';
  const isExited = card.status === 'EXITED' || card.status === 'NIKAL GAYA';
  const isExiting = card.status === 'EXITING' || card.status === 'KAM KAR RAHA';

  return (
    <div
      className={`rounded-lg border p-2.5 transition-colors cursor-pointer ${
        isTrapped
          ? 'border-rose-500/50 bg-rose-950/20 hover:bg-rose-950/30'
          : isExited
            ? 'border-[#1b2635] bg-[#0e141c]/80 opacity-85 hover:opacity-100'
            : 'border-[#1f2c3d] bg-[#121923] hover:bg-[#161f2c]'
      }`}
      onClick={() => setExpanded((v) => !v)}
    >
      {/* Top row: Strike + Moneyness + Lifecycle Status pill */}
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
          {isTrapped && (
            <span className="inline-flex items-center gap-1 rounded bg-rose-500/25 border border-rose-500/50 px-1.5 py-px text-[9.5px] font-bold text-rose-200">
              <AlertTriangle className="h-2.5 w-2.5 text-rose-300" />
              {card.status}
            </span>
          )}
          {(card.status === 'STILL WRITING' || card.status === 'AUR LIKH RAHA') && (
            <span className="rounded bg-[#1d2838] px-1.5 py-px text-[9.5px] font-semibold text-slate-200">
              STILL WRITING
            </span>
          )}
          {isExiting && (
            <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-px text-[9.5px] font-semibold text-amber-300">
              EXITING{card.unwindPct ? ` (${card.unwindPct}% gone)` : ''}
            </span>
          )}
          {isExited && (
            <span className="rounded bg-slate-700/50 border border-slate-600/50 px-1.5 py-px text-[9.5px] font-bold text-slate-300">
              EXITED
            </span>
          )}
          {expanded ? (
            <ChevronUp className="h-3 w-3 text-slate-500" />
          ) : (
            <ChevronDown className="h-3 w-3 text-slate-500" />
          )}
        </div>
      </div>

      {/* Metrics row: real OI lots, entry → current option price (no ₹ symbol), and writer P&L */}
      <div className="mt-1.5 font-mono text-[11px] text-slate-300 leading-relaxed tabular-nums">
        <span className="font-semibold text-white">
          {card.addedToday !== false ? '+' : ''}
          {fmtLotsK(card.initialLots)} lots
        </span>
        {!isExited && Math.abs(card.initialLots - card.remainingLots) >= 0.2 && (
          <span className="text-slate-400"> ({fmtLotsK(card.remainingLots)} left now)</span>
        )}{' '}
        @ {card.entryPrice.toFixed(1)} → {card.currentPrice.toFixed(1)} · writer{' '}
        <span className={isLoss ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
          {formatPnL(card.pnlCrore)}
        </span>
      </div>

      {/* Entry/exit timeline + Breakeven buffer */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 font-mono">
        <span>
          {isExited ? (
            <>
              entered {card.enteredAt} ·{' '}
              <span className="text-slate-300">
                exited {card.exitedAt || 'today'} ({card.unwindPct ?? 100}% gone)
              </span>{' '}
              ·{' '}
              <span className={isLoss ? 'text-rose-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                {isLoss ? 'exited in loss' : 'exited in profit'}
              </span>{' '}
              · @{card.currentPrice.toFixed(1)}
            </>
          ) : isExiting ? (
            <>
              entered {card.enteredAt} ·{' '}
              <span className="text-amber-300">
                exiting{card.exitedAt ? ` since ${card.exitedAt}` : ''}
              </span>
              {card.breakeven !== undefined && ` · BE ${card.breakeven.toFixed(0)}`}
            </>
          ) : card.enteredAt === 'carryover' ? (
            <>
              carryover OI
              {card.breakeven !== undefined && (
                <span
                  className={
                    card.distancePts !== undefined && card.distancePts < 0
                      ? 'text-rose-400 font-semibold ml-1.5'
                      : 'text-cyan-300/85 ml-1.5'
                  }
                >
                  · BE {card.breakeven.toFixed(0)}
                </span>
              )}
            </>
          ) : (
            <>
              entered {card.enteredAt} ({symbolName} {card.spotAtEntry.toLocaleString('en-IN')}) ·{' '}
              {card.minutesAgo} min ago
              {card.breakeven !== undefined && (
                <span
                  className={
                    card.distancePts !== undefined && card.distancePts < 0
                      ? 'text-rose-400 font-semibold ml-1.5'
                      : 'text-cyan-300/85 ml-1.5'
                  }
                >
                  · BE {card.breakeven.toFixed(0)}
                </span>
              )}
            </>
          )}
        </span>
        <span className="inline-flex items-center gap-0.5 text-cyan-400/80">
          <Info className="h-2.5 w-2.5" /> theory
        </span>
      </div>

      {expanded && (
        <div className="mt-2 rounded-md border border-cyan-500/25 bg-[#0b121a] p-2 text-[11px] leading-relaxed text-slate-300">
          <div className="font-semibold text-cyan-300 mb-0.5">{card.theoryTitle}</div>
          <p className="text-slate-400">{card.theorySummary}</p>
        </div>
      )}
    </div>
  );
};

export const WritersPanel: React.FC<WritersPanelProps> = ({
  snapshot,
  dragHandleProps,
  tab: controlledTab,
  onChangeTab,
}) => {
  const [localTab, setLocalTab] = useState<'CALL' | 'PUT' | 'BOTH'>('BOTH');
  const tab = controlledTab ?? localTab;
  const setTab = (next: 'CALL' | 'PUT' | 'BOTH') => (onChangeTab ? onChangeTab(next) : setLocalTab(next));

  return (
    <section className="terminal-panel flex flex-col overflow-hidden flex-1 min-h-0">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2736] bg-[#0e141d] px-3 py-2 shrink-0">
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
              <span className="font-bold tracking-wider text-rose-400">CALL WRITERS</span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                today: {snapshot.callSummary.entered} in ·{' '}
                <span className="text-rose-400">{snapshot.callSummary.trapped} trapped</span> ·{' '}
                {snapshot.callSummary.exited} out
              </span>
            </div>
            {snapshot.callWriters.length === 0 ? (
              <div className="rounded border border-[#1a2432] bg-[#0d131c] px-3 py-2 text-[11px] text-slate-500">
                No active call writer buildup right now.
              </div>
            ) : (
              <div className="space-y-2">
                {snapshot.callWriters.map((card) => (
                  <WriterCardItem key={card.id} card={card} symbolName={snapshot.symbol.symbol} />
                ))}
              </div>
            )}
          </div>
        )}

        {(tab === 'PUT' || tab === 'BOTH') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-bold tracking-wider text-emerald-400">PUT WRITERS</span>
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                today: {snapshot.putSummary.entered} in ·{' '}
                <span className="text-amber-300">{snapshot.putSummary.trapped} trapped</span> ·{' '}
                {snapshot.putSummary.exited} out
              </span>
            </div>
            {snapshot.putWriters.length === 0 ? (
              <div className="rounded border border-[#1a2432] bg-[#0d131c] px-3 py-2 text-[11px] text-slate-500">
                No active put writer buildup right now.
              </div>
            ) : (
              <div className="space-y-2">
                {snapshot.putWriters.map((card) => (
                  <WriterCardItem key={card.id} card={card} symbolName={snapshot.symbol.symbol} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer legend */}
      <div className="border-t border-[#1b2736] bg-[#0a0f16] px-3 py-1.5 text-[10px] text-slate-400 flex items-center justify-between shrink-0">
        <span>Click any card to inspect OI delta &amp; breakeven trap details</span>
        <span className="font-mono text-slate-500">
          {snapshot.callWriters.length + snapshot.putWriters.length} zones
        </span>
      </div>
    </section>
  );
};
