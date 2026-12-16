import { VISITOR_ANALYTICS } from '@lbss/shared';
import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { Traffic } from '@/components/traffic';
import { SiteHeader } from '@/components/layout/site-header';
import { ApiBaseProvider } from '@/lib/api-context';
import { LocaleProvider } from '@/lib/i18n/locale-context';
import { getI18n } from '@/lib/i18n/server';

const ibmPlexSans = localFont({
  src: [
    { path: '../fonts/IBMPlexSans-Regular.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/IBMPlexSans-Medium.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/IBMPlexSans-SemiBold.woff2', weight: '600', style: 'normal' },
    { path: '../fonts/IBMPlexSans-Bold.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-ibm-plex',
  display: 'swap',
});

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return {
    title: {
      default: messages.meta.title,
      template: '%s | LBSS',
    },
    description: messages.meta.description,
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
  const { locale } = await getI18n();

  return (
    <html lang={locale} className={ibmPlexSans.variable}>
      <body
        className={`min-h-screen flex flex-col bg-[#f5f5f5] text-[#111] ${ibmPlexSans.className}`}
      >
        <ApiBaseProvider apiBase={apiBase}>
          <LocaleProvider initialLocale={locale}>
            <SiteHeader />
            <main className="flex-1">{children}</main>
            {VISITOR_ANALYTICS && <Traffic />}
          </LocaleProvider>
        </ApiBaseProvider>
      </body>
    </html>
  );
}
