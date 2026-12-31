import { useState, useEffect, useCallback, useRef } from 'react';
import {
  CandlePoint,
  DataSourceMode,
  DhanConfigState,
  EventLogEntry,
  MarketSnapshot,
  MaxPainInfo,
  MomentumRegime,
  OptionStrikeRow,
  OrderBaseline,
  SymbolInfo,
  Timeframe,
  TrendMeterData,
  WriterCard,
} from '../types/market';
import { findSymbol } from '../data/symbols';
import { generateSnapshot, tickSnapshot } from '../utils/analytics';
import { playAlertBeep } from '../utils/sound';
import { getMarketSessionStatus } from '../utils/marketHours';
import { getNextExpiryLabel, pickActiveExpiryFromList } from '../utils/expiry';

const nowIST = () =>
  new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
  });

function formatTimeLabel(unixSec: number, tf: Timeframe): string {
  const d = new Date(unixSec * 1000);
  if (tf === '1h') {
    return d.toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
    });
  }
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const NEUTRAL_TREND_METER: TrendMeterData = {
  mainTrend: { label: 'NEUTRAL', score: 0, score5mAgo: 0, deltaLabel: 'NEUTRAL' },
  shortTrend: { label: 'NEUTRAL', score: 0, score5mAgo: 0, deltaLabel: 'NEUTRAL' },
  callAction: 'CALL WRITING',
  callSpeed: 0,
  callDeltaLots15m: 0,
  putAction: 'PUT WRITING',
  putSpeed: 0,
  putDeltaLots15m: 0,
  netSpeedScore: 0,
};

/**
 * Empty, honest live snapshot used while connecting or if a live feed is offline.
 * Contains ZERO simulated prices, ZERO fake writers, ZERO fake movers, ZERO fake OI curves.
 */
function createEmptyLiveSnapshot(info: SymbolInfo, sourceLabel = 'Connecting to live feed...'): MarketSnapshot {
  const session = getMarketSessionStatus(info.exchange);
  return {
    symbol: info,
    spot: 0,
    prevClose: 0,
    change: 0,
    changePct: 0,
    regime: 'BALANCED',
    regimeSubtitle: 'waiting for live exchange option chain...',
    speedMultiple: 0,
    normalBandPct: 1.59,
    normalLotsApprox: 0,
    biasScore: 0,
    trendMeter: NEUTRAL_TREND_METER,
    maxPain: {
      current: 0,
      previous: 0,
      upcoming: 0,
      chancePct: 0,
      upPct: 0,
      samePct: 100,
      downPct: 0,
    },
    pcr: 0,
    totalCallOI: 0,
    totalPutOI: 0,
    candles: [],
    baselines: [],
    callWriters: [],
    putWriters: [],
    callSummary: { entered: 0, trapped: 0, exited: 0 },
    putSummary: { entered: 0, trapped: 0, exited: 0 },
    optionChain: [],
    bullishMovers: [],
    bearishMovers: [],
    liquidCount: 0,
    totalFO: 0,
    vix: 0,
    refreshSeconds: 2,
    marketOpen: session.isOpen,
    historySessions: 1,
    lastUpdated: nowIST(),
    sourceLabel,
    isLiveFeed: false,
  };
}

function rawCandlesToPlainPoints(
  raw: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>,
  tf: Timeframe
): CandlePoint[] {
  return raw.map((c) => ({
    time: c.time,
    label: formatTimeLabel(c.time, tf),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
    ceOiFlow: 0,
    peOiFlow: 0,
    netOiFlow: 0,
    deltaLots15m: 0,
    deltaMultiple: 0,
  }));
}

