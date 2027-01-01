import React from 'react';
import { Sparkles, X, CheckCircle2 } from 'lucide-react';

export interface ReleaseNote {
  version: string;
  date: string;
  highlights: string[];
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '2.2.4',
    date: '01 Jan 2027',
    highlights: [
      'FIXED WRONG F&O MOVER % ON DHAN (e.g. CUPID +17% -> EXACT +6.09%): removed the open-price fallback completely; when Dhan resets net_change=0 and ohlc.close=last_price after 15:30 IST, PulseFlow now reads the official NSE daily bhavcopy PREV_CLOSE (nsearchives sec_bhavdata_full CSV) so every F&O stock mover matches Kite MCP & NSE to the exact decimal (PATANJALI +6.69%, CUPID +6.09%, DELHIVERY -7.30%)',
      'FIXED DHAN FUTURES POST-CLOSE prevClose: Futures mode now also uses net_change or previous-day closing bar when Dhan resets ohlc.close = last_price after market close',
    ],
  },
  {
    version: '2.2.3',
    date: '01 Jan 2027',
    highlights: [
      'FIXED DHAN POST-CLOSE SPOT prevClose RESET (+0.00%): when Dhan resets net_change = 0 and ohlc.close = last_price after 15:30 IST, getSpotAndVix() now falls back cleanly to the previous trading day\'s real closing bar so daily change, priceScore, and Main Trend stay identical to Kite MCP after market close',
    ],
  },
  {
    version: '2.2.2',
    date: '01 Jan 2027',
    highlights: [
      'FIXED DHAN 5-MINUTE OPTION OI RATE-LIMIT (RL001) & EMPTY-CACHE POISONING: paced /v2/charts/intraday strictly under Dhan\'s 5 req/sec quota (230ms global queue + automatic 429 retry + in-flight deduplication) and blocked empty maps from ever being cached for 5 minutes',
      '100% CONNECTOR PARITY ACROSS KITE & DHAN: added combined getSpotAndVix() so Dhan uses official exchange prevClose + live India VIX, populated Dhan bid/ask depth imbalance (ceQuote/peQuote), shared anchorLiveOiBar() updating BOTH todayBars and multi-day allBars during market hours, and unified Black-Scholes Greeks across all brokers',
    ],
  },
  {
    version: '2.2.1',
    date: '01 Jan 2027',
    highlights: [
      'CLEAN CONNECTOR vs ANALYSIS SEPARATION (IDENTICAL SIGNALS ON KITE & DHAN): refactored Kite MCP, DhanHQ v2, and NSE MCP into pure data connectors that all feed one single source-agnostic analysis pipeline (buildCanonicalOptionSnapshot -> oiAnalytics). Switching brokers no longer changes the Trend Meter, Momentum Banner, Call/Put Writers, PCR, Max Pain, or Chart Indicators',
      'DHAN 5-MINUTE HISTORICAL OPTION OI BARS + LIVE INDIA VIX: DhanHQ v2 now indexes all OPTIDX/OPTSTK/OPTFUT security IDs from Dhan\'s scrip master CSV, fetches real 5-day 5m historical OI bars for ATM±4 strikes (same window as Kite MCP), and fetches live India VIX (IDX_I #21) so Dhan produces the exact same last-15m velocity, writer entry times, and chart signals as Kite',
      'FIXED POST-CLOSE +0.00% F&O MOVERS ON DHAN: when Dhan resets ohlc.close = last_price and net_change = 0 after 15:30 IST, batch quotes now fall back to session open and rankFnoMovers excludes flat 0.00% stocks from Top Bullish',
    ],
  },
  {
    version: '2.2.0',
    date: '01 Jan 2027',
    highlights: [
      'AUTOMATIC MCX COMMODITIES ON DHANHQ v2 (ZERO MANUAL ENV IDS): CRUDEOIL, GOLD, SILVER, NATURALGAS, COPPER, ZINC, ALUMINIUM & LEAD now auto-resolve their active front-month security IDs directly from Dhan\'s scrip master CSV with IST 23:30 rollover and 23:35 MCX chart windows (no more DHAN_MCX_*_ID error)',
      'FULL FUTURES & ORDER FLOW MODE ON DHANHQ v2: switching to FUTURES while on Dhan Data API now streams real Dhan 5-level DOM (Bid/Ask depth), VWAP, Futures Basis, CVD, and all active NEAR/NEXT/FAR expiry contracts via /v2/marketfeed/quote + /v2/charts/intraday',
      'FIXED ALL DHANHQ v2 API EDGE CASES: fixed NSE stock options UnderlyingSeg (NSE_EQ instead of NSE_FNO), fixed 1-click Token Renewal (GET /v2/RenewToken instead of POST), added global serialized rate-limit queues (3.5s option-chain / 1.1s quotes + 30s 429 cache fallback), fixed post-close +0.00% F&O movers using net_change, fixed hyphenated futures symbols (BAJAJ-AUTO, NAM-INDIA), and hardened NaN/blank Greeks & previous_oi parsing',
    ],
  },
  {
    version: '2.1.0',
    date: '01 Jan 2027',
    highlights: [
      'UNIFIED DATA FEED FOR INDICES, ALL 220+ F&O STOCKS & TOP MOVERS: DhanHQ v2 now loads Dhan\'s official scrip master CSV to serve real Dhan intraday charts, option chains, and live Top Bullish / Top Bearish F&O movers (via /v2/marketfeed/quote) for EVERY NSE F&O stock as well as indices — zero silent Yahoo fallback and zero stale movers when switching feeds',
      'REAL 5-DAY HISTORICAL OI INDICATORS (NO MORE 0/0/0 PLACEHOLDERS): Kite MCP now preserves all 5 days of real 5-minute historical OI bars across daily sessions (resetting daily OI flow baseline per IST trading day), so past-day signals carry real 15m PE/CE deltas, real speeds, and real OI curves — removed the 0/0/0 placeholder signals',
    ],
  },
  {
    version: '2.0.3',
    date: '01 Jan 2027',
    highlights: [
      'RESTORED PAST-TIME INDICATORS ON ALL CONNECTIONS (Kite MCP, DhanHQ v2, NSE MCP): previous sessions and early-morning bars before today\'s first 5m OI bar now keep FLIP BULL/BEAR, VWAP +/-, PE/CE WALL, and FADE signals visible using real candle OHLCV, session VWAP & active OI walls (while keeping the OI Flow line honest at 0.0L when no historical 5m OI bar exists for that past timestamp)',
    ],
  },
  {
    version: '2.0.2',
    date: '01 Jan 2027',
    highlights: [
      'FIXED MISSING INDICATORS & TREND SPEED IN DHAN / NSE MCP MODES: chart signals (FLIP BULL/BEAR, BUY/SELL, VWAP +/-, PE/CE WALL, D-A, S-A, EXHAUST, FADE), Short Trend gauge, Call/Put Speed multiples, and the OI Flow pane now stay 100% active on Dhan Data API & NSE MCP using real session Change-in-OI and real exchange candles',
      'FIXED DHAN EXPIRED CONTRACT BUG (0.1 LTP): DhanHQ expiry selection now skips expired dates and rolls forward automatically after 15:30 IST on expiry day (no more selecting yesterday\'s expired SENSEX contract with 0.1 LTP)',
      'Ensured /api/dhan/option-chain automatically loads real DhanHQ intraday candles even if chart cache is cold',
    ],
  },
  {
    version: '2.0.1',
    date: '01 Jan 2027',
    highlights: [
      'FIXED DHAN DATA API GLITCH CANDLES (BSE SENSEX & INDICES): Dhan mode now fetches real exchange intraday candles directly from DhanHQ v2 (`POST /v2/charts/intraday`) instead of Yahoo Finance ^BSESN',
      'YAHOO BAD-TICK SANITIZER: added glitch-spike filtering on the Yahoo Finance fallback chart (/api/chart) so corrupted 500+ pt vertical bad ticks on ^BSESN never distort the price chart again',
      'Added 10s AbortController timeouts on DhanHQ option-chain & intraday chart requests',
    ],
  },
  {
    version: '2.0.0',
    date: '31 Dec 2026',
    highlights: [
      'NEW FUTURES & ORDER FLOW MODE: top-bar OPTIONS | FUTURES switcher (shortcut [F]) keeps your active index, F&O stock, or MCX commodity selected while switching seamlessly to live front-month Futures — Options window stays 100% untouched',
      'LIVE 5-LEVEL ORDER BOOK (DOM) & FLOW TAPE / CVD: replaces Option Writers & Option Chain in Futures mode with real Kite 5-level Bid/Ask depth, Spread, Book Imbalance bar, Bar-by-Bar Buy/Sell Delta, Cumulative Volume Delta (CVD), Exchange VWAP, Futures Basis (Fut − Spot), and Long/Short Buildup classification — click any Bid/Ask level to drop an order baseline on the chart',
      'TREND METER & CHART ORDER-FLOW SIGNALS: keeps the Dual-Gauge Trend & Speed Meter live with SELL FLOW vs BUY FLOW speed, plots BID/ASK wall + VWAP baselines, and fires BUY, SELL, VWAP+, VWAP-, D-A & S-A order-flow signals with hover reason cards (plus continuous 1! Futures in TradingView)',
      'WHOLE-REPO AUDIT & QUALITY HARDENING: fixed Replay Sim Futures compounding bug, 1m/3m full-session CVD/VWAP accuracy, Day High/Low IST-session filtering, TradingView modal 8s reload bug, non-Kite background Kite login popups, Kite stdin EPIPE guard, Dhan API timeouts, and strict GitHub-only SHA-256 updater enforcement',
    ],
  },
  {
    version: '1.7.7',
    date: '31 Dec 2026',
    highlights: [
      'FIXED ZERODHA KITE MCP ("Kite MCP process exited"): fixed async taskkill race where an old stopped mcp-remote exit event wiped out the new Kite login process and spawned duplicate processes. Now kills old process tree synchronously before starting a fresh login, guards exit handlers per process, extends OAuth timeout to 3 min for 2FA, and surfaces a clickable "Open Kite Login ↗" link if the browser does not pop forward',
      'CLEANED UP DATA FEEDS: removed the unstable external multi-broker MCP dropdown (Groww/Sharekhan/Quantplay/etc.) and restored the clean, rock-solid trio — Zerodha Kite MCP, DhanHQ v2 Data API, and NSE India MCP',
      'KEPT ALL OTHER UPGRADES: Live INR MCX Commodities (CRUDEOIL, GOLD, SILVER, NATURALGAS, COPPER, ZINC), expanded 14-signal OI engine, full keyboard shortcuts ([?]), Dual-Gauge Trend Meter, Theta Carry (MAX Θ), F&O Movers & Ban detection, and portrait resizability remain 100% intact',
    ],
  },
  {
    version: '1.7.6',
    date: '31 Dec 2026',
    highlights: [
      'UNIVERSAL BROKER OPTION CHAIN ADAPTER: translates outgoing MCP tool arguments from each broker\'s real inputSchema (FYERS, Upstox, DhanHQ, Groww, Quantplay [Angel One/Kotak Neo/Alice Blue/Shoonya], Flattrade, custom MCPs) and auto-resolves required nearest expiry dates before calling option_chain',
      'NORMALIZES ALL 6 INDIAN BROKER JSON SHAPES: parses PulseFlow, DhanHQ data.oc, NSE records.data, Upstox call_options/put_options, FYERS flat optionsChain[], and generic nested/flat strike rows through PulseFlow\'s shared Black-Scholes IV, Theta Carry, Trend Meter, Writer Lifecycles & 14-signal engine',
      'BROKER HISTORICAL CANDLE ADAPTER & RECONNECT-ON-RESTART: /api/mcp/chart now fetches & normalizes real historical candles from any connected broker MCP, and restarts automatically reconnect using saved OAuth tokens before checking tool capabilities',
      'HONEST 1-CLICK FALLBACK FOR PORTFOLIO-ONLY MCPS (e.g. Sharekhan): shows "Use NSE Public Chain" (for NSE symbols) and "Switch to Kite MCP" right inside Option Chain when a connected broker exposes no option-chain tool, with zero simulated data',
    ],
  },
  {
    version: '1.7.5',
    date: '31 Dec 2026',
    highlights: [
      'FIXED BROKER LOGIN HANGS (ALL BROKERS): Windows stop() previously left child mcp-remote processes orphaned holding every broker\'s OAuth callback port (44528, 24802, 5283, 32130, 12546, 17109, 24903). Now uses taskkill /T /F tree cleanup on switch, cancel, logout & app exit',
      'LIVE CLICKABLE LOGIN LINK & CANCEL BUTTON: captures each broker\'s real OAuth login URL and shows a clickable "Open Login Page ↗" button inside Data Feeds if your browser didn\'t pop forward automatically, plus a Cancel button while logging in',
      'NO MORE BLANK CHARTS ON NON-OPTION-CHAIN BROKERS (Groww, Sharekhan, IndianAPI, etc.): automatically keeps real NSE/BSE candles visible on the chart while showing an honest message inside Option Chain when the connected broker MCP lacks an option chain tool',
    ],
  },
  {
    version: '1.7.4',
    date: '31 Dec 2026',
    highlights: [
      'FIXED GROWW MCP STALE OVERRIDE: automatically clears any saved pre-v1.7.3 unpinned `npx mcp-remote https://mcp.groww.in/mcp` command in AppData so Groww always launches with the pinned mcp-remote@0.1.18 OAuth compatibility bridge',
      'Added resetDefault support on /api/mcp/select for reverting overridden broker endpoints cleanly',
    ],
  },
  {
    version: '1.7.3',
    date: '31 Dec 2026',
    highlights: [
      'FIXED GROWW MCP OAUTH MISMATCH: pinned mcp-remote@0.1.18 for Groww MCP so Groww login opens cleanly instead of failing with api.groww.in vs groww.in issuer mismatch',
      'FIXED QUANTPLAY GATEWAY TIMEOUTS (Angel One, Kotak Neo, Alice Blue, Shoonya): raised browser OAuth handshake timeout from 22s → 3 min, shared one Quantplay login session across all four brokers, and clearly labeled Quantplay Connect gateway redirect',
      'SMART SHAREKHAN / PORTFOLIO-ONLY DETECTION: automatically flags connected MCPs that expose account/portfolio tools only (no live quotes or option chain tools) instead of failing silently',
      'FULL KEYBOARD NAVIGATION + [?] SHORTCUTS GUIDE: Ctrl+K/[/] stock search, [M] MCX menu, Alt+1–5 index switch, ↑↓+Enter in every dropdown, Arrow pan & Shift± vertical zoom on chart, [P] order line, [O] chain, [G] Greeks, [W] writers tab, [B] banner, [D] brokers, [T] TradingView, [L] log, [U] refresh, [Esc] close',
    ],
  },
  {
    version: '1.7.2',
    date: '31 Dec 2026',
    highlights: [
      'ONE-CLICK MULTI-BROKER MCP LOGIN: baked verified official OAuth MCP endpoints directly into PulseFlow — just pick Zerodha Kite, DhanHQ, Upstox, Groww, FYERS, INDmoney, Flattrade, Sharekhan, Angel One, Kotak Neo, Alice Blue, Shoonya, or IndianAPI and click Login (zero URL/command typing!)',
      'EXPANDED 14-SIGNAL OPTIONS FLOW ENGINE: added SQZ UP (Call squeeze), SQZ DN (Put flush), PE WALL (support defense), CE WALL (ceiling hold), VWAP +, VWAP -, D-A (Demand Absorption), SELL, and EXHAUST alongside FLIP BULL, FLIP BEAR, BUY, S-A & FADE — every signal backed by real 15m OI velocity & hover reason card',
      'LIVE MCX COMMODITIES MARKET (INR): new MCX dropdown in the top bar (CRUDEOIL, CRUDEOILM, GOLD, GOLDM, SILVER, SILVERM, NATURALGAS, NATGASMINI, COPPER, ZINC) powered by live MCX futures & options from your chosen API/MCP (09:00–23:30 IST, zero USD conversion)',
    ],
  },
  {
    version: '1.7.1',
    date: '31 Dec 2026',
    highlights: [
      'NEW DUAL-GAUGE TREND & WRITER SPEED METER: live MAIN TREND & SHORT TREND semi-circular gauges with 5-min-ago ghost needles, CALL WRITING / CALL COVERING & PUT WRITING / PUT COVERING speed multiples, and live tug-of-war speed bar',
      'FIXED OPTION CHAIN CHG OI & ADDED THETA CARRY: computes real Change-in-OI from 5m intraday exchange OI history, solves true Black-Scholes IV% & Greeks from market LTP, and adds THETA CARRY / DAY column with MAX Θ strike highlight',
      'ADVANCED MOMENTUM BANNER & WRITER LIFECYCLE: detects CALL WRITERS TRAPPED & PUT WRITERS TRAPPED short-covering squeezes, tracks writer entry/exit timestamps & exited %, and enforces 100% real data in live feeds (zero simulated fallbacks)',
      'DATA-DRIVEN CHART SIGNALS + HOVER REASON CARD: triggers FLIP BULL, BUY, FLIP BEAR, S-A & FADE from real 15m OI velocity + short covering + price structure — hover any signal on the chart to inspect the exact OI & writer reasons',
      'FIXED PRE-OPEN → 09:15 MARKET OPEN AUTO-SYNC: launching PulseFlow before 09:15 IST now automatically transitions through pre-open (09:00) and starts live feed syncing at 09:15:00 IST with zero restart needed',
    ],
  },
  {
    version: '1.7.0',
    date: '30 Dec 2026',
    highlights: [
      'LIVE F&O MOVERS: replaced fixed LODHA/PATANJALI/AUBANK placeholders with real-time Top Bullish & Top Bearish F&O stocks ranked across all 224 NSE F&O stocks in one batch Kite call',
      'FIXED NIFTY lot size (75 → 65) and FINNIFTY (65 → 60) — all lot sizes now auto-sync live from official NSE fo_mktlots.csv',
      'Auto-refreshes F&O catalog, lot sizes, and ban list every 5 minutes — picks up newly added/removed F&O stocks & bans with zero app updates needed',
    ],
  },
  {
    version: '1.6.0',
    date: '30 Dec 2026',
    highlights: [
      'ALL 220+ NSE F&O stocks loaded live from official NSE fo_mktlots.csv with real lot sizes across every connector',
      'Live F&O BAN detection from official NSE fo_secban.csv: shows red F&O BAN badge in stock picker and alert pill in header when viewing a banned stock (e.g. SAIL)',
      'Upgraded Call & Put Writer precision: shows exact seller Breakeven (BE), buffer/breach distance from spot, and flags TRAPPED only when spot actually breaches breakeven or loss > 0.5Cr',
    ],
  },
  {
    version: '1.5.3',
    date: '30 Dec 2026',
    highlights: [
      'Isolated per-user Zerodha Kite MCP login stored in %APPDATA%\\PulseFlow\\kite-auth (never shares another user\'s or Antigravity\'s session)',
      'Added Connect My Kite & Sign Out / Switch Account buttons inside Data Sources',
    ],
  },
  {
    version: '1.5.2',
    date: '30 Dec 2026',
    highlights: [
      'FIXED Writer Cards: now tracks real intraday Day Open LTP → Live LTP from Kite MCP and calculates true Writer P&L = (Open - LTP) × OI in Cr/L (no more 141.3 → 141.3 +0.0L!)',
      'FIXED Writer timestamps: uses real per-strike session tracking instead of fake 0m/1m/2m/3m indices',
    ],
  },
  {
    version: '1.5.1',
    date: '30 Dec 2026',
    highlights: [
      'FIXED SENSEX Max Pain & PCR bug: Kite MCP option_chain pagination now loads ALL 268+ strikes instead of stopping at 76,500 (SENSEX Max Pain 82,800 & PCR 1.29 now match live market!)',
      'Banner now displays real live INDIA VIX from Kite MCP and computes momentum regime & bias directly from live PCR',
      'Call & Put Writers cards now show real top-OI strikes, live lot counts, live LTP, volume & pressure status (no fake +49.02Cr placeholders)',
    ],
  },
  {
    version: '1.5.0',
    date: '30 Dec 2026',
    highlights: [
      'LIVE ZERODHA KITE MCP CONNECTED: zero-delay real-time NSE NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY & BSE SENSEX spot, historical candles, and full Option Chain with real OI',
      'Kite MCP is now the default live feed (reuses your authenticated Kite MCP session automatically)',
      'Chart baselines now plot real top Call OI resistance walls & top Put OI support walls from live Kite OI (no more colliding fake lines!)',
    ],
  },
  {
    version: '1.4.0',
    date: '29 Dec 2026',
    highlights: [
      'Security audit complete: strict CORS allowlist, HTTPS-only updater with SHA-256 verification, command-injection fix (env var), safe Electron sandbox & URL scheme guard',
      'Credentials moved out of source tree into %APPDATA%\\PulseFlow\\dhan-creds.json (excluded from build)',
      'Real math: Max Pain, PCR & Total OI now calculated across the FULL expiry chain; real Black-Scholes Greeks replace hardcoded constants',
      'Strict live-mode isolation: zero random softTick noise in live feeds, AbortController cancels stale switches, 2026–2027 NSE/BSE holiday calendar & IST expiry parsing',
      'Added automated node:test suite covering quant math, normalizers, semver, and validation',
    ],
  },
  {
    version: '1.3.5',
    date: '29 Dec 2026',
    highlights: [
      'FIXED: Replaced hardcoded "Tue 15 Dec" expiry with real IST dynamic expiry tracking',
      'Separate schedules per exchange: NIFTY weekly Tuesday, SENSEX weekly Thursday, BANKNIFTY/FINNIFTY/MIDCPNIFTY/Stocks monthly last Tuesday',
      'Auto-rollover rule: shows TODAY on expiry day while market is open (< 15:30 IST), and automatically rolls to NEXT expiry after market close (>= 15:30 IST)',
    ],
  },
  {
    version: '1.3.4',
    date: '29 Dec 2026',
    highlights: [
      'FIXED: Update helper now cleanly stops all Electron background processes before running silent install (/S)',
      'Guaranteed automatic relaunch of the updated PulseFlow.exe after install completes (with log at %TEMP%\\pulseflow-update.log)',
    ],
  },
  {
    version: '1.3.3',
    date: '29 Dec 2026',
    highlights: [
      'TRUE ONE-CLICK IN-APP UPDATE: downloads installer inside PulseFlow with live progress bar (never opens browser)',
      'Runs silent background install (/S) with zero wizard clicks and automatically relaunches PulseFlow straight into Patch Notes',
    ],
  },
  {
    version: '1.3.2',
    date: '29 Dec 2026',
    highlights: [
      'Glowing emerald Update button with pulsing dot automatically lights up whenever a new GitHub Release is published (and returns to normal after updating)',
      'Auto-checks GitHub Releases every 2 minutes in the background while PulseFlow stays open',
      'Live download progress (Updating X% → Installing...) shown right inside the Update button',
    ],
  },
  {
    version: '1.3.1',
    date: '29 Dec 2026',
    highlights: [
      'Connected permanent global auto-update feed to github.com/prakharag0408/PulseFlow Releases',
      'Every device anywhere now automatically checks GitHub Releases for new versions and downloads them over HTTPS',
      'Gracefully falls back to local manifest if offline',
    ],
  },
  {
    version: '1.3.0',
    date: '29 Dec 2026',
    highlights: [
      'Device Identity: every PulseFlow installation now gets a unique persistent Device ID, hostname & version check-in',
      'Multi-Device Update Server: /api/updates/manifest, /api/updates/download & /api/updates/devices let every device download & install updates over HTTP',
      'Configurable Update Feed URL per device (LAN host or remote HTTPS / GitHub Release) — no manual copying required',
      'Live download progress tracking via /api/updates/progress before silent launch & restart',
    ],
  },
  {
    version: '1.2.3',
    date: '29 Dec 2026',
    highlights: [
      'TEST UPDATE SUCCESSFUL: Detected automatically by the in-app Update button from D:\\PulseFlow\\installer\\version.json',
      'App launched PulseFlow-Setup.exe, closed cleanly, and displayed these Patch Notes automatically after install',
    ],
  },
  {
    version: '1.2.2',
    date: '29 Dec 2026',
    highlights: [
      'Removed CRUDE tab for now — replaced with MIDCPNIFTY index tab',
      'Cleaned up price display by removing redundant ₹ symbols from header, option chain LTP, and writer cards',
    ],
  },
  {
    version: '1.2.1',
    date: '29 Dec 2026',
    highlights: [
      'FIXED: Stopped fake simulated ticks after market close — NSE & BSE charts now freeze strictly at real EOD closing price after 15:30 IST',
      'Status pill now clearly shows "frozen · EOD" when market is closed, "chain live" when open, and "replay sim" only when you manually select Replay Sim mode',
    ],
  },
  {
    version: '1.2.0',
    date: '29 Dec 2026',
    highlights: [
      'Automatic "What\'s New" patch notes popup shown right after every update',
      'Auto-close & relaunch installer flow when clicking Update in the top bar',
      'Real IST Market Session Sync for every exchange: NSE & BSE (09:15–15:30 IST) and MCX (09:00–23:30 IST)',
      'Header badge now updates live per active symbol with open/closed state and session hours',
    ],
  },
  {
    version: '1.1.1',
    date: '29 Dec 2026',
    highlights: [
      'Removed USD→INR Crude Oil conversion; routed CRUDE directly to DhanHQ v2 MCX_COMM segment',
      'Added honest 503 message when Dhan MCX_COMM feed is not yet connected',
    ],
  },
  {
    version: '1.1.0',
    date: '29 Dec 2026',
    highlights: [
      'Added draggable internal dividers inside the chart to resize Price, OI Flow, and Volume & 15m Flow panes',
      'Added vertical bottom resize handles for the Chart/Writers row and Option Chain window',
      'Added collapsible Momentum Banner for maximum vertical chart space',
      'Added in-app Update Checker button backed by /api/updates/check',
    ],
  },
];

