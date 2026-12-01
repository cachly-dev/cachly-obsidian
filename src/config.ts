import { DEFAULT_BASE_URL, cleanInstanceId, cleanKey } from './api';
import { DEFAULT_FOLDER } from './sync';

/** Einstellungen und ihre Bereinigung. Rein, ohne Obsidian, damit testbar. */
export interface CachlySettings {
  apiKey: string;
  instanceId: string;
  /** Name des gewaehlten Brains, nur zur Anzeige. */
  brainName: string;
  baseUrl: string;
  folder: string;
  /** 0 = aus */
  autoSyncMinutes: number;
  /** Die Willkommensmeldung kommt nur einmal. */
  welcomed: boolean;
  /** ISO-Zeitpunkt des letzten gelungenen Syncs, leer = noch nie. */
  lastSync: string;
  lastSyncText: string;
}

export const DEFAULT_SETTINGS: CachlySettings = {
  apiKey: '',
  instanceId: '',
  brainName: '',
  baseUrl: DEFAULT_BASE_URL,
  folder: DEFAULT_FOLDER,
  autoSyncMinutes: 0,
  welcomed: false,
  lastSync: '',
  lastSyncText: '',
};

export const SYNC_INTERVALS = [0, 15, 60, 360];

/** Macht aus gespeicherten Daten (evtl. alt, evtl. kaputt) gueltige Einstellungen. */
export function sanitizeSettings(raw: unknown): CachlySettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, d: string): string => (typeof v === 'string' ? v : d);
  const minutes = Number(r.autoSyncMinutes);
  return {
    apiKey: cleanKey(str(r.apiKey, '')),
    instanceId: cleanInstanceId(str(r.instanceId, '')),
    brainName: str(r.brainName, ''),
    baseUrl: str(r.baseUrl, DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL,
    folder: str(r.folder, DEFAULT_FOLDER).trim() || DEFAULT_FOLDER,
    autoSyncMinutes: SYNC_INTERVALS.includes(minutes) ? minutes : 0,
    welcomed: r.welcomed === true,
    lastSync: str(r.lastSync, ''),
    lastSyncText: str(r.lastSyncText, ''),
  };
}

/** Hinweis unter Schritt 2, wenn noch kein Brain gewaehlt werden kann. Ohne Schluessel: einfuegen; mit abgelehntem Schluessel: oben beheben. */
export function brainHint(apiKey: string): string {
  return apiKey.trim() ? 'Fix the key above first.' : 'Paste your API key first.';
}
