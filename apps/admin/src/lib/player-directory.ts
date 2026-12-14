export type SeasonPayment = 'paid' | 'unpaid';

export type DirectorySortKey = 'name' | 'nationality' | 'bats' | 'dob' | 'payment';

export interface DirectoryPlayerRow {
  firstName: string;
  lastName: string;
  nationality: string | null;
  bats: string | null;
  throws: string | null;
  dateOfBirth: string | null;
}

const nameOrder = new Intl.Collator('lv', { sensitivity: 'base', numeric: true });

/** Same license flag the team roster uses: one payment per player for the season. */
export function paymentFromRosters(
  teams: Array<{ players: Array<{ playerId: number; licensePaid: string | null }> }>,
): Map<number, SeasonPayment> {
  const payment = new Map<number, SeasonPayment>();
  for (const team of teams) {
    for (const player of team.players ?? []) {
      if (payment.get(player.playerId) === 'paid') continue;
      payment.set(player.playerId, player.licensePaid === 'paid' ? 'paid' : 'unpaid');
    }
  }
  return payment;
}

function paymentRank(status: SeasonPayment | null): number {
  if (status === 'paid') return 0;
  if (status === 'unpaid') return 1;
  return 2;
}

function compareText(a: string | null | undefined, b: string | null | undefined): number {
  return nameOrder.compare(a ?? '', b ?? '');
}

export function compareDirectoryPlayers(
  a: DirectoryPlayerRow & { id: number },
  b: DirectoryPlayerRow & { id: number },
  key: DirectorySortKey,
  direction: 'asc' | 'desc',
  payment: Map<number, SeasonPayment>,
): number {
  let result = 0;
  if (key === 'name') {
    result = compareText(a.lastName, b.lastName) || compareText(a.firstName, b.firstName);
  } else if (key === 'nationality') {
    result = compareText(a.nationality, b.nationality);
  } else if (key === 'bats') {
    result = compareText([a.bats, a.throws].filter(Boolean).join('/'), [b.bats, b.throws].filter(Boolean).join('/'));
  } else if (key === 'dob') {
    const aMissing = !a.dateOfBirth;
    const bMissing = !b.dateOfBirth;
    if (aMissing || bMissing) result = Number(aMissing) - Number(bMissing);
    else result = a.dateOfBirth!.localeCompare(b.dateOfBirth!);
  } else {
    const aMissing = !payment.has(a.id);
    const bMissing = !payment.has(b.id);
    if (aMissing || bMissing) result = Number(aMissing) - Number(bMissing);
    else result = paymentRank(payment.get(a.id) ?? null) - paymentRank(payment.get(b.id) ?? null);
  }
  if (result === 0) result = a.id - b.id;
  if (key === 'dob' || key === 'payment') {
    const aMissing = key === 'dob' ? !a.dateOfBirth : !payment.has(a.id);
    const bMissing = key === 'dob' ? !b.dateOfBirth : !payment.has(b.id);
    if (aMissing || bMissing) return result;
  }
  return direction === 'asc' ? result : -result;
}
