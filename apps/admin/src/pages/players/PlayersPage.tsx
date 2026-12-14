import { useEffect, useState, useMemo, useCallback } from 'react';
import { apiGet, apiPost, apiPut, apiDelete } from '@/lib/api';
import { useAdminSeason } from '@/context/AdminSeasonContext';
import { EuropeanDateInput } from '@/components/EuropeanDateInput';
import { formatShortDate } from '@/lib/localeDisplay';
import {
  compareDirectoryPlayers,
  paymentFromRosters,
  type DirectorySortKey,
  type SeasonPayment,
} from '@/lib/player-directory';

interface Player {
  id: number;
  firstName: string;
  lastName: string;
  nationality: string | null;
  bats: string | null;
  throws: string | null;
  dateOfBirth: string | null;
  heightCm: number | null;
  weightKg: number | null;
  bio: string | null;
  isActive: boolean;
}

interface AccoladeRow {
  id: number;
  seasonYear: number;
  honor: string;
  label: string | null;
  seasonName: string | null;
}

function honorText(row: AccoladeRow): string {
  const named = row.label?.trim();
  if (named) return named;
  if (row.honor === 'champion') return 'Champion';
  if (row.honor === 'runner_up') return 'Runner-up';
  if (row.honor === 'third') return 'Third place';
  return 'Honor';
}

function SortHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
  align = 'left',
}: {
  label: string;
  sortKey: DirectorySortKey;
  activeKey: DirectorySortKey;
  direction: 'asc' | 'desc';
  onSort: (key: DirectorySortKey) => void;
  align?: 'left' | 'center';
}) {
  const active = activeKey === sortKey;
  return (
    <th
      className={`px-4 py-3 font-semibold text-text-muted ${align === 'center' ? 'text-center' : 'text-left'}`}
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 hover:text-text ${align === 'center' ? 'justify-center' : ''}`}
      >
        {label}
        <span className={active ? 'text-text' : 'text-transparent'} aria-hidden>{direction === 'asc' ? '↑' : '↓'}</span>
      </button>
    </th>
  );
}

const BATS_OPTIONS = ['R', 'L', 'S'];
const THROWS_OPTIONS = ['R', 'L', 'S'];

export function PlayersPage() {
  const { selectedSeasonId, selectedSeason } = useAdminSeason();
  const [players, setPlayers] = useState<Player[]>([]);
  const [payment, setPayment] = useState<Map<number, SeasonPayment>>(new Map());
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Player | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<DirectorySortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [honors, setHonors] = useState<AccoladeRow[]>([]);
  const [honorYear, setHonorYear] = useState(String(new Date().getFullYear()));
  const [honorLabel, setHonorLabel] = useState('');

  const [form, setForm] = useState({
    firstName: '', lastName: '', nationality: 'LV', dateOfBirth: '',
    bats: '', throws: '', heightCm: '', weightKg: '', bio: '',
  });

  const loadPlayers = useCallback(async () => {
    setLoading(true);
    try {
      const playersData = await apiGet<Player[]>('/admin/players');
      setPlayers(Array.isArray(playersData) ? playersData : []);
      if (!selectedSeasonId) {
        setPayment(new Map());
      } else {
        const rosters = await apiGet<Array<{ players: Array<{ playerId: number; licensePaid: string | null }> }>>(
          `/admin/teams/rosters?seasonId=${selectedSeasonId}`,
        );
        setPayment(paymentFromRosters(Array.isArray(rosters) ? rosters : []));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [selectedSeasonId]);

  useEffect(() => {
    void loadPlayers();
  }, [loadPlayers]);

  const openCreate = () => {
    setEditing(null);
    setForm({ firstName: '', lastName: '', nationality: 'LV', dateOfBirth: '', bats: '', throws: '', heightCm: '', weightKg: '', bio: '' });
    setHonors([]);
    setShowForm(true);
    setError(null);
  };

  const loadHonors = async (playerId: number) => {
    try {
      const rows = await apiGet<AccoladeRow[]>(`/admin/players/${playerId}/accolades`);
      setHonors(Array.isArray(rows) ? rows : []);
    } catch {
      setHonors([]);
    }
  };

  const openEdit = (p: Player) => {
    setEditing(p);
    setForm({
      firstName: p.firstName, lastName: p.lastName,
      nationality: p.nationality ?? 'LV', dateOfBirth: p.dateOfBirth ?? '',
      bats: p.bats ?? '', throws: p.throws ?? '',
      heightCm: p.heightCm != null ? String(p.heightCm) : '',
      weightKg: p.weightKg != null ? String(p.weightKg) : '',
      bio: p.bio ?? '',
    });
    setShowForm(true);
    setError(null);
    loadHonors(p.id);
  };

  const addHonor = async () => {
    if (!editing) return;
    const year = parseInt(honorYear, 10);
    const name = honorLabel.trim();
    if (!Number.isFinite(year)) {
      setError('Enter a year for the honor.');
      return;
    }
    if (!name) {
      setError('Enter the honor name, for example MVP.');
      return;
    }
    try {
      await apiPost(`/admin/players/${editing.id}/accolades`, {
        seasonYear: year,
        honor: 'custom',
        label: name,
      });
      setHonorLabel('');
      await loadHonors(editing.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add honor');
    }
  };

  const removeHonor = async (id: number) => {
    if (!editing) return;
    try {
      await apiDelete(`/admin/players/${editing.id}/accolades/${id}`);
      await loadHonors(editing.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove honor');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        firstName: form.firstName.trim(), lastName: form.lastName.trim(),
        nationality: form.nationality.trim() || 'LV',
        dateOfBirth: form.dateOfBirth || undefined,
        bats: form.bats || undefined, throws: form.throws || undefined,
        heightCm: form.heightCm ? parseInt(form.heightCm, 10) : undefined,
        weightKg: form.weightKg ? parseInt(form.weightKg, 10) : undefined,
        bio: form.bio.trim() || undefined,
      };
      if (editing) {
        await apiPut(`/admin/players/${editing.id}`, payload);
      } else {
        await apiPost('/admin/players', payload);
      }
      setShowForm(false);
      loadPlayers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p: Player) => {
    if (!confirm(`Deactivate ${p.firstName} ${p.lastName}?`)) return;
    try {
      await apiDelete(`/admin/players/${p.id}`);
      loadPlayers();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matched = q
      ? players.filter((player) => `${player.firstName} ${player.lastName}`.toLowerCase().includes(q))
      : players;
    return [...matched].sort((a, b) => compareDirectoryPlayers(a, b, sortKey, sortDir, payment));
  }, [players, payment, search, sortDir, sortKey]);

  const toggleSort = (key: DirectorySortKey) => {
    if (sortKey === key) setSortDir((dir) => (dir === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const inputClass =
    'w-full px-3 py-2 border border-border rounded-lg bg-surface-alt text-sm focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent';

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
        <h1 className="font-heading text-2xl font-bold">Player Directory</h1>
        <button onClick={openCreate} className="px-4 py-2 bg-accent hover:bg-accent-light text-white text-sm font-semibold rounded-lg transition-colors">
          + Create Player
        </button>
      </div>

      <div className="mb-4 flex items-center gap-3 flex-wrap">
        <input
          type="text"
          placeholder="Search players..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="w-full max-w-sm px-3 py-2 border border-border rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-accent"
        />
        <p className="text-xs text-text-muted">
          {selectedSeason
            ? `Paid or unpaid for ${selectedSeason.name}, from the team rosters.`
            : 'Choose a season at the top to see who has paid.'}
        </p>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-600 text-sm">
          {error}
        </div>
      )}

      <div className="bg-surface rounded-xl border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-surface-alt">
              <SortHeader label="Name" sortKey="name" activeKey={sortKey} direction={sortDir} onSort={toggleSort} />
              <SortHeader label="Nationality" sortKey="nationality" activeKey={sortKey} direction={sortDir} onSort={toggleSort} />
              <SortHeader label="B/T" sortKey="bats" activeKey={sortKey} direction={sortDir} onSort={toggleSort} />
              <SortHeader label="DOB" sortKey="dob" activeKey={sortKey} direction={sortDir} onSort={toggleSort} />
              <SortHeader label="Paid" sortKey="payment" activeKey={sortKey} direction={sortDir} onSort={toggleSort} align="center" />
              <th className="px-4 py-3 text-left font-semibold text-text-muted">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td className="px-4 py-8 text-center text-text-muted" colSpan={6}>Loading...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td className="px-4 py-8 text-center text-text-muted" colSpan={6}>
                {search ? 'No players match your search.' : 'No players yet. Create your first player.'}
              </td></tr>
            ) : (
              filtered.map(p => {
                const seasonPayment = selectedSeasonId ? payment.get(p.id) ?? null : null;
                return (
                  <tr key={p.id} className="border-b border-border hover:bg-surface-alt/50">
                    <td className="px-4 py-3 font-medium">{p.firstName} {p.lastName}</td>
                    <td className="px-4 py-3 text-text-muted">{p.nationality ?? '—'}</td>
                    <td className="px-4 py-3 text-text-muted">{[p.bats, p.throws].filter(Boolean).join('/') || '—'}</td>
                    <td className="px-4 py-3 text-text-muted">{formatShortDate(p.dateOfBirth)}</td>
                    <td className="px-4 py-3 text-center">
                      {seasonPayment === 'paid' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-green-600">
                          <span className="w-2 h-2 rounded-full bg-green-500" />
                          Paid
                        </span>
                      ) : seasonPayment === 'unpaid' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-500">
                          <span className="w-2 h-2 rounded-full bg-red-500" />
                          Unpaid
                        </span>
                      ) : (
                        <span className="text-xs text-text-muted">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button onClick={() => openEdit(p)} className="text-accent hover:text-accent-light text-sm font-medium">Edit</button>
                        <button onClick={() => handleDelete(p)} className="text-red-500 hover:text-red-400 text-sm font-medium">Delete</button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* ── player form modal ── */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setShowForm(false)}>
          <div className="bg-surface rounded-xl border border-border shadow-2xl w-full max-w-lg mx-4 p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <h2 className="font-heading text-xl font-bold mb-4">{editing ? 'Edit Player' : 'Create Player'}</h2>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">First Name *</label>
                  <input type="text" value={form.firstName} onChange={e => setForm(f => ({ ...f, firstName: e.target.value }))} className={inputClass} required />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Last Name *</label>
                  <input type="text" value={form.lastName} onChange={e => setForm(f => ({ ...f, lastName: e.target.value }))} className={inputClass} required />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Nationality</label>
                  <input type="text" value={form.nationality} onChange={e => setForm(f => ({ ...f, nationality: e.target.value }))} className={inputClass} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Bats</label>
                  <select value={form.bats} onChange={e => setForm(f => ({ ...f, bats: e.target.value }))} className={inputClass}>
                    <option value="">—</option>
                    {BATS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Throws</label>
                  <select value={form.throws} onChange={e => setForm(f => ({ ...f, throws: e.target.value }))} className={inputClass}>
                    <option value="">—</option>
                    {THROWS_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-text-muted mb-1">Date of Birth</label>
                <EuropeanDateInput
                  value={form.dateOfBirth}
                  onChange={(iso) => setForm((f) => ({ ...f, dateOfBirth: iso }))}
                  className={inputClass}
                  aria-label="Date of birth (DD/MM/YYYY)"
                  autoComplete="bday"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Height (cm)</label>
                  <input type="number" value={form.heightCm} onChange={e => setForm(f => ({ ...f, heightCm: e.target.value }))} className={inputClass} min={1} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-muted mb-1">Weight (kg)</label>
                  <input type="number" value={form.weightKg} onChange={e => setForm(f => ({ ...f, weightKg: e.target.value }))} className={inputClass} min={1} />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-text-muted mb-1">Bio</label>
                <textarea value={form.bio} onChange={e => setForm(f => ({ ...f, bio: e.target.value }))} className={inputClass} rows={3} />
              </div>
              {editing && (
                <div className="rounded-lg border border-border p-3 space-y-3">
                  <p className="text-sm font-medium">Honors for {editing.firstName} {editing.lastName}</p>
                  <p className="text-xs text-text-muted">Type the award, such as MVP. Championship finishes still come from the table.</p>
                  {honors.length === 0 ? (
                    <p className="text-xs text-text-muted">None entered yet.</p>
                  ) : (
                    <ul className="space-y-1">
                      {honors.map((row) => (
                        <li key={row.id} className="flex items-center justify-between gap-2 text-sm">
                          <span>{row.seasonYear} · {honorText(row)}</span>
                          <button type="button" onClick={() => removeHonor(row.id)} className="text-xs text-red-500">Remove</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">Name</label>
                      <input type="text" value={honorLabel} onChange={(e) => setHonorLabel(e.target.value)} className={inputClass} placeholder="MVP" aria-label="Honor name" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-text-muted mb-1">Year</label>
                      <input type="number" value={honorYear} onChange={(e) => setHonorYear(e.target.value)} className={inputClass} aria-label="Honor year" />
                    </div>
                  </div>
                  <button type="button" onClick={addHonor} className="text-sm font-medium text-accent">Add honor</button>
                </div>
              )}
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 text-sm font-medium text-text-muted hover:text-text transition-colors">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 bg-accent hover:bg-accent-light text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50">
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
