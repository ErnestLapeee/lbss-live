import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { SiteHeader } from '@/components/layout/site-header';
import { ApiBaseProvider } from '@/lib/api-context';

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

export const metadata: Metadata = {
  title: {
    default: 'LBSS - Latvijas Beisbola Softbola Savienība',
    template: '%s | LBSS',
  },
  description: 'Statistika.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

  return (
    <html lang="lv" className={ibmPlexSans.variable}>
      <body
        className={`min-h-screen flex flex-col bg-[#f5f5f5] text-[#111] ${ibmPlexSans.className}`}
      >
        <ApiBaseProvider apiBase={apiBase}>
          <SiteHeader />
          <main className="flex-1">{children}</main>
        </ApiBaseProvider>
      </body>
    </html>
  );
}
