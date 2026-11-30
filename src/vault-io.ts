import { normalizePath, TFile, type App } from 'obsidian';
import type { VaultIo } from './sync';

/** Vault-API-Fassung von VaultIo (Obsidian-Richtlinie: Vault statt Adapter). */
export function vaultIo(app: App): VaultIo {
  const ensureFolder = async (folder: string): Promise<void> => {
    let cur = '';
    for (const p of normalizePath(folder).split('/')) {
      cur = cur ? `${cur}/${p}` : p;
      if (app.vault.getFolderByPath(cur)) continue;
      try {
        await app.vault.createFolder(cur);
      } catch {
        // Der Ordner liegt auf der Platte, der Index kennt ihn noch nicht: kein Fehler.
      }
    }
  };
  return {
    listFiles(folder) {
      const f = app.vault.getFolderByPath(normalizePath(folder));
      if (!f) return Promise.resolve([]);
      return Promise.resolve(f.children.filter((c): c is TFile => c instanceof TFile).map((c) => c.path));
    },
    async read(path) {
      const f = app.vault.getFileByPath(normalizePath(path));
      return f ? app.vault.read(f) : '';
    },
    async write(path, content) {
      const p = normalizePath(path);
      const f = app.vault.getFileByPath(p);
      if (f) {
        try {
          await app.vault.process(f, () => content);
        } catch {
          // Der Index kennt die Datei, auf der Platte fehlt sie (process liest zuerst).
          // modify schreibt ohne zu lesen und legt die Datei wieder an.
          await app.vault.modify(f, content);
        }
      } else {
        await ensureFolder(p.slice(0, p.lastIndexOf('/')));
        await app.vault.create(p, content);
      }
    },
    async move(from, to) {
      const f = app.vault.getFileByPath(normalizePath(from));
      if (!f) return;
      const target = normalizePath(to);
      await ensureFolder(target.slice(0, target.lastIndexOf('/')));
      await app.fileManager.renameFile(f, target);
    },
  };
}
