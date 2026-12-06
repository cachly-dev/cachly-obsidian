import { Modal, Notice, Plugin, TFile, requestUrl, type App } from 'obsidian';
import { CachlyError, fetchLessons, isValidInstanceId, isValidKey, type RequestFn } from './api';
import { cachlyUrl } from './links';
import { DEFAULT_SETTINGS, sanitizeSettings, type CachlySettings } from './config';
import { CachlySettingTab } from './settings';
import {
  AUTO_PUSH_DELAY_MS,
  cleanSharedFolder,
  isUnder,
  pushOne,
  pushSummary,
  runPush,
  skipText,
  type FileInfo,
  type PushConfig,
  type PushIo,
  type Question,
} from './push';
import { cleanFolder, summaryNotice, syncLessons } from './sync';
import { vaultIo } from './vault-io';

const request: RequestFn = async (req) => {
  const res = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    ...(req.body !== undefined ? { body: req.body, contentType: 'application/json' } : {}),
    throw: false,
  });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
};

/**
 * Ja/Nein-Frage mit zwei Knoepfen. Schliessen ohne Klick zaehlt als Nein.
 * Der Fokus liegt auf Cancel: Obsidian fokussiert sonst den ersten Knopf, und ein
 * versehentliches Enter haette die Notiz hochgeladen (Praxistest 02.12.2026, Obsidian 1.15.1).
 */
class AskModal extends Modal {
  private answer = false;
  constructor(
    app: App,
    private readonly text: string,
    private readonly yes: string,
    private readonly done: (v: boolean) => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.contentEl.createEl('p', { text: this.text });
    const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
    row.createEl('button', { text: this.yes, cls: 'mod-warning' }).addEventListener('click', () => {
      this.answer = true;
      this.close();
    });
    const cancel = row.createEl('button', { text: 'Cancel' });
    cancel.addEventListener('click', () => this.close());
    cancel.focus();
    // Obsidian setzt den Anfangsfokus erst nach onOpen; danach noch einmal.
    window.setTimeout(() => cancel.focus(), 0);
  }
  onClose(): void {
    this.contentEl.empty();
    this.done(this.answer);
  }
}

