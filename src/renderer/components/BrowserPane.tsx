import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  ScanSearch,
  Link2,
  Download,
  Lock,
  Trash2,
  ExternalLink,
  CheckCircle2,
  ShieldCheck,
  ShieldOff,
  ShieldAlert,
} from 'lucide-react';
import type { AdBlockerStatus, DownloadEvent, TrackedModRecord } from '../../shared/types';
import type { ElectronWebviewElement } from '../env';

export interface BrowserNavRequest {
  url: string;
  nonce: number;
}

interface BrowserPaneProps {
  visible: boolean;
  navRequest: BrowserNavRequest;
  trackedMods: TrackedModRecord[];
  activeModId: number | null;
  downloads: DownloadEvent[];
  adBlockerStatus: AdBlockerStatus | null;
  onSelectActiveMod: (id: number | null) => void;
  onInspectResult: (trackedModId: number, webContentsId: number) => Promise<void>;
  onLinkPageToMod: (webContentsId: number) => Promise<void>;
  onOpenCompletedDownload: (dl: DownloadEvent) => void;
  onClearSession: () => void;
  onToggleAdBlocker: (enabled: boolean) => Promise<void>;
  onAllowPopupOnce: (url: string) => Promise<void>;
  onDismissBlockedPopup: () => Promise<void>;
}

const BOOKMARKS = [
  { label: 'wicked.cc', url: 'https://wicked.cc/', cls: 'text-pink-300 border-pink-500/30 bg-pink-500/10' },
  {
    label: 'LoversLab Sims 4',
    url: 'https://www.loverslab.com/files/category/161-the-sims-4/',
    cls: 'text-rose-300 border-rose-500/30 bg-rose-500/10',
  },
  {
    label: 'CurseForge Sims 4',
    url: 'https://www.curseforge.com/sims4',
    cls: 'text-amber-300 border-amber-500/30 bg-amber-500/10',
  },
  {
    label: 'Patreon',
    url: 'https://www.patreon.com/',
    cls: 'text-orange-300 border-orange-500/30 bg-orange-500/10',
  },
];

