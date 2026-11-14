import type { Page } from '@/types';
import { Logo } from '@/components/Logo';
import {
  LayoutDashboard,
  Link2,
  Inbox,
  BrainCircuit,
  Settings,
  ShieldCheck,
  ExternalLink,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface SidebarProps {
  current: Page;
  onNavigate: (page: Page) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

interface NavItem {
  page: Page;
  label: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { page: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { page: 'inbox', label: 'Comment Inbox', icon: Inbox },
  { page: 'accounts', label: 'Connected Accounts', icon: Link2 },
  { page: 'analysis', label: 'AI Analysis', icon: BrainCircuit },
  { page: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({ current, onNavigate, mobileOpen, onCloseMobile }: SidebarProps) {
  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-navy-950/50 z-30 lg:hidden animate-fade-in"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`fixed lg:sticky top-0 left-0 h-screen w-64 bg-navy-950 flex flex-col z-40 transition-transform duration-300 lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-5 py-5 border-b border-navy-800">
          <Logo className="w-8 h-8" textClassName="text-lg font-bold text-white" />
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto scrollbar-thin">
          <p className="px-3 pb-2 text-xs font-semibold text-navy-400 uppercase tracking-wider">
            Menu
          </p>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = current === item.page;
            return (
              <button
                key={item.page}
                onClick={() => {
                  onNavigate(item.page);
                  onCloseMobile();
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 ${
                  active
                    ? 'bg-accent-600 text-white shadow-sm shadow-accent-600/30'
                    : 'text-navy-300 hover:bg-navy-800 hover:text-white'
                }`}
              >
                <Icon className="w-5 h-5 flex-shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="px-3 py-4 border-t border-navy-800">
          <div className="bg-navy-800/50 rounded-xl p-3.5 space-y-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-accent-400" />
              <span className="text-xs font-semibold text-white">Demo Mode</span>
            </div>
            <p className="text-xs text-navy-400 leading-relaxed">
              All data shown is sample data for demonstration purposes.
            </p>
          </div>
          <button
            onClick={() => onNavigate('landing')}
            className="w-full flex items-center gap-2 px-3 py-2.5 mt-2 rounded-xl text-sm font-medium text-navy-300 hover:bg-navy-800 hover:text-white transition-all duration-150"
          >
            <ExternalLink className="w-4 h-4" />
            Back to Landing
          </button>
        </div>
      </aside>
    </>
  );
}
