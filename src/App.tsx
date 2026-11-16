import { useState } from 'react';
import { Info, LogOut } from 'lucide-react';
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
  const { session, loading, demo, enterDemo, exitDemo } = useAuth();

  const navigate = (next: Page) => {
    setPage(next);
    window.scrollTo(0, 0);
  };

  const startDemo = () => {
    enterDemo();
    navigate('dashboard');
  };

  const stopDemo = () => {
    exitDemo();
    navigate('landing');
  };

  if (loading) {
    return <LoadingSpinner message="Loading..." />;
  }

  if (page === 'landing') {
    return <LandingPage onNavigate={navigate} onEnterDemo={startDemo} />;
  }

  if (page === 'auth') {
    if (session) {
      navigate('dashboard');
      return null;
    }
    return <AuthPage onNavigate={navigate} />;
  }

  // Dashboard pages require authentication, or active demo mode.
  if (!session && !demo) {
    return <AuthPage onNavigate={navigate} />;
  }

  return (
    <DashboardLayout current={page} onNavigate={navigate}>
      {demo && <DemoBanner onExit={stopDemo} />}
      {page === 'dashboard' && <DashboardPage onNavigate={navigate} />}
      {page === 'accounts' && <ConnectedAccountsPage />}
      {page === 'inbox' && <CommentInboxPage onNavigate={navigate} />}
      {page === 'analysis' && <AIAnalysisPage />}
      {page === 'settings' && <SettingsPage />}
    </DashboardLayout>
  );
}

// Persistent, in-app demo notice shown on every dashboard page while demo mode
// is active, with a clear action to leave demo mode.
function DemoBanner({ onExit }: { onExit: () => void }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-4 py-3 mb-5 rounded-xl bg-accent-600 text-white">
      <p className="flex items-center gap-2 text-sm font-semibold tracking-wide">
        <Info className="w-4 h-4 flex-shrink-0" />
        DEMO MODE — SAMPLE DATA ONLY
      </p>
      <button
        onClick={onExit}
        className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-sm font-medium text-white transition-colors"
      >
        <LogOut className="w-3.5 h-3.5" />
        Exit Demo
      </button>
    </div>
  );
}

export default App;
