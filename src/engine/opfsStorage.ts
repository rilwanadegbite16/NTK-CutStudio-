/**
 * ProjectStorage adapter backed by Origin Private File System (OPFS)
 * with seamless IndexedDB fallback for browsers without OPFS support.
 * Stores OTIO project packages, thumbnails, waveforms, and proxy/cache blobs.
 */

import { ProjectPackageSummary, ProjectStorage } from '../core/adapters';
import { OtioTimeline, deserializeOTIO, serializeOTIO } from '../core/otioSchema';

const IDB_NAME = 'cutcraft-studio-storage';
const IDB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BLOBS = 'blobs';

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class BrowserProjectStorage implements ProjectStorage<Blob> {
  public backend: 'opfs' | 'indexeddb' = 'indexeddb';
  private opfsRoot: FileSystemDirectoryHandle | null = null;
  private initialized = false;

  async initialize(): Promise<'opfs' | 'indexeddb'> {
    if (this.initialized) return this.backend;
    this.initialized = true;

    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.storage &&
        typeof navigator.storage.getDirectory === 'function'
      ) {
        const root = await navigator.storage.getDirectory();
        // Verify write access by creating the canonical package folders
        await root.getDirectoryHandle('projects', { create: true });
        await root.getDirectoryHandle('media', { create: true });
        await root.getDirectoryHandle('proxy', { create: true });
        await root.getDirectoryHandle('thumbnail', { create: true });
        await root.getDirectoryHandle('waveform', { create: true });
        this.opfsRoot = root;
        this.backend = 'opfs';
        return 'opfs';
      }
    } catch {
      // Fallback cleanly to IndexedDB in restricted contexts / iframes
    }

    this.backend = 'indexeddb';
    return 'indexeddb';
  }

  async saveProject(timeline: OtioTimeline): Promise<void> {
    await this.initialize();
    const json = serializeOTIO(timeline);
    const filename = `${timeline.id}.otio.json`;

    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle('projects', { create: true });
        const fh = await dir.getFileHandle(filename, { create: true });
        const writable = await fh.createWritable();
        await writable.write(json);
        await writable.close();
        return;
      } catch {
        // Fallback to IndexedDB if OPFS write fails
      }
    }

    const db = await openIDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PROJECTS, 'readwrite');
      tx.objectStore(STORE_PROJECTS).put({
        id: timeline.id,
        name: timeline.name,
        json,
        updatedAt: Date.now(),
        byteSize: json.length,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async loadProject(projectId: string): Promise<OtioTimeline | null> {
    await this.initialize();
    const filename = `${projectId}.otio.json`;

    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle('projects');
        const fh = await dir.getFileHandle(filename);
        const file = await fh.getFile();
        const text = await file.text();
        return deserializeOTIO(text);
      } catch {
        // Check IndexedDB fallback
      }
    }

    try {
      const db = await openIDB();
      const record = await new Promise<{ json?: string } | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readonly');
        const req = tx.objectStore(STORE_PROJECTS).get(projectId);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (record?.json) {
        return deserializeOTIO(record.json);
      }
    } catch {
      return null;
    }
    return null;
  }

  async listProjects(): Promise<ProjectPackageSummary[]> {
    await this.initialize();
    const summaries: ProjectPackageSummary[] = [];

    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle('projects', { create: true });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for await (const [name, handle] of (dir as any).entries()) {
          if (handle.kind === 'file' && name.endsWith('.otio.json')) {
            const file = await (handle as FileSystemFileHandle).getFile();
            const id = name.replace(/\.otio\.json$/, '');
            let displayName = id;
            try {
              const text = await file.text();
              const parsed = JSON.parse(text) as { name?: string };
              if (parsed.name && typeof parsed.name === 'string') {
                displayName = parsed.name;
              }
            } catch {
              // Keep id fallback
            }
            summaries.push({
              id,
              name: displayName,
              updatedAt: file.lastModified,
              byteSize: file.size,
              storageBackend: 'opfs',
            });
          }
        }
        return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
      } catch {
        // Fallback to IDB
      }
    }

    try {
      const db = await openIDB();
      const rows = await new Promise<
        Array<{ id: string; name: string; updatedAt: number; byteSize: number }>
      >((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readonly');
        const req = tx.objectStore(STORE_PROJECTS).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      return rows
        .map((r) => ({
          id: r.id,
          name: r.name,
          updatedAt: r.updatedAt,
          byteSize: r.byteSize,
          storageBackend: 'indexeddb' as const,
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.initialize();
    const filename = `${projectId}.otio.json`;
    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle('projects');
        await dir.removeEntry(filename);
      } catch {
        // Ignore if not present in OPFS
      }
    }
    try {
      const db = await openIDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readwrite');
        tx.objectStore(STORE_PROJECTS).delete(projectId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // Ignore if not present in IDB
    }
  }

  async saveMediaBlob(
    key: string,
    blob: Blob,
    category: 'media' | 'proxy' | 'thumbnail' | 'waveform'
  ): Promise<void> {
    await this.initialize();
    const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, '_');

    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle(category, { create: true });
        const fh = await dir.getFileHandle(safeKey, { create: true });
        const writable = await fh.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      } catch {
        // Fallback to IDB
      }
    }

    const db = await openIDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_BLOBS, 'readwrite');
      tx.objectStore(STORE_BLOBS).put({ key: `${category}:${safeKey}`, blob });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async loadMediaBlob(
    key: string,
    category: 'media' | 'proxy' | 'thumbnail' | 'waveform'
  ): Promise<Blob | null> {
    await this.initialize();
    const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, '_');

    if (this.opfsRoot && this.backend === 'opfs') {
      try {
        const dir = await this.opfsRoot.getDirectoryHandle(category);
        const fh = await dir.getFileHandle(safeKey);
        return await fh.getFile();
      } catch {
        // Check IDB
      }
    }

    try {
      const db = await openIDB();
      const row = await new Promise<{ blob?: Blob } | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_BLOBS, 'readonly');
        const req = tx.objectStore(STORE_BLOBS).get(`${category}:${safeKey}`);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return row?.blob || null;
    } catch {
      return null;
    }
  }

  async getQuotaEstimate(): Promise<{ usedBytes: number; quotaBytes: number }> {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        return {
          usedBytes: est.usage || 0,
          quotaBytes: est.quota || 0,
        };
      }
    } catch {
      // Ignore
    }
    return { usedBytes: 0, quotaBytes: 0 };
  }
}

export const projectStorage = new BrowserProjectStorage();
