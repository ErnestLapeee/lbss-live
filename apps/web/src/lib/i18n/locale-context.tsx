'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  localeCookieHeader,
  parseLocale,
  type Locale,
} from './locale';
import { messagesFor, type Messages } from './messages';

type LocaleContextValue = {
  locale: Locale;
  messages: Messages;
  setLocale: (locale: Locale) => void;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({
  initialLocale,
  children,
}: {
  initialLocale: Locale;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const messages = useMemo(() => messagesFor(locale), [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      const stored = parseLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
      const cookie = parseLocale(document.cookie.split('; ').find((part) => part.startsWith('lbss_lang='))?.split('=')[1]);
      if (stored !== cookie && localStorage.getItem(LOCALE_STORAGE_KEY)) {
        document.cookie = localeCookieHeader(stored);
        if (stored !== locale) {
          setLocaleState(stored);
          router.refresh();
          return;
        }
      }
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Storage can be blocked. The cookie still carries the choice.
    }
  }, [locale, router]);

  const setLocale = (next: Locale) => {
    if (next === locale) return;
    document.cookie = localeCookieHeader(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Cookie is enough for the next server render.
    }
    document.documentElement.lang = next;
    setLocaleState(next);
    router.refresh();
  };

  const value = useMemo(() => ({ locale, messages, setLocale }), [locale, messages]);

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useI18n(): LocaleContextValue {
  const value = useContext(LocaleContext);
  if (!value) {
    return {
      locale: DEFAULT_LOCALE,
      messages: messagesFor(DEFAULT_LOCALE),
      setLocale: () => {},
    };
  }
  return value;
}
