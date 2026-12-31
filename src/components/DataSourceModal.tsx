import React, { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Database,
  KeyRound,
  Search,
  Server,
  X,
  AlertCircle,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { DataSourceMode, DhanConfigState } from '../types/market';

interface BrokerMcpItem {
  id: string;
  name: string;
  shortName: string;
  vendor: string;
  status: 'official' | 'gateway' | 'custom';
  authMode?: 'oauth' | 'custom';
  builtin: boolean;
  supportsMCX: boolean;
  supportsOptions: boolean;
  transport: 'remote-http' | 'stdio';
  authGroup?: string | null;
  url: string;
  command: string;
  hasAuthHeader: boolean;
  docsUrl: string;
  note: string;
}

interface DataSourceModalProps {
  open: boolean;
  onClose: () => void;
  sourceMode: DataSourceMode;
  onChangeSource: (mode: DataSourceMode) => void;
  refreshSec: number;
  onChangeRefresh: (sec: number) => void;
  backendOnline: boolean;
  dhanStatus: DhanConfigState;
  onBrokerChanged?: (broker: { id: string; shortName: string; builtin: boolean }) => void;
  onSaveDhan: (payload: {
    clientId: string;
    accessToken: string;
    autoRenew: boolean;
    persistLocal: boolean;
  }) => Promise<DhanConfigState>;
  onTestDhan: () => Promise<{ ok: boolean; message: string }>;
  onRenewDhan: () => Promise<{ ok: boolean; message: string }>;
}

export const DataSourceModal: React.FC<DataSourceModalProps> = ({
  open,
  onClose,
  sourceMode,
  onChangeSource,
  refreshSec,
  onChangeRefresh,
  backendOnline,
  dhanStatus,
  onBrokerChanged,
  onSaveDhan,
  onTestDhan,
  onRenewDhan,
}) => {
  const [clientId, setClientId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [autoRenew, setAutoRenew] = useState(Boolean(dhanStatus.autoRenew ?? true));
  const [persistLocal, setPersistLocal] = useState(Boolean(dhanStatus.persistLocal ?? false));
  const [busy, setBusy] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [kiteBusy, setKiteBusy] = useState(false);
  const [kiteMsg, setKiteMsg] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Scalable Broker MCP selector state (lives directly inside the Kite / Broker MCP box)
  const [brokers, setBrokers] = useState<BrokerMcpItem[]>([]);
  const [selectedBrokerId, setSelectedBrokerId] = useState('zerodha-kite');
  const [brokerDropdownOpen, setBrokerDropdownOpen] = useState(false);
  const [brokerQuery, setBrokerQuery] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'remote-http' | 'stdio'>('remote-http');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpAuthHeader, setMcpAuthHeader] = useState('');
  const [showAdvancedEndpoint, setShowAdvancedEndpoint] = useState(false);
  const [discoveredTools, setDiscoveredTools] = useState<string[]>([]);
  const [marketDataWarning, setMarketDataWarning] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [brokerHighlight, setBrokerHighlight] = useState(0);
  const brokerMenuRef = useRef<HTMLDivElement>(null);
  const authPollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open || !backendOnline) return;
    void (async () => {
      try {
        const res = await fetch('/api/mcp/brokers');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data?.brokers)) {
          setBrokers(data.brokers);
          const activeId = String(data.activeBrokerId || 'zerodha-kite');
          setSelectedBrokerId(activeId);
          const match = data.brokers.find((b: BrokerMcpItem) => b.id === activeId);
          if (match) {
            setMcpTransport(match.transport || 'remote-http');
            setMcpUrl(match.url || '');
            setMcpCommand(match.command || '');
          }
          if (Array.isArray(data?.status?.tools)) setDiscoveredTools(data.status.tools);
          setMarketDataWarning(data?.status?.marketDataWarning || null);
        }
      } catch {
        // leave default Kite view intact
      }
    })();
  }, [open, backendOnline]);

  useEffect(() => {
    return () => {
      if (authPollRef.current != null) window.clearInterval(authPollRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (brokerDropdownOpen) setBrokerDropdownOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, brokerDropdownOpen, onClose]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (brokerMenuRef.current && !brokerMenuRef.current.contains(e.target as Node)) {
        setBrokerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const selectedBroker = brokers.find((b) => b.id === selectedBrokerId) || {
    id: 'zerodha-kite',
    name: 'Zerodha Kite MCP',
    shortName: 'Kite MCP',
    vendor: 'Zerodha',
    status: 'official' as const,
    builtin: true,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http' as const,
    url: 'https://mcp.kite.trade/mcp',
    command: '',
    hasAuthHeader: false,
    docsUrl: 'https://github.com/zerodha/kite-mcp-server',
    note: 'Built-in default. Isolated per-user OAuth login with zero-delay NSE, BSE & MCX quotes/candles.',
  };

  const filteredBrokers = brokers.filter(
    (b) =>
      b.name.toLowerCase().includes(brokerQuery.toLowerCase()) ||
      b.vendor.toLowerCase().includes(brokerQuery.toLowerCase()) ||
      (brokerQuery.toLowerCase().includes('mcx') && b.supportsMCX)
  );

  const handlePickBroker = async (b: BrokerMcpItem) => {
    setSelectedBrokerId(b.id);
    setBrokerDropdownOpen(false);
    setBrokerQuery('');
    setBrokerHighlight(0);
    setMcpTransport(b.transport || 'remote-http');
    setMcpUrl(b.url || '');
    setMcpCommand(b.command || '');
    setMcpAuthHeader('');
    setShowAdvancedEndpoint(b.id === 'custom');
    setDiscoveredTools([]);
    setMarketDataWarning(null);
    setKiteMsg(null);
    if (b.builtin || b.url) {
      await fetch('/api/mcp/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brokerId: b.id }),
      }).catch(() => null);
      onBrokerChanged?.({ id: b.id, shortName: b.shortName, builtin: b.builtin });
      onChangeSource('kite');
    }
  };

  const handleKiteLogin = async () => {
    setKiteBusy(true);
    setMarketDataWarning(null);
    setAuthUrl(null);
    setKiteMsg(
      selectedBroker.status === 'gateway'
        ? 'Opening Quantplay Connect in your browser (wait up to 3 min to finish login)...'
        : `Opening ${selectedBroker.shortName} login in your browser (wait up to 3 min to finish login)...`
    );
    if (authPollRef.current != null) window.clearInterval(authPollRef.current);
    if (!selectedBroker.builtin) {
      authPollRef.current = window.setInterval(async () => {
        try {
          const sr = await fetch('/api/mcp/status');
          const sd = await sr.json();
          if (sd?.authUrl) setAuthUrl(sd.authUrl);
        } catch {
          // ignore
        }
      }, 1200);
    }
    try {
      const payload =
        selectedBroker.builtin
          ? { brokerId: 'zerodha-kite' }
          : showAdvancedEndpoint || selectedBroker.id === 'custom'
            ? {
                brokerId: selectedBroker.id,
                transport: mcpTransport,
                url: mcpUrl.trim(),
                command: mcpCommand.trim(),
                authHeader: mcpAuthHeader.trim() || undefined,
              }
            : { brokerId: selectedBroker.id };
      const res = await fetch('/api/mcp/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.tools && Array.isArray(data.tools)) setDiscoveredTools(data.tools);
      setMarketDataWarning(data?.marketDataWarning || null);
      if (data?.connected || (selectedBroker.builtin && data?.ok)) {
        setAuthUrl(null);
        setKiteMsg(
          data?.message ||
            (selectedBroker.builtin ? 'Connected to your Kite account!' : `Connected to ${selectedBroker.name}!`)
        );
        onBrokerChanged?.({
          id: selectedBroker.id,
          shortName: selectedBroker.shortName,
          builtin: selectedBroker.builtin,
        });
        onChangeSource('kite');
      } else {
        setKiteMsg(data?.error || 'Complete login in browser or check MCP URL/command, then try again.');
      }
    } catch (err) {
      setKiteMsg(err instanceof Error ? err.message : 'Could not connect to broker MCP.');
    } finally {
      if (authPollRef.current != null) {
        window.clearInterval(authPollRef.current);
        authPollRef.current = null;
      }
      setKiteBusy(false);
    }
  };

  const handleKiteLogout = async () => {
    if (authPollRef.current != null) {
      window.clearInterval(authPollRef.current);
      authPollRef.current = null;
    }
    setAuthUrl(null);
    setKiteBusy(true);
    try {
      const res = await fetch('/api/mcp/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brokerId: selectedBroker.id, clearAuth: true }),
      });
      const data = await res.json().catch(() => ({}));
      setDiscoveredTools([]);
      setMarketDataWarning(null);
      setKiteMsg(data?.message || `Signed out of ${selectedBroker.shortName}.`);
    } finally {
      setKiteBusy(false);
    }
  };

  if (!open) return null;

  const handleSaveAndTest = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      if (!clientId.trim() || !accessToken.trim()) {
        setFeedback({ ok: false, text: 'Enter both Dhan Client ID and Access Token.' });
        return;
      }
      await onSaveDhan({
        clientId: clientId.trim(),
        accessToken: accessToken.trim(),
        autoRenew,
        persistLocal,
      });
      const test = await onTestDhan();
      setFeedback({ ok: test.ok, text: test.message });
      if (test.ok) onChangeSource('dhan');
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to reach bridge server.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRenew = async () => {
    setRenewing(true);
    setFeedback(null);
    try {
      const res = await onRenewDhan();
      setFeedback({ ok: res.ok, text: res.message });
    } finally {
      setRenewing(false);
    }
  };

  const tokenInfo = dhanStatus.tokenInfo;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-[#2b3a4f] bg-[#10161f] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#1e2a3a] px-4 py-3">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-bold text-white">
              Data Feeds · Broker MCPs, MCX &amp; DhanHQ v2
            </h3>
          </div>
          <button
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-[#1a2534] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs">
          {/* Source mode cards */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                id: 'kite' as const,
                title: `${selectedBroker.shortName}`,
                desc: 'Broker MCP hub (NSE, BSE & MCX live quotes/candles)',
              },
              {
                id: 'nse-mcp' as const,
                title: 'NSE India MCP',
                desc: 'Public NSE option chain bridge (may timeout)',
              },
              {
                id: 'dhan' as const,
                title: 'Dhan Data API',
                desc: 'DhanHQ v2 live option chain & Greeks',
              },
              {
                id: 'sim' as const,
                title: 'Replay Sim',
                desc: 'Simulated fallback when market closed',
              },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => onChangeSource(item.id)}
                className={`rounded-lg border p-3 text-left transition-all cursor-pointer ${
                  sourceMode === item.id
                    ? 'border-emerald-500/60 bg-emerald-500/10 text-white'
                    : 'border-[#223042] bg-[#0c1118] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="font-bold truncate">{item.title}</div>
                <div className="mt-1 text-[10.5px] text-slate-400">{item.desc}</div>
              </button>
            ))}
          </div>

          {/* Bridge Status & Refresh Speed */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1e2a3a] bg-[#0a0f16] px-3 py-2">
            <div className="flex items-center gap-2">
              <Server className="h-3.5 w-3.5 text-slate-400" />
              <span className="text-slate-300">Local Bridge</span>
              <span
                className={`font-mono text-[10px] font-bold ${
                  backendOnline ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {backendOnline ? 'ONLINE' : 'OFFLINE'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {[2, 5, 8].map((sec) => (
                <button
                  key={sec}
                  onClick={() => onChangeRefresh(sec)}
                  className={`rounded border px-2 py-0.5 font-mono text-[10.5px] cursor-pointer ${
                    refreshSec === sec
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#223042] bg-[#0c1118] text-slate-400'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          {/* Broker MCP Connector (Kite built-in + searchable dropdown for ANY broker MCP) */}
          <div className="rounded-lg border border-emerald-500/25 bg-[#0c1118] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-emerald-300">
                Broker MCP ({selectedBroker.shortName})
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={kiteBusy || !backendOnline}
                  onClick={handleKiteLogin}
                  className="rounded bg-emerald-600 px-2.5 py-1 text-[10.5px] font-bold text-white hover:bg-emerald-500 disabled:opacity-45 cursor-pointer"
                >
                  {kiteBusy
                    ? 'Opening Login...'
                    : selectedBroker.builtin
                      ? 'Login to Kite'
                      : `Login to ${selectedBroker.shortName}`}
                </button>
                <button
                  disabled={!backendOnline}
                  onClick={handleKiteLogout}
                  className="rounded border border-[#2b3a4f] bg-[#131b26] px-2.5 py-1 text-[10.5px] text-slate-300 hover:text-white disabled:opacity-45 cursor-pointer"
                >
                  {kiteBusy ? 'Cancel' : 'Sign Out'}
                </button>
              </div>
            </div>

            {/* Searchable Broker MCP Dropdown */}
            <div className="relative" ref={brokerMenuRef}>
              <button
                type="button"
                onClick={() => setBrokerDropdownOpen((v) => !v)}
                className="flex w-full items-center justify-between rounded-md border border-[#243244] bg-[#090d12] px-2.5 py-1.5 text-left text-[11px] text-slate-100 hover:border-emerald-500/50 cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className="truncate font-semibold">{selectedBroker.name}</span>
                  {selectedBroker.status === 'official' && (
                    <span className="shrink-0 rounded bg-emerald-500/15 border border-emerald-500/35 px-1 py-px font-mono text-[9px] text-emerald-300">
                      one-click login
                    </span>
                  )}
                  {selectedBroker.status === 'gateway' && (
                    <span className="shrink-0 rounded bg-cyan-500/15 border border-cyan-500/35 px-1 py-px font-mono text-[9px] text-cyan-300">
                      gateway login
                    </span>
                  )}
                  {selectedBroker.supportsMCX && (
                    <span className="shrink-0 rounded bg-amber-500/15 border border-amber-500/35 px-1 py-px font-mono text-[9px] text-amber-300">
                      MCX
                    </span>
                  )}
                </span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>

              {brokerDropdownOpen && (
                <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-lg border border-[#2b3a4f] bg-[#0e141d] p-2 shadow-2xl">
                  <div className="relative mb-1.5">
                    <Search className="absolute left-2.5 top-2 h-3 w-3 text-slate-400" />
                    <input
                      autoFocus
                      value={brokerQuery}
                      onChange={(e) => {
                        setBrokerQuery(e.target.value);
                        setBrokerHighlight(0);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setBrokerHighlight((i) => Math.min(Math.max(0, filteredBrokers.length - 1), i + 1));
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setBrokerHighlight((i) => Math.max(0, i - 1));
                        } else if (e.key === 'Enter' && filteredBrokers[brokerHighlight]) {
                          e.preventDefault();
                          void handlePickBroker(filteredBrokers[brokerHighlight]);
                        }
                      }}
                      placeholder="Search broker MCP (↑↓ Enter)..."
                      className="w-full rounded border border-[#223042] bg-[#090d12] py-1.5 pl-7 pr-2 text-[11px] text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500/60"
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-0.5">
                    {filteredBrokers.length === 0 ? (
                      <div className="px-2 py-3 text-center text-[10.5px] text-slate-500">
                        No broker matched — pick &ldquo;Custom Broker MCP&rdquo; to add any URL/command.
                      </div>
                    ) : (
                      filteredBrokers.map((b, idx) => (
                        <button
                          key={b.id}
                          type="button"
                          onMouseEnter={() => setBrokerHighlight(idx)}
                          onClick={() => void handlePickBroker(b)}
                          className={`flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                            idx === brokerHighlight
                              ? 'bg-emerald-500/25 text-white ring-1 ring-emerald-500/40'
                              : b.id === selectedBrokerId
                                ? 'bg-emerald-500/15 text-emerald-200'
                                : 'text-slate-300 hover:bg-[#18212e]'
                          }`}
                        >
                          <div className="min-w-0 pr-2">
                            <div className="truncate font-semibold">{b.name}</div>
                            <div className="truncate text-[9.5px] text-slate-500">
                              {b.vendor} ·{' '}
                              {b.status === 'official'
                                ? 'direct broker OAuth login'
                                : b.status === 'gateway'
                                  ? 'hosted multi-broker OAuth'
                                  : 'custom URL / stdio'}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 font-mono text-[8.5px]">
                            {b.status === 'official' && (
                              <span className="rounded bg-emerald-500/15 px-1 py-px text-emerald-300">
                                OAUTH
                              </span>
                            )}
                            {b.status === 'gateway' && (
                              <span className="rounded bg-cyan-500/15 px-1 py-px text-cyan-300">
                                GATEWAY
                              </span>
                            )}
                            {b.supportsMCX && (
                              <span className="rounded bg-amber-500/15 px-1 py-px text-amber-300">
                                MCX
                              </span>
                            )}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Extra config fields hidden for one-click brokers — shown ONLY for Custom MCP or if user toggles Advanced */}
            {!selectedBroker.builtin && (selectedBroker.id === 'custom' || showAdvancedEndpoint) && (
              <div className="space-y-2 rounded border border-[#1e2a3a] bg-[#090d12] p-2.5">
                <div className="flex items-center gap-2 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => setMcpTransport('remote-http')}
                    className={`rounded border px-2 py-0.5 font-semibold cursor-pointer ${
                      mcpTransport === 'remote-http'
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-[#243244] text-slate-400'
                    }`}
                  >
                    Remote HTTPS URL
                  </button>
                  <button
                    type="button"
                    onClick={() => setMcpTransport('stdio')}
                    className={`rounded border px-2 py-0.5 font-semibold cursor-pointer ${
                      mcpTransport === 'stdio'
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-[#243244] text-slate-400'
                    }`}
                  >
                    Local stdio command
                  </button>
                </div>

                {mcpTransport === 'remote-http' ? (
                  <div className="space-y-1.5">
                    <input
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="https://your-broker-mcp-endpoint/mcp"
                      className="w-full rounded border border-[#243244] bg-[#0c1118] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder-slate-500 outline-none focus:border-cyan-500"
                    />
                    <input
                      type="password"
                      value={mcpAuthHeader}
                      onChange={(e) => setMcpAuthHeader(e.target.value)}
                      placeholder="Optional Authorization header (e.g. Bearer token)"
                      className="w-full rounded border border-[#243244] bg-[#0c1118] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder-slate-500 outline-none focus:border-cyan-500"
                    />
                  </div>
                ) : (
                  <input
                    value={mcpCommand}
                    onChange={(e) => setMcpCommand(e.target.value)}
                    placeholder="npx -y <broker-mcp-package>"
                    className="w-full rounded border border-[#243244] bg-[#0c1118] px-2.5 py-1.5 font-mono text-[11px] text-white placeholder-slate-500 outline-none focus:border-cyan-500"
                  />
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-400">
              <span>
                {selectedBroker.note} Sessions stay isolated in{' '}
                <code>
                  %APPDATA%\PulseFlow\{selectedBroker.builtin ? 'kite-auth' : `mcp-auth\\${selectedBroker.authGroup || selectedBroker.id}`}
                </code>
                .
              </span>
              {!selectedBroker.builtin && selectedBroker.id !== 'custom' && (
                <button
                  type="button"
                  onClick={() => setShowAdvancedEndpoint((v) => !v)}
                  className="text-[10px] text-slate-500 hover:text-cyan-300 underline cursor-pointer shrink-0"
                >
                  {showAdvancedEndpoint ? 'Hide endpoint' : 'Advanced endpoint'}
                </button>
              )}
            </div>
            {discoveredTools.length > 0 && (
              <div className="text-[10px] font-mono text-emerald-300/90">
                Tools: {discoveredTools.join(', ')}
              </div>
            )}
            {marketDataWarning && (
              <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2 py-1.5 text-[10.5px] text-amber-200">
                ⚠ {marketDataWarning} Keep Zerodha Kite or DhanHQ active for live charts &amp; option chains.
              </div>
            )}
            {authUrl && authUrl.startsWith('https://') && (
              <div className="flex items-center justify-between gap-2 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-[10.5px]">
                <span className="text-cyan-200">Browser didn&apos;t open automatically?</span>
                <a
                  href={authUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 rounded bg-cyan-600 px-2 py-0.5 font-bold text-white hover:bg-cyan-500"
                >
                  Open Login Page ↗
                </a>
              </div>
            )}
            {kiteMsg && <div className="text-[10.5px] text-cyan-300 font-mono break-words">{kiteMsg}</div>}
          </div>

          {/* Dhan API Configuration + 401 Diagnostics + Auto-Renew */}
          <div className="rounded-lg border border-[#223042] bg-[#0c1118] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                DhanHQ v2 Data API Credentials
              </div>
              {dhanStatus.configured && (
                <span className="font-mono text-[10px] text-emerald-400">
                  Saved ({dhanStatus.clientIdMasked})
                </span>
              )}
            </div>

            {tokenInfo && (
              <div
                className={`flex items-center justify-between rounded px-2.5 py-1.5 font-mono text-[10.5px] ${
                  tokenInfo.expired
                    ? 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                    : 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/25'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="h-3 w-3" />
                  {tokenInfo.expired
                    ? `EXPIRED ${Math.abs(tokenInfo.hoursRemaining || 0)}h ago`
                    : tokenInfo.hoursRemaining != null
                      ? `Valid · ${tokenInfo.hoursRemaining}h remaining`
                      : 'Token format OK'}
                </span>
                {dhanStatus.configured && !tokenInfo.expired && (
                  <button
                    disabled={renewing}
                    onClick={handleRenew}
                    className="inline-flex items-center gap-1 rounded bg-emerald-600/30 px-2 py-0.5 text-[10px] font-bold text-emerald-200 hover:bg-emerald-600/50 cursor-pointer"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${renewing ? 'animate-spin' : ''}`} />
                    Renew +24h
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && backendOnline) void handleSaveAndTest();
                }}
                placeholder="Dhan Client ID"
                className="rounded border border-[#243244] bg-[#090d12] px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-500"
              />
              <input
                type="password"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && backendOnline) void handleSaveAndTest();
                }}
                placeholder="Dhan Access Token (24h JWT)"
                className="rounded border border-[#243244] bg-[#090d12] px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-cyan-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRenew}
                  onChange={(e) => setAutoRenew(e.target.checked)}
                  className="accent-emerald-500"
                />
                Auto-Renew token every 10h (`POST /v2/RenewToken`)
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={persistLocal}
                  onChange={(e) => setPersistLocal(e.target.checked)}
                  className="accent-cyan-500"
                />
                Remember on this PC
              </label>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                disabled={busy || !backendOnline}
                onClick={handleSaveAndTest}
                className="rounded bg-cyan-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-cyan-500 disabled:opacity-45 cursor-pointer"
              >
                {busy ? 'Testing...' : 'Save & Test Dhan'}
              </button>
            </div>

            {feedback && (
              <div
                className={`flex items-start gap-1.5 rounded px-2.5 py-2 text-[11px] leading-snug ${
                  feedback.ok
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <div className="rounded border border-[#1a2534] bg-[#090d12] p-2.5 text-[10.5px] leading-relaxed text-slate-400">
              <strong className="text-slate-200">Why Dhan gives HTTP 401 &amp; how to fix it:</strong>
              <ul className="mt-1 list-disc pl-4 space-y-0.5">
                <li>Your 24h Access Token expired (or had extra spaces/quotes), or your Client ID doesn&apos;t match the token.</li>
                <li>Dhan requires an active <strong>Data API</strong> subscription for <code>/v2/optionchain</code>.</li>
                <li>To avoid regenerating every day, enable <strong>Auto-Renew every 10h</strong> above — it calls Dhan&apos;s official <code>POST /v2/RenewToken</code> before expiry.</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