export default class CachlyPlugin extends Plugin {
  settings: CachlySettings = { ...DEFAULT_SETTINGS };
  readonly request: RequestFn = request;
  private running = false;
  private timer: number | null = null;
  /** Letzte Fehlermeldung eines Hintergrund-Syncs, damit sie nicht bei jedem Takt wiederkommt. */
  private lastAutoError = '';
  private pushing = false;
  private readonly pushTimers = new Map<string, number>();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new CachlySettingTab(this.app, this));
    this.addRibbonIcon('refresh-cw', 'Sync lessons from cachly', () => void this.sync(true));
    this.addCommand({
      id: 'sync-lessons',
      name: 'Sync lessons',
      callback: () => void this.sync(true),
    });
    this.addCommand({
      id: 'open-setup',
      name: 'Set up (API key and Brain)',
      callback: () => this.openSettings(),
    });
    this.addCommand({
      id: 'push-current-note',
      name: 'Push current note to Brain',
      callback: () => void this.pushCurrent(),
    });
    this.addCommand({
      id: 'sync-both-ways',
      name: 'Sync both ways now',
      callback: () => void this.syncBothWays(),
    });
    this.registerEvent(this.app.vault.on('modify', (f) => this.onModify(f)));
    this.scheduleAutoSync();
    this.app.workspace.onLayoutReady(() => {
      if (!this.isConfigured()) {
        void this.welcome();
      } else if (this.settings.autoSyncMinutes > 0) {
        // Beim Start einmal nachziehen, nicht erst nach dem ersten Takt.
        window.setTimeout(() => void this.sync(false), 10_000);
      }
    });
  }

  onunload(): void {
    this.clearTimer();
    for (const t of this.pushTimers.values()) window.clearTimeout(t);
    this.pushTimers.clear();
  }

  async loadSettings(): Promise<void> {
    this.settings = sanitizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  isConfigured(): boolean {
    return isValidKey(this.settings.apiKey) && isValidInstanceId(this.settings.instanceId);
  }

  /** Oeffnet die Einstellungen dieses Plugins. Die Methode ist in der Obsidian-Typdatei nicht beschrieben. */
  openSettings(): void {
    const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
    if (!setting) return;
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  /** Meldung mit Text und hoechstens einem Link. */
  private notify(text: string, link?: { text: string; url: string }, ms = 8000): Notice {
    const frag = createFragment((f) => {
      f.appendText(text);
      if (link) {
        f.appendText(' ');
        f.createEl('a', { text: link.text, href: link.url });
      }
    });
    return new Notice(frag, link ? Math.max(ms, 15_000) : ms);
  }

  /** Erster Start ohne Schluessel: einmal sagen, was zu tun ist. */
  private async welcome(): Promise<void> {
    if (this.settings.welcomed) return;
    this.settings.welcomed = true;
    await this.saveSettings();
    this.notify(
      'cachly: your AI lessons as notes. Step 1: get a free API key, then open the plugin settings (command "Set up") and paste it.',
      { text: 'Get a free key', url: cachlyUrl('/setup-ai', 'notice') },
      20_000,
    );
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  scheduleAutoSync(): void {
    this.clearTimer();
    const minutes = this.settings.autoSyncMinutes;
    if (minutes > 0) {
      this.timer = window.setInterval(() => void this.sync(false), minutes * 60_000);
      this.registerInterval(this.timer);
    }
  }

  async sync(manual: boolean): Promise<void> {
    if (this.running) {
      if (manual) this.notify('cachly: a sync is already running.');
      return;
    }
    // Hintergrund-Sync ohne Einrichtung: still bleiben, der Nutzer hat nichts verlangt.
    if (!manual && !this.isConfigured()) return;
    this.running = true;
    const progress = manual ? this.notify('cachly: fetching lessons...', undefined, 60_000) : null;
    try {
      const data = await fetchLessons(request, this.settings);
      const result = await syncLessons(vaultIo(this.app), data, this.settings.folder, new Date(), [this.pushConfig().sharedFolder]);
      // Stand dieses Abrufs merken: Grundlage der Konfliktpruefung beim Zurueckschreiben.
      this.settings.remoteBase = Object.fromEntries(data.lessons.flatMap((l) => (l.ts ? [[l.id, l.ts]] : [])));
      const msg = summaryNotice(result);
      this.lastAutoError = '';
      this.settings.lastSync = new Date().toISOString();
      this.settings.lastSyncText = msg.text.replace(/^cachly:\s*/, '');
      await this.saveSettings();
      progress?.hide();
      if (manual || result.created || result.updated || result.archived || result.hubsChanged || !result.complete) {
        this.notify(msg.text, msg.link);
      }
    } catch (e) {
      progress?.hide();
      const err = e instanceof CachlyError ? e : null;
      const text = `cachly: ${err ? err.message : 'sync failed. Nothing was changed. Try again, or check the developer console for details.'}`;
      if (!err) console.error('cachly sync failed', e instanceof Error ? e.message : e);
      // Hintergrund: jede Fehlerart nur einmal zeigen.
      if (manual || text !== this.lastAutoError) this.notify(text, err?.link);
      if (!manual) this.lastAutoError = text;
      // Ohne Einrichtung hilft nur die Einstellungsseite.
      if (manual && err && ['no-key', 'bad-key-format', 'no-brain', 'bad-brain-id', 'key-rejected', 'brain-not-found', 'bad-url'].includes(err.kind)) {
        this.openSettings();
      }
    } finally {
      this.running = false;
    }
  }

  // ------------------------------------------------------------ Obsidian -> Brain

  pushConfig(): PushConfig {
    const folder = cleanFolder(this.settings.folder);
    return {
      pushEnabled: this.settings.pushEnabled,
      folder,
      sharedFolder: cleanSharedFolder(this.settings.sharedFolder, folder),
      defaultVisibility: this.settings.defaultVisibility,
      authorName: this.settings.authorName,
    };
  }

  private fileInfo(f: TFile): FileInfo {
    return { path: f.path, size: f.stat.size };
  }

  /** Kandidaten: im Freigabeordner oder mit cachly_sync: true (laut Obsidian-Index). */
  private isCandidate(f: TFile, cfg: PushConfig): boolean {
    if (f.extension !== 'md') return false;
    if (isUnder(f.path, cfg.sharedFolder)) return true;
    return this.app.metadataCache.getFileCache(f)?.frontmatter?.cachly_sync === true;
  }

  private readNote = (path: string): Promise<string> => {
    const f = this.app.vault.getFileByPath(path);
    return f ? this.app.vault.cachedRead(f) : Promise.resolve('');
  };

  private pushIo(only?: TFile): PushIo {
    const cfg = this.pushConfig();
    return {
      list: () => {
        const files = only ? [only] : this.app.vault.getMarkdownFiles().filter((f) => this.isCandidate(f, cfg));
        return Promise.resolve(files.map((f) => this.fileInfo(f)));
      },
      read: this.readNote,
    };
  }

  private ask(text: string, yes: string): Promise<boolean> {
    return new Promise((resolve) => new AskModal(this.app, text, yes, resolve).open());
  }

  private pushDisabledNotice(): void {
    this.notify('cachly: pushing is off. Turn on "Enable pushing notes to Brain" in the cachly settings first. Nothing was uploaded.');
    this.openSettings();
  }

  /** Alle freigegebenen, geaenderten Notizen hochladen (oder nur `only`). */
  async pushShared(manual: boolean, only?: TFile): Promise<void> {
    if (!this.settings.pushEnabled) {
      if (manual) this.pushDisabledNotice();
      return;
    }
    if (this.pushing) return;
    if (!this.isConfigured()) {
      if (manual) this.notify('cachly: set up your API key and Brain first (command "Set up").');
      return;
    }
    this.pushing = true;
    try {
      const r = await runPush({ io: this.pushIo(only), request, api: this.settings, cfg: this.pushConfig(), lastHashes: this.settings.pushHashes });
      this.settings.pushHashes = r.hashes;
      await this.saveSettings();
      if (manual || r.sent.length || r.blocked.length || r.refused.length || r.error) this.notify(pushSummary(r), r.error?.link);
    } catch (e) {
      console.error('cachly push failed', e instanceof Error ? e.message : e);
      this.notify('cachly: upload failed. Nothing was changed in your notes. Check the developer console for details.');
    } finally {
      this.pushing = false;
    }
  }

  async syncBothWays(): Promise<void> {
    await this.sync(true);
    await this.pushShared(true);
  }

  async pushCurrent(): Promise<void> {
    const f = this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') {
      this.notify('cachly: open a Markdown note first.');
      return;
    }
    if (!this.settings.pushEnabled) {
      this.pushDisabledNotice();
      return;
    }
    if (!this.isConfigured()) {
      this.notify('cachly: set up your API key and Brain first (command "Set up").');
      return;
    }
    const confirm = (q: Question): Promise<boolean> =>
      q.kind === 'conflict'
        ? this.ask(`The Brain changed "${q.path}" since your last sync. Overwrite the Brain version with this note?`, 'Overwrite Brain')
        : this.ask(`"${q.path}" is not in the shared folder and has no cachly_sync: true. Upload it anyway?`, 'Upload');
    try {
      const out = await pushOne({
        file: this.fileInfo(f),
        read: this.readNote,
        request,
        api: this.settings,
        cfg: this.pushConfig(),
        lastHashes: this.settings.pushHashes,
        confirm,
        baseTs: this.settings.remoteBase,
        remoteTs: async (id) => (await fetchLessons(request, this.settings)).lessons.find((l) => l.id === id)?.ts,
      });
      if (out.hash && (out.status === 'sent' || out.status === 'proposed')) {
        this.settings.pushHashes[f.path] = out.hash;
        await this.saveSettings();
      }
      const text: Record<typeof out.status, string> = {
        sent: `cachly: uploaded ${f.path}.${out.truncated ? ' It was shortened to 4000 characters.' : ''}`,
        proposed: `cachly: ${f.path} was sent and waits for approval by a Brain admin.`,
        blocked: `cachly: Blocked upload of ${f.path}: looks like a secret/token. Remove it before syncing.`,
        cancelled: 'cachly: cancelled. Nothing was uploaded.',
        unchanged: `cachly: ${f.path} is unchanged since the last upload.`,
        skipped: `cachly: ${f.path} was not uploaded: ${out.skip ? skipText(out.skip) : 'skipped'}.`,
      };
      this.notify(text[out.status]);
    } catch (e) {
      const err = e instanceof CachlyError ? e : null;
      if (!err) console.error('cachly push failed', e instanceof Error ? e.message : e);
      this.notify(`cachly: ${err ? err.message : 'upload failed. Nothing was uploaded.'}`, err?.link);
    }
  }

  private onModify(file: unknown): void {
    const s = this.settings;
    if (!s.pushEnabled || !s.autoPushOnSave) return;
    if (!(file instanceof TFile)) return;
    const f = file;
    if (f.extension !== 'md' || !this.isCandidate(f, this.pushConfig())) return;
    const old = this.pushTimers.get(f.path);
    if (old !== undefined) window.clearTimeout(old);
    this.pushTimers.set(
      f.path,
      window.setTimeout(() => {
        this.pushTimers.delete(f.path);
        void this.pushShared(false, f);
      }, AUTO_PUSH_DELAY_MS),
    );
  }
}
