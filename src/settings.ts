import { App, PluginSettingTab, Setting, type TextComponent } from 'obsidian';
import {
  CachlyError,
  DEFAULT_BASE_URL,
  cleanInstanceId,
  cleanKey,
  fetchBrains,
  isValidInstanceId,
  isValidKey,
  type Brain,
} from './api';
import { cachlyUrl } from './links';
import type CachlyPlugin from './main';
import { DEFAULT_SETTINGS, type CachlySettings } from './config';
import { DEFAULT_FOLDER } from './sync';

export class CachlySettingTab extends PluginSettingTab {
  private plugin: CachlyPlugin;
  private brains: Brain[] | null = null;
  private keyTimer: number | null = null;
  private keyStatusEl: HTMLElement | null = null;
  private brainStatusEl: HTMLElement | null = null;
  private brainSlot: HTMLElement | null = null;
  private syncStatusEl: HTMLElement | null = null;
  private idText: TextComponent | null = null;

  constructor(app: App, plugin: CachlyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    if (this.keyTimer !== null) window.clearTimeout(this.keyTimer);
    this.keyTimer = null;
  }

  /** Schreibt Text und hoechstens einen Link in ein Beschreibungsfeld. */
  private say(el: HTMLElement | null, text: string, link?: { text: string; url: string }): void {
    if (!el) return;
    el.empty();
    el.appendText(text);
    if (link) {
      el.appendText(' ');
      el.createEl('a', { text: link.text, href: link.url });
    }
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;

    new Setting(containerEl).setName('Get started in 3 steps').setHeading();
    const intro = new Setting(containerEl).setName('1. Get a free cachly account and API key');
    intro.descEl.appendText('cachly keeps what your AI tools learn. This plugin shows it as notes. ');
    intro.descEl.createEl('a', { text: 'Get a free key', href: cachlyUrl('/setup-ai', 'settings') });
    intro.descEl.appendText(' (a few clicks), then paste it below.');

    // Schritt 1: Schluessel
    const keySetting = new Setting(containerEl)
      .setName('API key')
      .setDesc('Starts with cky_. It is saved as plain text in this plugin data file (data.json) in your vault, so keep that file out of public repositories.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.inputEl.autocomplete = 'off';
        t.setPlaceholder('cky_...')
          .setValue(s.apiKey)
          .onChange(async (v) => {
            s.apiKey = cleanKey(v);
            await this.plugin.saveSettings();
            this.brains = null;
            this.onKeyChanged();
          });
      });
    this.keyStatusEl = keySetting.descEl.createDiv();

    // Schritt 2: Brain
    new Setting(containerEl).setName('2. Pick your Brain').setHeading();
    this.brainSlot = containerEl.createDiv();
    this.brainStatusEl = containerEl.createDiv({ cls: 'setting-item-description' });

    // Schritt 3: Sync
    new Setting(containerEl).setName('3. Sync').setHeading();
    const syncSetting = new Setting(containerEl)
      .setName('Sync lessons now')
      .addButton((b) =>
        b
          .setButtonText('Sync now')
          .setCta()
          .onClick(async () => {
            b.setDisabled(true);
            try {
              await this.plugin.sync(true);
            } finally {
              b.setDisabled(false);
              this.renderSyncStatus();
            }
          }),
      );
    this.syncStatusEl = syncSetting.descEl;
    this.renderSyncStatus();

    // Weitere Einstellungen
    new Setting(containerEl).setName('More options').setHeading();

    new Setting(containerEl)
      .setName('Brain ID')
      .setDesc('Filled in when you pick a Brain above. Paste an ID here for a Brain that is not in the list, for example one shared with you.')
      .addText((t) => {
        this.idText = t;
        t.setPlaceholder('00000000-0000-0000-0000-000000000000')
          .setValue(s.instanceId)
          .onChange(async (v) => {
            s.instanceId = cleanInstanceId(v);
            s.brainName = '';
            await this.plugin.saveSettings();
            if (s.instanceId && !isValidInstanceId(s.instanceId)) this.say(this.brainStatusEl, 'This does not look like a Brain ID (a UUID such as 123e4567-e89b-42d3-a456-426614174000).');
            else this.renderBrainStatus();
          });
      });

