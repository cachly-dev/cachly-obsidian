import { ARCHIVE_DIR, planSync, renderReadme, type ExistingFile, type Lesson } from './lessons';

/** Was der Sync vom Vault braucht. In Obsidian ueber die Vault-API, im Probelauf ueber fs. */
export interface VaultIo {
  /** Dateien direkt im Ordner (nicht rekursiv). */
  listFiles(folder: string): Promise<string[]>;
  read(path: string): Promise<string>;
  /** Legt an oder ueberschreibt; erzeugt fehlende Ordner. */
  write(path: string, content: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
}

export interface SyncResult {
  total: number;
  created: number;
  updated: number;
  unchanged: number;
  archived: number;
  complete: boolean;
  note?: string;
}

export function cleanFolder(raw: string): string {
  const v = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!v || v.split('/').some((p) => p === '..')) return 'cachly';
  return v;
}

export async function syncLessons(
  io: VaultIo,
  data: { lessons: Lesson[]; complete: boolean; note?: string },
  folderRaw: string,
  now: Date = new Date(),
): Promise<SyncResult> {
  const folder = cleanFolder(folderRaw);
  const readme = `${folder}/README.md`;

  const existing: ExistingFile[] = [];
  for (const path of await io.listFiles(folder)) {
    if (!path.endsWith('.md') || path === readme) continue;
    // Ausserhalb von Obsidian geloeschte Notizen kennt der Index noch, read wirft dann ENOENT.
    // Leerer Inhalt heisst: die Lektion wird neu geschrieben, der Lauf bricht nicht ab.
    existing.push({ path, content: await io.read(path).catch(() => '') });
  }
  const archiveNames = (await io.listFiles(`${folder}/${ARCHIVE_DIR}`)).map((p) => p.slice(p.lastIndexOf('/') + 1));

  const plan = planSync({
    folder,
    lessons: data.lessons,
    existing,
    archiveNames,
    archiveMissing: data.complete,
    today: now.toISOString().slice(0, 10),
  });

  for (const f of [...plan.create, ...plan.update]) await io.write(f.path, f.content);
  for (const m of plan.archive) await io.move(m.from, m.to);
  await io.write(readme, renderReadme({ lessons: data.lessons, syncedAt: now, archived: plan.archive.length }));

  return {
    total: data.lessons.length,
    created: plan.create.length,
    updated: plan.update.length,
    unchanged: plan.unchanged.length,
    archived: plan.archive.length,
    complete: data.complete,
    note: data.note,
  };
}

export function summary(r: SyncResult): string {
  const parts = [`${r.total} lessons`, `${r.created} new`, `${r.updated} updated`, `${r.archived} archived`];
  const base = `cachly: ${parts.join(', ')}.`;
  return r.complete ? base : `${base} The export was incomplete, so nothing was archived. ${r.note ?? ''}`.trim();
}
