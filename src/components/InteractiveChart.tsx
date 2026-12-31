import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Minus,
  Plus,
  RotateCcw,
  TrendingUp,
  Layers,
  RefreshCw,
  GripHorizontal,
} from 'lucide-react';
import { CandleSignalDetail, MarketSnapshot, OrderBaseline, Timeframe } from '../types/market';

interface InteractiveChartProps {
  snapshot: MarketSnapshot;
  timeframe: Timeframe;
  onChangeTimeframe: (tf: Timeframe) => void;
  onAddBaseline: (baseline: Omit<OrderBaseline, 'id' | 'timestamp'>) => void;
  onToggleBaselineState: (id: string) => void;
  onOpenTradingView: () => void;
  onRefreshLive: () => void;
  shortcutsDisabled?: boolean;
  onGripDragStart?: () => void;
  onGripDragEnd?: () => void;
}

const TIMEFRAMES: Timeframe[] = ['1m', '3m', '5m', '15m', '1h'];
type DragMode = 'NONE' | 'PAN_XY' | 'SCALE_Y' | 'SCALE_X' | 'SPLIT_OI' | 'SPLIT_VOL';

const loadPaneRatios = () => {
  try {
    const raw = JSON.parse(localStorage.getItem('pulseflow-pane-ratios') || 'null');
    if (raw && raw.price >= 0.3 && raw.price <= 0.8 && raw.oi >= 0.08 && raw.oi <= 0.4) {
      return { price: Number(raw.price), oi: Number(raw.oi) };
    }
  } catch {
    // ignore
  }
  return { price: 0.56, oi: 0.2 };
};

