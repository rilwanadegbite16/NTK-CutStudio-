/**
 * Project Manager & New Project Modal.
 * Lets users start a truly blank project (custom name, aspect ratio, FPS),
 * load a fresh Demo Vlog sample, rename the active project, or open,
 * duplicate, and delete saved projects stored in OPFS / IndexedDB.
 */

import React, { useEffect, useState } from 'react';
import {
  Copy,
  FilePlus2,
  Film,
  FolderOpen,
  Sparkles,
  Trash2,
  X,
  Check,
  FileJson,
} from 'lucide-react';
import { ProjectPackageSummary } from '../core/adapters';
import { AspectRatioPreset, OtioTimeline } from '../core/otioSchema';
import { projectStorage } from '../engine/opfsStorage';

interface ProjectManagerModalProps {
  open: boolean;
  currentTimeline: OtioTimeline;
  onClose: () => void;
  onCreateBlankProject: (opts: {
    name: string;
    aspectRatio: AspectRatioPreset;
    fps: number;
    includeStockBin: boolean;
  }) => void;
  onLoadDemoProject: () => void;
  onOpenProject: (projectId: string) => Promise<void>;
  onDuplicateProject: (projectId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
  onRenameCurrentProject: (newName: string) => void;
  onOpenOtioExport: () => void;
}

export const ProjectManagerModal: React.FC<ProjectManagerModalProps> = ({
  open,
  currentTimeline,
  onClose,
  onCreateBlankProject,
  onLoadDemoProject,
  onOpenProject,
  onDuplicateProject,
  onDeleteProject,
  onRenameCurrentProject,
  onOpenOtioExport,
}) => {
  const [newName, setNewName] = useState('Untitled Project');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioPreset>('16:9');
  const [fps, setFps] = useState<number>(30);
  const [includeStockBin, setIncludeStockBin] = useState<boolean>(false);

  const [renameDraft, setRenameDraft] = useState(currentTimeline.name);
  const [projects, setProjects] = useState<ProjectPackageSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const refreshList = async () => {
    setLoadingList(true);
    try {
      const list = await projectStorage.listProjects();
      setProjects(list);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setRenameDraft(currentTimeline.name);
    setStatusMessage(null);
    void refreshList();
  }, [open, currentTimeline.name, currentTimeline.id]);

  if (!open) return null;

  const handleStartBlank = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newName.trim() || 'Untitled Project';
    onCreateBlankProject({
      name: cleaned,
      aspectRatio,
      fps,
      includeStockBin,
    });
    onClose();
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = renameDraft.trim();
    if (!cleaned || cleaned === currentTimeline.name) return;
    onRenameCurrentProject(cleaned);
    setStatusMessage(`Renamed project to "${cleaned}"`);
    setTimeout(() => void refreshList(), 350);
  };

