import { useState, useEffect, useCallback, useRef } from 'react';
import {
  CandlePoint,
  DataSourceMode,
  DhanConfigState,
  EventLogEntry,
  MarketSnapshot,
  OptionStrikeRow,
  OrderBaseline,
  Timeframe,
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

function enrichRealCandles(
  raw: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>,
  tf: Timeframe
): CandlePoint[] {
  let ceFlow = 3.2;
  let peFlow = 4.1;
  return raw.map((c, i) => {
    const prev = i > 0 ? raw[i - 1] : c;
    const isBull = c.close >= c.open;
    const move = c.close - prev.close;
    const bodyPct = Math.abs(c.close - c.open) / Math.max(0.01, c.high - c.low);

    ceFlow += isBull ? 0.08 : 0.42;
    peFlow += isBull ? 0.45 : 0.06;
    const netFlow = peFlow - ceFlow;
    const deltaLots15m = Number(((move / Math.max(1, c.close * 0.0012)) * 18).toFixed(1));

    const pt: CandlePoint = {
      time: c.time,
      label: formatTimeLabel(c.time, tf),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      ceOiFlow: Number(ceFlow.toFixed(2)),
      peOiFlow: Number(peFlow.toFixed(2)),
      netOiFlow: Number(netFlow.toFixed(2)),
      deltaLots15m,
      deltaMultiple: Number((deltaLots15m / 85).toFixed(1)),
    };

    if (i > 2 && i < raw.length - 1) {
      const p2 = raw[i - 2];
      const wasDown = prev.close < p2.close;
      const wasUp = prev.close > p2.close;

      if (wasDown && isBull && c.close > prev.high && bodyPct > 0.45) {
        pt.buyDot = true;
        if (i % 7 === 0 || Math.abs(move) > c.close * 0.0018) pt.signalTag = 'BUY';
      } else if (wasUp && !isBull && c.close < prev.low && bodyPct > 0.45) {
        pt.exitDot = true;
        if (i % 9 === 0 || Math.abs(move) > c.close * 0.0018) pt.signalTag = 'FLIP BEAR';
      } else if (!isBull && c.low < prev.low && c.close > (c.low + c.high) * 0.55) {
        pt.buyDot = true;
        if (i % 13 === 0) pt.signalTag = 'FADE';
      }
    }

    return pt;
  });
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
    generateSnapshot(symbolInfo, 'Loading live levels...')
  );
  const [backendOnline, setBackendOnline] = useState(false);
  const [dhanStatus, setDhanStatus] = useState<DhanConfigState>({
    configured: false,
    clientIdMasked: null,
    lastTest: null,
  });
  const [logs, setLogs] = useState<EventLogEntry[]>([]);

  const alertsRef = useRef(alertsOn);
  alertsRef.current = alertsOn;
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const pushLog = useCallback((entry: Omit<EventLogEntry, 'id' | 'time'>) => {
    setLogs((prev) => [
      { ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time: nowIST() },
      ...prev.slice(0, 79),
    ]);
  }, []);

  // Fetch REAL Option Chain from Kite MCP (zero-delay), DhanHQ v2, or NSE MCP
  const fetchLiveOptionChain = useCallback(async () => {
    if (sourceMode === 'sim') return null;
    const endpoint =
      sourceMode === 'kite'
        ? `/api/kite/option-chain?symbol=${encodeURIComponent(symbolCode)}`
        : sourceMode === 'dhan'
          ? `/api/dhan/option-chain?symbol=${encodeURIComponent(symbolCode)}`
          : `/api/nse/option-chain?symbol=${encodeURIComponent(symbolCode)}`;

    try {
      const res = await fetch(endpoint);
      if (!res.ok) return null;
      const json = await res.json();
      if (json?.ok && json?.normalized?.optionChain?.length) {
        return {
          ...json.normalized,
          source:
            json.source === 'kite-mcp'
              ? 'LIVE · KITE MCP'
              : json.source === 'dhan-data-api'
                ? 'LIVE · DHAN v2'
                : 'LIVE · NSE MCP',
        } as {
          spot: number;
          expiry: string;
          pcr: number;
          totalCallOI: number;
          totalPutOI: number;
          maxPain: number;
          optionChain: OptionStrikeRow[];
          source: string;
        };
      }
      return null;
    } catch {
      return null;
    }
  }, [symbolCode, sourceMode]);

  // Fetch REAL live chart candles & true spot levels + merge live option chain
  const fetchLiveAll = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const info = findSymbol(symbolCode);
    const chartUrl =
      sourceMode === 'kite'
        ? `/api/kite/chart?symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}`
        : `/api/chart?symbol=${encodeURIComponent(symbolCode)}&tf=${encodeURIComponent(timeframe)}`;

    const [chartRes, ocData] = await Promise.all([
      fetch(chartUrl, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchLiveOptionChain(),
    ]);

    // Ignore stale out-of-order responses from earlier symbol/timeframe switches
    if (seq !== reqSeqRef.current || controller.signal.aborted) return false;
    if (!chartRes?.ok && !ocData) return false;

    const realSpot = Number(ocData?.spot || chartRes?.spot || info.basePrice);
    const realPrevClose = Number(chartRes?.prevClose || realSpot);
    const activeExpiry = ocData?.expiry
      ? pickActiveExpiryFromList([ocData.expiry], info.symbol, info.exchange)
      : getNextExpiryLabel(info.symbol, info.exchange);
    const anchoredInfo = {
      ...info,
      basePrice: realSpot,
      expiryLabel: activeExpiry,
    };

    const session = getMarketSessionStatus(info.exchange);
    const closedSuffix = !session.isOpen && sourceMode !== 'sim' ? ' · Market Closed (EOD)' : '';
    const sourceLabel = ocData
      ? `${ocData.source} + Live Chart${closedSuffix}`
      : chartRes?.ok
        ? `Real ${info.exchange} Data${closedSuffix}`
        : session.isOpen || sourceMode === 'sim'
          ? 'Fallback'
          : `${info.exchange} Closed (EOD)`;

    const freshSnap = generateSnapshot(anchoredInfo, sourceLabel);
    const change = Number((realSpot - realPrevClose).toFixed(2));
    const changePct = Number(((change / Math.max(1, realPrevClose)) * 100).toFixed(2));

    // Replace fake colliding baselines with REAL top Call OI (resistance) & Put OI (support) walls when live option chain is connected
    let liveBaselines = freshSnap.baselines;
    if (ocData?.optionChain?.length) {
      const topCalls = [...ocData.optionChain].sort((a, b) => b.callOI - a.callOI).slice(0, 2);
      const topPuts = [...ocData.optionChain].sort((a, b) => b.putOI - a.putOI).slice(0, 2);
      liveBaselines = [
        ...topCalls.map((r, idx) => ({
          id: `live-ce-${r.strike}`,
          price: r.strike,
          side: 'SELL' as const,
          label: `CE Wall (${(r.callOI / 100000).toFixed(1)}L)`,
          strike: r.strike,
          state: idx === 0 ? ('GIVEN' as const) : ('EXECUTING' as const),
          lots: Math.round(r.callOI / 1000),
          timestamp: nowIST().slice(0, 5),
        })),
        ...topPuts.map((r, idx) => ({
          id: `live-pe-${r.strike}`,
          price: r.strike,
          side: 'BUY' as const,
          label: `PE Wall (${(r.putOI / 100000).toFixed(1)}L)`,
          strike: r.strike,
          state: idx === 0 ? ('GIVEN' as const) : ('EXECUTING' as const),
          lots: Math.round(r.putOI / 1000),
          timestamp: nowIST().slice(0, 5),
        })),
      ];
    }

    setSnapshot({
      ...freshSnap,
      spot: realSpot,
      prevClose: realPrevClose,
      change,
      changePct,
      candles: chartRes?.candles?.length ? enrichRealCandles(chartRes.candles, timeframe) : freshSnap.candles,
      baselines: liveBaselines,
      optionChain: ocData?.optionChain?.length ? ocData.optionChain : freshSnap.optionChain,
      pcr: ocData ? ocData.pcr : freshSnap.pcr,
      totalCallOI: ocData ? ocData.totalCallOI : freshSnap.totalCallOI,
      totalPutOI: ocData ? ocData.totalPutOI : freshSnap.totalPutOI,
      maxPain: ocData
        ? { ...freshSnap.maxPain, current: ocData.maxPain, upcoming: ocData.maxPain }
        : freshSnap.maxPain,
      marketOpen: session.isOpen,
      isLiveFeed: Boolean(chartRes?.ok || ocData) && session.isOpen,
      lastUpdated: nowIST(),
    });
    setBackendOnline(true);
    return true;
  }, [symbolCode, timeframe, fetchLiveOptionChain]);

  useEffect(() => {
    const info = findSymbol(symbolCode);
    void (async () => {
      const ok = await fetchLiveAll();
      pushLog({
        type: 'DATA',
        side: ok ? 'BULL' : 'NEUTRAL',
        message: ok
          ? `Synced live data for ${info.displayName} (${timeframe})`
          : `Using fallback for ${info.displayName} (${timeframe})`,
      });
    })();
  }, [symbolCode, timeframe, sourceMode, fetchLiveAll, pushLog]);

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
    const session = getMarketSessionStatus(info.exchange);

    // Do NOT run fake ticks when market is CLOSED (unless user explicitly picks Replay Sim)!
    if (!session.isOpen && sourceMode !== 'sim') {
      return;
    }

    const pollIntervalMs = Math.max(10000, refreshSec * 2500);
    const livePoll = setInterval(() => {
      if (getMarketSessionStatus(info.exchange).isOpen) {
        void fetchLiveAll();
      }
    }, pollIntervalMs);

    // STRICT: Only run simulated random micro-ticks when the user explicitly selects Replay Sim mode.
    // Never inject fake noise into live NSE/Dhan feeds!
    const softTick =
      sourceMode === 'sim'
        ? setInterval(() => {
            setSnapshot((prev) => {
              const next = tickSnapshot(prev);
              if (next.regime !== prev.regime && alertsRef.current) {
                playAlertBeep(next.biasScore > 0 ? 'bull' : next.biasScore < 0 ? 'bear' : 'neutral');
              }
              return next;
            });
          }, Math.max(2000, refreshSec * 1000))
        : null;

    return () => {
      clearInterval(livePoll);
      if (softTick) clearInterval(softTick);
    };
  }, [fetchLiveAll, refreshSec, symbolCode, sourceMode]);

  const addBaseline = useCallback(
    (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => {
      const entry: OrderBaseline = {
        ...baseline,
        id: `custom-${Date.now()}`,
        timestamp: nowIST().slice(0, 5),
      };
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
    [pushLog]
  );

  const toggleBaselineState = useCallback((id: string) => {
    setSnapshot((prev) => ({
      ...prev,
      baselines: prev.baselines.map((b) =>
        b.id === id ? { ...b, state: b.state === 'GIVEN' ? 'EXECUTING' : 'GIVEN' } : b
      ),
    }));
  }, []);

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