export const BrowserPane: React.FC<BrowserPaneProps> = ({
  visible,
  navRequest,
  trackedMods,
  activeModId,
  downloads,
  adBlockerStatus,
  onSelectActiveMod,
  onInspectResult,
  onLinkPageToMod,
  onOpenCompletedDownload,
  onClearSession,
  onToggleAdBlocker,
  onAllowPopupOnce,
  onDismissBlockedPopup,
}) => {
  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  // Keep <webview src> fixed on initial mount so React re-renders never overwrite navigation state
  const initialMountSrcRef = useRef(navRequest.url || 'https://wicked.cc/');
  const lastHandledNonceRef = useRef(navRequest.nonce);

  const [addressInput, setAddressInput] = useState(navRequest.url);
  const [isLoading, setIsLoading] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [ready, setReady] = useState(false);

  const syncNavButtons = (wv: ElectronWebviewElement) => {
    try {
      setCanGoBack(wv.canGoBack());
      setCanGoForward(wv.canGoForward());
    } catch {
      // ignore if webview not yet attached
    }
  };

  // Navigate only when parent explicitly dispatches a new navRequest nonce
  useEffect(() => {
    if (!navRequest.url || navRequest.nonce === lastHandledNonceRef.current) return;
    if (!ready || !webviewRef.current) return;
    lastHandledNonceRef.current = navRequest.nonce;
    setAddressInput(navRequest.url);
    void webviewRef.current.loadURL(navRequest.url).catch(() => {});
  }, [navRequest, ready]);

  // Auto-dismiss quiet "known ad blocked" notices after 5s (keep unknown popups visible until acted on)
  const lastBlockedPopup = adBlockerStatus?.lastBlockedPopup ?? null;
  useEffect(() => {
    if (!lastBlockedPopup || !lastBlockedPopup.isKnownAd) return;
    const timer = setTimeout(() => {
      void onDismissBlockedPopup();
    }, 5000);
    return () => clearTimeout(timer);
  }, [lastBlockedPopup, onDismissBlockedPopup]);

  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv) return;

    const onDomReady = () => {
      setReady(true);
      syncNavButtons(wv);
    };
    const onStartLoading = () => setIsLoading(true);
    const onStopLoading = () => {
      setIsLoading(false);
      try {
        const u = wv.getURL();
        if (u) setAddressInput(u);
      } catch {
        // ignore
      }
      syncNavButtons(wv);
    };
    const onNavigate = (e: Event) => {
      const evt = e as Event & { url?: string };
      if (evt.url) {
        setAddressInput(evt.url);
      }
      syncNavButtons(wv);
    };

    wv.addEventListener('dom-ready', onDomReady);
    wv.addEventListener('did-start-loading', onStartLoading);
    wv.addEventListener('did-stop-loading', onStopLoading);
    wv.addEventListener('did-navigate', onNavigate);
    wv.addEventListener('did-navigate-in-page', onNavigate);

    return () => {
      wv.removeEventListener('dom-ready', onDomReady);
      wv.removeEventListener('did-start-loading', onStartLoading);
      wv.removeEventListener('did-stop-loading', onStopLoading);
      wv.removeEventListener('did-navigate', onNavigate);
      wv.removeEventListener('did-navigate-in-page', onNavigate);
    };
  }, []);

  const navigateTo = (raw: string) => {
    let target = raw.trim();
    if (!target) return;
    if (!/^https?:\/\//i.test(target)) {
      target = `https://${target}`;
    }
    setAddressInput(target);
    if (webviewRef.current) {
      void webviewRef.current.loadURL(target).catch(() => {});
    }
  };

  const handleReadVersion = async () => {
    if (!webviewRef.current || activeModId == null) return;
    setInspecting(true);
    try {
      const wcId = webviewRef.current.getWebContentsId();
      await onInspectResult(activeModId, wcId);
    } finally {
      setInspecting(false);
    }
  };

  const handleLinkPageToMod = async () => {
    if (!webviewRef.current || !ready) return;
    setInspecting(true);
    try {
      const wcId = webviewRef.current.getWebContentsId();
      await onLinkPageToMod(wcId);
    } finally {
      setInspecting(false);
    }
  };

  const handleOpenBlockedPopup = async (url: string) => {
    await onAllowPopupOnce(url);
    navigateTo(url);
  };

  const shieldEnabled = adBlockerStatus?.enabled ?? true;
  const blockedCount = adBlockerStatus?.blockedRequests ?? 0;
  const shieldTooltip = shieldEnabled
    ? `Ad & Popup Shield ON (${
        adBlockerStatus?.engineReady
          ? 'EasyList + Adult Popunder Guard'
          : 'Built-in Adult Popunder Guard active'
      } • ${blockedCount} blocked, ${adBlockerStatus?.blockedPopups ?? 0} popups stopped). Click to disable.`
    : 'Ad & Popup Shield is OFF. Click to re-enable popup and ad blocking.';

  const recentDownloads = downloads.slice(0, 3);

  return (
    <div className={`flex-1 flex flex-col h-screen overflow-hidden ${visible ? '' : 'hidden'}`}>
      {/* Top Browser Controls */}
      <header className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/90 space-y-2 shrink-0">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!canGoBack}
              onClick={() => webviewRef.current?.goBack()}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
              title="Back"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canGoForward}
              onClick={() => webviewRef.current?.goForward()}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed text-slate-300 cursor-pointer"
              title="Forward"
            >
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                isLoading ? webviewRef.current?.stop() : webviewRef.current?.reload()
              }
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title={isLoading ? 'Stop loading' : 'Reload'}
            >
              {isLoading ? (
                <X className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <RotateCw className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <form
            className="flex-1 flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              navigateTo(addressInput);
            }}
          >
            <div className="relative flex-1">
              <Lock className="w-3 h-3 text-emerald-400/80 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={addressInput}
                onChange={(e) => setAddressInput(e.target.value)}
                className="w-full pl-7 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 focus:border-emerald-500/50 focus:outline-none text-xs text-slate-100 font-mono"
                placeholder="https://wicked.cc/ or https://www.loverslab.com/..."
              />
            </div>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 font-medium cursor-pointer"
            >
              Go
            </button>
          </form>

          {/* Ad & Popup Shield Toggle */}
          <button
            type="button"
            onClick={() => void onToggleAdBlocker(!shieldEnabled)}
            title={shieldTooltip}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
              shieldEnabled
                ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-400'
            }`}
          >
            {shieldEnabled ? (
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <ShieldOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>{shieldEnabled ? 'Shield' : 'Shield Off'}</span>
            {shieldEnabled && blockedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-emerald-500/25 text-emerald-100 text-[10px] font-semibold tabular-nums">
                {blockedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onClearSession}
            title="Clear saved sign-in cookies for the in-app browser"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-500/40 text-xs text-slate-300 hover:text-rose-200 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Session
          </button>
        </div>

        {/* Bookmarks + Download Interception Target Bar */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {BOOKMARKS.map((bm) => (
              <button
                key={bm.url}
                type="button"
                onClick={() => navigateTo(bm.url)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium cursor-pointer hover:brightness-110 ${bm.cls}`}
              >
                <ExternalLink className="w-2.5 h-2.5" />
                {bm.label}
              </button>
            ))}
            <span className="text-[11px] text-slate-500 ml-1">
              Persistent login &amp; age-gate session active
            </span>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-[11px] text-slate-400">Intercept downloads into:</label>
            <select
              value={activeModId ?? ''}
              onChange={(e) => onSelectActiveMod(e.target.value ? Number(e.target.value) : null)}
              className="px-2 py-1 rounded-md bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:outline-none max-w-[220px]"
            >
              <option value="">+ Install as New Mod</option>
              {trackedMods.map((m) => (
                <option key={m.id} value={m.id}>
                  Update: {m.name} ({m.installedVersion ?? 'unset'})
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={activeModId == null || inspecting}
              onClick={handleReadVersion}
              title="Read latest version & update date from the currently open authenticated page"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/40 text-emerald-200 text-xs font-medium cursor-pointer"
            >
              <ScanSearch className="w-3.5 h-3.5" />
              {inspecting ? 'Reading...' : 'Read Version from Page'}
            </button>

            <button
              type="button"
              disabled={!ready || inspecting}
              onClick={handleLinkPageToMod}
              title="Assign this open page (wicked.cc, LoversLab, Patreon, CurseForge, etc.) to a local mod or fix an existing match"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 border border-sky-500/40 text-sky-200 text-xs font-medium cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              Link Page to Local Mod
            </button>
          </div>
        </div>

        {/* Non-Intrusive Blocked Popup / Redirect Notice */}
        {lastBlockedPopup && (
          <div
            className={`flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg border text-[11px] ${
              lastBlockedPopup.isKnownAd
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
                : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {lastBlockedPopup.isKnownAd ? (
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate">
                {lastBlockedPopup.isKnownAd ? (
                  <>
                    Blocked ad popup/redirect from{' '}
                    <code className="text-emerald-100">{lastBlockedPopup.host}</code>
                  </>
                ) : (
                  <>
                    Blocked cross-site popup from{' '}
                    <code className="text-amber-100">{lastBlockedPopup.host}</code> — click{' '}
                    <strong>Open Anyway</strong> if you intentionally clicked a download mirror.
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!lastBlockedPopup.isKnownAd && (
                <button
                  type="button"
                  onClick={() => void handleOpenBlockedPopup(lastBlockedPopup.url)}
                  className="px-2 py-0.5 rounded bg-amber-500/25 hover:bg-amber-500/40 border border-amber-400/40 text-amber-100 font-semibold cursor-pointer"
                >
                  Open Anyway
                </button>
              )}
              <button
                type="button"
                onClick={() => void onDismissBlockedPopup()}
                className="p-0.5 rounded hover:bg-slate-800/80 text-slate-300 cursor-pointer"
                title="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Active / Recent Intercepted Downloads Bar */}
        {recentDownloads.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap pt-1">
            {recentDownloads.map((dl) => {
              const pct =
                dl.totalBytes > 0 ? Math.round((dl.receivedBytes / dl.totalBytes) * 100) : null;
              return (
                <div
                  key={dl.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-slate-950 border border-slate-700 text-[11px]"
                >
                  {dl.state === 'completed' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-sky-400 animate-bounce shrink-0" />
                  )}
                  <span className="text-slate-200 truncate max-w-[200px]">{dl.fileName}</span>
                  {dl.state === 'progressing' && (
                    <span className="text-sky-300 tabular-nums">
                      {pct !== null ? `${pct}%` : `${Math.round(dl.receivedBytes / 1024)} KB`}
                    </span>
                  )}
                  {dl.state === 'completed' && dl.savePath && (
                    <button
                      type="button"
                      onClick={() => onOpenCompletedDownload(dl)}
                      className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
                    >
                      Review &amp; Apply
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </header>

      {/* Embedded Persistent Webview */}
      <div className="flex-1 bg-slate-950 relative">
        <webview
          ref={webviewRef as React.RefObject<HTMLElement>}
          src={initialMountSrcRef.current}
          partition="persist:mod-browser"
          allowpopups
          className="w-full h-full"
        />
      </div>
    </div>
  );
};
