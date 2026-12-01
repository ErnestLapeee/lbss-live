import { PageHeader } from '@/components/ui/page-header';
import { JunioriemGroupSelect } from './group-select';
import { groupLabel, type JunioriemSectionName } from './groups';
import type { PublicSeason } from '../stats/load-stats-page';
import { getI18n } from '@/lib/i18n/server';

export async function JunioriemSection({
  groups,
  seasonId,
  section,
  ageGroups = [],
  children,
}: {
  groups: PublicSeason[];
  seasonId: number;
  section: JunioriemSectionName;
  ageGroups?: { id: number }[];
  children: React.ReactNode;
}) {
  const { messages } = await getI18n();
  const titles: Record<JunioriemSectionName, string> = {
    statistika: messages.junioriem.title,
    schedule: messages.junioriem.schedule,
    standings: messages.junioriem.standings,
  };
  return (
    <div>
      <PageHeader title={titles[section]} />
      <JunioriemGroupSelect
        seasonId={seasonId}
        section={section}
        groups={groups.map((group) => ({ id: group.id, label: groupLabel(group) }))}
      />
      {ageGroups.length === 0 ? (
        <p className="mx-auto max-w-none px-4 pt-6 text-sm text-text-muted sm:px-6 lg:px-10">
          {messages.junioriem.noGroups}
        </p>
      ) : (
        children
      )}
    </div>
  );
}
