import type { Page } from '@/types';
import { Menu, Bell, Search } from 'lucide-react';

interface TopbarProps {
  title: string;
  subtitle?: string;
  onOpenMobile: () => void;
  onNavigate: (page: Page) => void;
}

const PAGE_TITLES: Record<Page, { title: string; subtitle: string }> = {
  landing: { title: 'Landing', subtitle: '' },
  auth: { title: 'Sign In', subtitle: '' },
  dashboard: { title: 'Dashboard', subtitle: 'Overview of your comment moderation activity' },
  inbox: { title: 'Comment Inbox', subtitle: 'Review and moderate comments across all platforms' },
  accounts: { title: 'Connected Accounts', subtitle: 'Manage your social media connections' },
  analysis: { title: 'AI Analysis', subtitle: 'Deep-dive into AI-powered comment analysis' },
  settings: { title: 'Settings', subtitle: 'Manage your profile and workspace preferences' },
};

export function Topbar({ title, subtitle, onOpenMobile, onNavigate }: TopbarProps) {
  const pageTitle = title || '';
  const pageSubtitle = subtitle || '';

  return (
    <header className="sticky top-0 z-20 bg-white/80 backdrop-blur-md border-b border-navy-100">
      <div className="flex items-center justify-between px-4 lg:px-6 py-3.5 gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onOpenMobile}
            className="lg:hidden p-2 -ml-1 rounded-lg text-navy-600 hover:bg-navy-100 transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg lg:text-xl font-bold text-navy-900 truncate">{pageTitle}</h1>
            {pageSubtitle && (
              <p className="text-xs lg:text-sm text-navy-400 truncate hidden sm:block">
                {pageSubtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 lg:gap-3">
          <div className="hidden md:flex items-center gap-2 bg-navy-50 rounded-xl px-3 py-2 border border-navy-100 w-56 lg:w-64">
            <Search className="w-4 h-4 text-navy-400 flex-shrink-0" />
            <input
              type="text"
              placeholder="Search..."
              className="bg-transparent text-sm text-navy-700 placeholder-navy-400 outline-none w-full"
            />
          </div>
          <button
            onClick={() => onNavigate('settings')}
            className="relative p-2 rounded-xl text-navy-600 hover:bg-navy-100 transition-colors"
          >
            <Bell className="w-5 h-5" />
            <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-accent-500 rounded-full" />
          </button>
          <div
            className="w-9 h-9 rounded-xl bg-gradient-to-br from-accent-500 to-accent-700 flex items-center justify-center text-white text-sm font-semibold cursor-pointer"
            onClick={() => onNavigate('settings')}
          >
            JD
          </div>
        </div>
      </div>
    </header>
  );
}

export { PAGE_TITLES };
