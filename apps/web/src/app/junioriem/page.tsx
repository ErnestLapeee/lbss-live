import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { PageHeader } from '@/components/ui/page-header';
import { loadJunioriemGroups } from './groups';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return {
    title: messages.junioriem.title,
    description: messages.junioriem.description,
  };
}

export const dynamic = 'force-dynamic';

export default async function JunioriemIndexPage() {
  const { messages } = await getI18n();
  const groups = await loadJunioriemGroups();
  const first = groups[0];
  if (first) redirect(`/junioriem/${first.id}/statistika`);

  return (
    <div>
      <PageHeader title={messages.junioriem.title} />
      <div className="mx-auto max-w-none px-4 py-16 sm:px-6 lg:px-10">
        <p className="text-text-muted">{messages.junioriem.empty}</p>
      </div>
    </div>
  );
}