interface PatchNotesModalProps {
  open: boolean;
  previousVersion: string | null;
  currentVersion: string;
  onClose: () => void;
}

export const PatchNotesModal: React.FC<PatchNotesModalProps> = ({
  open,
  previousVersion,
  currentVersion,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-emerald-500/35 bg-[#10161f] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1e2a3a] bg-[#0c121a] px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            <div>
              <h3 className="text-sm font-bold text-white">
                What&apos;s New in PulseFlow v{currentVersion}
              </h3>
              {previousVersion && previousVersion !== currentVersion && (
                <p className="font-mono text-[10px] text-emerald-300">
                  Updated from v{previousVersion} → v{currentVersion}
                </p>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-[#1a2534] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-4 space-y-4">
          {RELEASE_NOTES.map((rel, idx) => (
            <div
              key={rel.version}
              className={`rounded-lg border p-3 ${
                idx === 0
                  ? 'border-emerald-500/35 bg-emerald-500/5'
                  : 'border-[#1e2a3a] bg-[#0b1017]'
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <span
                  className={`font-mono text-xs font-bold ${
                    idx === 0 ? 'text-emerald-300' : 'text-slate-300'
                  }`}
                >
                  v{rel.version} {idx === 0 ? '· LATEST' : ''}
                </span>
                <span className="font-mono text-[10px] text-slate-500">{rel.date}</span>
              </div>
              <ul className="space-y-1.5 text-xs text-slate-300">
                {rel.highlights.map((item) => (
                  <li key={item} className="flex items-start gap-2 leading-snug">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400 mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="flex justify-end border-t border-[#1e2a3a] bg-[#0c121a] px-4 py-2.5">
          <button
            onClick={onClose}
            className="rounded-md bg-emerald-500 px-4 py-1.5 text-xs font-bold text-[#06120e] hover:bg-emerald-400 cursor-pointer"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};
