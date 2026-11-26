import { App, PluginSettingTab, Setting } from 'obsidian';
import { DEFAULT_BASE_URL } from './api';
import type CachlyPlugin from './main';

export interface CachlySettings {
  apiKey: string;
  instanceId: string;
  baseUrl: string;
  folder: string;
  /** 0 = aus */
  autoSyncMinutes: number;
}

export const DEFAULT_SETTINGS: CachlySettings = {
  apiKey: '',
  instanceId: '',
  baseUrl: DEFAULT_BASE_URL,
  folder: 'cachly',
  autoSyncMinutes: 0,
};

export class CachlySettingTab extends PluginSettingTab {
  private plugin: CachlyPlugin;

  constructor(app: App, plugin: CachlyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('API key')
      .setDesc('Your cachly API key. It is stored in this plugin data file inside your vault (data.json), so keep that file out of public repositories.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.inputEl.autocomplete = 'off';
        t.setPlaceholder('Paste key')
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (v) => {
            this.plugin.settings.apiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Brain ID')
      .setDesc('The ID of the Brain (instance) to read lessons from.')
      .addText((t) =>
        t
          .setPlaceholder('00000000-0000-0000-0000-000000000000')
          .setValue(this.plugin.settings.instanceId)
          .onChange(async (v) => {
            this.plugin.settings.instanceId = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Base URL')
      .setDesc('Only change this for a self-hosted cachly.')
      .addText((t) =>
        t
          .setPlaceholder(DEFAULT_BASE_URL)
          .setValue(this.plugin.settings.baseUrl)
          .onChange(async (v) => {
            this.plugin.settings.baseUrl = v.trim() || DEFAULT_BASE_URL;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Target folder')
      .setDesc('Folder in your vault for the lesson notes. Notes in it are overwritten at every sync.')
      .addText((t) =>
        t
          .setPlaceholder('cachly')
          .setValue(this.plugin.settings.folder)
          .onChange(async (v) => {
            this.plugin.settings.folder = v.trim() || 'cachly';
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Automatic sync')
      .setDesc('How often to fetch lessons in the background.')
      .addDropdown((d) =>
        d
          .addOption('0', 'Off')
          .addOption('15', 'Every 15 minutes')
          .addOption('60', 'Every 60 minutes')
          .setValue(String(this.plugin.settings.autoSyncMinutes))
          .onChange(async (v) => {
            this.plugin.settings.autoSyncMinutes = Number(v);
            await this.plugin.saveSettings();
            this.plugin.scheduleAutoSync();
          }),
      );
  }
}
