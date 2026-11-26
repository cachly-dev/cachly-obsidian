import { Notice, Plugin, requestUrl } from 'obsidian';
import { fetchLessons, type RequestFn } from './api';
import { CachlySettingTab, DEFAULT_SETTINGS, type CachlySettings } from './settings';
import { summary, syncLessons } from './sync';
import { vaultIo } from './vault-io';

const request: RequestFn = async (req) => {
  const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, throw: false });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = null;
  }
  return { status: res.status, json };
};

export default class CachlyPlugin extends Plugin {
  settings: CachlySettings = { ...DEFAULT_SETTINGS };
  private running = false;
  private timer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new CachlySettingTab(this.app, this));
    this.addRibbonIcon('refresh-cw', 'Sync lessons from cachly', () => void this.sync(true));
    this.addCommand({
      id: 'sync-lessons',
      name: 'Sync lessons from cachly',
      callback: () => void this.sync(true),
    });
    this.scheduleAutoSync();
  }

  onunload(): void {
    this.clearTimer();
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<CachlySettings> | null);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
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
    if (this.running) return;
    this.running = true;
    try {
      const data = await fetchLessons(request, this.settings);
      const result = await syncLessons(vaultIo(this.app), data, this.settings.folder);
      if (manual || result.created || result.updated || result.archived || !result.complete) {
        new Notice(summary(result));
      }
    } catch (e) {
      new Notice(`cachly: ${e instanceof Error ? e.message : 'sync failed.'}`);
    } finally {
      this.running = false;
    }
  }
}
