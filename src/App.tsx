import { useState } from 'react';
import type { Page } from '@/types';
import { useAuth } from '@/lib/auth';
import { LandingPage } from '@/pages/LandingPage';
import { AuthPage } from '@/pages/AuthPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { ConnectedAccountsPage } from '@/pages/ConnectedAccountsPage';
import { CommentInboxPage } from '@/pages/CommentInboxPage';
import { AIAnalysisPage } from '@/pages/AIAnalysisPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';

const ROUTE_TO_PAGE: Record<string, Page> = {
  '/': 'landing',
  '/auth': 'auth',
  '/dashboard': 'dashboard',
  '/accounts': 'accounts',
  '/inbox': 'inbox',
  '/analysis': 'analysis',
  '/settings': 'settings',
};

// Resolve the initial page from the URL path so full-page loads land on the
// correct page (e.g. the OAuth callback redirect to /accounts) instead of
// always starting at the landing page.
function pageFromPath(pathname: string): Page {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  return ROUTE_TO_PAGE[normalized] ?? 'landing';
}

function App() {
  const [page, setPage] = useState<Page>(() => pageFromPath(window.location.pathname));
  const { session, loading } = useAuth();

  const navigate = (next: Page) => {
    setPage(next);
    window.scrollTo(0, 0);
  };

  if (loading) {
    return <LoadingSpinner message="Loading..." />;
  }

  if (page === 'landing') {
    return <LandingPage onNavigate={navigate} />;
  }

  if (page === 'auth') {
    if (session) {
      navigate('dashboard');
      return null;
    }
    return <AuthPage onNavigate={navigate} />;
  }

  // All dashboard pages require authentication
  if (!session) {
    return <AuthPage onNavigate={navigate} />;
  }

  return (
    <DashboardLayout current={page} onNavigate={navigate}>
      {page === 'dashboard' && <DashboardPage onNavigate={navigate} />}
      {page === 'accounts' && <ConnectedAccountsPage />}
      {page === 'inbox' && <CommentInboxPage onNavigate={navigate} />}
      {page === 'analysis' && <AIAnalysisPage />}
      {page === 'settings' && <SettingsPage />}
    </DashboardLayout>
  );
}

export default App;