  const handleOpen = async (id: string) => {
    setBusyId(id);
    try {
      await onOpenProject(id);
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (id: string) => {
    setBusyId(id);
    try {
      await onDuplicateProject(id);
      setStatusMessage('Created project copy');
      await refreshList();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (proj: ProjectPackageSummary) => {
    if (proj.id === currentTimeline.id) return;
    setBusyId(proj.id);
    try {
      await onDeleteProject(proj.id);
      setStatusMessage(`Deleted "${proj.name}"`);
      await refreshList();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Project Manager"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#14171d] text-zinc-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#3B82F6]/15 text-[#60A5FA]">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Projects & New Sequence</h2>
              <p className="text-[11px] text-zinc-400">
                Start a blank timeline, switch projects, or restore the sample project
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Project Manager"
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 md:grid-cols-2">
          {/* Left column: Create New Project */}
          <div className="flex flex-col gap-4">
            <form
              onSubmit={handleStartBlank}
              className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-[#1b1f27] p-4"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <FilePlus2 className="h-4 w-4 text-[#60A5FA]" />
                <span>Start New Blank Project</span>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-zinc-400">Project Name</span>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="My New Video"
                  className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-[#3B82F6]"
                />
              </label>

              <div>
                <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                  Canvas Aspect Ratio
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: '16:9', label: '16:9', sub: 'YouTube / HD' },
                      { id: '9:16', label: '9:16', sub: 'Reels / Shorts' },
                      { id: '1:1', label: '1:1', sub: 'Square' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAspectRatio(item.id)}
                      className={`rounded-md border px-2 py-2 text-center transition ${
                        aspectRatio === item.id
                          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-white'
                          : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600'
                      }`}
                    >
                      <div className="text-xs font-semibold">{item.label}</div>
                      <div className="text-[10px] text-zinc-400">{item.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[11px] font-medium text-zinc-400">
                  Frame Rate
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {[24, 30, 60].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setFps(rate)}
                      className={`rounded-md border py-1.5 text-xs font-medium transition ${
                        fps === rate
                          ? 'border-[#3B82F6] bg-[#3B82F6]/20 text-white'
                          : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-zinc-600'
                      }`}
                    >
                      {rate} fps
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-zinc-300">
                <input
                  type="checkbox"
                  checked={includeStockBin}
                  onChange={(e) => setIncludeStockBin(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-zinc-600 accent-[#3B82F6]"
                />
                <span>Include built-in sample clips in Media Bin</span>
              </label>

              <button
                type="submit"
                className="mt-1 flex w-full items-center justify-center gap-2 rounded-md bg-[#3B82F6] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#2563EB]"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                <span>Create Blank Project</span>
              </button>
            </form>

            {/* Sample / Demo Starter */}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-[#181c24] px-3.5 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  <span>Demo Vlog Sample</span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  Multi-clip coastal vlog with titles, audio, and transitions
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onLoadDemoProject();
                  onClose();
                }}
                className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
              >
                Load Demo
              </button>
            </div>
          </div>

          {/* Right column: Current Project Rename + Saved Projects */}
          <div className="flex flex-col gap-4">
            <form
              onSubmit={handleRenameSubmit}
              className="rounded-lg border border-zinc-800 bg-[#1b1f27] p-3.5"
            >
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-400">Active Project Name</span>
                <span className="font-mono text-[10px] text-zinc-500">
                  {currentTimeline.metadata['cutcraft.settings'].aspectRatio} ·{' '}
                  {currentTimeline.metadata['cutcraft.settings'].fps}fps
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  aria-label="Active project name"
                  className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-[#3B82F6]"
                />
                <button
                  type="submit"
                  className="flex items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Save</span>
                </button>
              </div>
            </form>

            <div className="flex flex-1 flex-col rounded-lg border border-zinc-800 bg-[#1b1f27] p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">
                  Saved Projects ({projects.length})
                </span>
                {statusMessage && (
                  <span className="text-[11px] text-emerald-400">{statusMessage}</span>
                )}
              </div>

              <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5 max-h-60">
                {loadingList ? (
                  <div className="py-6 text-center text-xs text-zinc-400">Loading projects…</div>
                ) : projects.length === 0 ? (
                  <div className="py-6 text-center text-xs text-zinc-500">
                    No saved projects yet. Your edits auto-save automatically.
                  </div>
                ) : (
                  projects.map((proj) => {
                    const isCurrent = proj.id === currentTimeline.id;
                    return (
                      <div
                        key={proj.id}
                        className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 ${
                          isCurrent
                            ? 'border-[#3B82F6]/60 bg-[#3B82F6]/10'
                            : 'border-zinc-800 bg-zinc-900/70 hover:border-zinc-700'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <Film className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {proj.name}
                            </span>
                            {isCurrent && (
                              <span className="shrink-0 rounded bg-[#3B82F6]/25 px-1.5 py-0.5 text-[10px] font-semibold text-[#93C5FD]">
                                Open
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            {new Date(proj.updatedAt).toLocaleString()} ·{' '}
                            {Math.max(1, Math.round(proj.byteSize / 1024))} KB
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {!isCurrent && (
                            <button
                              type="button"
                              disabled={busyId === proj.id}
                              onClick={() => void handleOpen(proj.id)}
                              className="rounded bg-[#3B82F6] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#2563EB] disabled:opacity-50"
                            >
                              Open
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busyId === proj.id}
                            onClick={() => void handleDuplicate(proj.id)}
                            title="Duplicate project"
                            aria-label={`Duplicate ${proj.name}`}
                            className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          {!isCurrent && (
                            <button
                              type="button"
                              disabled={busyId === proj.id}
                              onClick={() => void handleDelete(proj)}
                              title="Delete project"
                              aria-label={`Delete ${proj.name}`}
                              className="rounded p-1.5 text-zinc-400 hover:bg-red-950/60 hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-zinc-800 bg-[#101318] px-5 py-2.5">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenOtioExport();
            }}
            className="flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            <FileJson className="h-3.5 w-3.5 text-[#60A5FA]" />
            <span>Import / Export OTIO JSON</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
