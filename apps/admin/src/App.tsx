import { VISITOR_ANALYTICS } from '@lbss/shared';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AdminSeasonProvider } from './context/AdminSeasonContext';
import { AdminLayout } from './components/layout/AdminLayout';
import { RequireAuth } from './components/RequireAuth';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { MediaPage } from './pages/MediaPage';
import { Dashboard } from './pages/Dashboard';
import { SeasonsPage } from './pages/seasons/SeasonsPage';
import { LeaguesPage } from './pages/leagues/LeaguesPage';
import { SeasonSetupPage } from './pages/season-setup/SeasonSetupPage';
import { showSeasonSetup } from './lib/features';
import { TeamsPage } from './pages/teams/TeamsPage';
import { PlayersPage } from './pages/players/PlayersPage';
import { GamesPage } from './pages/games/GamesPage';
import { UsersPage } from './pages/users/UsersPage';
import { LoginPage } from './pages/LoginPage';
import { LiveScoringPage } from './pages/scoring/LiveScoringPage';
import { useAuth } from './lib/auth';

export function App() {
  const { user } = useAuth();
  const isScorer = user?.role === 'statistician';
  return (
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
                <Route path="media" element={<MediaPage />} />
                <Route path="users" element={<UsersPage />} />
              </>
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </>
        )}
      </Route>
    </Routes>
  );
}