function buildRealMaxPainInfo(
  currentMaxPain: number,
  prevTracked: number,
  strikeStep: number,
  biasScore: number,
  speedMultiple: number
): MaxPainInfo {
  if (!(currentMaxPain > 0)) {
    return { current: 0, previous: 0, upcoming: 0, chancePct: 0, upPct: 0, samePct: 100, downPct: 0 };
  }
  const step = Math.max(1, strikeStep);
  const previous = prevTracked > 0 ? prevTracked : currentMaxPain;
  const upcoming =
    biasScore >= 0.22
      ? currentMaxPain + step
      : biasScore <= -0.22
        ? currentMaxPain - step
        : currentMaxPain;

  const samePct = Math.max(24, Math.min(78, Math.round(68 - Math.min(36, Math.abs(speedMultiple) * 7))));
  const rem = 100 - samePct;
  const bullShare = Math.max(0.08, Math.min(0.92, (biasScore + 1) / 2));
  const upPct = Math.round(rem * bullShare);
  const downPct = Math.max(0, 100 - samePct - upPct);
  const chancePct = upcoming > currentMaxPain ? upPct : upcoming < currentMaxPain ? downPct : samePct;

  return {
    current: currentMaxPain,
    previous,
    upcoming,
    chancePct,
    upPct,
    samePct,
    downPct,
  };
}

interface BackendAnalyticsPayload {
  regime: MomentumRegime;
  regimeSubtitle: string;
  biasScore: number;
  speedMultiple: number;
  normalBandPct: number;
  normalLotsApprox: number;
  trendMeter: TrendMeterData;
  callWriters: WriterCard[];
  putWriters: WriterCard[];
  callSummary: { entered: number; trapped: number; exited: number };
  putSummary: { entered: number; trapped: number; exited: number };
  baselines: OrderBaseline[];
  candles: CandlePoint[];
}

interface BackendOptionChainPayload {
  spot: number;
  prevClose?: number;
  strikeStep?: number;
  lotSize?: number;
  expiry: string;
  vix?: number;
  pcr: number;
  totalCallOI: number;
  totalPutOI: number;
  maxPain: number;
  optionChain: OptionStrikeRow[];
  analytics?: BackendAnalyticsPayload;
  source: string;
}

