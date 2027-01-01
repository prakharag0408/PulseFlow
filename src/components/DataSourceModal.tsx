import React, { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  Database,
  KeyRound,
  Server,
  X,
  AlertCircle,
  RefreshCw,
  Clock,
} from 'lucide-react';
import { DataSourceMode, DhanConfigState } from '../types/market';

interface DataSourceModalProps {
  open: boolean;
  onClose: () => void;
  sourceMode: DataSourceMode;
  onChangeSource: (mode: DataSourceMode) => void;
  refreshSec: number;
  onChangeRefresh: (sec: number) => void;
  backendOnline: boolean;
  dhanStatus: DhanConfigState;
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
  const [kiteAuthUrl, setKiteAuthUrl] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const authPollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (authPollRef.current != null) window.clearInterval(authPollRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setAutoRenew(Boolean(dhanStatus.autoRenew ?? true));
    setPersistLocal(Boolean(dhanStatus.persistLocal ?? false));
  }, [open, dhanStatus.autoRenew, dhanStatus.persistLocal]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  const handleKiteLogin = async () => {
    setKiteBusy(true);
    setKiteAuthUrl(null);
    setKiteMsg('Opening Zerodha Kite login in your browser (complete login & 2FA within 3 min)...');
    if (authPollRef.current != null) window.clearInterval(authPollRef.current);
    authPollRef.current = window.setInterval(async () => {
      try {
        const sr = await fetch('/api/kite/status');
        const sd = await sr.json();
        if (sd?.authUrl) setKiteAuthUrl(sd.authUrl);
      } catch {
        // ignore
      }
    }, 1200);
    try {
      const res = await fetch('/api/kite/login', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (data?.connected || data?.ok) {
        setKiteAuthUrl(null);
        setKiteMsg(data?.message || 'Connected to your Zerodha Kite account!');
        onChangeSource('kite');
      } else {
        setKiteMsg(data?.error || 'Complete Kite login in your browser, then try again.');
      }
    } catch (err) {
      setKiteMsg(err instanceof Error ? err.message : 'Could not connect to Kite MCP.');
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
    setKiteAuthUrl(null);
    setKiteBusy(true);
    try {
      const res = await fetch('/api/kite/logout', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      setKiteMsg(data?.message || 'Signed out of Kite MCP.');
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
      setFeedback({ ok: Boolean(res?.ok), text: res?.message || 'Token renewal response unavailable.' });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Unable to reach bridge server.' });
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
              Data Feeds · Kite MCP, NSE MCP &amp; DhanHQ v2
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
                title: 'Kite MCP',
                desc: 'Zerodha live NSE, BSE & MCX quotes, candles & option chain',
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

          {/* Built-in Zerodha Kite MCP Account */}
          <div className="rounded-lg border border-emerald-500/25 bg-[#0c1118] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-emerald-300">
                Zerodha Kite MCP (NSE · BSE · MCX)
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={kiteBusy || !backendOnline}
                  onClick={handleKiteLogin}
                  className="rounded bg-emerald-600 px-2.5 py-1 text-[10.5px] font-bold text-white hover:bg-emerald-500 disabled:opacity-45 cursor-pointer"
                >
                  {kiteBusy ? 'Opening Kite Login...' : 'Login to Kite'}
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
            <div className="text-[10.5px] text-slate-400">
              Each user signs in with their own Zerodha Kite account. Tokens stay isolated locally in{' '}
              <code>%APPDATA%\PulseFlow\kite-auth</code>.
            </div>
            {kiteAuthUrl && kiteAuthUrl.startsWith('https://') && (
              <div className="flex items-center justify-between gap-2 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-[10.5px]">
                <span className="text-cyan-200">Browser didn&apos;t open automatically?</span>
                <a
                  href={kiteAuthUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 rounded bg-cyan-600 px-2 py-0.5 font-bold text-white hover:bg-cyan-500"
                >
                  Open Kite Login ↗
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
                Auto-Renew token every 10h (`GET /v2/RenewToken`)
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
                <li>To avoid regenerating every day, enable <strong>Auto-Renew every 10h</strong> above — it calls Dhan&apos;s official <code>GET /v2/RenewToken</code> before expiry.</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
