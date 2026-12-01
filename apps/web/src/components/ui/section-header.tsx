'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n/locale-context';

interface SectionHeaderProps {
  title: string;
  href?: string;
  linkLabel?: string;
  light?: boolean;
}

export function SectionHeader({ title, href, linkLabel }: SectionHeaderProps) {
  const { messages } = useI18n();
  const label = linkLabel ?? messages.common.viewAll;
  return (
    <div className="flex items-end justify-between mb-4">
      <h2 className="text-base font-bold text-[#111]">
        {title}
      </h2>
      {href && (
        <Link href={href} className="text-xs font-medium text-[#136cb2] hover:underline">
          {label} &rarr;
        </Link>
      )}
    </div>
  );
}
