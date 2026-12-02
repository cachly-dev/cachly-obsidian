import { DEFAULT_BASE_URL, cleanInstanceId, cleanKey } from './api';
import { SHARED_DEFAULT, cleanSharedFolder, type Visibility } from './push';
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
  /** Zwei-Wege-Sync: Aus, bis der Nutzer ihn einschaltet. Ohne diesen Schalter geht nichts ins Brain. */
  pushEnabled: boolean;
  /** Speichern im Freigabeordner laedt nach 3 s hoch. Nur wirksam mit pushEnabled. */
  autoPushOnSave: boolean;
  sharedFolder: string;
  defaultVisibility: Visibility;
  authorName: string;
  /** SHA-256 je Notiz beim letzten erfolgreichen Upload (Pfad -> Hash). */
  pushHashes: Record<string, string>;
  /** Zeitstempel je Lektion beim letzten Abruf (cachly_id -> ts), fuer die Konfliktpruefung. */
  remoteBase: Record<string, string>;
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
  pushEnabled: false,
  autoPushOnSave: false,
  sharedFolder: SHARED_DEFAULT,
  defaultVisibility: 'team',
  authorName: '',
  pushHashes: {},
  remoteBase: {},
};

export const SYNC_INTERVALS = [0, 15, 60, 360];

/** Macht aus gespeicherten Daten (evtl. alt, evtl. kaputt) gueltige Einstellungen. */
export function sanitizeSettings(raw: unknown): CachlySettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, d: string): string => (typeof v === 'string' ? v : d);
  const minutes = Number(r.autoSyncMinutes);
  const folder = str(r.folder, DEFAULT_FOLDER).trim() || DEFAULT_FOLDER;
  const strMap = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (typeof v === 'object' && v !== null) {
      for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
    }
    return out;
  };
  return {
    apiKey: cleanKey(str(r.apiKey, '')),
    instanceId: cleanInstanceId(str(r.instanceId, '')),
    brainName: str(r.brainName, ''),
    baseUrl: str(r.baseUrl, DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL,
    folder,
    autoSyncMinutes: SYNC_INTERVALS.includes(minutes) ? minutes : 0,
    welcomed: r.welcomed === true,
    lastSync: str(r.lastSync, ''),
    lastSyncText: str(r.lastSyncText, ''),
    pushEnabled: r.pushEnabled === true,
    autoPushOnSave: r.autoPushOnSave === true,
    sharedFolder: cleanSharedFolder(str(r.sharedFolder, SHARED_DEFAULT), folder),
    defaultVisibility: r.defaultVisibility === 'private' ? 'private' : 'team',
    authorName: str(r.authorName, '').trim(),
    pushHashes: strMap(r.pushHashes),
    remoteBase: strMap(r.remoteBase),
  };
}

/** Hinweis unter Schritt 2, wenn noch kein Brain gewaehlt werden kann. Ohne Schluessel: einfuegen; mit abgelehntem Schluessel: oben beheben. */
export function brainHint(apiKey: string): string {
  return apiKey.trim() ? 'Fix the key above first.' : 'Paste your API key first.';
}
