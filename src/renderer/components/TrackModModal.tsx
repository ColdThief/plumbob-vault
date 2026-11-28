import React, { useState } from 'react';
import { X, Link2 } from 'lucide-react';
import type {
  ModFileRecord,
  OwnershipMode,
  SourceSite,
  TrackedModRecord,
  TrackModInput,
} from '../../shared/types';
import { detectSourceSite } from '../../shared/normalize';

interface TrackModModalProps {
  editing?: TrackedModRecord | null;
  prefillFolder?: string;
  prefillFiles?: ModFileRecord[];
  onSave: (input: TrackModInput, editingId?: number) => Promise<void>;
  onClose: () => void;
}

export const TrackModModal: React.FC<TrackModModalProps> = ({
  editing,
  prefillFolder,
  prefillFiles,
  onSave,
  onClose,
}) => {
  const defaultDir =
    editing?.installRelDir ??
    prefillFolder ??
    prefillFiles?.[0]?.folderRelPath ??
    '';
  const defaultOwnership: OwnershipMode =
    editing?.ownershipMode ?? (prefillFiles && prefillFiles.length > 0 ? 'manifest' : 'folder');

  const [name, setName] = useState(
    editing?.name ??
      (prefillFolder ? prefillFolder.split('/').pop() ?? '' : '') ??
      ''
  );
  const [author, setAuthor] = useState(
    editing?.author ?? (defaultDir.split('/')[0] || '')
  );
  const [installRelDir, setInstallRelDir] = useState(defaultDir);
  const [ownershipMode, setOwnershipMode] = useState<OwnershipMode>(defaultOwnership);
  const [sourceUrl, setSourceUrl] = useState(editing?.sourceUrl ?? '');
  const [sourceSite, setSourceSite] = useState<SourceSite>(
    editing?.sourceSite ?? (editing?.sourceUrl ? detectSourceSite(editing.sourceUrl) : 'wickedcc')
  );
  const [installedVersion, setInstalledVersion] = useState(editing?.installedVersion ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [saving, setSaving] = useState(false);

  const handleUrlChange = (val: string) => {
    setSourceUrl(val);
    if (val.trim()) {
      setSourceSite(detectSourceSite(val));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave(
        {
          name: name.trim(),
          author: author.trim(),
          installRelDir: installRelDir.trim(),
          ownershipMode,
          sourceSite,
          sourceUrl: sourceUrl.trim(),
          installedVersion: installedVersion.trim() || null,
          notes: notes.trim(),
          fileIds: prefillFiles?.map((f) => f.id),
        },
        editing?.id
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
            <Link2 className="w-4 h-4 text-emerald-400" />
            {editing ? `Edit Tracked Mod: ${editing.name}` : 'Track Mod for Updates'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {prefillFiles && prefillFiles.length > 0 && (
            <div className="rounded-lg bg-sky-500/10 border border-sky-500/30 p-2.5 text-sky-200">
              Linking <strong>{prefillFiles.length}</strong> selected file(s) in{' '}
              <code>Mods/{defaultDir || '(root)'}</code> as a manifest-tracked mod. Sibling mods in
              the same author folder will stay untouched on update.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Mod Name *</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. WickedWhims or Better Butler"
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Author</label>
              <input
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="e.g. TURBODRIVER"
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">
              Mod Page URL (wicked.cc, LoversLab, CurseForge, Patreon, etc.)
            </label>
            <input
              value={sourceUrl}
              onChange={(e) => handleUrlChange(e.target.value)}
              placeholder="https://www.loverslab.com/files/file/..."
              className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Source Platform</label>
              <select
                value={sourceSite}
                onChange={(e) => setSourceSite(e.target.value as SourceSite)}
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              >
                <option value="wickedcc">wicked.cc</option>
                <option value="loverslab">LoversLab</option>
                <option value="curseforge">CurseForge</option>
                <option value="generic">Generic / Other URL</option>
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Current Installed Version</label>
              <input
                value={installedVersion}
                onChange={(e) => setInstalledVersion(e.target.value)}
                placeholder="e.g. v184b or 2.4"
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Install Subfolder inside Mods/</label>
              <input
                value={installRelDir}
                onChange={(e) => setInstallRelDir(e.target.value)}
                placeholder="e.g. LittleMsSam or Noir/Hair"
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Ownership Mode</label>
              <select
                value={ownershipMode}
                onChange={(e) => setOwnershipMode(e.target.value as OwnershipMode)}
                className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100"
              >
                <option value="folder">Dedicated Folder (owns whole folder)</option>
                <option value="manifest">Shared Folder Manifest (specific files)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes (e.g. keep optional addons disabled)"
              className="w-full px-2.5 py-1.5 rounded-md bg-slate-950 border border-slate-700 text-slate-100 resize-none"
            />
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-800 bg-slate-950/60 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {saving ? 'Saving...' : editing ? 'Save Changes' : 'Track Mod'}
          </button>
        </div>
      </form>
    </div>
  );
};
