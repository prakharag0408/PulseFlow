import React, { useState, useRef, useEffect, useCallback } from 'react';
import { ArrowLeftRight, Table2, Maximize2, ChevronUp, ChevronDown } from 'lucide-react';
import { DataSourceMode, MarketMode, Timeframe } from './types/market';
import { useMarketFeed } from './hooks/useMarketFeed';
import { HeaderBar } from './components/HeaderBar';
import { MomentumBanner } from './components/MomentumBanner';
import { FuturesBanner } from './components/FuturesBanner';
import { InteractiveChart } from './components/InteractiveChart';
import { TrendMeterPanel } from './components/TrendMeterPanel';
import { WritersPanel } from './components/WritersPanel';
import { FuturesOrderFlowPanel } from './components/FuturesOrderFlowPanel';
import { OptionChainTable } from './components/OptionChainTable';
import { TradingViewModal } from './components/TradingViewModal';
import { DataSourceModal } from './components/DataSourceModal';
import { LogDrawer } from './components/LogDrawer';
import { PatchNotesModal } from './components/PatchNotesModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { PRIMARY_TABS } from './data/symbols';

const loadNum = (key: string, fallback: number, min: number, max: number) => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  } catch {
    return fallback;
  }
};

export default function App() {
  const [activeSymbol, setActiveSymbol] = useState('NIFTY');
  const [marketMode, setMarketMode] = useState<MarketMode>('OPTIONS');
  const [futuresContract, setFuturesContract] = useState('');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');

  const handleSelectSymbol = useCallback((sym: string) => {
    setActiveSymbol(sym);
    setFuturesContract('');
  }, []);
  const [sourceMode, setSourceMode] = useState<DataSourceMode>('kite');
  const [refreshSec, setRefreshSec] = useState(2);
  const [alertsOn, setAlertsOn] = useState(false);

  const [showLog, setShowLog] = useState(false);
  const [showDataSource, setShowDataSource] = useState(false);
  const [showTradingView, setShowTradingView] = useState(false);
  const [showChain, setShowChain] = useState(true);
  const [bannerCollapsed, setBannerCollapsed] = useState(false);
  const [showPatchNotes, setShowPatchNotes] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [stockOpenTrigger, setStockOpenTrigger] = useState(0);
  const [mcxOpenTrigger, setMcxOpenTrigger] = useState(0);
  const [showGreeks, setShowGreeks] = useState(true);
  const [writerTab, setWriterTab] = useState<'CALL' | 'PUT' | 'BOTH'>('BOTH');
  const [appVersion, setAppVersion] = useState('2.0.0');
  const [prevVersion, setPrevVersion] = useState<string | null>(null);

  // Auto-show "What's New" patch notes popup on first launch after an update
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/updates/check');
        const data = await res.json();
        const curr = String(data?.currentVersion || '1.4.0');
        setAppVersion(curr);
        const lastSeen = localStorage.getItem('pulseflow-last-seen-version');
        if (!lastSeen || lastSeen !== curr) {
          setPrevVersion(lastSeen);
          setShowPatchNotes(true);
        }
      } catch {
        // ignore offline check
      }
    })();
  }, []);

  const dismissPatchNotes = useCallback(() => {
    try {
      localStorage.setItem('pulseflow-last-seen-version', appVersion);
    } catch {
      // ignore
    }
    setShowPatchNotes(false);
  }, [appVersion]);

  const closeDataSource = useCallback(() => setShowDataSource(false), []);

  // Persisted dock order, horizontal split %, chart row height & option chain height
  const [writersOnLeft, setWritersOnLeft] = useState(() => {
    try {
      return localStorage.getItem('pulseflow-dock') === 'writers-left';
    } catch {
      return false;
    }
  });
  const [splitPct, setSplitPct] = useState(() => loadNum('pulseflow-split', 66, 28, 78));
  const [chartRowHeight, setChartRowHeight] = useState(() =>
    loadNum('pulseflow-chart-h', 660, 420, 1300)
  );
  const [chainHeight, setChainHeight] = useState(() =>
    loadNum('pulseflow-chain-h', 420, 200, 1000)
  );

  const [dockDragging, setDockDragging] = useState<'chart' | 'writers' | null>(null);
  const [hoverZone, setHoverZone] = useState<'left' | 'right' | null>(null);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const activeResizeRef = useRef<{
    kind: 'NONE' | 'SPLIT_X' | 'CHART_H' | 'CHAIN_H';
    startY: number;
    startVal: number;
  }>({ kind: 'NONE', startY: 0, startVal: 0 });

  useEffect(() => {
    try {
      localStorage.setItem('pulseflow-dock', writersOnLeft ? 'writers-left' : 'chart-left');
      localStorage.setItem('pulseflow-split', String(Math.round(splitPct)));
      localStorage.setItem('pulseflow-chart-h', String(Math.round(chartRowHeight)));
      localStorage.setItem('pulseflow-chain-h', String(Math.round(chainHeight)));
    } catch {
      // ignore
    }
  }, [writersOnLeft, splitPct, chartRowHeight, chainHeight]);

  // Unified smooth mouse resize handlers for ALL window dividers
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = activeResizeRef.current;
      if (r.kind === 'NONE') return;

      if (r.kind === 'SPLIT_X' && splitContainerRef.current) {
        const rect = splitContainerRef.current.getBoundingClientRect();
        const pct = ((e.clientX - rect.left) / rect.width) * 100;
        setSplitPct(Math.max(28, Math.min(78, pct)));
      } else if (r.kind === 'CHART_H') {
        const next = r.startVal + (e.clientY - r.startY);
        setChartRowHeight(Math.max(380, Math.min(1200, next)));
      } else if (r.kind === 'CHAIN_H') {
        const next = r.startVal + (e.clientY - r.startY);
        setChainHeight(Math.max(200, Math.min(1000, next)));
      }
    };
    const onUp = () => {
      activeResizeRef.current.kind = 'NONE';
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const beginResize = (kind: 'SPLIT_X' | 'CHART_H' | 'CHAIN_H', e: React.MouseEvent, startVal: number) => {
    e.preventDefault();
    activeResizeRef.current = { kind, startY: e.clientY, startVal };
    document.body.style.cursor = kind === 'SPLIT_X' ? 'col-resize' : 'ns-resize';
    document.body.style.userSelect = 'none';
  };

  const {
    snapshot,
    backendOnline,
    dhanStatus,
    logs,
    addBaseline,
    toggleBaselineState,
    saveDhanConfig,
    testDhanConnection,
    renewDhanToken,
    refreshLive,
    clearLogs,
  } = useMarketFeed(activeSymbol, timeframe, sourceMode, refreshSec, alertsOn, marketMode, futuresContract);

  const anyModalOpen = showShortcuts || showPatchNotes || showTradingView || showDataSource || showLog;

  // Comprehensive global keyboard shortcuts across the entire terminal (placed after useMarketFeed so refreshLive is initialized)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'Escape') {
        if (showShortcuts) return setShowShortcuts(false);
        if (showPatchNotes) return dismissPatchNotes();
        if (showTradingView) return setShowTradingView(false);
        if (showDataSource) return closeDataSource();
        if (showLog) return setShowLog(false);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setStockOpenTrigger((n) => n + 1);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        setMcxOpenTrigger((n) => n + 1);
        return;
      }
      if (anyModalOpen || inInput || e.ctrlKey || e.metaKey) return;
      if (e.altKey && ['1', '2', '3', '4', '5'].includes(e.key)) {
        e.preventDefault();
        const tab = PRIMARY_TABS[Number(e.key) - 1];
        if (tab) handleSelectSymbol(tab);
        return;
      }
      if (e.altKey) return;

      const k = e.key.toLowerCase();
      if (e.key === '/') {
        e.preventDefault();
        setStockOpenTrigger((n) => n + 1);
      } else if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if (k === 'm') setMcxOpenTrigger((n) => n + 1);
      else if (k === 'f') setMarketMode((cur) => (cur === 'OPTIONS' ? 'FUTURES' : 'OPTIONS'));
      else if (k === 's') setWritersOnLeft((v) => !v);
      else if (k === 'o') setShowChain((v) => !v);
      else if (k === 'b') setBannerCollapsed((v) => !v);
      else if (k === 'a') setAlertsOn((v) => !v);
      else if (k === 'l') setShowLog((v) => !v);
      else if (k === 'd') setShowDataSource((v) => !v);
      else if (k === 't') setShowTradingView((v) => !v);
      else if (k === 'n') setShowPatchNotes((v) => !v);
      else if (k === 'g') setShowGreeks((v) => !v);
      else if (k === 'w') setWriterTab((cur) => (cur === 'BOTH' ? 'CALL' : cur === 'CALL' ? 'PUT' : 'BOTH'));
      else if (k === 'u') void refreshLive();
      else if (e.key === '1') setTimeframe('1m');
      else if (e.key === '2') setTimeframe('3m');
      else if (e.key === '3') setTimeframe('5m');
      else if (e.key === '4') setTimeframe('15m');
      else if (e.key === '5') setTimeframe('1h');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyModalOpen, showShortcuts, showPatchNotes, showTradingView, showDataSource, showLog, dismissPatchNotes, closeDataSource, refreshLive]);

  const handleDockDrop = (zone: 'left' | 'right') => {
    if (dockDragging === 'writers') setWritersOnLeft(zone === 'left');
    else if (dockDragging === 'chart') setWritersOnLeft(zone === 'right');
    setDockDragging(null);
    setHoverZone(null);
  };

  const chartNode = (
    <InteractiveChart
      snapshot={snapshot}
      timeframe={timeframe}
      onChangeTimeframe={setTimeframe}
      onAddBaseline={addBaseline}
      onToggleBaselineState={toggleBaselineState}
      onOpenTradingView={() => setShowTradingView(true)}
      onRefreshLive={() => void refreshLive()}
      shortcutsDisabled={anyModalOpen}
      onGripDragStart={() => setDockDragging('chart')}
      onGripDragEnd={() => {
        setDockDragging(null);
        setHoverZone(null);
      }}
    />
  );

  const writersNode = (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      <TrendMeterPanel snapshot={snapshot} />
      {marketMode === 'FUTURES' ? (
        <FuturesOrderFlowPanel
          snapshot={snapshot}
          onAddBaseline={addBaseline}
          dragHandleProps={{
            draggable: true,
            onDragStart: () => setDockDragging('writers'),
            onDragEnd: () => {
              setDockDragging(null);
              setHoverZone(null);
            },
          }}
        />
      ) : (
        <WritersPanel
          snapshot={snapshot}
          tab={writerTab}
          onChangeTab={setWriterTab}
          dragHandleProps={{
            draggable: true,
            onDragStart: () => setDockDragging('writers'),
            onDragEnd: () => {
              setDockDragging(null);
              setHoverZone(null);
            },
          }}
        />
      )}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#090d12] text-[#e2e8f0] flex flex-col">
      <HeaderBar
        snapshot={snapshot}
        activeSymbol={activeSymbol}
        onSelectSymbol={handleSelectSymbol}
        marketMode={marketMode}
        onChangeMarketMode={setMarketMode}
        futuresContract={futuresContract}
        onSelectFuturesContract={setFuturesContract}
        sourceMode={sourceMode}
        backendOnline={backendOnline}
        alertsOn={alertsOn}
        onToggleAlerts={() => setAlertsOn((v) => !v)}
        onOpenLog={() => setShowLog(true)}
        onOpenDataSource={() => setShowDataSource(true)}
        onOpenTradingView={() => setShowTradingView(true)}
        onOpenPatchNotes={() => setShowPatchNotes(true)}
        onOpenShortcuts={() => setShowShortcuts(true)}
        stockOpenTrigger={stockOpenTrigger}
        mcxOpenTrigger={mcxOpenTrigger}
        logCount={logs.length}
      />

      <main className="mx-auto w-full max-w-[1800px] flex-1 px-2.5 py-2.5 sm:px-4 sm:py-3 space-y-2.5">
        {!bannerCollapsed ? (
          marketMode === 'FUTURES' ? (
            <FuturesBanner snapshot={snapshot} onSelectSymbol={handleSelectSymbol} />
          ) : (
            <MomentumBanner snapshot={snapshot} onSelectSymbol={handleSelectSymbol} />
          )
        ) : (
          <div className="terminal-panel flex items-center justify-between px-3 py-1.5 text-[11px]">
            <span className="font-bold text-slate-200">
              {marketMode === 'FUTURES'
                ? `${snapshot.regime} · VWAP ${snapshot.futuresFlow?.vwap ? snapshot.futuresFlow.vwap.toLocaleString('en-IN') : '—'} · Basis ${snapshot.futuresFlow ? `${snapshot.futuresFlow.basis >= 0 ? '+' : ''}${snapshot.futuresFlow.basis.toFixed(2)}` : '—'}`
                : `${snapshot.regime} · Max Pain ${snapshot.maxPain.current.toLocaleString('en-IN')} · PCR ${snapshot.pcr.toFixed(2)}`}
            </span>
            <button
              onClick={() => setBannerCollapsed(false)}
              className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 cursor-pointer"
            >
              <ChevronDown className="h-3.5 w-3.5" /> Show Banner
            </button>
          </div>
        )}

        {/* Layout Control Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-400">
          <div className="flex items-center gap-3">
            <span className="font-mono text-[10.5px]">
              Feed: <strong className="text-emerald-300">{snapshot.sourceLabel}</strong>
            </span>
            {!bannerCollapsed && (
              <button
                onClick={() => setBannerCollapsed(true)}
                className="inline-flex items-center gap-0.5 text-[10.5px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                <ChevronUp className="h-3 w-3" /> Collapse Banner
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setWritersOnLeft((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-[#223042] bg-[#10161f] px-2 py-0.5 text-[10.5px] font-medium text-slate-300 hover:border-emerald-500/40 hover:text-white cursor-pointer"
            >
              <ArrowLeftRight className="h-3 w-3" />
              {marketMode === 'FUTURES' ? 'Swap Chart / Order Flow' : 'Swap Chart / Writers'}
            </button>
            <button
              onClick={() => {
                setWritersOnLeft(false);
                setSplitPct(66);
                setChartRowHeight(580);
                setChainHeight(420);
              }}
              className="inline-flex items-center gap-1 rounded border border-[#223042] bg-[#10161f] px-2 py-0.5 text-[10.5px] font-medium text-slate-300 hover:text-white cursor-pointer"
            >
              <Maximize2 className="h-3 w-3" />
              Reset Sizes
            </button>
            {marketMode === 'OPTIONS' && (
              <button
                onClick={() => setShowChain((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] font-medium cursor-pointer ${
                  showChain
                    ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                    : 'border-[#223042] bg-[#10161f] text-slate-400'
                }`}
              >
                <Table2 className="h-3 w-3" />
                Option Chain
              </button>
            )}
          </div>
        </div>

        {/* Resizable Drag-to-Dock Split Workspace */}
        <div>
          <div
            ref={splitContainerRef}
            className="relative flex flex-col gap-3 lg:flex-row lg:gap-0 items-stretch lg:h-[var(--row-h)]"
            style={{ '--row-h': `${chartRowHeight}px` } as React.CSSProperties}
          >
            {dockDragging && (
              <div className="pointer-events-auto absolute inset-0 z-40 grid grid-cols-2 gap-3 p-1">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setHoverZone('left');
                  }}
                  onDrop={() => handleDockDrop('left')}
                  className={`flex items-center justify-center rounded-xl border-2 border-dashed text-xs font-bold tracking-wider transition-all ${
                    hoverZone === 'left'
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-500/60 bg-slate-900/60 text-slate-300'
                  }`}
                >
                  DROP TO DOCK {dockDragging.toUpperCase()} LEFT
                </div>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setHoverZone('right');
                  }}
                  onDrop={() => handleDockDrop('right')}
                  className={`flex items-center justify-center rounded-xl border-2 border-dashed text-xs font-bold tracking-wider transition-all ${
                    hoverZone === 'right'
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                      : 'border-slate-500/60 bg-slate-900/60 text-slate-300'
                  }`}
                >
                  DROP TO DOCK {dockDragging.toUpperCase()} RIGHT
                </div>
              </div>
            )}

            <div
              className={`min-w-0 min-h-[480px] lg:min-h-0 h-full w-full lg:w-[var(--left-w)]`}
              style={{ '--left-w': `${splitPct}%` } as React.CSSProperties}
            >
              {writersOnLeft ? writersNode : chartNode}
            </div>

            {/* Horizontal splitter between Chart & Writers */}
            <div
              onMouseDown={(e) => beginResize('SPLIT_X', e, splitPct)}
              title="Drag left/right to resize Chart vs Writers width"
              className="hidden lg:flex w-3 shrink-0 items-center justify-center cursor-col-resize group select-none"
            >
              <div className="h-20 w-1 rounded-full bg-[#243244] group-hover:bg-emerald-400 transition-colors" />
            </div>

            <div className="min-w-0 min-h-[480px] lg:min-h-0 h-full flex-1">
              {writersOnLeft ? chartNode : writersNode}
            </div>
          </div>

          {/* Vertical Resize Handle for ENTIRE Chart + Writers row */}
          <div
            onMouseDown={(e) => beginResize('CHART_H', e, chartRowHeight)}
            title="Drag up/down to expand or shrink the Chart & Writers height"
            className="flex h-3.5 w-full items-center justify-center cursor-ns-resize group select-none"
          >
            <div className="h-1 w-24 rounded-full bg-[#243244] group-hover:bg-cyan-400 transition-colors" />
          </div>
        </div>

        {/* Independently Resizable Option Chain Window (Options mode only) */}
        {marketMode === 'OPTIONS' && showChain && (
          <div>
            <OptionChainTable
              snapshot={snapshot}
              onAddBaseline={addBaseline}
              maxHeightPx={chainHeight}
              showGreeks={showGreeks}
              onToggleGreeks={() => setShowGreeks((v) => !v)}
            />
            <div
              onMouseDown={(e) => beginResize('CHAIN_H', e, chainHeight)}
              title="Drag up/down to resize Option Chain window height"
              className="flex h-3.5 w-full items-center justify-center cursor-ns-resize group select-none"
            >
              <div className="h-1 w-24 rounded-full bg-[#243244] group-hover:bg-emerald-400 transition-colors" />
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-[#16202e] bg-[#0a0f16] px-4 py-2 text-center text-[10.5px] text-slate-500">
        PulseFlow Desktop · [F] Options/Futures · [Ctrl+K / /] Stocks · [M] MCX · [1-5] TF · [Arrows] Pan · [P] Order · [D] Feeds · [?] All Shortcuts
      </footer>

      <TradingViewModal
        open={showTradingView}
        symbol={snapshot.symbol}
        onClose={() => setShowTradingView(false)}
      />

      <DataSourceModal
        open={showDataSource}
        onClose={closeDataSource}
        sourceMode={sourceMode}
        onChangeSource={setSourceMode}
        refreshSec={refreshSec}
        onChangeRefresh={setRefreshSec}
        backendOnline={backendOnline}
        dhanStatus={dhanStatus}
        onSaveDhan={saveDhanConfig}
        onTestDhan={testDhanConnection}
        onRenewDhan={renewDhanToken}
      />

      <LogDrawer
        open={showLog}
        logs={logs}
        onClose={() => setShowLog(false)}
        onClear={clearLogs}
      />

      <PatchNotesModal
        open={showPatchNotes}
        previousVersion={prevVersion}
        currentVersion={appVersion}
        onClose={dismissPatchNotes}
      />

      <ShortcutsModal
        open={showShortcuts}
        onClose={() => setShowShortcuts(false)}
      />
    </div>
  );
}
