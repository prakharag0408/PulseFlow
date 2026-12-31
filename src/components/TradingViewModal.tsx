import React, { useEffect, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { SymbolInfo } from '../types/market';

interface TradingViewModalProps {
  open: boolean;
  symbol: SymbolInfo;
  onClose: () => void;
}

export const TradingViewModal: React.FC<TradingViewModalProps> = ({
  open,
  symbol,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !containerRef.current) return;
    containerRef.current.innerHTML = '';

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol: symbol.tvSymbol,
      interval: '5',
      timezone: 'Asia/Kolkata',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#0c1118',
      gridColor: 'rgba(148, 163, 184, 0.08)',
      allow_symbol_change: true,
      calendar: false,
      support_host: 'https://www.tradingview.com',
    });

    const wrapper = document.createElement('div');
    wrapper.className = 'tradingview-widget-container__widget h-full w-full';
    containerRef.current.appendChild(wrapper);
    containerRef.current.appendChild(script);
  }, [open, symbol.tvSymbol, symbol.displayName]);

  if (!open) return null;

  const tvUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(symbol.tvSymbol)}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex h-[82vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[#2b3a4f] bg-[#0c1118] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1e2a3a] bg-[#10161f] px-4 py-2.5">
          <div>
            <h3 className="text-sm font-bold text-white">
              TradingView Advanced Chart · {symbol.displayName} ({symbol.tvSymbol})
            </h3>
            <p className="text-[11px] text-slate-400">
              Live TradingView connection — switch symbols or open full screen in TradingView
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={tvUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
            >
              Open in TradingView
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              onClick={onClose}
              className="rounded-md border border-[#2b3a4f] bg-[#18212e] p-1.5 text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div ref={containerRef} className="tradingview-widget-container flex-1 w-full bg-[#0c1118]" />
      </div>
    </div>
  );
};
