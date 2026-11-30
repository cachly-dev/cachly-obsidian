/**
 * Alle Links zu cachly.dev laufen hier durch. Jeder traegt die Herkunft
 * (utm_source/utm_medium/utm_campaign), damit sichtbar wird, welche Stelle
 * im Plugin einen Besucher bringt. Reine Funktion, kein Obsidian.
 */
export const SITE = 'https://cachly.dev';

/** Orte im Plugin, die einen Link tragen. Der Wert ist die utm_campaign. */
export type LinkPlace = 'settings' | 'notice' | 'readme' | 'vault-readme' | 'manifest';

export type SitePath = '/' | '/sign-up' | '/setup-ai' | '/brains' | '/pricing';

export function cachlyUrl(path: SitePath, place: LinkPlace): string {
  return `${SITE}${path === '/' ? '' : path}?utm_source=obsidian&utm_medium=plugin&utm_campaign=${place}`;
}
