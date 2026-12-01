import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/page-header';
import { getI18n } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  const { messages } = await getI18n();
  return { title: messages.about.title };
}

export default async function AboutPage() {
  const { messages } = await getI18n();
  return (
    <div>
      <PageHeader title={messages.about.title} />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <div className="max-w-3xl">
          {/* Content to be added */}
        </div>
      </div>
    </div>
  );
}
