'use client';

import { useI18n } from '@/lib/i18n/locale-context';
import type { Locale } from '@/lib/i18n/locale';

const OPTIONS: { locale: Locale; label: string }[] = [
  { locale: 'en', label: 'EN' },
  { locale: 'lv', label: 'LV' },
];

export function LanguageSwitch() {
  const { locale, setLocale, messages } = useI18n();

  return (
    <div className="flex items-center px-1 text-sm" role="group" aria-label={messages.nav.language}>
      {OPTIONS.map((option, index) => (
        <span key={option.locale} className="flex items-center">
          {index > 0 && <span className="text-white/30" aria-hidden="true">|</span>}
          <button
            type="button"
            onClick={() => setLocale(option.locale)}
            aria-pressed={locale === option.locale}
            className={`px-2 py-1.5 uppercase tracking-wide ${
              locale === option.locale ? 'font-semibold text-white' : 'text-white/55 hover:text-white'
            }`}
          >
            {option.label}
          </button>
        </span>
      ))}
    </div>
  );
}
