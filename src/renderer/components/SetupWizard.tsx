import React, { useEffect, useState } from 'react';
import { FolderOpen, FlaskConical, ShieldCheck, Sparkles, ArrowRight } from 'lucide-react';
import { APP_VERSION_LABEL } from '../../shared/version';

interface SetupWizardProps {
  onComplete: (sandboxInfo?: { modsDir: string; sampleArchivesDir: string }) => void;
}

export const SetupWizard: React.FC<SetupWizardProps> = ({ onComplete }) => {
  const [detectedModsDir, setDetectedModsDir] = useState<string | null>(null);
  const [detectedGameDir, setDetectedGameDir] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.api
      .detectDefaultModsDir()
      .then((res) => {
        setDetectedModsDir(res.modsDir);
        setDetectedGameDir(res.gameDataDir);
      })
      .catch(() => {});
  }, []);

  const handleCreateSandbox = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await window.api.createSandboxMods();
      onComplete({ modsDir: res.modsDir, sampleArchivesDir: res.sampleArchivesDir });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUseDetected = async () => {
    if (!detectedModsDir) return;
    setBusy(true);
    setError(null);
    try {
      await window.api.updateSettings({
        modsDir: detectedModsDir,
        gameDataDir: detectedGameDir,
        sandboxMode: false,
      });
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickFolder = async () => {
    setError(null);
    const chosen = await window.api.pickDirectory('Select Your Sims 4 Mods Folder');
    if (!chosen) return;
    setBusy(true);
    try {
      await window.api.updateSettings({
        modsDir: chosen,
        sandboxMode: false,
      });
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-slate-950 flex items-center justify-center p-8 overflow-y-auto">
      <div className="max-w-3xl w-full space-y-6">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-medium">
            <Sparkles className="w-3.5 h-3.5" />
            Plumbob Vault {APP_VERSION_LABEL} — Free, Open-Source Sims 4 Mod Manager
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-50">
            Welcome to Plumbob Vault
          </h1>
          <p className="text-slate-400 text-sm max-w-xl mx-auto">
            Keep your Sims 4 <code className="text-slate-200">Mods/</code> folder organized,
            preserve disabled <code className="text-emerald-300">.packageOFF</code> &amp;{' '}
            <code className="text-emerald-300">.ts4scriptOFF</code> files across updates, and
            diagnose Patch Day breaks — with automatic backups before every change.
          </p>
        </div>

        {/* 3-Pillar Safety Overview for Everyday Players */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-left">
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
            <div className="text-xs font-semibold text-emerald-300">1. Standard *OFF Support</div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Uses standard <code>.packageOFF</code> / <code>.ts4scriptOFF</code> filenames — never
              locks you in or hides your files.
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
            <div className="text-xs font-semibold text-sky-300">2. Rollback-First Safety</div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Every update saves a 1-click rollback snapshot first, and deletions always go safely
              to your OS Recycle Bin.
            </p>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5">
            <div className="text-xs font-semibold text-violet-300">3. Creator-Respectful</div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Supports creator ads by default (blocking only malicious popups), honors CurseForge
              opt-outs, and never bypasses paywalls.
            </p>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Sandbox Option */}
          <div className="rounded-xl border border-emerald-500/40 bg-slate-900/90 p-6 flex flex-col justify-between space-y-5 shadow-lg shadow-emerald-950/20">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="w-10 h-10 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                  <FlaskConical className="w-5 h-5" />
                </div>
                <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                  Recommended First
                </span>
              </div>
              <h2 className="text-lg font-semibold text-slate-100">
                Create Safe Sandbox Mods Folder
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Generates a realistic practice <code className="text-slate-300">Mods/</code> folder
                with author subfolders, sample <code className="text-slate-300">*OFF</code> files,
                and test update <code className="text-slate-300">.zip</code> archives so you can try
                toggling, updating, and 1-click rollbacks without touching your real game.
              </p>
            </div>
            <button
              disabled={busy}
              onClick={handleCreateSandbox}
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {busy ? 'Generating Sandbox...' : 'Create Sandbox & Launch'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Real Folder Option */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-300">
                <FolderOpen className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-semibold text-slate-100">
                Connect Existing Mods Folder
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Point directly to your Sims 4 <code className="text-slate-300">Mods</code> folder
                (or a backup copy). Existing <code className="text-slate-300">.packageOFF</code>{' '}
                and <code className="text-slate-300">.ts4scriptOFF</code> files are recognized
                immediately.
              </p>
              {detectedModsDir && (
                <div className="rounded-md bg-slate-950/70 border border-slate-800 px-3 py-2 text-[11px] text-slate-300 break-all">
                  Detected: <span className="text-emerald-300">{detectedModsDir}</span>
                </div>
              )}
            </div>
            <div className="space-y-2">
              {detectedModsDir && (
                <button
                  disabled={busy}
                  onClick={handleUseDetected}
                  className="w-full py-2 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 font-medium text-sm transition-colors cursor-pointer"
                >
                  Use Detected Sims 4 Mods Folder
                </button>
              )}
              <button
                disabled={busy}
                onClick={handlePickFolder}
                className="w-full py-2 px-4 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-medium text-sm transition-colors cursor-pointer"
              >
                Browse for Folder...
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="w-4 h-4 text-emerald-500/70" />
          Connecting your Mods folder is read-only — Plumbob Vault never moves, renames, or deletes
          files without your confirmation.
        </div>
      </div>
    </div>
  );
};
