import type { Page } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PlatformIcon } from '@/components/PlatformIcon';
import {
  DASHBOARD_STATS,
  SENTIMENT_BREAKDOWN,
  SAMPLE_ACTIVITY,
  SAMPLE_ACCOUNTS,
} from '@/data/sampleData';
import {
  MessageSquare,
  ThumbsUp,
  ThumbsDown,
  ShieldAlert,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  TrendingUp,
  CheckCircle2,
  EyeOff,
  Trash2,
  Flag,
  Link2,
  Reply,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface DashboardPageProps {
  onNavigate: (page: Page) => void;
}

interface StatCardProps {
  label: string;
  value: string;
  icon: LucideIcon;
  trend: string;
  trendUp: boolean;
  tone: 'neutral' | 'positive' | 'negative' | 'warning' | 'accent';
}

const TONE_STYLES: Record<StatCardProps['tone'], string> = {
  neutral: 'bg-navy-100 text-navy-600',
  positive: 'bg-emerald-100 text-emerald-600',
  negative: 'bg-red-100 text-red-600',
  warning: 'bg-amber-100 text-amber-600',
  accent: 'bg-accent-100 text-accent-600',
};

const ACTIVITY_ICONS: Record<string, LucideIcon> = {
  approved: CheckCircle2,
  hidden: EyeOff,
  deleted: Trash2,
  flagged: Flag,
  connected: Link2,
  replied: Reply,
};

const ACTIVITY_TONES: Record<string, 'positive' | 'negative' | 'warning' | 'accent' | 'neutral'> = {
  approved: 'positive',
  hidden: 'neutral',
  deleted: 'negative',
  flagged: 'warning',
  connected: 'accent',
  replied: 'accent',
};

function StatCard({ label, value, icon: Icon, trend, trendUp, tone }: StatCardProps) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between mb-3">
        <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${TONE_STYLES[tone]}`}>
          <Icon className="w-5 h-5" />
        </div>
        <div className={`flex items-center gap-1 text-xs font-medium ${trendUp ? 'text-emerald-600' : 'text-red-600'}`}>
          {trendUp ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
          {trend}
        </div>
      </div>
      <p className="text-2xl font-bold text-navy-900">{value}</p>
      <p className="text-sm text-navy-500 mt-1">{label}</p>
    </Card>
  );
}

function formatRelativeTime(timestamp: string): string {
  const now = new Date('2026-11-13T10:00:00Z');
  const then = new Date(timestamp);
  const diffMs = now.getTime() - then.getTime();
  const diffH = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffH < 1) return 'Just now';
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d ago`;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const connectedCount = SAMPLE_ACCOUNTS.filter((a) => a.connected).length;

  return (
    <div className="space-y-6">
      {/* Demo banner */}
      <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-accent-50 border border-accent-100 text-accent-700 text-sm">
        <ShieldAlert className="w-4 h-4 flex-shrink-0" />
        All statistics shown below are demo data for demonstration purposes only.
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <StatCard
          label="Total Comments"
          value={DASHBOARD_STATS.totalComments.toLocaleString()}
          icon={MessageSquare}
          trend="12.5%"
          trendUp
          tone="neutral"
        />
        <StatCard
          label="Positive"
          value={DASHBOARD_STATS.positiveComments.toLocaleString()}
          icon={ThumbsUp}
          trend="8.2%"
          trendUp
          tone="positive"
        />
        <StatCard
          label="Negative"
          value={DASHBOARD_STATS.negativeComments.toLocaleString()}
          icon={ThumbsDown}
          trend="3.1%"
          trendUp={false}
          tone="negative"
        />
        <StatCard
          label="Spam Detected"
          value={DASHBOARD_STATS.spamDetected.toLocaleString()}
          icon={ShieldAlert}
          trend="15.7%"
          trendUp
          tone="warning"
        />
        <StatCard
          label="Pending Review"
          value={DASHBOARD_STATS.pendingReview.toLocaleString()}
          icon={Clock}
          trend="5.4%"
          trendUp={false}
          tone="accent"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Sentiment overview */}
        <Card className="p-6 lg:col-span-1">
          <div className="flex items-center justify-between mb-5">
            <h3 className="text-base font-semibold text-navy-900">Sentiment Overview</h3>
            <Badge tone="neutral">Demo</Badge>
          </div>
          <div className="space-y-4">
            {SENTIMENT_BREAKDOWN.map((s) => (
              <div key={s.label}>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-sm font-medium text-navy-700">{s.label}</span>
                  <span className="text-sm text-navy-400">{s.value}%</span>
                </div>
                <div className="h-2.5 bg-navy-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${s.color} rounded-full transition-all duration-500`}
                    style={{ width: `${s.value}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="mt-6 pt-5 border-t border-navy-100">
            <div className="flex items-center gap-2 text-sm text-navy-500">
              <TrendingUp className="w-4 h-4 text-emerald-500" />
              Positive sentiment up 4.3% this week
            </div>
          </div>
        </Card>

        {/* Recent activity */}
        <Card className="p-6 lg:col-span-2">
          <div className="flex items-center justify-between mb-5">
            <h3 className="text-base font-semibold text-navy-900">Recent Activity</h3>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('inbox')}>
              View Inbox
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </div>
          <div className="space-y-1 max-h-80 overflow-y-auto scrollbar-thin">
            {SAMPLE_ACTIVITY.map((item) => {
              const Icon = ACTIVITY_ICONS[item.type] || Flag;
              const tone = ACTIVITY_TONES[item.type] || 'neutral';
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 px-2 py-2.5 rounded-lg hover:bg-navy-50 transition-colors"
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${TONE_STYLES[tone]}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-navy-700 truncate">{item.message}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <Badge tone="neutral" className="text-xs">
                        <PlatformIcon platform={item.platform} className="w-3 h-3" />
                        {item.platform}
                      </Badge>
                      <span className="text-xs text-navy-400">{formatRelativeTime(item.timestamp)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* Connected accounts summary */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-base font-semibold text-navy-900">Connected Accounts</h3>
          <Button variant="ghost" size="sm" onClick={() => onNavigate('accounts')}>
            Manage
            <ArrowUpRight className="w-3.5 h-3.5" />
          </Button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {SAMPLE_ACCOUNTS.map((account) => (
            <div
              key={account.platform}
              className="flex flex-col items-center gap-2 p-4 rounded-xl border border-navy-100 bg-navy-50/50"
            >
              <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center border border-navy-100">
                <PlatformIcon platform={account.platform} className="w-5 h-5 text-navy-700" />
              </div>
              <span className="text-xs font-medium text-navy-700">{account.platform}</span>
              <Badge tone="neutral" className="text-xs">Not Connected</Badge>
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-2 text-sm text-navy-400">
          <Link2 className="w-4 h-4" />
          {connectedCount} of {SAMPLE_ACCOUNTS.length} accounts connected
        </div>
      </Card>
    </div>
  );
}
