import { cache } from 'react';
import { cookies } from 'next/headers';
import { LOCALE_COOKIE, parseLocale, type Locale } from './locale';
import { messagesFor, type Messages } from './messages';

export const getI18n = cache(async (): Promise<{ locale: Locale; messages: Messages }> => {
  const jar = await cookies();
  const locale = parseLocale(jar.get(LOCALE_COOKIE)?.value);
  return { locale, messages: messagesFor(locale) };
});
