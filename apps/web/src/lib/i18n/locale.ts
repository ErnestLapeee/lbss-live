export const LOCALES = ['en', 'lv'] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_COOKIE = 'lbss_lang';
export const LOCALE_STORAGE_KEY = 'lbss_lang';
export const LOCALE_MAX_AGE = 60 * 60 * 24 * 365;

export function parseLocale(value: string | null | undefined): Locale {
  return value === 'lv' ? 'lv' : DEFAULT_LOCALE;
}

export function localeCookieHeader(locale: Locale): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=${LOCALE_MAX_AGE}; SameSite=Lax`;
}
