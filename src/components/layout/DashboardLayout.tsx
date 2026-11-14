import type { ReactNode } from 'react';
import type { Page } from '@/types';
import { Sidebar } from './Sidebar';
import { Topbar, PAGE_TITLES } from './Topbar';
import { useState } from 'react';

interface DashboardLayoutProps {
  current: Page;
  onNavigate: (page: Page) => void;
  children: ReactNode;
}

export function DashboardLayout({
  current,
  onNavigate,
  children,
}: DashboardLayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { title, subtitle } = PAGE_TITLES[current];

  return (
    <div className="flex min-h-screen bg-navy-50">
      <Sidebar
        current={current}
        onNavigate={onNavigate}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className="flex-1 flex flex-col min-w-0">
        <Topbar
          title={title}
          subtitle={subtitle}
          onOpenMobile={() => setMobileOpen(true)}
          onNavigate={onNavigate}
        />
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          <div className="max-w-7xl mx-auto animate-fade-in">{children}</div>
        </main>
      </div>
    </div>
  );
}
