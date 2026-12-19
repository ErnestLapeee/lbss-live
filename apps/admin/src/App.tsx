import { lazy, Suspense } from 'react';
import { SHOW_MEDIA, VISITOR_ANALYTICS } from '@lbss/shared';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AdminSeasonProvider } from './context/AdminSeasonContext';
import { AdminLayout } from './components/layout/AdminLayout';
import { RequireAuth } from './components/RequireAuth';
import { Dashboard } from './pages/Dashboard';
import { showSeasonSetup } from './lib/features';
import { GamesPage } from './pages/games/GamesPage';
import { LoginPage } from './pages/LoginPage';
import { useAuth } from './lib/auth';

// A deployment can retire chunks referenced by an already open tab.
// Leave refresh under the user's control, especially on the scoring screen.
function pageUnavailable() {
  return { default: () => <div role="alert" className="p-6">
    Could not load this page. <button className="underline" onClick={() => window.location.reload()}>Reload</button>
  </div> };
}

const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage').then(m => ({ default: m.AnalyticsPage })).catch(pageUnavailable));
const MediaPage = lazy(() => import('./pages/MediaPage').then(m => ({ default: m.MediaPage })).catch(pageUnavailable));
const SeasonsPage = lazy(() => import('./pages/seasons/SeasonsPage').then(m => ({ default: m.SeasonsPage })).catch(pageUnavailable));
const LeaguesPage = lazy(() => import('./pages/leagues/LeaguesPage').then(m => ({ default: m.LeaguesPage })).catch(pageUnavailable));
const SeasonSetupPage = lazy(() => import('./pages/season-setup/SeasonSetupPage').then(m => ({ default: m.SeasonSetupPage })).catch(pageUnavailable));
const TeamsPage = lazy(() => import('./pages/teams/TeamsPage').then(m => ({ default: m.TeamsPage })).catch(pageUnavailable));
const PlayersPage = lazy(() => import('./pages/players/PlayersPage').then(m => ({ default: m.PlayersPage })).catch(pageUnavailable));
const UsersPage = lazy(() => import('./pages/users/UsersPage').then(m => ({ default: m.UsersPage })).catch(pageUnavailable));
const LiveScoringPage = lazy(() => import('./pages/scoring/LiveScoringPage').then(m => ({ default: m.LiveScoringPage })).catch(pageUnavailable));

export function App() {
  const { user } = useAuth();
  const isScorer = user?.role === 'statistician';
  return (
    <Suspense fallback={<p role="status" className="p-6">Loading…</p>}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        {/* Full-screen scoring page (outside admin layout) */}
        <Route
          path="/scoring/:gameId"
          element={
            <RequireAuth>
              <LiveScoringPage />
            </RequireAuth>
          }
        />
        <Route
          path="/"
          element={
            <RequireAuth>
              <AdminSeasonProvider>
                <AdminLayout />
              </AdminSeasonProvider>
            </RequireAuth>
          }
        >
          <Route path="games" element={<GamesPage />} />
          {isScorer ? (
            <Route path="*" element={<Navigate to="/games" replace />} />
          ) : (
            <>
              <Route index element={<Dashboard />} />
              <Route path="seasons" element={<SeasonsPage />} />
              <Route path="leagues" element={<LeaguesPage />} />
              {showSeasonSetup ? <Route path="season-setup" element={<SeasonSetupPage />} /> : null}
              <Route path="teams" element={<TeamsPage />} />
              <Route path="players" element={<PlayersPage />} />
              {user?.role === 'admin' && (
                <>
                  {VISITOR_ANALYTICS && <Route path="analytics" element={<AnalyticsPage />} />}
                  {SHOW_MEDIA && <Route path="media" element={<MediaPage />} />}
                  <Route path="users" element={<UsersPage />} />
                </>
              )}
              <Route path="*" element={<Navigate to="/" replace />} />
            </>
          )}
        </Route>
      </Routes>
    </Suspense>
  );
}
