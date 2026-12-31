import React from 'react';
import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const GROUPS = [
  {
    title: 'Navigation & Search',
    items: [
      { keys: 'F', desc: 'Toggle Options / Futures mode' },
      { keys: 'Ctrl + K  /  /', desc: 'Search NSE stocks & indices' },
      { keys: 'M  /  Ctrl + M', desc: 'Open MCX Commodities menu' },
      { keys: 'Alt + 1 – 5', desc: 'Switch NIFTY / SENSEX / BANK / FIN / MIDCP' },
      { keys: '↑  ↓  Enter', desc: 'Highlight & select in open dropdowns' },
      { keys: 'Esc', desc: 'Close active menu, drawer, or modal' },
    ],
  },
  {
    title: 'Chart Controls',
    items: [
      { keys: '1 – 5', desc: 'Timeframe (1m, 3m, 5m, 15m, 1h)' },
      { keys: '←  →  ↑  ↓', desc: 'Pan candles left/right & price up/down' },
      { keys: '+  /  −', desc: 'Zoom chart horizontally (time)' },
      { keys: 'Shift + + / −', desc: 'Zoom chart vertically (price)' },
      { keys: 'R', desc: 'Go to Live & reset chart scale' },
      { keys: 'H', desc: 'Toggle DH / DL / PDC levels' },
      { keys: 'P', desc: 'Place Order Baseline (Enter to confirm)' },
    ],
  },
  {
    title: 'Workspace & Modals',
    items: [
      { keys: 'S', desc: 'Swap Chart / Writers dock' },
      { keys: 'W', desc: 'Cycle Writers tab (Both / Call / Put)' },
      { keys: 'O', desc: 'Toggle Option Chain table' },
      { keys: 'G', desc: 'Toggle Greeks & Theta columns' },
      { keys: 'B', desc: 'Collapse / expand Momentum Banner' },
      { keys: 'A', desc: 'Toggle audio alerts on/off' },
      { keys: 'U', desc: 'Refresh live feed immediately' },
      { keys: 'D', desc: 'Open Broker MCP & Data Feeds' },
      { keys: 'T', desc: 'Open TradingView chart' },
      { keys: 'L', desc: 'Toggle Event Log drawer' },
      { keys: 'N', desc: 'Open Patch Notes' },
      { keys: '?', desc: 'Toggle this shortcuts guide' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-[#2b3a4f] bg-[#10161f] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1e2a3a] bg-[#0c121a] px-4 py-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-bold text-white">Keyboard Shortcuts</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close shortcuts"
            className="rounded p-1 text-slate-400 hover:bg-[#1a2534] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 max-h-[70vh] overflow-y-auto">
          {GROUPS.map((g, idx) => (
            <div
              key={g.title}
              className={`rounded-lg border border-[#1e2a3a] bg-[#0b1017] p-3 ${
                idx === 2 ? 'sm:col-span-2' : ''
              }`}
            >
              <div className="mb-2 text-[10px] font-bold tracking-wider uppercase text-emerald-400">
                {g.title}
              </div>
              <div className={`grid gap-1.5 ${idx === 2 ? 'sm:grid-cols-2 gap-x-5' : ''}`}>
                {g.items.map((item) => (
                  <div key={item.keys} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-300">{item.desc}</span>
                    <kbd className="shrink-0 rounded border border-[#2b3a4f] bg-[#131b26] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-cyan-200">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
