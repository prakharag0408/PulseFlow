# PulseFlow — Live Option Chain, Order Baseline & Writer Terminal

Standalone Windows desktop app (also runnable in browser) built with React, TypeScript, Electron, NSE India MCP, DhanHQ v2 Data API, and TradingView integration.

## Installer (Share on Any Windows PC)
Run:
```
D:\PulseFlow\installer\PulseFlow-Setup.exe
```
This installs **PulseFlow** on any Windows 10/11 PC with a Desktop shortcut, Start Menu shortcut, and uninstaller.

## Features
- **TradingView-exact chart interaction**:
  - Cursor over chart -> mouse wheel zooms **only the chart** (never scrolls the page)
  - Drag plot left/right/up/down to pan X/Y at 60fps (`requestAnimationFrame`)
  - Drag right price axis to stretch/compress price scale
  - Drag bottom time axis to stretch/compress candle spacing
  - **Live price badge is ALWAYS visible** (pins to top/bottom edge with `▲`/`▼` if panned away; click `Go to Live` or double-click to snap back)
  - Toggleable **Day High (DH)**, **Day Low (DL)**, and **Previous Close (PDC)** lines
  - Solid baseline = Order **GIVEN**, Dotted baseline = Order **EXECUTING** (Green = Buy / PE writer, Red = Sell / CE writer)
  - Candle Buy/Exit dots + `FLIP BEAR`, `S-A`, `FADE`, `BUY` markers
  - Keyboard shortcuts: `R` reset view, `S` swap dock, `1–5` timeframes (`1m/3m/5m/15m/1h`), `+`/`-` zoom
- **Real-time Feeds**:
  - **NSE India MCP** (`mcp/nse-mcp-server.js` + HTTP bridge)
  - **DhanHQ v2 Data API** with JWT expiry diagnostics, `Renew +24h`, and optional **Auto-Renew every 10h**
  - **TradingView** embedded Advanced Chart + direct launch
- **Drag-to-Dock & Resizable Split Windows**: drag the `⋮⋮` grip handle on **Price Chart** or **Call/Put Writers** to snap left/right, and drag the center divider to resize.

## Dev & Build Commands
```powershell
cd D:\PulseFlow
npm install
npm run build        # Build web bundle
npm run desktop      # Run Electron desktop window
npm run dist:setup   # Rebuild Windows installer (installer\PulseFlow-Setup.exe)
```
