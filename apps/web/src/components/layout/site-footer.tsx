'use client';

import Link from 'next/link';
import { SHOW_MEDIA } from '@lbss/shared';
import { useI18n } from '@/lib/i18n/locale-context';

export function SiteFooter() {
  const { messages: m } = useI18n();
  return (
    <footer className="bg-primary text-white/70">
      {/* Accent stripe */}
      <div className="h-[2px] bg-gradient-to-r from-accent via-gold to-accent" />

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
          {/* Brand */}
          <div>
            <div className="flex items-center gap-2.5 mb-3">
              <img src="/lbss-logo.png" alt="LBSS" className="h-8 w-8 object-contain opacity-80" />
              <div>
                <div className="font-heading text-sm font-bold text-white">LBSS</div>
                <div className="text-[9px] uppercase tracking-[0.1em] text-white/40">Est. ----</div>
              </div>
            </div>
            <p className="text-xs text-white/40 leading-relaxed">
              {m.footer.blurb}
            </p>
          </div>

          {/* League */}
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/30 mb-3">{m.footer.league}</h3>
            <ul className="space-y-2">
              <li><Link href="/schedule" className="text-sm hover:text-white transition-colors">{m.footer.schedule}</Link></li>
              <li><Link href="/standings" className="text-sm hover:text-white transition-colors">{m.footer.standings}</Link></li>
              <li><Link href="/teams" className="text-sm hover:text-white transition-colors">{m.footer.teams}</Link></li>
              <li><Link href="/leaderboards" className="text-sm hover:text-white transition-colors">{m.footer.statistics}</Link></li>
            </ul>
          </div>

          {/* Federation */}
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/30 mb-3">{m.footer.federation}</h3>
            <ul className="space-y-2">
              <li><Link href="/junioriem" prefetch={false} className="text-sm hover:text-white transition-colors">{m.footer.junioriem}</Link></li>
              <li><Link href="/about" className="text-sm hover:text-white transition-colors">{m.footer.about}</Link></li>
              {SHOW_MEDIA && <li><Link href="/media" className="text-sm hover:text-white transition-colors">{m.footer.media}</Link></li>}
              <li><Link href="/stats" className="text-sm hover:text-white transition-colors">{m.footer.statistics}</Link></li>
              <li><Link href="/contact" className="text-sm hover:text-white transition-colors">{m.footer.contact}</Link></li>
            </ul>
          </div>

          {/* Contact */}
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-[0.12em] text-white/30 mb-3">{m.footer.contact}</h3>
            <ul className="space-y-2 text-sm text-white/50">
              <li>{m.footer.city}</li>
              <li>info@lbss.lv</li>
            </ul>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-white/[0.06] text-center">
          <p className="text-[11px] text-white/30">
            &copy; {new Date().getFullYear()} {m.footer.org}. {m.footer.rights}
          </p>
        </div>
      </div>
    </footer>
  );
}
