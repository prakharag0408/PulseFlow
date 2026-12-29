import React from 'react';
import { Trash2, X } from 'lucide-react';
import { EventLogEntry } from '../types/market';

interface LogDrawerProps {
  open: boolean;
  logs: EventLogEntry[];
  onClose: () => void;
  onClear: () => void;
}

export const LogDrawer: React.FC<LogDrawerProps> = ({ open, logs, onClose, onClear }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-[#2b3a4f] bg-[#0d131c] shadow-2xl">
      <div className="flex items-center justify-between border-b border-[#1e2a3a] px-4 py-3">
        <h3 className="text-xs font-bold tracking-wider text-white">
          LIVE ORDER &amp; MOMENTUM LOG ({logs.length})
        </h3>
        <div className="flex items-center gap-1.5">
          <button
            onClick={onClear}
            className="inline-flex items-center gap-1 rounded border border-[#243244] px-2 py-1 text-[10px] text-slate-300 hover:bg-[#18212e] cursor-pointer"
          >
            <Trash2 className="h-3 w-3" /> Clear
          </button>
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-[#18212e] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-1.5 font-mono text-[11px]">
        {logs.length === 0 ? (
          <div className="py-10 text-center text-slate-500">No events logged yet.</div>
        ) : (
          logs.map((entry) => (
            <div
              key={entry.id}
              className="rounded border border-[#1b2736] bg-[#101722] px-2.5 py-2"
            >
              <div className="flex items-center justify-between text-[10px] text-slate-400 mb-0.5">
                <span
                  className={
                    entry.side === 'BULL'
                      ? 'text-emerald-400 font-bold'
                      : entry.side === 'BEAR'
                        ? 'text-rose-400 font-bold'
                        : 'text-cyan-400 font-bold'
                  }
                >
                  {entry.type}
                </span>
                <span>{entry.time}</span>
              </div>
              <div className="text-slate-200 leading-snug">{entry.message}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