    new Setting(containerEl)
      .setName('Target folder')
      .setDesc('Folder in your vault for the lesson notes. Notes in it are overwritten at every sync.')
      .addText((t) =>
        t
          .setPlaceholder(DEFAULT_FOLDER)
          .setValue(s.folder)
          .onChange(async (v) => {
            s.folder = v.trim() || DEFAULT_FOLDER;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Automatic sync')
      .setDesc('How often to fetch lessons in the background. It also runs once when Obsidian starts.')
      .addDropdown((d) =>
        d
          .addOption('0', 'Off')
          .addOption('15', 'Every 15 minutes')
          .addOption('60', 'Every 60 minutes')
          .addOption('360', 'Every 6 hours')
          .setValue(String(s.autoSyncMinutes))
          .onChange(async (v) => {
            s.autoSyncMinutes = Number(v);
            await this.plugin.saveSettings();
            this.plugin.scheduleAutoSync();
          }),
      );

    new Setting(containerEl)
      .setName('Base URL')
      .setDesc('Only change this for a self-hosted cachly.')
      .addText((t) =>
        t
          .setPlaceholder(DEFAULT_BASE_URL)
          .setValue(s.baseUrl)
          .onChange(async (v) => {
            s.baseUrl = v.trim() || DEFAULT_BASE_URL;
            await this.plugin.saveSettings();
            this.brains = null;
          }),
      );

    this.renderBrainPicker();
    this.renderBrainStatus();
    this.onKeyChanged(0);
  }

  private renderSyncStatus(): void {
    const s = this.plugin.settings;
    if (!s.lastSync) {
      this.say(this.syncStatusEl, 'Not synced yet. The notes appear in the target folder.');
      return;
    }
    const when = new Date(s.lastSync);
    const stamp = Number.isNaN(when.getTime()) ? s.lastSync : when.toLocaleString();
    this.say(this.syncStatusEl, `Last sync: ${stamp}. ${s.lastSyncText}`.trim());
  }

  private renderBrainStatus(): void {
    const s = this.plugin.settings;
    if (!s.instanceId) return;
    this.say(this.brainStatusEl, s.brainName ? `Selected: ${s.brainName}` : '');
  }

  /** Prueft die Form des Schluessels sofort und laedt danach (verzoegert) die Brains. */
  private onKeyChanged(delayMs = 700): void {
    const s = this.plugin.settings;
    if (this.keyTimer !== null) window.clearTimeout(this.keyTimer);
    this.keyTimer = null;
    if (!s.apiKey) {
      this.say(this.keyStatusEl, '');
      this.renderBrainPicker();
      this.say(this.brainStatusEl, 'Paste your API key first.');
      return;
    }
    if (!isValidKey(s.apiKey)) {
      this.say(this.keyStatusEl, 'This does not look like a cachly key. It starts with cky_ and has no spaces.', {
        text: 'Get your key',
        url: cachlyUrl('/setup-ai', 'settings'),
      });
      this.renderBrainPicker();
      return;
    }
    this.say(this.keyStatusEl, 'Key format looks right. Checking it with cachly...');
    this.keyTimer = window.setTimeout(() => void this.loadBrains(), delayMs);
  }

  private async loadBrains(): Promise<void> {
    const s = this.plugin.settings;
    const keyAtStart = s.apiKey;
    try {
      const list = await fetchBrains(this.plugin.request, s, undefined, 'settings');
      if (keyAtStart !== s.apiKey) return; // Der Nutzer hat inzwischen getippt.
      this.brains = list;
      this.say(this.keyStatusEl, 'Key accepted.');
      if (list.length === 0) {
        this.renderBrainPicker();
        this.say(this.brainStatusEl, 'Your account has no Brain yet. Create one, then reopen this page.', {
          text: 'Create a Brain',
          url: cachlyUrl('/brains', 'settings'),
        });
        return;
      }
      // Genau ein Brain: gleich nehmen. Sonst nur, wenn das gespeicherte nicht (mehr) in der Liste steht, leer lassen.
      const known = list.find((b) => b.id === s.instanceId);
      if (known) {
        if (s.brainName !== known.name) {
          s.brainName = known.name;
          await this.plugin.saveSettings();
        }
      } else if (list.length === 1) {
        s.instanceId = list[0].id;
        s.brainName = list[0].name;
        await this.plugin.saveSettings();
        this.idText?.setValue(s.instanceId);
      }
      this.renderBrainPicker();
      this.say(
        this.brainStatusEl,
        list.length === 1 ? `Only one Brain found, so it is selected: ${list[0].name}. Next: Sync now.` : s.instanceId ? 'Next: Sync now.' : `${list.length} Brains found. Pick one.`,
      );
    } catch (e) {
      if (keyAtStart !== s.apiKey) return;
      const err = e instanceof CachlyError ? e : null;
      this.brains = null;
      this.say(this.keyStatusEl, err ? err.message : 'Could not check the key.', err?.link);
      this.renderBrainPicker();
    }
  }

  /** Dropdown mit Namen, sobald die Liste da ist. Vorher bleibt der Platz leer. */
  private renderBrainPicker(): void {
    const slot = this.brainSlot;
    if (!slot) return;
    slot.empty();
    const s = this.plugin.settings;
    const list = this.brains;
    if (!list || list.length === 0) return;
    new Setting(slot)
      .setName('Brain')
      .setDesc('The Brain whose lessons become notes.')
      .addDropdown((d) => {
        if (!s.instanceId) d.addOption('', 'Choose a Brain...');
        else if (!list.some((b) => b.id === s.instanceId)) d.addOption(s.instanceId, s.brainName || s.instanceId);
        for (const b of list) d.addOption(b.id, b.status && b.status !== 'running' ? `${b.name} (${b.status})` : b.name);
        d.setValue(s.instanceId).onChange(async (v) => {
          const b = list.find((x) => x.id === v);
          s.instanceId = v;
          s.brainName = b ? b.name : '';
          await this.plugin.saveSettings();
          this.idText?.setValue(s.instanceId);
          this.say(this.brainStatusEl, b ? `Selected: ${b.name}. Next: Sync now.` : '');
        });
      });
  }
}