export const InteractiveChart: React.FC<InteractiveChartProps> = ({
  snapshot,
  timeframe,
  onChangeTimeframe,
  onAddBaseline,
  onToggleBaselineState,
  onOpenTradingView,
  onRefreshLive,
  shortcutsDisabled = false,
  onGripDragStart,
  onGripDragEnd,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);

  const viewRef = useRef({
    visibleCount: 44,
    panOffset: 0,
    pricePanOffset: 0,
    priceScaleZoom: 1,
  });

  // Draggable internal pane split ratios (Price vs OI Flow vs Volume/15m Flow)
  const ratiosRef = useRef(loadPaneRatios());
  const hoverRef = useRef({ x: 0, y: 0, active: false });
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const countdownRef = useRef('03:10');
  const [showOrderMenu, setShowOrderMenu] = useState(false);
  const [orderSide, setOrderSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderState, setOrderState] = useState<'GIVEN' | 'EXECUTING'>('GIVEN');
  const [orderPrice, setOrderPrice] = useState('');
  const [showKeyLevels, setShowKeyLevels] = useState(true);
  const showKeyLevelsRef = useRef(true);
  showKeyLevelsRef.current = showKeyLevels;
  const [hoveredSignal, setHoveredSignal] = useState<{
    detail: CandleSignalDetail;
    x: number;
    y: number;
    containerW: number;
    containerH: number;
  } | null>(null);
  const lastSignalKeyRef = useRef('');

  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startVisible: number;
    startScaleY: number;
    startPriceRatio: number;
    startOiRatio: number;
    priceSpan: number;
  }>({
    mode: 'NONE',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startVisible: 44,
    startScaleY: 1,
    startPriceRatio: 0.56,
    startOiRatio: 0.2,
    priceSpan: 100,
  });

  const layoutRef = useRef({
    leftPad: 10,
    rightAxisW: 96,
    plotW: 600,
    priceTop: 30,
    priceH: 260,
    oiDividerY: 300,
    oiTop: 310,
    oiH: 100,
    volDividerY: 416,
    histTop: 424,
    histH: 80,
    timeAxisTop: 504,
    usableH: 480,
    priceSpan: 100,
  });

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const snap = snapshotRef.current;
    const view = viewRef.current;
    const ratios = ratiosRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = container.clientWidth;
    const height = Math.max(360, container.clientHeight || 520);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#0c1118';
    ctx.fillRect(0, 0, width, height);

    const rightAxisW = 96;
    const leftPad = 10;
    const plotW = Math.max(140, width - rightAxisW - leftPad);

    const priceTop = 28;
    const bottomAxisH = 26;
    const gapBetween = 18;
    const usableH = Math.max(240, height - priceTop - bottomAxisH - gapBetween * 2);

    const priceH = Math.max(120, Math.round(usableH * ratios.price));
    const oiDividerY = priceTop + priceH + gapBetween / 2;
    const oiTop = priceTop + priceH + gapBetween;
    const oiH = Math.max(48, Math.round(usableH * ratios.oi));
    const volDividerY = oiTop + oiH + gapBetween / 2;
    const histTop = oiTop + oiH + gapBetween;
    const histH = Math.max(44, height - bottomAxisH - histTop);
    const timeAxisTop = histTop + histH;

    const total = snap.candles.length;
    const count = Math.max(8, Math.min(Math.max(8, total), view.visibleCount));
    const maxOffset = Math.max(0, total - Math.min(6, count));
    const minOffset = -Math.floor(count * 0.35);
    const safeOffset = Math.max(minOffset, Math.min(maxOffset, view.panOffset));

    const endIdx = Math.min(total, Math.max(1, total - safeOffset));
    const startIdx = Math.max(0, total - safeOffset - count);
    const slice = snap.candles.slice(startIdx, endIdx);
    if (!slice.length) {
      if (lastSignalKeyRef.current) {
        lastSignalKeyRef.current = '';
        setHoveredSignal(null);
      }
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        snap.feedError ? `Live Feed Offline · ${snap.feedError}` : snap.sourceLabel || 'Waiting for live exchange candles...',
        width / 2,
        height / 2
      );
      ctx.restore();
      return;
    }

    let rawMin = Math.min(...slice.map((c) => c.low));
    let rawMax = Math.max(...slice.map((c) => c.high));
    const autoPad = Math.max((rawMax - rawMin) * 0.14, snap.symbol.strikeStep * 0.35);
    rawMin -= autoPad;
    rawMax += autoPad;

    const mid = (rawMin + rawMax) / 2;
    const halfSpan = ((rawMax - rawMin) / 2) / Math.max(0.25, Math.min(5, view.priceScaleZoom));
    const minP = mid - halfSpan + view.pricePanOffset;
    const maxP = mid + halfSpan + view.pricePanOffset;
    const priceSpan = Math.max(0.01, maxP - minP);

    layoutRef.current = {
      leftPad,
      rightAxisW,
      plotW,
      priceTop,
      priceH,
      oiDividerY,
      oiTop,
      oiH,
      volDividerY,
      histTop,
      histH,
      timeAxisTop,
      usableH,
      priceSpan,
    };

    const priceToY = (p: number) => priceTop + ((maxP - p) / priceSpan) * priceH;
    const yToPrice = (y: number) => maxP - ((y - priceTop) / priceH) * priceSpan;

    // Axis separator lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(leftPad + plotW, 0);
    ctx.lineTo(leftPad + plotW, height);
    ctx.moveTo(0, timeAxisTop);
    ctx.lineTo(width, timeAxisTop);
    ctx.stroke();

    // Subtle horizontal grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.065)';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const gridRows = Math.max(4, Math.min(8, Math.round(priceH / 52)));
    for (let i = 0; i <= gridRows; i++) {
      const p = minP + (priceSpan * i) / gridRows;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(leftPad, y);
      ctx.lineTo(leftPad + plotW, y);
      ctx.stroke();
      ctx.fillStyle = '#7c8da5';
      ctx.fillText(
        p.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        leftPad + plotW + 6,
        y
      );
    }

    const stepX = plotW / count;
    const slotShift = startIdx - (total - safeOffset - count);
    const idxToX = (i: number) => leftPad + stepX * (i + slotShift) + stepX / 2;
    const candleW = Math.max(2.5, Math.min(18, stepX * 0.64));
    const vStep = Math.max(4, Math.floor(count / 6));

    // Vertical grid
    for (let i = 0; i < slice.length; i += vStep) {
      const x = Math.round(idxToX(i)) + 0.5;
      if (x < leftPad || x > leftPad + plotW) continue;
      ctx.beginPath();
      ctx.moveTo(x, priceTop);
      ctx.lineTo(x, timeAxisTop);
      ctx.stroke();
    }

    // Clip price pane
    ctx.save();
    ctx.beginPath();
    ctx.rect(leftPad, priceTop, plotW, priceH);
    ctx.clip();

    // Order baselines (SOLID = GIVEN, DOTTED = EXECUTING)
    const pillQueue: Array<{ rawY: number; text: string; color: string; solid: boolean }> = [];
    for (const bl of snap.baselines) {
      if (bl.price < minP - priceSpan * 0.05 || bl.price > maxP + priceSpan * 0.05) continue;
      const y = Math.round(priceToY(bl.price)) + 0.5;
      const isBuy = bl.side === 'BUY';
      const lineColor = isBuy ? '#10b981' : '#f43f5e';

      ctx.save();
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = bl.state === 'GIVEN' ? 1.5 : 1.4;
      ctx.globalAlpha = 0.85;
      ctx.setLineDash(bl.state === 'EXECUTING' ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(leftPad, y);
      ctx.lineTo(leftPad + plotW, y);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.font = '600 9px "Inter", sans-serif';
      ctx.fillStyle = isBuy ? 'rgba(16, 185, 129, 0.85)' : 'rgba(244, 63, 94, 0.85)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(
        `${bl.label} · ${bl.state === 'GIVEN' ? 'GIVEN' : 'EXEC'}`,
        leftPad + 6,
        y - 2
      );
      ctx.restore();

      pillQueue.push({
        rawY: y,
        text: `${bl.price.toFixed(0)}`,
        color: lineColor,
        solid: bl.state === 'GIVEN',
      });
    }

    // Candlesticks + Buy/Exit dots + Signal Tags
    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      const x = idxToX(i);
      if (x + candleW < leftPad || x - candleW > leftPad + plotW) continue;
      const bull = c.close >= c.open;
      const color = bull ? '#10b981' : '#f43f5e';

      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.fillRect(
        x - candleW / 2,
        Math.min(yOpen, yClose),
        candleW,
        Math.max(2, Math.abs(yClose - yOpen))
      );

      if (c.buyDot) {
        ctx.fillStyle = '#22c55e';
        ctx.beginPath();
        ctx.arc(x, yLow + 7, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      if (c.exitDot) {
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(x, yHigh - 7, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      if (c.signalTag) {
        const isBearTag = c.signalDetail
          ? c.signalDetail.direction === 'BEARISH'
          : c.signalTag === 'FLIP BEAR' || c.signalTag === 'S-A' || c.signalTag === 'SELL' || c.signalTag === 'SQZ DN' || c.signalTag === 'CE WALL' || c.signalTag === 'VWAP -' || c.signalTag === 'EXIT';
        const isSqueeze = c.signalTag === 'SQZ UP' || c.signalTag === 'SQZ DN';
        const isExhaust = c.signalTag === 'EXHAUST';
        const tagY = isBearTag ? yHigh - 17 : yLow + 19;
        ctx.font = '700 8.5px "Inter", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const tw = ctx.measureText(c.signalTag).width + 8;
        ctx.fillStyle = isExhaust
          ? 'rgba(245, 158, 11, 0.24)'
          : isSqueeze
            ? isBearTag ? 'rgba(225, 29, 72, 0.34)' : 'rgba(16, 185, 129, 0.34)'
            : isBearTag ? 'rgba(244, 63, 94, 0.22)' : 'rgba(16, 185, 129, 0.22)';
        ctx.strokeStyle = isExhaust ? '#f59e0b' : isBearTag ? '#f43f5e' : '#10b981';
        ctx.lineWidth = isSqueeze ? 1.4 : 1;
        ctx.beginPath();
        ctx.roundRect(x - tw / 2, tagY - 7, tw, 14, 3);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = isExhaust ? '#fde68a' : isBearTag ? '#fda4af' : '#6ee7b7';
        ctx.fillText(c.signalTag, x, tagY);
      }
    }

    // Key Reference Lines: DH / DL / PDC (strictly today's latest IST session date)
    if (showKeyLevelsRef.current && snap.candles.length > 0) {
      const toIstDate = (ts: number) =>
        new Date(ts * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const latestDate = toIstDate(snap.candles[snap.candles.length - 1].time);
      const todayCandles = snap.candles.filter((c) => toIstDate(c.time) === latestDate);
      const dhSrc = todayCandles.length > 0 ? todayCandles : snap.candles;
      const dayHigh = Math.max(...dhSrc.map((c) => c.high));
      const dayLow = Math.min(...dhSrc.map((c) => c.low));
      const keyLevels = [
        { p: dayHigh, label: 'DH', color: 'rgba(16, 185, 129, 0.55)' },
        { p: dayLow, label: 'DL', color: 'rgba(244, 63, 94, 0.55)' },
        { p: snap.prevClose, label: 'PDC', color: 'rgba(148, 163, 184, 0.5)' },
      ];
      for (const kl of keyLevels) {
        if (kl.p < minP || kl.p > maxP) continue;
        const ky = Math.round(priceToY(kl.p)) + 0.5;
        ctx.save();
        ctx.strokeStyle = kl.color;
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(leftPad, ky);
        ctx.lineTo(leftPad + plotW, ky);
        ctx.stroke();
        ctx.font = '600 8.5px "JetBrains Mono", monospace';
        ctx.fillStyle = kl.color;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${kl.label} ${kl.p.toFixed(1)}`, leftPad + plotW - 6, ky - 2);
        ctx.restore();
      }
    }

    const spotY = priceToY(snap.spot);
    if (snap.spot > 0 && spotY >= priceTop && spotY <= priceTop + priceH) {
      ctx.save();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(leftPad, spotY);
      ctx.lineTo(leftPad + plotW, spotY);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // end clip

    // Right-axis baseline pills
    pillQueue.sort((a, b) => a.rawY - b.rawY);
    let lastY = priceTop - 8;
    for (const pill of pillQueue) {
      const clampedY = Math.max(priceTop + 8, Math.min(priceTop + priceH - 8, pill.rawY));
      const py = Math.max(clampedY, lastY + 15);
      if (py > priceTop + priceH - 6) continue;
      lastY = py;

      if (Math.abs(py - pill.rawY) > 1.5) {
        ctx.strokeStyle = pill.color;
        ctx.beginPath();
        ctx.moveTo(leftPad + plotW, pill.rawY);
        ctx.lineTo(leftPad + plotW + 4, py);
        ctx.stroke();
      }
      ctx.fillStyle = pill.color;
      ctx.beginPath();
      ctx.roundRect(leftPad + plotW + 4, py - 7, rightAxisW - 8, 14, 3);
      ctx.fill();
      ctx.fillStyle = '#070b0f';
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${pill.solid ? '━' : '┈'} ${pill.text}`, leftPad + plotW + rightAxisW / 2, py);
    }

    // ALWAYS-VISIBLE live spot pill (only when spot > 0)
    if (snap.spot > 0) {
      const isAbove = spotY < priceTop + 13;
      const isBelow = spotY > priceTop + priceH - 13;
      const pinnedSpotY = Math.max(priceTop + 13, Math.min(priceTop + priceH - 13, spotY));
      ctx.fillStyle = isAbove || isBelow ? '#0e7490' : '#0891b2';
      ctx.beginPath();
      ctx.roundRect(leftPad + plotW + 2, pinnedSpotY - 13, rightAxisW - 5, 26, 4);
      ctx.fill();
      if (isAbove || isBelow) {
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.fillStyle = '#ecfeff';
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const arrowPrefix = isAbove ? '▲ ' : isBelow ? '▼ ' : '';
      ctx.fillText(`${arrowPrefix}${snap.spot.toFixed(2)}`, leftPad + plotW + rightAxisW / 2, pinnedSpotY - 5);
      ctx.font = '500 8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#cffafe';
      ctx.fillText(countdownRef.current, leftPad + plotW + rightAxisW / 2, pinnedSpotY + 6);
    }

    // Hovered candle readout + hoverable Signal Reason Popover detection
    let displayCandle = slice[slice.length - 1];
    let hoveredIdx = -1;
    let foundSignal: {
      detail: CandleSignalDetail;
      x: number;
      y: number;
      containerW: number;
      containerH: number;
    } | null = null;

    if (hoverRef.current.active && hoverRef.current.x >= leftPad && hoverRef.current.x <= leftPad + plotW) {
      const idx = Math.floor((hoverRef.current.x - leftPad) / stepX - slotShift);
      if (idx >= 0 && idx < slice.length) {
        displayCandle = slice[idx];
        hoveredIdx = idx;
      }

      // Snap to nearest signal dot/tag within 16px so hovering a signal badge immediately reveals its reason card
      if (
        dragRef.current.mode === 'NONE' &&
        hoverRef.current.y >= priceTop &&
        hoverRef.current.y <= priceTop + priceH
      ) {
        let bestDist = 22;
        for (let i = 0; i < slice.length; i++) {
          const sc = slice[i];
          if (!sc.signalDetail) continue;
          const sx = idxToX(i);
          const dx = Math.abs(hoverRef.current.x - sx);
          if (dx > Math.max(16, stepX * 0.7)) continue;
          const isBear = sc.signalDetail.direction === 'BEARISH';
          const anchorY = isBear ? priceToY(sc.high) - 14 : priceToY(sc.low) + 14;
          const dy = Math.abs(hoverRef.current.y - anchorY);
          const candleTop = priceToY(sc.high) - 26;
          const candleBot = priceToY(sc.low) + 28;
          const overCandleOrBadge = hoverRef.current.y >= candleTop && hoverRef.current.y <= candleBot;
          if (overCandleOrBadge && (dx + dy * 0.25 < bestDist || i === hoveredIdx)) {
            bestDist = dx + dy * 0.25;
            foundSignal = {
              detail: sc.signalDetail,
              x: sx,
              y: anchorY,
              containerW: width,
              containerH: height,
            };
          }
        }
      }
    }

    if (foundSignal) {
      ctx.save();
      ctx.strokeStyle = foundSignal.detail.direction === 'BULLISH' ? '#34d399' : '#fb7185';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(foundSignal.x, foundSignal.y, 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const nextSigKey = foundSignal
      ? `${snap.symbol.symbol}:${foundSignal.detail.timeLabel}:${foundSignal.detail.tag}:${Math.round(foundSignal.x)}`
      : '';
    if (nextSigKey !== lastSignalKeyRef.current) {
      lastSignalKeyRef.current = nextSigKey;
      setHoveredSignal(foundSignal);
    }

    // OHLC HUD
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(
      `[${displayCandle.label}]  O ${displayCandle.open.toFixed(2)}  H ${displayCandle.high.toFixed(2)}  L ${displayCandle.low.toFixed(2)}  C ${displayCandle.close.toFixed(2)}`,
      leftPad + 4,
      8
    );

    // ---------------------------------------------------------
    // DRAGGABLE INTERNAL DIVIDER 1 (Price ↕ OI Flow)
    // ---------------------------------------------------------
    const nearOiSplit =
      dragRef.current.mode === 'SPLIT_OI' ||
      (hoverRef.current.active && Math.abs(hoverRef.current.y - oiDividerY) <= 6);
    ctx.strokeStyle = nearOiSplit ? '#22d3ee' : '#243244';
    ctx.lineWidth = nearOiSplit ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(leftPad, Math.round(oiDividerY) + 0.5);
    ctx.lineTo(width, Math.round(oiDividerY) + 0.5);
    ctx.stroke();

    // Small center grab pill on divider
    ctx.fillStyle = nearOiSplit ? '#22d3ee' : '#334155';
    ctx.beginPath();
    ctx.roundRect(leftPad + plotW / 2 - 18, oiDividerY - 1.5, 36, 3, 2);
    ctx.fill();

    ctx.font = '600 9.5px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(
      snap.marketMode === 'FUTURES'
        ? 'Sell · Buy · CVD Flow (Lakhs)  ↕ drag bar'
        : 'CE · PE · Net OI Flow (Lakhs)  ↕ drag bar',
      leftPad + 4,
      oiTop - 1
    );

    const oiVals = slice.flatMap((c) => [c.ceOiFlow, c.peOiFlow, c.netOiFlow, 0]);
    const minOI = Math.min(...oiVals);
    const maxOI = Math.max(...oiVals);
    const oiSpan = Math.max(1, maxOI - minOI);
    const oiToY = (v: number) => oiTop + 12 + ((maxOI - v) / oiSpan) * Math.max(16, oiH - 16);

    const drawSeries = (key: 'ceOiFlow' | 'peOiFlow' | 'netOiFlow', color: string, dashed = false) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      slice.forEach((c, i) => {
        const x = idxToX(i);
        const y = oiToY(c[key]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    };
    drawSeries('ceOiFlow', '#f43f5e');
    drawSeries('peOiFlow', '#10b981');
    drawSeries('netOiFlow', '#f59e0b', true);

    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f43f5e';
    ctx.fillText(`+${displayCandle.ceOiFlow.toFixed(1)}L`, leftPad + plotW + 6, oiToY(displayCandle.ceOiFlow));
    ctx.fillStyle = '#10b981';
    ctx.fillText(`+${displayCandle.peOiFlow.toFixed(1)}L`, leftPad + plotW + 6, oiToY(displayCandle.peOiFlow));
    ctx.fillStyle = '#f59e0b';
    ctx.fillText(`${displayCandle.netOiFlow >= 0 ? '+' : ''}${displayCandle.netOiFlow.toFixed(1)}L`, leftPad + plotW + 6, oiToY(displayCandle.netOiFlow));

    // ---------------------------------------------------------
    // DRAGGABLE INTERNAL DIVIDER 2 (OI Flow ↕ Volume / 15m Flow)
    // ---------------------------------------------------------
    const nearVolSplit =
      dragRef.current.mode === 'SPLIT_VOL' ||
      (hoverRef.current.active && Math.abs(hoverRef.current.y - volDividerY) <= 6);
    ctx.strokeStyle = nearVolSplit ? '#10b981' : '#243244';
    ctx.lineWidth = nearVolSplit ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(leftPad, Math.round(volDividerY) + 0.5);
    ctx.lineTo(width, Math.round(volDividerY) + 0.5);
    ctx.stroke();

    ctx.fillStyle = nearVolSplit ? '#10b981' : '#334155';
    ctx.beginPath();
    ctx.roundRect(leftPad + plotW / 2 - 18, volDividerY - 1.5, 36, 3, 2);
    ctx.fill();

    ctx.font = '600 9.5px "Inter", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Volume & 15m Net Flow  ↕ drag bar', leftPad + 4, histTop - 1);

    const maxHist = Math.max(20, ...slice.map((c) => Math.abs(c.deltaLots15m)));
    const midHistY = histTop + 12 + Math.max(12, (histH - 14) / 2);
    const maxBarHalf = Math.max(8, (histH - 16) / 2);

    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      const x = idxToX(i);
      const barH = (Math.abs(c.deltaLots15m) / maxHist) * maxBarHalf;
      ctx.fillStyle = c.deltaLots15m >= 0 ? 'rgba(16, 185, 129, 0.85)' : 'rgba(244, 63, 94, 0.85)';
      ctx.fillRect(x - candleW / 2, c.deltaLots15m >= 0 ? midHistY - barH : midHistY, candleW, barH);
    }

    ctx.fillStyle = displayCandle.deltaLots15m >= 0 ? '#10b981' : '#f43f5e';
    ctx.beginPath();
    ctx.roundRect(leftPad + plotW + 4, midHistY - 8, rightAxisW - 8, 16, 3);
    ctx.fill();
    ctx.fillStyle = '#070b0f';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${displayCandle.deltaLots15m >= 0 ? '+' : ''}${displayCandle.deltaLots15m.toFixed(1)}k`,
      leftPad + plotW + rightAxisW / 2,
      midHistY
    );

    // Time axis labels
    ctx.fillStyle = '#7c8da5';
    ctx.font = '500 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < slice.length; i += vStep) {
      const x = idxToX(i);
      if (x < leftPad + 16 || x > leftPad + plotW - 16) continue;
      ctx.fillText(slice[i].label, x, timeAxisTop + 6);
    }

    // Crosshair
    if (hoverRef.current.active && !nearOiSplit && !nearVolSplit) {
      const { x, y } = hoverRef.current;
      if (x >= leftPad && x <= leftPad + plotW && y >= priceTop && y <= timeAxisTop) {
        ctx.save();
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.32)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, priceTop);
        ctx.lineTo(x, timeAxisTop);
        ctx.moveTo(leftPad, y);
        ctx.lineTo(leftPad + plotW, y);
        ctx.stroke();
        ctx.restore();

        if (y >= priceTop && y <= priceTop + priceH) {
          ctx.fillStyle = '#334155';
          ctx.beginPath();
          ctx.roundRect(leftPad + plotW + 2, y - 8, rightAxisW - 5, 16, 3);
          ctx.fill();
          ctx.fillStyle = '#f8fafc';
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(yToPrice(y).toFixed(2), leftPad + plotW + rightAxisW / 2, y);
        }
        if (hoveredIdx >= 0) {
          const cx = idxToX(hoveredIdx);
          ctx.fillStyle = '#334155';
          ctx.beginPath();
          ctx.roundRect(cx - 24, timeAxisTop + 2, 48, 18, 3);
          ctx.fill();
          ctx.fillStyle = '#f8fafc';
          ctx.font = '600 9.5px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(slice[hoveredIdx].label, cx, timeAxisTop + 11);
        }
      }
    }

    ctx.restore();
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      drawFrame();
    });
  }, [drawFrame]);

  useEffect(() => {
    viewRef.current.panOffset = 0;
    viewRef.current.pricePanOffset = 0;
    viewRef.current.priceScaleZoom = 1;
    scheduleDraw();
  }, [snapshot.symbol.symbol, timeframe, scheduleDraw]);

  useEffect(() => {
    scheduleDraw();
  }, [snapshot, scheduleDraw]);

  // Native NON-PASSIVE wheel listener -> scrolls ONLY chart, never page
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey || e.shiftKey) {
        viewRef.current.priceScaleZoom = Math.max(
          0.25,
          Math.min(5, viewRef.current.priceScaleZoom * (e.deltaY > 0 ? 0.88 : 1.14))
        );
      } else {
        const deltaBars = Math.max(2, Math.round(viewRef.current.visibleCount * 0.12));
        viewRef.current.visibleCount = Math.max(
          8,
          Math.min(
            Math.max(20, snapshotRef.current.candles.length),
            viewRef.current.visibleCount + (e.deltaY > 0 ? deltaBars : -deltaBars)
          )
        );
      }
      scheduleDraw();
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [scheduleDraw]);

  // Keyboard shortcuts (pan arrows, zoom X/Y, DH/DL toggle, Order Line quick-place)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showOrderMenu && e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setShowOrderMenu(false);
        return;
      }
      if (shortcutsDisabled) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'r' || e.key === 'R') {
        viewRef.current = { visibleCount: 44, panOffset: 0, pricePanOffset: 0, priceScaleZoom: 1 };
        scheduleDraw();
      } else if (e.key === '+' || e.key === '=') {
        if (e.shiftKey) {
          viewRef.current.priceScaleZoom = Math.min(5, viewRef.current.priceScaleZoom * 1.18);
        } else {
          viewRef.current.visibleCount = Math.max(8, viewRef.current.visibleCount - 6);
        }
        scheduleDraw();
      } else if (e.key === '-' || e.key === '_') {
        if (e.shiftKey) {
          viewRef.current.priceScaleZoom = Math.max(0.25, viewRef.current.priceScaleZoom * 0.85);
        } else {
          viewRef.current.visibleCount = Math.min(Math.max(20, snapshotRef.current.candles.length), viewRef.current.visibleCount + 6);
        }
        scheduleDraw();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        viewRef.current.panOffset += 3;
        scheduleDraw();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        viewRef.current.panOffset -= 3;
        scheduleDraw();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        viewRef.current.pricePanOffset += layoutRef.current.priceSpan * 0.06;
        scheduleDraw();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        viewRef.current.pricePanOffset -= layoutRef.current.priceSpan * 0.06;
        scheduleDraw();
      } else if (e.key === 'h' || e.key === 'H') {
        setShowKeyLevels((v) => !v);
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        setOrderPrice(snapshotRef.current.spot > 0 ? snapshotRef.current.spot.toFixed(0) : '');
        setShowOrderMenu((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [scheduleDraw, showOrderMenu, shortcutsDisabled]);

  useEffect(() => {
    scheduleDraw();
  }, [showKeyLevels, scheduleDraw]);

  useEffect(() => {
    if (!snapshot.marketOpen && !snapshot.sourceLabel.includes('Sim')) {
      countdownRef.current = 'EOD';
      scheduleDraw();
      return;
    }
    const tfSeconds =
      timeframe === '1m' ? 60 : timeframe === '3m' ? 180 : timeframe === '5m' ? 300 : timeframe === '15m' ? 900 : 3600;
    const tick = () => {
      const rem = tfSeconds - (Math.floor(Date.now() / 1000) % tfSeconds);
      countdownRef.current = `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;
      scheduleDraw();
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [timeframe, snapshot.marketOpen, snapshot.sourceLabel, scheduleDraw]);

  useEffect(() => {
    const obs = new ResizeObserver(() => scheduleDraw());
    if (containerRef.current) obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, [scheduleDraw]);

  const detectZone = (x: number, y: number): DragMode => {
    const m = layoutRef.current;
    if (Math.abs(y - m.oiDividerY) <= 7) return 'SPLIT_OI';
    if (Math.abs(y - m.volDividerY) <= 7) return 'SPLIT_VOL';
    if (x > m.leftPad + m.plotW) return 'SCALE_Y';
    if (y > m.timeAxisTop) return 'SCALE_X';
    return 'PAN_XY';
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const mode = detectZone(x, y);

    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: viewRef.current.panOffset,
      startPanY: viewRef.current.pricePanOffset,
      startVisible: viewRef.current.visibleCount,
      startScaleY: viewRef.current.priceScaleZoom,
      startPriceRatio: ratiosRef.current.price,
      startOiRatio: ratiosRef.current.oi,
      priceSpan: layoutRef.current.priceSpan,
    };

    (e.currentTarget as HTMLElement).style.cursor =
      mode === 'SCALE_Y' || mode === 'SPLIT_OI' || mode === 'SPLIT_VOL'
        ? 'ns-resize'
        : mode === 'SCALE_X'
          ? 'ew-resize'
          : 'grabbing';
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    hoverRef.current = { x, y, active: true };

    const d = dragRef.current;
    const m = layoutRef.current;
    if (d.mode === 'NONE') {
      const z = detectZone(x, y);
      (e.currentTarget as HTMLElement).style.cursor =
        z === 'SCALE_Y' || z === 'SPLIT_OI' || z === 'SPLIT_VOL'
          ? 'ns-resize'
          : z === 'SCALE_X'
            ? 'ew-resize'
            : 'crosshair';
      scheduleDraw();
      return;
    }

    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const dr = dy / Math.max(200, m.usableH);

    if (d.mode === 'SPLIT_OI') {
      const nextPrice = Math.max(0.28, Math.min(0.76, d.startPriceRatio + dr));
      const actualDelta = nextPrice - d.startPriceRatio;
      const nextOi = Math.max(0.1, Math.min(0.45, d.startOiRatio - actualDelta));
      ratiosRef.current = { price: nextPrice, oi: nextOi };
    } else if (d.mode === 'SPLIT_VOL') {
      const nextOi = Math.max(0.08, Math.min(0.84 - d.startPriceRatio, d.startOiRatio + dr));
      ratiosRef.current = { price: d.startPriceRatio, oi: nextOi };
    } else if (d.mode === 'PAN_XY') {
      viewRef.current.panOffset = d.startPanX + dx * (d.startVisible / Math.max(120, m.plotW));
      viewRef.current.pricePanOffset = d.startPanY + dy * (d.priceSpan / Math.max(120, m.priceH));
    } else if (d.mode === 'SCALE_Y') {
      viewRef.current.priceScaleZoom = Math.max(0.25, Math.min(5, d.startScaleY * Math.exp(-dy * 0.008)));
    } else if (d.mode === 'SCALE_X') {
      viewRef.current.visibleCount = Math.max(
        8,
        Math.min(Math.max(20, snapshotRef.current.candles.length), Math.round(d.startVisible * Math.exp(-dx * 0.006)))
      );
    }
    scheduleDraw();
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (dragRef.current.mode === 'SPLIT_OI' || dragRef.current.mode === 'SPLIT_VOL') {
      try {
        localStorage.setItem('pulseflow-pane-ratios', JSON.stringify(ratiosRef.current));
      } catch {
        // ignore
      }
    }
    dragRef.current.mode = 'NONE';
    (e.currentTarget as HTMLElement).style.cursor = 'crosshair';
  };

  const handleReset = () => {
    viewRef.current = { visibleCount: 44, panOffset: 0, pricePanOffset: 0, priceScaleZoom: 1 };
    scheduleDraw();
  };

  const submitBaseline = () => {
    const parsed = Number(orderPrice || snapshot.spot.toFixed(0));
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const isFut = snapshot.marketMode === 'FUTURES';
    onAddBaseline({
      price: parsed,
      side: orderSide,
      label: isFut
        ? orderSide === 'BUY'
          ? 'BUY order'
          : 'SELL order'
        : orderSide === 'BUY'
          ? 'PE writer'
          : 'CE writer',
      strike: isFut
        ? Number(parsed.toFixed(2))
        : Math.round(parsed / snapshot.symbol.strikeStep) * snapshot.symbol.strikeStep,
      state: orderState,
      lots: 50,
    });
    setShowOrderMenu(false);
    setOrderPrice('');
  };

  return (
    <section className="terminal-panel flex flex-col overflow-hidden h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2736] bg-[#0e141d] px-3 py-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <div
            draggable
            onDragStart={onGripDragStart}
            onDragEnd={onGripDragEnd}
            title="Drag this handle to dock chart left or right"
            className="cursor-grab active:cursor-grabbing rounded p-1 text-slate-400 hover:bg-[#1a2534] hover:text-emerald-300"
          >
            <GripHorizontal className="h-3.5 w-3.5" />
          </div>
          <span className="text-[11px] font-bold tracking-wider text-slate-200">
            PRICE CHART
          </span>
          <span className="text-[11px] text-slate-400">
            {snapshot.symbol.displayName} · {timeframe}
          </span>

          <div className="ml-1 flex items-center gap-0.5 rounded border border-[#1e2a3a] bg-[#090d12] p-0.5">
            {TIMEFRAMES.map((item) => (
              <button
                key={item}
                onClick={() => onChangeTimeframe(item)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer ${
                  timeframe === item ? 'bg-amber-400 text-[#0c1118]' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => {
              setShowKeyLevels((v) => !v);
              setTimeout(() => scheduleDraw(), 0);
            }}
            title="Toggle Day High / Day Low / Prev Close"
            className={`rounded border px-2 py-0.5 text-[10px] font-semibold cursor-pointer ${
              showKeyLevels
                ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                : 'border-[#223042] bg-[#131b26] text-slate-400'
            }`}
          >
            DH/DL
          </button>
          <button
            onClick={handleReset}
            title="Go to Live & reset scale (R)"
            className="rounded border border-cyan-500/35 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20 cursor-pointer"
          >
            Go to Live
          </button>
          <button
            onClick={onRefreshLive}
            title="Refresh live price & option chain"
            className="rounded border border-[#223042] bg-[#131b26] p-1 text-slate-300 hover:text-emerald-300 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
          </button>

          <div className="relative">
            <button
              onClick={() => {
                setOrderPrice(snapshot.spot.toFixed(0));
                setShowOrderMenu((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
            >
              <Layers className="h-3 w-3" />
              Order Line
            </button>
            {showOrderMenu && (
              <div className="absolute right-0 top-full mt-1.5 w-60 rounded-lg border border-[#2b3a4f] bg-[#10161f] p-2.5 shadow-2xl z-40 space-y-2">
                <div className="text-[11px] font-semibold text-slate-200">Add Order Baseline</div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    onClick={() => setOrderSide('BUY')}
                    className={`rounded py-1 text-[10.5px] font-bold cursor-pointer ${
                      orderSide === 'BUY' ? 'bg-emerald-500 text-[#06120e]' : 'bg-[#18212e] text-slate-300'
                    }`}
                  >
                    BUY (Green)
                  </button>
                  <button
                    onClick={() => setOrderSide('SELL')}
                    className={`rounded py-1 text-[10.5px] font-bold cursor-pointer ${
                      orderSide === 'SELL' ? 'bg-rose-500 text-white' : 'bg-[#18212e] text-slate-300'
                    }`}
                  >
                    SELL (Red)
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    onClick={() => setOrderState('GIVEN')}
                    className={`rounded py-1 text-[10px] font-semibold cursor-pointer ${
                      orderState === 'GIVEN' ? 'bg-slate-200 text-[#0c1118]' : 'bg-[#18212e] text-slate-400'
                    }`}
                  >
                    ━━ Solid (Given)
                  </button>
                  <button
                    onClick={() => setOrderState('EXECUTING')}
                    className={`rounded py-1 text-[10px] font-semibold cursor-pointer ${
                      orderState === 'EXECUTING' ? 'bg-amber-400 text-[#0c1118]' : 'bg-[#18212e] text-slate-400'
                    }`}
                  >
                    ┈ Dotted (Exec)
                  </button>
                </div>
                <input
                  autoFocus
                  type="number"
                  value={orderPrice}
                  onChange={(e) => setOrderPrice(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      submitBaseline();
                    }
                  }}
                  className="w-full rounded border border-[#243244] bg-[#0a0f16] px-2 py-1 font-mono text-xs text-white outline-none focus:border-emerald-500"
                />
                <button
                  onClick={submitBaseline}
                  className="w-full rounded bg-emerald-500 py-1 text-[11px] font-bold text-[#06120e] hover:bg-emerald-400 cursor-pointer"
                >
                  Place Baseline
                </button>
              </div>
            )}
          </div>

          <button
            onClick={() => {
              viewRef.current.visibleCount = Math.max(8, viewRef.current.visibleCount - 6);
              scheduleDraw();
            }}
            className="rounded border border-[#223042] bg-[#131b26] p-1 text-slate-300 hover:bg-[#1a2534] cursor-pointer"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            onClick={() => {
              viewRef.current.visibleCount = Math.min(Math.max(20, snapshot.candles.length), viewRef.current.visibleCount + 6);
              scheduleDraw();
            }}
            className="rounded border border-[#223042] bg-[#131b26] p-1 text-slate-300 hover:bg-[#1a2534] cursor-pointer"
          >
            <Minus className="h-3 w-3" />
          </button>
          <button
            onClick={handleReset}
            title="Reset chart view"
            className="rounded border border-[#223042] bg-[#131b26] p-1 text-slate-300 hover:bg-[#1a2534] cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            onClick={onOpenTradingView}
            className="inline-flex items-center gap-1 rounded border border-blue-500/35 bg-blue-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-blue-300 hover:bg-blue-500/20 cursor-pointer"
          >
            <TrendingUp className="h-3 w-3" />
            TV
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 cursor-crosshair select-none touch-none overscroll-contain"
        onDoubleClick={handleReset}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          hoverRef.current.active = false;
          lastSignalKeyRef.current = '';
          setHoveredSignal(null);
          if (dragRef.current.mode === 'NONE') scheduleDraw();
        }}
      >
        <canvas ref={canvasRef} className="block h-full w-full" />

        {/* Expanded Hover Signal Breakdown Card */}
        {hoveredSignal && (() => {
          const { detail, x, y, containerW, containerH } = hoveredSignal;
          const isBull = detail.direction === 'BULLISH';
          const cardW = 304;
          const placeLeft = x + cardW + 24 > containerW - 90;
          const leftPx = Math.max(8, placeLeft ? x - cardW - 14 : x + 14);
          const topPx = Math.max(32, Math.min(containerH - 220, y - 40));

          return (
            <div
              style={{ left: `${leftPx}px`, top: `${topPx}px`, width: `${cardW}px` }}
              className={`pointer-events-none absolute z-30 rounded-lg border p-2.5 shadow-2xl backdrop-blur-md ${
                isBull
                  ? 'border-emerald-500/55 bg-[#0b151e]/95 shadow-emerald-950/50'
                  : 'border-rose-500/55 bg-[#160d14]/95 shadow-rose-950/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold ${
                    isBull
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  }`}
                >
                  {isBull ? '⚡' : '▼'} {detail.tag}
                </span>
                <span className="font-mono text-[10px] font-bold text-cyan-300 tabular-nums">
                  {detail.confidence}% CONFIDENCE
                </span>
              </div>

              <div className="mt-1.5 text-[11px] font-bold text-white leading-snug">
                {detail.title}
              </div>
              <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                Trigger {detail.triggerPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · {detail.timeLabel} IST
              </div>

              <div className="mt-2 grid grid-cols-2 gap-1.5 rounded border border-[#1f2d3d] bg-[#080d13]/90 p-1.5 font-mono text-[9.5px] tabular-nums">
                {snapshot.marketMode === 'FUTURES' ? (
                  <>
                    <div>
                      <span className="text-slate-500">Bar Buy: </span>
                      <span className="text-emerald-400 font-semibold">
                        +{detail.metrics.peDelta15mLots}k ({detail.metrics.peSpeed}x)
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Bar Sell: </span>
                      <span className="text-rose-400 font-semibold">
                        -{detail.metrics.ceDelta15mLots}k ({detail.metrics.ceSpeed}x)
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">VWAP Ref: </span>
                      <span className="text-slate-200 font-semibold">{detail.metrics.keyStrike}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Buy/Sell: </span>
                      <span className="text-cyan-300 font-semibold">{detail.metrics.pcr.toFixed(2)}x</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <span className="text-slate-500">15m PE: </span>
                      <span className={detail.metrics.peDelta15mLots >= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {detail.metrics.peDelta15mLots >= 0 ? '+' : ''}
                        {detail.metrics.peDelta15mLots}k ({detail.metrics.peSpeed}x)
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">15m CE: </span>
                      <span className={detail.metrics.ceDelta15mLots <= 0 ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                        {detail.metrics.ceDelta15mLots >= 0 ? '+' : ''}
                        {detail.metrics.ceDelta15mLots}k ({detail.metrics.ceSpeed}x)
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Covering: </span>
                      <span className={detail.metrics.shortCovering ? 'text-amber-300 font-bold' : 'text-slate-300'}>
                        {detail.metrics.shortCovering ? 'YES (Squeeze)' : 'No'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Key Wall: </span>
                      <span className="text-slate-200 font-semibold">
                        {detail.metrics.keyStrike} · PCR {detail.metrics.pcr.toFixed(2)}
                      </span>
                    </div>
                  </>
                )}
              </div>

              <ul className="mt-2 space-y-1 text-[10px] leading-snug text-slate-200">
                {detail.reasons.map((reason, rIdx) => (
                  <li key={rIdx} className="flex items-start gap-1.5">
                    <span className={isBull ? 'text-emerald-400' : 'text-rose-400'}>•</span>
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })()}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1b2736] bg-[#0a0f16] px-3 py-1.5 text-[10px] text-slate-400 shrink-0">
        <span>Drag plot: pan X/Y · Drag divider bars inside chart: resize Price / OI / Volume panes · Scroll: zoom chart</span>
        <div className="flex items-center gap-1">
          {snapshot.baselines.slice(0, 2).map((b) => (
            <button
              key={b.id}
              onClick={() => onToggleBaselineState(b.id)}
              className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] border cursor-pointer ${
                b.side === 'BUY' ? 'border-emerald-500/35 text-emerald-300' : 'border-rose-500/35 text-rose-300'
              }`}
            >
              {b.strike} {b.state === 'GIVEN' ? '━' : '┈'}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
};
