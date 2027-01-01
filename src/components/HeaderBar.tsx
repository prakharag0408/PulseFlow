import React, { useState, useEffect, useRef } from 'react';
import {
  Bell,
  BellOff,
  Cable,
  ChevronDown,
  Download,
  ExternalLink,
  Keyboard,
  ScrollText,
  Search,
  TrendingUp,
} from 'lucide-react';
import { DataSourceMode, MarketMode, MarketSnapshot } from '../types/market';
import { MCX_COMMODITIES, PRIMARY_TABS, SYMBOLS } from '../data/symbols';
import { getMarketSessionStatus } from '../utils/marketHours';

interface HeaderBarProps {
  snapshot: MarketSnapshot;
  activeSymbol: string;
  onSelectSymbol: (sym: string) => void;
  marketMode: MarketMode;
  onChangeMarketMode: (mode: MarketMode) => void;
  futuresContract: string;
  onSelectFuturesContract: (contractId: string) => void;
  sourceMode: DataSourceMode;
  backendOnline: boolean;
  alertsOn: boolean;
  onToggleAlerts: () => void;
  onOpenLog: () => void;
  onOpenDataSource: () => void;
  onOpenTradingView: () => void;
  onOpenPatchNotes: () => void;
  onOpenShortcuts?: () => void;
  stockOpenTrigger?: number;
  mcxOpenTrigger?: number;
  logCount: number;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  snapshot,
  activeSymbol,
  onSelectSymbol,
  marketMode,
  onChangeMarketMode,
  futuresContract,
  onSelectFuturesContract,
  sourceMode,
  backendOnline,
  alertsOn,
  onToggleAlerts,
  onOpenLog,
  onOpenDataSource,
  onOpenTradingView,
  onOpenPatchNotes,
  onOpenShortcuts,
  stockOpenTrigger = 0,
  mcxOpenTrigger = 0,
  logCount,
}) => {
  const [clock, setClock] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mcxOpen, setMcxOpen] = useState(false);
  const [futExpOpen, setFutExpOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [stockHi, setStockHi] = useState(0);
  const [mcxHi, setMcxHi] = useState(0);
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    latestVersion: string;
    updateAvailable: boolean;
    notes?: string;
    downloadUrl?: string;
  } | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updatingPct, setUpdatingPct] = useState<number | null>(null);
  const [fnoStocks, setFnoStocks] = useState<Array<{ symbol: string; displayName: string; exchange: 'NSE'; lotSize: number; category: 'INDEX' | 'STOCK' }>>([]);
  const [bannedSymbols, setBannedSymbols] = useState<Set<string>>(new Set());
  const [banDate, setBanDate] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const mcxRef = useRef<HTMLDivElement>(null);
  const futExpRef = useRef<HTMLDivElement>(null);
  const pollerRef = useRef<number | null>(null);

  useEffect(() => {
    const loadCatalog = async () => {
      try {
        const res = await fetch('/api/fno/catalog');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data?.items)) setFnoStocks(data.items);
        if (Array.isArray(data?.banned)) setBannedSymbols(new Set(data.banned.map((s: string) => s.toUpperCase())));
        if (data?.tradeDate) setBanDate(data.tradeDate);
      } catch {
        // fallback to built-in SYMBOLS list
      }
    };
    void loadCatalog();
    // Auto-refresh F&O stocks, bans & lot sizes every 5 minutes without requiring an app update
    const catTimer = window.setInterval(() => void loadCatalog(), 5 * 60 * 1000);
    return () => {
      window.clearInterval(catTimer);
      if (pollerRef.current != null) window.clearInterval(pollerRef.current);
    };
  }, []);

  const checkUpdates = async (manual = false) => {
    setCheckingUpdate(true);
    try {
      const r = await fetch('/api/updates/check');
      const data = await r.json();
      if (data?.ok) {
        setUpdateInfo(data);
        if (manual && !data.updateAvailable) {
          alert(`PulseFlow v${data.currentVersion} is up to date.`);
        }
      }
    } catch {
      if (manual) alert('Could not reach update server.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    void checkUpdates(false);
    // Re-check GitHub Releases automatically every 2 minutes while the app is open
    const id = setInterval(() => void checkUpdates(false), 2 * 60 * 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const update = () => {
      setClock(
        new Date().toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour12: false,
        })
      );
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (stockOpenTrigger > 0) {
      setMcxOpen(false);
      setFutExpOpen(false);
      setPickerOpen(true);
      setStockHi(0);
    }
  }, [stockOpenTrigger]);

  useEffect(() => {
    if (mcxOpenTrigger > 0) {
      setPickerOpen(false);
      setFutExpOpen(false);
      setMcxOpen(true);
      setMcxHi(0);
    }
  }, [mcxOpenTrigger]);

  useEffect(() => {
    if (marketMode !== 'FUTURES') setFutExpOpen(false);
  }, [marketMode]);

  useEffect(() => {
    if (!pickerOpen && !mcxOpen && !futExpOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPickerOpen(false);
        setMcxOpen(false);
        setFutExpOpen(false);
      } else if (mcxOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setMcxHi((i) => Math.min(MCX_COMMODITIES.length - 1, i + 1));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setMcxHi((i) => Math.max(0, i - 1));
        } else if (e.key === 'Enter' && MCX_COMMODITIES[mcxHi]) {
          e.preventDefault();
          e.stopImmediatePropagation();
          onSelectSymbol(MCX_COMMODITIES[mcxHi].symbol);
          setMcxOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pickerOpen, mcxOpen, futExpOpen, mcxHi, onSelectSymbol]);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
      if (mcxRef.current && !mcxRef.current.contains(e.target as Node)) {
        setMcxOpen(false);
      }
      if (futExpRef.current && !futExpRef.current.contains(e.target as Node)) {
        setFutExpOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  // Merge built-in symbols with ALL 220+ live NSE F&O stocks from /api/fno/catalog
  const mergedSymbols = React.useMemo(() => {
    const map = new Map<string, { symbol: string; displayName: string; exchange: string; lotSize: number; basePrice?: number }>();
    for (const s of SYMBOLS) {
      map.set(s.symbol, { symbol: s.symbol, displayName: s.displayName, exchange: s.exchange, lotSize: s.lotSize, basePrice: s.basePrice });
    }
    for (const f of fnoStocks) {
      const existing = map.get(f.symbol);
      map.set(f.symbol, {
        symbol: f.symbol,
        displayName: f.displayName,
        exchange: f.exchange,
        lotSize: f.lotSize,
        basePrice: existing?.basePrice,
      });
    }
    return [...map.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
  }, [fnoStocks]);

  const filteredSymbols = mergedSymbols.filter(
    (s) =>
      s.symbol.toLowerCase().includes(query.toLowerCase()) ||
      s.displayName.toLowerCase().includes(query.toLowerCase())
  );

  const isMcxActive = MCX_COMMODITIES.some((c) => c.symbol === activeSymbol.toUpperCase());
  const isActiveBanned = bannedSymbols.has(activeSymbol.toUpperCase());
  const mcxSession = getMarketSessionStatus('MCX');

  const isPos = snapshot.change >= 0;
  const session = getMarketSessionStatus(snapshot.symbol.exchange);

  return (
    <header className="sticky top-0 z-30 border-b border-[#1e2a3a] bg-[#0b1017]/95 backdrop-blur-md">
      {/* Row 1: Primary brand, symbol tabs, live spot & status pills */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Logo */}
          <div className="flex items-center gap-2 pr-1">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-gradient-to-br from-emerald-500 to-cyan-500 text-xs font-extrabold text-[#06120e] shadow-sm shadow-emerald-500/20">
              PF
            </div>
            <div className="leading-tight">
              <div className="text-sm font-bold tracking-tight text-white">PulseFlow</div>
            </div>
          </div>

          {/* Primary index switcher pills */}
          <nav className="flex flex-wrap items-center gap-1 rounded-md border border-[#1e2a3a] bg-[#0f151e] p-0.5 max-w-full">
            {PRIMARY_TABS.map((sym) => {
              const active = activeSymbol === sym;
              return (
                <button
                  key={sym}
                  onClick={() => onSelectSymbol(sym)}
                  className={`rounded px-2.5 py-1 text-[11px] font-semibold tracking-wide transition-colors cursor-pointer ${
                    active
                      ? 'bg-amber-400 text-[#0c1118] shadow-sm'
                      : 'text-slate-400 hover:bg-[#18212e] hover:text-slate-200'
                  }`}
                >
                  {sym}
                </button>
              );
            })}

            {/* Searchable Stocks & Indices dropdown */}
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setPickerOpen((v) => !v)}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  !PRIMARY_TABS.includes(activeSymbol) && !isMcxActive
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-300 hover:bg-[#18212e]'
                }`}
              >
                <Search className="h-3 w-3" />
                <span className="hidden sm:inline">
                  {PRIMARY_TABS.includes(activeSymbol) || isMcxActive ? 'STOCKS' : activeSymbol}
                </span>
                <ChevronDown className="h-3 w-3" />
              </button>

              {pickerOpen && (
                <div className="absolute left-0 top-full mt-1.5 w-72 rounded-lg border border-[#2b3a4f] bg-[#10161f] p-2 shadow-2xl z-50">
                  <div className="relative mb-2">
                    <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      autoFocus
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        setStockHi(0);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setStockHi((i) => Math.min(Math.max(0, filteredSymbols.length - 1), i + 1));
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setStockHi((i) => Math.max(0, i - 1));
                        } else if (e.key === 'Enter' && filteredSymbols[stockHi]) {
                          e.preventDefault();
                          onSelectSymbol(filteredSymbols[stockHi].symbol);
                          setPickerOpen(false);
                          setQuery('');
                        }
                      }}
                      placeholder="Search NIFTY, SENSEX, RELIANCE... (↑↓ Enter)"
                      className="w-full rounded-md border border-[#223042] bg-[#0a0f16] py-1.5 pl-8 pr-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-0.5">
                    {filteredSymbols.map((s, idx) => {
                      const banned = bannedSymbols.has(s.symbol.toUpperCase());
                      return (
                        <button
                          key={s.symbol}
                          onMouseEnter={() => setStockHi(idx)}
                          onClick={() => {
                            onSelectSymbol(s.symbol);
                            setPickerOpen(false);
                            setQuery('');
                          }}
                          className={`flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                            idx === stockHi
                              ? 'bg-emerald-500/25 text-white ring-1 ring-emerald-500/40'
                              : s.symbol === activeSymbol
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'text-slate-300 hover:bg-[#18212e]'
                          }`}
                        >
                          <div className="min-w-0 pr-2">
                            <div className="flex items-center gap-1.5 font-semibold">
                              <span>{s.symbol}</span>
                              {banned && (
                                <span className="rounded bg-rose-500/20 border border-rose-500/45 px-1 py-px text-[8.5px] font-bold text-rose-300">
                                  F&amp;O BAN
                                </span>
                              )}
                            </div>
                            <div className="truncate text-[10px] text-slate-400">
                              {s.displayName} · {s.exchange}
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-mono tabular-nums">
                            <div className="text-[10px] text-slate-400">lot {s.lotSize}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* MCX Commodities dropdown (live INR MCX via active Broker MCP / Dhan) */}
            <div className="relative" ref={mcxRef}>
              <button
                onClick={() => setMcxOpen((v) => !v)}
                title={`MCX Commodities · ${mcxSession.hoursLabel}`}
                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  isMcxActive
                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                    : 'text-amber-300/85 hover:bg-[#18212e] hover:text-amber-200'
                }`}
              >
                <span>{isMcxActive ? activeSymbol : 'MCX'}</span>
                <ChevronDown className="h-3 w-3" />
              </button>

              {mcxOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-64 rounded-lg border border-amber-500/35 bg-[#10161f] p-2 shadow-2xl z-50">
                  <div className="mb-1.5 flex items-center justify-between px-1 text-[10px]">
                    <span className="font-bold tracking-wider text-amber-300">MCX COMMODITIES</span>
                    <span className={mcxSession.isOpen ? 'text-emerald-400' : 'text-slate-500'}>
                      {mcxSession.isOpen ? 'live · 09:00–23:30' : 'closed'}
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-0.5">
                    {MCX_COMMODITIES.map((c, idx) => (
                      <button
                        key={c.symbol}
                        onMouseEnter={() => setMcxHi(idx)}
                        onClick={() => {
                          onSelectSymbol(c.symbol);
                          setMcxOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                          idx === mcxHi
                            ? 'bg-amber-500/30 text-white ring-1 ring-amber-400/45'
                            : c.symbol === activeSymbol
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'text-slate-300 hover:bg-[#18212e]'
                        }`}
                      >
                        <div>
                          <div className="font-semibold">{c.symbol}</div>
                          <div className="text-[10px] text-slate-400">{c.displayName}</div>
                        </div>
                        <div className="text-right font-mono text-[9.5px] text-slate-400">
                          <div>{c.symbol === 'COPPER' || c.symbol === 'ZINC' ? 'FUT' : 'FUT+OPT'}</div>
                          <div>lot {c.lotSize}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </nav>

          {/* Options / Futures Mode Switcher Tab (to the right of NIFTY / SENSEX / STOCKS / MCX) */}
          <div
            role="tablist"
            aria-label="Market segment"
            className="flex items-center rounded-md border border-[#1e2a3a] bg-[#0f151e] p-0.5"
          >
            {(['OPTIONS', 'FUTURES'] as const).map((mode) => {
              const active = marketMode === mode;
              return (
                <button
                  key={mode}
                  role="tab"
                  aria-selected={active}
                  onClick={() => onChangeMarketMode(mode)}
                  title={mode === 'FUTURES' ? 'Switch to Futures & Order Flow (F)' : 'Switch to Options & OI Chain (F)'}
                  className={`rounded px-2.5 py-1 text-[10.5px] font-bold tracking-wider transition-colors cursor-pointer ${
                    active
                      ? mode === 'FUTURES'
                        ? 'bg-cyan-500 text-[#061217] shadow-sm'
                        : 'bg-emerald-500 text-[#06120e] shadow-sm'
                      : 'text-slate-400 hover:bg-[#18212e] hover:text-slate-200'
                  }`}
                >
                  {mode}
                </button>
              );
            })}
          </div>

          {/* Futures Expiry Selector (only in Futures mode) */}
          {marketMode === 'FUTURES' && (
            <div className="relative" ref={futExpRef}>
              <button
                type="button"
                onClick={() => setFutExpOpen((v) => !v)}
                title="Select Futures contract expiry"
                className="inline-flex items-center gap-1 rounded border border-cyan-500/45 bg-cyan-500/15 px-2 py-1 font-mono text-[10.5px] font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
              >
                <span>{snapshot.futuresFlow?.contractLabel || 'FUT EXPIRY'}</span>
                <ChevronDown className="h-3 w-3 text-cyan-300" />
              </button>

              {futExpOpen && (
                <div className="absolute left-0 top-full mt-1.5 w-60 rounded-lg border border-cyan-500/40 bg-[#10161f] p-1.5 shadow-2xl z-50">
                  <div className="px-2 py-1 text-[9.5px] font-bold tracking-wider text-cyan-300 uppercase">
                    Futures Expiry Contracts
                  </div>
                  {(snapshot.futuresFlow?.availableContracts || []).length === 0 ? (
                    <div className="px-2 py-2 text-[10.5px] font-mono text-slate-500">
                      Loading active contracts...
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {(() => {
                        const avail = snapshot.futuresFlow?.availableContracts || [];
                        const hasSelected =
                          Boolean(futuresContract) &&
                          avail.some((a) => a.id.toUpperCase() === futuresContract.toUpperCase());
                        const activeId = (
                          hasSelected ? futuresContract : snapshot.futuresFlow?.contractId || ''
                        ).toUpperCase();
                        return avail.map((c) => {
                          const isSelected = activeId === c.id.toUpperCase();
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                onSelectFuturesContract(c.id);
                                setFutExpOpen(false);
                              }}
                              className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left font-mono text-[10.5px] transition-colors cursor-pointer ${
                                isSelected
                                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                                  : 'text-slate-300 hover:bg-[#18212e]'
                              }`}
                            >
                              <div>
                                <div className="flex items-center gap-1.5 font-bold">
                                  <span>{c.label}</span>
                                  {c.tier && (
                                    <span className="rounded bg-[#1a2534] px-1 py-px text-[8px] text-cyan-300">
                                      {c.tier}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[9px] text-slate-400">
                                  OI {c.oi >= 100000 ? `${(c.oi / 100000).toFixed(1)}L` : c.oi >= 1000 ? `${(c.oi / 1000).toFixed(1)}k` : c.oi}
                                </div>
                              </div>
                              <span className="font-semibold text-white tabular-nums">
                                {c.lastPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </button>
                          );
                        });
                      })()}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Live Spot / Futures Price */}
          <div className="flex items-baseline gap-2 pl-1">
            <span className="font-mono text-lg sm:text-xl font-bold tracking-tight text-white tabular-nums">
              {snapshot.spot > 0
                ? snapshot.spot.toLocaleString('en-IN', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })
                : '—'}
            </span>
            {snapshot.spot > 0 && (
              <span
                className={`font-mono text-xs font-medium tabular-nums ${
                  isPos ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {isPos ? '+' : ''}
                {snapshot.change.toFixed(2)} ({isPos ? '+' : ''}
                {snapshot.changePct.toFixed(2)}%)
              </span>
            )}
          </div>
        </div>

        {/* Status pills matching DT Flow */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium tabular-nums ${
              sourceMode === 'sim'
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                : session.isOpen
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-600/40 bg-[#11161f] text-slate-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                sourceMode === 'sim'
                  ? 'bg-amber-400 animate-live-dot'
                  : session.isOpen
                    ? 'bg-emerald-400 animate-live-dot'
                    : 'bg-slate-500'
              }`}
            />
            {sourceMode === 'sim'
              ? `replay sim · ${snapshot.refreshSeconds}s`
              : session.isOpen
                ? `chain live · ${Math.max(10, Math.round(snapshot.refreshSeconds * 2.5))}s`
                : 'frozen · EOD'}
          </span>
          {isActiveBanned && (
            <span
              title={`NSE F&O Ban active for ${activeSymbol}${banDate ? ` (${banDate})` : ''} — fresh F&O positions are barred; only squaring off is allowed.`}
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/55 bg-rose-500/20 px-2.5 py-0.5 text-[10.5px] font-bold text-rose-200"
            >
              ⛔ F&amp;O BAN
            </span>
          )}
          <span
            title={`${session.exchange} session: ${session.hoursLabel}`}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
              session.isOpen
                ? 'border-emerald-500/25 bg-[#0f171d] text-emerald-300'
                : 'border-slate-600/40 bg-[#11161f] text-slate-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                session.isOpen ? 'bg-emerald-400' : 'bg-slate-500'
              }`}
            />
            {session.label}
          </span>
          <span className="hidden md:inline-flex items-center rounded-full border border-[#223042] bg-[#10161f] px-2.5 py-0.5 text-slate-300">
            expiry {snapshot.symbol.expiryLabel}
          </span>
          <span className="hidden lg:inline-flex items-center rounded-full border border-[#223042] bg-[#10161f] px-2.5 py-0.5 text-slate-400">
            history ok · {snapshot.historySessions} sessions
          </span>
        </div>
      </div>

      {/* Row 2: IST Clock, Alerts, Log, Data Sources (NSE MCP / Dhan), Connect TradingView */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#16202e] bg-[#0a0f16] px-3 py-1.5 text-[11px] sm:px-4">
        <div className="flex items-center gap-2">
          <span className="font-mono text-slate-400 tabular-nums">{clock || '10:21:50'} IST</span>
          <button
            onClick={onToggleAlerts}
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
              alertsOn
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-[#243244] bg-[#121923] text-slate-400 hover:text-slate-200'
            }`}
          >
            {alertsOn ? <Bell className="h-3 w-3" /> : <BellOff className="h-3 w-3" />}
            {alertsOn ? 'alerts on' : 'alerts off'}
          </button>
          <button
            onClick={onOpenLog}
            className="inline-flex items-center gap-1 rounded border border-[#243244] bg-[#121923] px-2 py-0.5 text-slate-300 hover:bg-[#1a2433] cursor-pointer"
          >
            <ScrollText className="h-3 w-3 text-slate-400" />
            log
            <span className="rounded bg-[#1e2a3a] px-1 font-mono text-[10px] text-slate-300 tabular-nums">
              {logCount}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Data Source Selector button: NSE India MCP / Dhan Data API */}
          <button
            onClick={onOpenDataSource}
            className="inline-flex items-center gap-1.5 rounded border border-cyan-500/35 bg-cyan-500/10 px-2.5 py-0.5 font-medium text-cyan-200 hover:bg-cyan-500/20 transition-colors cursor-pointer"
          >
            <Cable className="h-3 w-3 text-cyan-400" />
            <span>
              {sourceMode === 'kite'
                ? 'Kite MCP (Live)'
                : sourceMode === 'nse-mcp'
                  ? 'NSE India MCP'
                  : sourceMode === 'dhan'
                    ? 'Dhan Data API'
                    : 'Replay Sim'}
            </span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                backendOnline ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
              title={backendOnline ? 'Bridge server online' : 'Local browser mode'}
            />
          </button>

          {/* In-App Update Button (glows bright emerald when new version is available) */}
          <button
            disabled={updatingPct !== null}
            onClick={async () => {
              if (updateInfo?.updateAvailable) {
                setUpdatingPct(1);
                if (pollerRef.current != null) window.clearInterval(pollerRef.current);
                pollerRef.current = window.setInterval(async () => {
                  try {
                    const pr = await fetch('/api/updates/progress');
                    const pd = await pr.json();
                    if (typeof pd?.progress === 'number') setUpdatingPct(pd.progress);
                    if (pd?.status === 'error') {
                      if (pollerRef.current != null) window.clearInterval(pollerRef.current);
                      pollerRef.current = null;
                      setUpdatingPct(null);
                      alert(`Update failed: ${pd.error || 'Unknown error'}`);
                    }
                  } catch {
                    if (pollerRef.current != null) window.clearInterval(pollerRef.current);
                    pollerRef.current = null;
                  }
                }, 400);
                try {
                  const res = await fetch('/api/updates/install', { method: 'POST' });
                  if (!res.ok) {
                    if (pollerRef.current != null) window.clearInterval(pollerRef.current);
                    pollerRef.current = null;
                    setUpdatingPct(null);
                    alert('Could not start update installer.');
                  }
                } catch {
                  // Expected once app exits to launch installer
                }
              } else {
                await checkUpdates(true);
              }
            }}
            title={
              updateInfo?.updateAvailable
                ? `New version v${updateInfo.latestVersion} available: ${updateInfo.notes || ''}`
                : 'Up to date — click to check for PulseFlow updates'
            }
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold transition-all cursor-pointer ${
              updatingPct !== null
                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.6)]'
                : updateInfo?.updateAvailable
                  ? 'border-emerald-400 bg-emerald-500/25 text-emerald-100 shadow-[0_0_16px_rgba(16,185,129,0.85)] ring-1 ring-emerald-400/70 animate-pulse hover:bg-emerald-500/35'
                  : 'border-[#243244] bg-[#121923] text-slate-300 hover:text-white'
            }`}
          >
            {updateInfo?.updateAvailable && updatingPct === null && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300 shadow-[0_0_6px_#6ee7b7]" />
            )}
            <Download className="h-3 w-3" />
            {updatingPct !== null
              ? updatingPct >= 100
                ? 'Installing...'
                : `Updating ${updatingPct}%`
              : checkingUpdate
                ? 'Checking...'
                : updateInfo?.updateAvailable
                  ? `Update v${updateInfo.latestVersion}`
                  : `v${updateInfo?.currentVersion || '2.2.1'}`}
          </button>
          <button
            onClick={onOpenPatchNotes}
            title="View What's New / Patch Notes (N)"
            className="hidden sm:inline-flex items-center rounded border border-[#243244] bg-[#121923] px-2 py-0.5 text-[10.5px] text-slate-300 hover:text-emerald-300 cursor-pointer"
          >
            Notes
          </button>
          {onOpenShortcuts && (
            <button
              onClick={onOpenShortcuts}
              title="Keyboard Shortcuts (?)"
              className="hidden sm:inline-flex items-center gap-1 rounded border border-[#243244] bg-[#121923] px-1.5 py-0.5 text-[10.5px] text-slate-300 hover:text-cyan-300 cursor-pointer"
            >
              <Keyboard className="h-3 w-3" />
              <span>?</span>
            </button>
          )}

          {/* Connect to TradingView button */}
          <button
            onClick={onOpenTradingView}
            className="inline-flex items-center gap-1.5 rounded border border-[#2b3a4f] bg-[#131b26] px-2.5 py-0.5 font-semibold text-white hover:border-blue-400/60 hover:bg-blue-500/15 transition-colors cursor-pointer"
          >
            <TrendingUp className="h-3 w-3 text-blue-400" />
            <span>TradingView</span>
            <ExternalLink className="h-2.5 w-2.5 text-slate-400" />
          </button>
        </div>
      </div>
    </header>
  );
};
