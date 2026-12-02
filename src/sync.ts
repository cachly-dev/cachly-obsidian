import { cachlyUrl } from './links';
import { ARCHIVE_DIR, HUB_DIRS, foreignPaths, planSync, renderContext, renderReadme, type ExistingFile, type Lesson } from './lessons';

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
  /** Knoten-Notizen (Thema, Autor, Datei): Anzahl nach dem Sync und wie viele davon neu, geaendert oder archiviert wurden. */
  hubs: number;
  hubsChanged: number;
  complete: boolean;
  note?: string;
}

export const DEFAULT_FOLDER = 'cachly';

/** Zeichen, die in Ordnernamen auf Windows, Android oder iOS nicht gehen (und Link-Zeichen von Obsidian). */
// eslint-disable-next-line no-control-regex -- Steuerzeichen (U+0000 bis U+001F) sind in Ordnernamen verboten und muessen raus.
const BAD_CHARS = /[\u0000-\u001f:*?"<>|#^[\]]/g;

/** Macht aus der Eingabe einen sicheren Ordnerpfad im Vault. Unbrauchbar: Standardordner. */
export function cleanFolder(raw: string): string {
  const segments = raw.trim().replace(/\\/g, '/').split('/');
  if (segments.some((p) => p.trim() === '..')) return DEFAULT_FOLDER;
  const parts = segments
    .map((p) => p.replace(BAD_CHARS, '-').trim().replace(/[. ]+$/g, ''))
    .filter((p) => p !== '');
  if (parts.length === 0 || parts.some((p) => p.startsWith('.'))) return DEFAULT_FOLDER;
  return parts.join('/');
}

function pause(): Promise<void> {
  return new Promise((r) => window.setTimeout(r, 0));
}

export async function syncLessons(
  io: VaultIo,
  data: { lessons: Lesson[]; complete: boolean; note?: string },
  folderRaw: string,
  now: Date = new Date(),
  /** Ordner des Nutzers (Freigabeordner): der Pull liest, schreibt und archiviert dort nie etwas. */
  protectedDirs: string[] = [],
): Promise<SyncResult> {
  const guarded = (path: string): boolean => protectedDirs.some((d) => d !== '' && (path === d || path.startsWith(`${d}/`)));
  const folder = cleanFolder(folderRaw);
  const readme = `${folder}/README.md`;

  const existing: ExistingFile[] = [];
  const dirs = [folder, ...Object.values(HUB_DIRS).map((d) => `${folder}/${d}`)];
  for (const dir of dirs) {
    for (const path of await io.listFiles(dir)) {
      if (!path.endsWith('.md') || path === readme || guarded(path)) continue;
      // Ausserhalb von Obsidian geloeschte Notizen kennt der Index noch, read wirft dann ENOENT.
      // Leerer Inhalt heisst: die Notiz wird neu geschrieben, der Lauf bricht nicht ab.
      existing.push({ path, content: await io.read(path).catch(() => '') });
    }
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
  // Auch was neu entstehen wuerde (etwa ein Knoten im Freigabeordner), bleibt aus.
  plan.create = plan.create.filter((f) => !guarded(f.path));
  plan.update = plan.update.filter((f) => !guarded(f.path));
  plan.archive = plan.archive.filter((f) => !guarded(f.from));

  // Bei grossen Brains (mehr als 1000 Notizen) alle 50 Dateien kurz Luft lassen, sonst friert die Oberflaeche ein, vor allem am Handy.
  let n = 0;
  for (const f of [...plan.create, ...plan.update]) {
    await io.write(f.path, f.content);
    if (++n % 50 === 0) await pause();
  }
  for (const m of plan.archive) {
    await io.move(m.from, m.to);
    if (++n % 50 === 0) await pause();
  }
  const lessonCount = (xs: { hub?: boolean }[]): number => xs.filter((x) => !x.hub).length;
  const hubsChanged = plan.create.length + plan.update.length + plan.archive.length -
    lessonCount(plan.create) - lessonCount(plan.update) - lessonCount(plan.archive);
  await io.write(
    readme,
    renderReadme({
      lessons: data.lessons,
      syncedAt: now,
      archived: lessonCount(plan.archive),
      ...renderContext(data.lessons, folder, foreignPaths(existing)),
    }),
  );

  return {
    total: data.lessons.length,
    created: lessonCount(plan.create),
    updated: lessonCount(plan.update),
    unchanged: data.lessons.length - lessonCount(plan.create) - lessonCount(plan.update),
    archived: lessonCount(plan.archive),
    hubs: plan.hubCount,
    hubsChanged,
    complete: data.complete,
    note: data.note,
  };
}

/** Text fuer die Meldung nach dem Sync, mit hoechstens einem Link. */
export function summaryNotice(r: SyncResult): { text: string; link?: { text: string; url: string } } {
  if (r.total === 0) {
    const why = r.note ? ` cachly says: ${r.note}.` : '';
    return {
      text: `cachly: this Brain has no lessons yet.${why} Lessons appear here once your AI tools learn something. Connect a tool to start.`,
      link: { text: 'Connect an AI tool', url: cachlyUrl('/setup-ai', 'notice') },
    };
  }
  return { text: summary(r) };
}

export function summary(r: SyncResult): string {
  const parts = [`${r.total} lessons`, `${r.created} new`, `${r.updated} updated`, `${r.archived} archived`, ...(r.hubs > 0 ? [`${r.hubs} hubs`] : [])];
  const base = `cachly: ${parts.join(', ')}.`;
  return r.complete ? base : `${base} The export was incomplete, so nothing was archived. ${r.note ?? ''}`.trim();
}
