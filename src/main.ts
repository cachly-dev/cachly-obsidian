import { Notice, Plugin, requestUrl } from 'obsidian';
import { CachlyError, fetchLessons, isValidInstanceId, isValidKey, type RequestFn } from './api';
import { cachlyUrl } from './links';
import { DEFAULT_SETTINGS, sanitizeSettings, type CachlySettings } from './config';
import { CachlySettingTab } from './settings';
import { summaryNotice, syncLessons } from './sync';
import { vaultIo } from './vault-io';

const request: RequestFn = async (req) => {
  const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, throw: false });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
};

export default class CachlyPlugin extends Plugin {
  settings: CachlySettings = { ...DEFAULT_SETTINGS };
  readonly request: RequestFn = request;
  private running = false;
  private timer: number | null = null;
  /** Letzte Fehlermeldung eines Hintergrund-Syncs, damit sie nicht bei jedem Takt wiederkommt. */
  private lastAutoError = '';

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
      const result = await syncLessons(vaultIo(this.app), data, this.settings.folder);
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
}
