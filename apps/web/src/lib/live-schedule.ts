type ScheduleRow = { id: number; status: string; scheduledAt: string };

/** Null signals a transition out of live: fetch the full rows once for final lines or a suspension. */
export function mergeLiveSchedule<T extends ScheduleRow>(current: T[], live: T[]): T[] | null {
  const updates = new Map(live.map((row) => [row.id, row]));
  if (current.some((row) => row.status === 'live' && !updates.has(row.id))) return null;
  const merged = current.map((row) => {
    const updated = updates.get(row.id);
    updates.delete(row.id);
    return updated ?? row;
  });
  return [...merged, ...updates.values()].sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
}