export function useMarketFeed(
  symbolCode: string,
  timeframe: Timeframe,
  sourceMode: DataSourceMode,
  refreshSec: number,
  alertsOn: boolean
) {
  const symbolInfo = findSymbol(symbolCode);
  const [snapshot, setSnapshot] = useState<MarketSnapshot>(() =>
    sourceMode === 'sim'
      ? generateSnapshot(symbolInfo, 'Replay Sim')
      : createEmptyLiveSnapshot(symbolInfo, 'Connecting to live feed...')
  );
  const [backendOnline, setBackendOnline] = useState(false);
  const [dhanStatus, setDhanStatus] = useState<DhanConfigState>({
    configured: false,
    clientIdMasked: null,
    lastTest: null,
  });
  const [logs, setLogs] = useState<EventLogEntry[]>([]);

  const [activeBroker, setActiveBroker] = useState<{ id: string; shortName: string; builtin: boolean }>({
    id: 'zerodha-kite',
    shortName: 'Kite MCP',
    builtin: true,
  });
  const [brokerLoaded, setBrokerLoaded] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/mcp/brokers');
        if (!res.ok) return;
        const data = await res.json();
        if (data?.activeBroker) {
          setActiveBroker({
            id: data.activeBroker.id,
            shortName: data.activeBroker.shortName || data.activeBroker.name,
            builtin: Boolean(data.activeBroker.builtin),
          });
        }
      } catch {
        // default to Kite MCP
      } finally {
        setBrokerLoaded(true);
      }
    })();
  }, []);

  const alertsRef = useRef(alertsOn);
  alertsRef.current = alertsOn;
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const customBaselinesRef = useRef<Record<string, OrderBaseline[]>>({});
  const maxPainHistoryRef = useRef<Record<string, { last: number; prev: number }>>({});
  const liveLotsRef = useRef<Record<string, number>>({});
  const moversRef = useRef<{
    bullish: MarketSnapshot['bullishMovers'];
    bearish: MarketSnapshot['bearishMovers'];
    liquidCount: number;
    totalFO: number;
  }>({ bullish: [], bearish: [], liquidCount: 0, totalFO: 0 });

  const pushLog = useCallback((entry: Omit<EventLogEntry, 'id' | 'time'>) => {
    setLogs((prev) => [
      { ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time: nowIST() },
      ...prev.slice(0, 79),
    ]);
  }, []);

  const fetchLiveAll = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const info = findSymbol(symbolCode);
    const activeLotSize = liveLotsRef.current[info.symbol.toUpperCase()] || info.lotSize;

    // Replay Sim mode ONLY when user explicitly selected 'sim'
    if (sourceMode === 'sim') {
      const simSnap = generateSnapshot({ ...info, lotSize: activeLotSize }, 'Replay Sim (Synthetic)');
      setSnapshot(simSnap);
      return true;
    }

    const qs = `symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}&lotSize=${activeLotSize}`;
    let chartRes: {
      ok?: boolean;
      spot?: number;
      prevClose?: number;
      candles?: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
    } | null = null;
    let ocData: BackendOptionChainPayload | null = null;
    let errorMsg = '';

    if (sourceMode === 'kite') {
      // Built-in Zerodha Kite uses existing untouched /api/kite/* routes; any other broker MCP uses /api/mcp/*
      const isExternalBroker = !activeBroker.builtin && activeBroker.id !== 'zerodha-kite';
      const ocBase = isExternalBroker ? '/api/mcp/option-chain' : '/api/kite/option-chain';
      const chBase = isExternalBroker ? '/api/mcp/chart' : '/api/kite/chart';
      const labelPrefix = isExternalBroker ? `LIVE · ${activeBroker.shortName.toUpperCase()}` : 'LIVE · KITE MCP';
      try {
        const res = await fetch(`${ocBase}?${qs}`, { signal: controller.signal });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.ok && json?.normalized) {
          ocData = { ...json.normalized, source: labelPrefix };
        } else {
          errorMsg = json?.error || `${activeBroker.shortName} HTTP ${res.status}`;
        }
      } catch (e) {
        if (controller.signal.aborted) return false;
        errorMsg = e instanceof Error ? e.message : `${activeBroker.shortName} unreachable`;
      }

      // Fallback to broker spot/futures chart ONLY if option chain is unavailable (never simulated!)
      if (!ocData) {
        chartRes = await fetch(`${chBase}?symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}`, {
          signal: controller.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);

        // If an external broker MCP lacks candles/option-chain tools (e.g. Groww, Sharekhan, IndianAPI),
        // keep real NSE/BSE candles visible via /api/chart instead of blanking the chart (never for MCX!).
        if (isExternalBroker && !chartRes?.candles?.length && info.exchange !== 'MCX') {
          const fallbackChart = await fetch(`/api/chart?symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}`, {
            signal: controller.signal,
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          if (fallbackChart?.ok && fallbackChart?.candles?.length) {
            chartRes = {
              ...fallbackChart,
              spot: (chartRes?.spot ?? 0) > 0 ? chartRes?.spot : fallbackChart.spot,
              prevClose: (chartRes?.prevClose ?? 0) > 0 ? chartRes?.prevClose : fallbackChart.prevClose,
            };
          }
        }
      }
    } else {
      // Never route MCX commodities to Yahoo Finance (prevents USD futures leaking into INR MCX!)
      if (info.exchange !== 'MCX') {
        chartRes = await fetch(`/api/chart?symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}`, {
          signal: controller.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
      }

      if (controller.signal.aborted) return false;

      const ocEndpoint =
        sourceMode === 'dhan' ? `/api/dhan/option-chain?${qs}` : `/api/nse/option-chain?${qs}`;
      try {
        const res = await fetch(ocEndpoint, { signal: controller.signal });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.ok && json?.normalized?.optionChain?.length) {
          ocData = {
            ...json.normalized,
            source: sourceMode === 'dhan' ? 'LIVE · DHAN v2' : 'LIVE · NSE MCP',
          };
        } else {
          errorMsg = json?.error || `${sourceMode.toUpperCase()} option chain unavailable`;
        }
      } catch (e) {
        if (controller.signal.aborted) return false;
        errorMsg = e instanceof Error ? e.message : 'Feed request failed';
      }
    }

    if (seq !== reqSeqRef.current || controller.signal.aborted) return false;

    const session = getMarketSessionStatus(info.exchange);

    // STRICT LIVE RULE: If both live option chain AND live chart failed, show honest disconnected state — NEVER simulate!
    if (!ocData && !chartRes?.ok) {
      setSnapshot((prev) =>
        prev.spot > 0 && prev.symbol.symbol === info.symbol && !prev.sourceLabel.includes('Sim')
          ? {
              ...prev,
              isLiveFeed: false,
              sourceLabel: `Feed Disconnected (${errorMsg || 'retrying...'})`,
              feedError: errorMsg,
            }
          : {
              ...createEmptyLiveSnapshot(
                { ...info, lotSize: activeLotSize },
                `Live Feed Offline · ${errorMsg || 'Check Data Source'}`
              ),
              bullishMovers: moversRef.current.bullish,
              bearishMovers: moversRef.current.bearish,
              liquidCount: moversRef.current.liquidCount,
              totalFO: moversRef.current.totalFO,
              feedError: errorMsg,
            }
      );
      return false;
    }

    const realSpot = Number(ocData?.spot || chartRes?.spot || 0);
    const realPrevClose = Number(ocData?.prevClose || chartRes?.prevClose || realSpot);
    const realStep = Number(ocData?.strikeStep || info.strikeStep);
    const realLot = Number(ocData?.lotSize || activeLotSize);
    const activeExpiry = ocData?.expiry
      ? pickActiveExpiryFromList([ocData.expiry], info.symbol, info.exchange)
      : getNextExpiryLabel(info.symbol, info.exchange);

    const anchoredInfo: SymbolInfo = {
      ...info,
      strikeStep: realStep,
      lotSize: realLot,
      basePrice: realSpot,
      expiryLabel: activeExpiry,
    };

    const closedSuffix = !session.isOpen ? ' · Market Closed (EOD)' : '';
    const sourceLabel = ocData
      ? `${ocData.source} + Live Chart${closedSuffix}`
      : activeBroker.id !== 'zerodha-kite' && sourceMode === 'kite' && chartRes?.ok
        ? `${activeBroker.shortName} (no option chain tool) + Real ${info.exchange} Chart${closedSuffix}`
        : `Real ${info.exchange} Chart Only (Option Chain Unavailable)${closedSuffix}`;

    const change = Number((realSpot - realPrevClose).toFixed(2));
    const changePct = Number(((change / Math.max(1, realPrevClose)) * 100).toFixed(2));
    const analytics = ocData?.analytics;

    // Track real intraday Max Pain shifts
    const mpKey = info.symbol.toUpperCase();
    const curMp = Number(ocData?.maxPain || 0);
    if (curMp > 0) {
      const tracked = maxPainHistoryRef.current[mpKey];
      if (!tracked) {
        maxPainHistoryRef.current[mpKey] = { last: curMp, prev: curMp };
      } else if (tracked.last !== curMp) {
        maxPainHistoryRef.current[mpKey] = { last: curMp, prev: tracked.last };
      }
    }
    const prevMp = maxPainHistoryRef.current[mpKey]?.prev || curMp;

    const liveCandles: CandlePoint[] = analytics?.candles?.length
      ? analytics.candles.map((c) => ({
          ...c,
          label: timeframe === '1h' ? formatTimeLabel(c.time, '1h') : c.label,
        }))
      : chartRes?.candles?.length
        ? rawCandlesToPlainPoints(chartRes.candles, timeframe)
        : [];

    const userBaselines = customBaselinesRef.current[mpKey] || [];
    const autoBaselines = analytics?.baselines || [];

    const biasScore = analytics?.biasScore ?? 0;
    const speedMultiple = analytics?.speedMultiple ?? 0;
    const nextRegime = analytics?.regime ?? 'BALANCED';

    setSnapshot((prev) => {
      if (
        prev.symbol.symbol === anchoredInfo.symbol &&
        prev.spot > 0 &&
        prev.regime !== nextRegime &&
        alertsRef.current
      ) {
        playAlertBeep(biasScore > 0 ? 'bull' : biasScore < 0 ? 'bear' : 'neutral');
      }
      return {
        symbol: anchoredInfo,
        spot: realSpot,
        prevClose: realPrevClose,
        change,
        changePct,
        regime: nextRegime,
        regimeSubtitle:
          analytics?.regimeSubtitle ||
          (ocData ? `live PCR ${ocData.pcr.toFixed(2)}` : 'option chain disconnected'),
        speedMultiple,
        normalBandPct: analytics?.normalBandPct ?? 1.59,
        normalLotsApprox: analytics?.normalLotsApprox ?? 0,
        biasScore,
        trendMeter: analytics?.trendMeter ?? NEUTRAL_TREND_METER,
        maxPain: buildRealMaxPainInfo(curMp, prevMp, realStep, biasScore, speedMultiple),
        pcr: ocData?.pcr ?? 0,
        totalCallOI: ocData?.totalCallOI ?? 0,
        totalPutOI: ocData?.totalPutOI ?? 0,
        candles: liveCandles,
        baselines: [...userBaselines, ...autoBaselines],
        callWriters: analytics?.callWriters ?? [],
        putWriters: analytics?.putWriters ?? [],
        callSummary: analytics?.callSummary ?? { entered: 0, trapped: 0, exited: 0 },
        putSummary: analytics?.putSummary ?? { entered: 0, trapped: 0, exited: 0 },
        optionChain: ocData?.optionChain ?? [],
        bullishMovers: moversRef.current.bullish,
        bearishMovers: moversRef.current.bearish,
        liquidCount: moversRef.current.liquidCount,
        totalFO: moversRef.current.totalFO,
        vix: Number(ocData?.vix || 0),
        refreshSeconds: refreshSec,
        marketOpen: session.isOpen,
        historySessions: liveCandles.length > 0 ? Math.max(1, Math.round(liveCandles.length / 75)) : 1,
        lastUpdated: nowIST(),
        sourceLabel,
        isLiveFeed: Boolean(ocData || chartRes?.ok) && session.isOpen,
        feedError: !ocData && errorMsg ? errorMsg : undefined,
      };
    });
    setBackendOnline(true);
    return true;
  }, [symbolCode, timeframe, sourceMode, refreshSec, activeBroker]);

  const prevFeedKeyRef = useRef('');
  useEffect(() => {
    if (sourceMode === 'kite' && !brokerLoaded) return;
    const info = findSymbol(symbolCode);
    const feedKey = `${sourceMode}:${activeBroker.id}`;
    const feedChanged = prevFeedKeyRef.current !== '' && prevFeedKeyRef.current !== feedKey;
    prevFeedKeyRef.current = feedKey;
    if (sourceMode !== 'sim') {
      setSnapshot((prev) =>
        !feedChanged && prev.symbol.symbol === info.symbol && !prev.sourceLabel.includes('Sim')
          ? prev
          : {
              ...createEmptyLiveSnapshot(info, `Loading live ${info.displayName}...`),
              bullishMovers: moversRef.current.bullish,
              bearishMovers: moversRef.current.bearish,
              liquidCount: moversRef.current.liquidCount,
              totalFO: moversRef.current.totalFO,
            }
      );
    }
    void (async () => {
      const ok = await fetchLiveAll();
      pushLog({
        type: 'DATA',
        side: ok ? 'BULL' : 'BEAR',
        message: ok
          ? `Synced ${sourceMode === 'sim' ? 'replay sim' : 'live exchange feed'} for ${info.displayName} (${timeframe})`
          : `Live feed unavailable for ${info.displayName} (${sourceMode.toUpperCase()})`,
      });
    })();
  }, [symbolCode, timeframe, sourceMode, brokerLoaded, fetchLiveAll, pushLog]);

  const syncCatalogAndMovers = useCallback(async () => {
    try {
      const cr = await fetch('/api/fno/catalog');
      if (cr.ok) {
        const cd = await cr.json();
        if (Array.isArray(cd?.items)) {
          const nextMap: Record<string, number> = {};
          for (const item of cd.items) {
            if (item?.symbol && item?.lotSize > 0) nextMap[item.symbol.toUpperCase()] = Number(item.lotSize);
          }
          liveLotsRef.current = nextMap;
          setSnapshot((prev) => {
            const updatedLot = nextMap[prev.symbol.symbol.toUpperCase()];
            return updatedLot && updatedLot !== prev.symbol.lotSize
              ? { ...prev, symbol: { ...prev.symbol, lotSize: updatedLot } }
              : prev;
          });
        }
      }
    } catch {
      // keep built-in lots
    }
    try {
      const mr = await fetch('/api/fno/movers');
      if (mr.ok) {
        const md = await mr.json();
        if (md?.ok) {
          moversRef.current = {
            bullish: Array.isArray(md.bullish) ? md.bullish : [],
            bearish: Array.isArray(md.bearish) ? md.bearish : [],
            liquidCount: Number(md.liquidCount || 0),
            totalFO: Number(md.totalFO || 0),
          };
          setSnapshot((prev) =>
            sourceMode === 'sim'
              ? prev
              : {
                  ...prev,
                  bullishMovers: moversRef.current.bullish,
                  bearishMovers: moversRef.current.bearish,
                  liquidCount: moversRef.current.liquidCount,
                  totalFO: moversRef.current.totalFO,
                }
          );
        }
      }
    } catch {
      // keep previous real movers
    }
  }, [sourceMode]);

  useEffect(() => {
    void syncCatalogAndMovers();
    const id = setInterval(() => void syncCatalogAndMovers(), 60_000);
    return () => clearInterval(id);
  }, [syncCatalogAndMovers]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/health');
        if (!res.ok) return;
        const data = await res.json();
        setBackendOnline(true);
        if (data?.dhan) setDhanStatus(data.dhan);
      } catch {
        setBackendOnline(false);
      }
    })();
  }, []);

  useEffect(() => {
    const info = findSymbol(symbolCode);

    // Replay Sim mode runs its own synthetic tick loop
    if (sourceMode === 'sim') {
      const softTick = setInterval(() => {
        setSnapshot((prev) => {
          const next = tickSnapshot(prev);
          if (next.regime !== prev.regime && alertsRef.current) {
            playAlertBeep(next.biasScore > 0 ? 'bull' : next.biasScore < 0 ? 'bear' : 'neutral');
          }
          return next;
        });
      }, Math.max(2000, refreshSec * 1000));
      return () => clearInterval(softTick);
    }

    // LIVE MODE: Always keep the session & polling scheduler alive even if opened BEFORE 09:15 IST!
    // Automatically wakes up on Pre-Open (09:00), Market Open (09:15), PC wake/focus, and locks EOD at 15:30.
    const initialSession = getMarketSessionStatus(info.exchange);
    let wasOpen = initialSession.isOpen;
    let wasPreOpen = initialSession.isPreOpen;
    let lastFetchMs = Date.now();
    const openPollMs = Math.max(8000, refreshSec * 2500);
    const preOpenPollMs = 15_000;

    const tickScheduler = () => {
      const cur = getMarketSessionStatus(info.exchange);
      const now = Date.now();

      // Transition 1: Pre-Open -> Market Open (09:15:00 IST bell!) -> sync immediately without restart!
      if (cur.isOpen && !wasOpen) {
        wasOpen = true;
        wasPreOpen = false;
        lastFetchMs = now;
        void fetchLiveAll();
        void syncCatalogAndMovers();
        pushLog({
          type: 'DATA',
          side: 'BULL',
          message: `${cur.exchange} market opened — auto-started live feed for ${info.displayName}`,
        });
        return;
      }

      // Transition 2: Closed -> Pre-Open (09:00:00 IST) -> start indicative pre-open sync
      if (cur.isPreOpen && !wasPreOpen && !cur.isOpen) {
        wasPreOpen = true;
        lastFetchMs = now;
        void fetchLiveAll();
        pushLog({
          type: 'DATA',
          side: 'NEUTRAL',
          message: `${cur.exchange} pre-open session active — syncing indicative levels`,
        });
        return;
      }

      // Transition 3: Open -> Closed (15:30:00 IST bell) -> capture final EOD close & freeze cleanly
      if (!cur.isOpen && wasOpen) {
        wasOpen = false;
        wasPreOpen = false;
        lastFetchMs = now;
        void fetchLiveAll();
        pushLog({
          type: 'DATA',
          side: 'NEUTRAL',
          message: `${cur.exchange} market closed (15:30 IST) — locked final EOD snapshot`,
        });
        return;
      }

      wasOpen = cur.isOpen;
      wasPreOpen = cur.isPreOpen;

      // Steady-state polling while Open (every ~8s) or Pre-Open (every 15s)
      if (cur.isOpen && now - lastFetchMs >= openPollMs) {
        lastFetchMs = now;
        void fetchLiveAll();
      } else if (cur.isPreOpen && now - lastFetchMs >= preOpenPollMs) {
        lastFetchMs = now;
        void fetchLiveAll();
      }
    };

    const schedulerId = setInterval(tickScheduler, 1500);

    // Also resync immediately when user returns to window / wakes PC from sleep / reconnects Wi-Fi
    const onWakeOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      const cur = getMarketSessionStatus(info.exchange);
      if (cur.isOpen || cur.isPreOpen || cur.isOpen !== wasOpen) {
        lastFetchMs = Date.now();
        wasOpen = cur.isOpen;
        wasPreOpen = cur.isPreOpen;
        void fetchLiveAll();
        void syncCatalogAndMovers();
      }
    };
    window.addEventListener('focus', onWakeOrFocus);
    window.addEventListener('online', onWakeOrFocus);
    document.addEventListener('visibilitychange', onWakeOrFocus);

    return () => {
      clearInterval(schedulerId);
      window.removeEventListener('focus', onWakeOrFocus);
      window.removeEventListener('online', onWakeOrFocus);
      document.removeEventListener('visibilitychange', onWakeOrFocus);
    };
  }, [fetchLiveAll, syncCatalogAndMovers, pushLog, refreshSec, symbolCode, sourceMode]);

  const addBaseline = useCallback(
    (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => {
      const entry: OrderBaseline = {
        ...baseline,
        id: `custom-${Date.now()}`,
        timestamp: nowIST().slice(0, 5),
      };
      const symKey = symbolCode.toUpperCase();
      customBaselinesRef.current[symKey] = [entry, ...(customBaselinesRef.current[symKey] || [])];
      setSnapshot((prev) => ({
        ...prev,
        baselines: [entry, ...prev.baselines],
      }));
      pushLog({
        type: 'ORDER',
        side: entry.side === 'BUY' ? 'BULL' : 'BEAR',
        message: `Added ${entry.side} baseline @ ${entry.price.toLocaleString('en-IN')} (${
          entry.state === 'GIVEN' ? 'solid' : 'dotted'
        })`,
      });
      if (alertsRef.current) {
        playAlertBeep(entry.side === 'BUY' ? 'bull' : 'bear');
      }
    },
    [pushLog, symbolCode]
  );

  const toggleBaselineState = useCallback(
    (id: string) => {
      const symKey = symbolCode.toUpperCase();
      if (customBaselinesRef.current[symKey]) {
        customBaselinesRef.current[symKey] = customBaselinesRef.current[symKey].map((b) =>
          b.id === id ? { ...b, state: b.state === 'GIVEN' ? 'EXECUTING' : 'GIVEN' } : b
        );
      }
      setSnapshot((prev) => ({
        ...prev,
        baselines: prev.baselines.map((b) =>
          b.id === id ? { ...b, state: b.state === 'GIVEN' ? 'EXECUTING' : 'GIVEN' } : b
        ),
      }));
    },
    [symbolCode]
  );

  const saveDhanConfig = useCallback(
    async (payload: {
      clientId: string;
      accessToken: string;
      autoRenew: boolean;
      persistLocal: boolean;
    }) => {
      const res = await fetch('/api/dhan/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      setDhanStatus(json);
      return json;
    },
    []
  );

  const testDhanConnection = useCallback(async () => {
    const res = await fetch('/api/dhan/test', { method: 'POST' });
    const json = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
    setDhanStatus((prev) => ({ ...prev, lastTest: json }));
    return json;
  }, []);

  const renewDhanToken = useCallback(async () => {
    const res = await fetch('/api/dhan/renew', { method: 'POST' });
    const json = await res.json();
    if (json?.status) setDhanStatus(json.status);
    return json;
  }, []);

  return {
    snapshot,
    backendOnline,
    activeBroker,
    setActiveBroker,
    dhanStatus,
    logs,
    addBaseline,
    toggleBaselineState,
    saveDhanConfig,
    testDhanConnection,
    renewDhanToken,
    refreshLive: fetchLiveAll,
    clearLogs: () => setLogs([]),
  };
}
