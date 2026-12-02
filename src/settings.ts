import { App, PluginSettingTab, Setting, type SettingDefinitionItem, type TextComponent } from 'obsidian';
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
import { brainHint } from './config';
import { SHARED_DEFAULT, cleanSharedFolder } from './push';
import { DEFAULT_FOLDER, cleanFolder } from './sync';

interface SettingRow {
  name: string;
  desc?: string;
  aliases?: string[];
  build: (setting: Setting) => void;
}

export class CachlySettingTab extends PluginSettingTab {
  private plugin: CachlyPlugin;
  private brains: Brain[] | null = null;
  private keyTimer: number | null = null;
  private keyStatusEl: HTMLElement | null = null;
  private brainStatusEl: HTMLElement | null = null;
  private syncStatusEl: HTMLElement | null = null;
  private pushStatusEl: HTMLElement | null = null;
  private idText: TextComponent | null = null;
  private brainSetting: Setting | null = null;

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

  /** Einstellungs-Zeilen, einmal beschrieben: fuer Obsidian ab 1.13 deklarativ (Suche), davor ueber display(). */
  private rows(): { heading?: string; items: SettingRow[] }[] {
    const s = this.plugin.settings;
    return [
      {
        heading: 'Get started in 3 steps',
        items: [
          {
            name: '1. Get a free cachly account and API key',
            desc: 'cachly keeps what your AI tools learn. This plugin shows it as notes. Then paste your key below.',
            aliases: ['account', 'sign up', 'register'],
            build: (setting) => {
              setting.descEl.appendText(' ');
              setting.descEl.createEl('a', { text: 'Get a free key', href: cachlyUrl('/setup-ai', 'settings') });
              setting.descEl.appendText(' (a few clicks).');
            },
          },
          {
            name: 'API key',
            desc: 'Starts with cky_. It is saved as plain text in this plugin data file (data.json) in your vault, so keep that file out of public repositories.',
            aliases: ['token', 'secret', 'cky_'],
            build: (setting) => {
              setting.addText((t) => {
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
              this.keyStatusEl = setting.descEl.createDiv();
            },
          },
        ],
      },
      {
        heading: '2. Pick your Brain',
        items: [
          {
            name: 'Brain',
            desc: 'The Brain whose lessons become notes.',
            aliases: ['instance'],
            build: (setting) => {
              this.brainSetting = setting;
              this.brainStatusEl = setting.descEl.createDiv();
            },
          },
        ],
      },
      {
        heading: '3. Sync',
        items: [
          {
            name: 'Sync lessons now',
            aliases: ['fetch', 'update'],
            build: (setting) => {
              setting.addButton((b) =>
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
              this.syncStatusEl = setting.descEl;
              this.renderSyncStatus();
            },
          },
        ],
      },
      {
        heading: 'Advanced',
        items: [
          {
            name: 'Brain ID',
            desc: 'Filled in when you pick a Brain above. Paste an ID here for a Brain that is not in the list, for example one shared with you.',
            aliases: ['instance id', 'uuid'],
            build: (setting) => {
              setting.addText((t) => {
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
            },
          },
          {
            name: 'Target folder',
            desc: 'Folder in your vault for the lesson notes. Notes in it are overwritten at every sync.',
            aliases: ['directory', 'path'],
            build: (setting) => {
              setting.addText((t) =>
                t
                  .setPlaceholder(DEFAULT_FOLDER)
                  .setValue(s.folder)
                  .onChange(async (v) => {
                    s.folder = v.trim() || DEFAULT_FOLDER;
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
          {
            name: 'Automatic sync',
            desc: 'How often to fetch lessons in the background. It also runs once when Obsidian starts.',
            aliases: ['interval', 'schedule'],
            build: (setting) => {
              setting.addDropdown((d) =>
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
            },
          },
          {
            name: 'Base URL',
            desc: 'Only change this for a self-hosted cachly.',
            aliases: ['server', 'self-hosted'],
            build: (setting) => {
              setting.addText((t) =>
                t
                  .setPlaceholder(DEFAULT_BASE_URL)
                  .setValue(s.baseUrl)
                  .onChange(async (v) => {
                    s.baseUrl = v.trim() || DEFAULT_BASE_URL;
                    await this.plugin.saveSettings();
                    this.brains = null;
                  }),
              );
              // Letzte Zeile ist gebaut: Brain-Liste und Schluesselstatus nachziehen.
              this.renderBrainPicker();
              this.renderBrainStatus();
              this.onKeyChanged(0);
            },
          },
        ],
      },
      {
        heading: 'Two-way sync (Obsidian to Brain)',
        items: [
          {
            name: 'Enable pushing notes to Brain',
            desc: 'Off by default. When on, only notes in the shared folder or with cachly_sync: true in their properties are uploaded. The rest of your vault never leaves your machine.',
            aliases: ['push', 'upload', 'two-way'],
            build: (setting) => {
              setting.addToggle((t) =>
                t.setValue(s.pushEnabled).onChange(async (v) => {
                  s.pushEnabled = v;
                  await this.plugin.saveSettings();
                  this.renderPushStatus();
                }),
              );
            },
          },
          {
            name: 'Shared notes folder',
            desc: 'Notes in this folder are candidates for upload. It must not be the target folder.',
            aliases: ['inbox', 'shared'],
            build: (setting) => {
              setting.addText((t) =>
                t
                  .setPlaceholder(SHARED_DEFAULT)
                  .setValue(s.sharedFolder)
                  .onChange(async (v) => {
                    s.sharedFolder = cleanSharedFolder(v, cleanFolder(s.folder));
                    await this.plugin.saveSettings();
                    this.renderPushStatus();
                  }),
              );
            },
          },
          {
            name: 'Auto-push on save (3 s delay)',
            desc: 'Uploads an opted-in note 3 seconds after you stop editing it. Only works when pushing is enabled. Test with the command first.',
            aliases: ['autosave', 'debounce'],
            build: (setting) => {
              setting.addToggle((t) =>
                t.setValue(s.autoPushOnSave).onChange(async (v) => {
                  s.autoPushOnSave = v;
                  await this.plugin.saveSettings();
                }),
              );
            },
          },
          {
            name: 'Default visibility',
            desc: 'Team: your team sees the lesson. Private: only you. A note can override this with cachly_visibility.',
            aliases: ['team', 'private'],
            build: (setting) => {
              setting.addDropdown((d) =>
                d
                  .addOption('team', 'Team')
                  .addOption('private', 'Private')
                  .setValue(s.defaultVisibility)
                  .onChange(async (v) => {
                    s.defaultVisibility = v === 'private' ? 'private' : 'team';
                    await this.plugin.saveSettings();
                  }),
              );
            },
          },
          {
            name: 'Author name',
            desc: 'Optional. Leave empty to use the name of your cachly account.',
            aliases: ['author'],
            build: (setting) => {
              setting.addText((t) =>
                t.setValue(s.authorName).onChange(async (v) => {
                  s.authorName = v.trim();
                  await this.plugin.saveSettings();
                }),
              );
              this.pushStatusEl = setting.descEl.createDiv();
              this.renderPushStatus();
            },
          },
        ],
      },
    ];
  }

  private renderPushStatus(): void {
    const s = this.plugin.settings;
    const n = Object.keys(s.pushHashes).length;
    this.say(
      this.pushStatusEl,
      s.pushEnabled ? `${n} notes synced to Brain · rest of vault untouched` : 'Pushing is off. Nothing is uploaded.',
    );
  }

  /**
   * Deklarative Einstellungen (Obsidian ab 1.13): machen sie in der Einstellungs-Suche auffindbar.
   * Aeltere Versionen kennen die Methode nicht und nutzen display().
   */
  getSettingDefinitions(): SettingDefinitionItem[] {
    return this.rows().map((g) => ({
      type: 'group' as const,
      heading: g.heading,
      items: g.items.map((r) => ({
        name: r.name,
        desc: r.desc,
        aliases: r.aliases,
        render: (setting: Setting) => r.build(setting),
      })),
    }));
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const g of this.rows()) {
      if (g.heading) new Setting(containerEl).setName(g.heading).setHeading();
      for (const r of g.items) {
        const setting = new Setting(containerEl).setName(r.name);
        if (r.desc) setting.setDesc(r.desc);
        r.build(setting);
      }
    }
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
      this.say(this.brainStatusEl, brainHint(s.apiKey));
      return;
    }
    if (!isValidKey(s.apiKey)) {
      this.say(this.keyStatusEl, 'This does not look like a cachly key. It starts with cky_ and has no spaces.', {
        text: 'Get your key',
        url: cachlyUrl('/setup-ai', 'settings'),
      });
      this.renderBrainPicker();
      this.say(this.brainStatusEl, brainHint(s.apiKey));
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
      this.say(this.brainStatusEl, brainHint(s.apiKey));
    }
  }

  /** Dropdown mit Namen, sobald die Liste da ist. Vorher bleibt die Zeile ohne Auswahl. */
  private renderBrainPicker(): void {
    const setting = this.brainSetting;
    if (!setting) return;
    setting.controlEl.empty();
    const s = this.plugin.settings;
    const list = this.brains;
    if (!list || list.length === 0) return;
    setting.addDropdown((d) => {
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
