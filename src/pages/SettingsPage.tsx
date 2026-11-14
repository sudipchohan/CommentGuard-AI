import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ToastContainer, useToast } from '@/components/ui/Toast';
import {
  User,
  Building2,
  Bell,
  Mail,
  Smartphone,
  Webhook,
  Check,
  ShieldAlert,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type Tab = 'profile' | 'workspace' | 'notifications';

interface TabDef {
  id: Tab;
  label: string;
  icon: LucideIcon;
}

const TABS: TabDef[] = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'workspace', label: 'Workspace', icon: Building2 },
  { id: 'notifications', label: 'Notifications', icon: Bell },
];

interface ToggleProps {
  label: string;
  description: string;
  enabled: boolean;
  onToggle: () => void;
}

function Toggle({ label, description, enabled, onToggle }: ToggleProps) {
  return (
    <div className="flex items-center justify-between py-3">
      <div className="flex-1 min-w-0 pr-4">
        <p className="text-sm font-medium text-navy-900">{label}</p>
        <p className="text-xs text-navy-400 mt-0.5">{description}</p>
      </div>
      <button
        onClick={onToggle}
        className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${
          enabled ? 'bg-accent-600' : 'bg-navy-200'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-sm transition-transform ${
            enabled ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function SettingsPage() {
  const [tab, setTab] = useState<Tab>('profile');
  const { toasts, addToast, removeToast } = useToast();

  // Profile state (demo placeholder data)
  const [profile, setProfile] = useState({
    name: 'Jordan Davis',
    email: 'jordan.davis@example.com',
    role: 'Content Creator',
    bio: 'Full-time YouTuber and content creator focused on tech education.',
  });

  // Workspace state (demo placeholder data)
  const [workspace, setWorkspace] = useState({
    name: 'Davis Creative Studio',
    timezone: 'UTC-08:00 (Pacific Time)',
    language: 'English (US)',
    autoModeration: true,
  });

  // Notification state
  const [notifications, setNotifications] = useState({
    emailSpamAlerts: true,
    emailToxicity: true,
    emailDigest: false,
    pushSpamAlerts: true,
    pushToxicity: false,
    pushDigest: true,
    webhookEnabled: false,
  });

  const handleSave = (section: string) => {
    addToast('success', `${section} settings saved (demo only — no real changes are persisted).`);
  };

  const toggleNotification = (key: keyof typeof notifications) => {
    setNotifications((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="space-y-6">
      {/* Demo notice */}
      <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-accent-50 border border-accent-100 text-accent-700 text-sm">
        <ShieldAlert className="w-4 h-4 flex-shrink-0" />
        Settings use local demo state only. Changes will not persist after page reload.
      </div>

      {/* Tabs */}
      <div className="flex gap-2 border-b border-navy-100 overflow-x-auto scrollbar-thin">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px whitespace-nowrap ${
                tab === t.id
                  ? 'border-accent-600 text-accent-600'
                  : 'border-transparent text-navy-500 hover:text-navy-700'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      {tab === 'profile' && (
        <Card className="p-6 animate-fade-in">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-accent-400 to-accent-600 flex items-center justify-center text-white text-xl font-bold">
              JD
            </div>
            <div>
              <h3 className="text-lg font-semibold text-navy-900">Profile Settings</h3>
              <p className="text-sm text-navy-400">Manage your personal information</p>
              <Badge tone="neutral" className="mt-1">Demo placeholder data</Badge>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl">
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Full Name</label>
              <input
                type="text"
                value={profile.name}
                onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Email Address</label>
              <input
                type="email"
                value={profile.email}
                onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Role</label>
              <input
                type="text"
                value={profile.role}
                onChange={(e) => setProfile({ ...profile, role: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Account Status</label>
              <div className="flex items-center h-[42px]">
                <Badge tone="positive">
                  <Check className="w-3 h-3" />
                  Active (Demo)
                </Badge>
              </div>
            </div>
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Bio</label>
              <textarea
                value={profile.bio}
                onChange={(e) => setProfile({ ...profile, bio: e.target.value })}
                rows={3}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 transition-colors resize-none"
              />
            </div>
          </div>

          <div className="flex gap-3 mt-6">
            <Button onClick={() => handleSave('Profile')}>Save Changes</Button>
            <Button variant="outline" onClick={() => addToast('info', 'Changes discarded (demo only).')}>
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {tab === 'workspace' && (
        <Card className="p-6 animate-fade-in">
          <div className="flex items-center gap-4 mb-6">
            <div className="w-16 h-16 rounded-2xl bg-navy-100 flex items-center justify-center">
              <Building2 className="w-8 h-8 text-navy-600" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-navy-900">Workspace Settings</h3>
              <p className="text-sm text-navy-400">Configure your workspace preferences</p>
              <Badge tone="neutral" className="mt-1">Demo placeholder data</Badge>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl mb-6">
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Workspace Name</label>
              <input
                type="text"
                value={workspace.name}
                onChange={(e) => setWorkspace({ ...workspace, name: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Timezone</label>
              <select
                value={workspace.timezone}
                onChange={(e) => setWorkspace({ ...workspace, timezone: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 cursor-pointer"
              >
                <option>UTC-08:00 (Pacific Time)</option>
                <option>UTC-05:00 (Eastern Time)</option>
                <option>UTC+00:00 (GMT)</option>
                <option>UTC+01:00 (Central European)</option>
                <option>UTC+09:00 (Japan Standard)</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Language</label>
              <select
                value={workspace.language}
                onChange={(e) => setWorkspace({ ...workspace, language: e.target.value })}
                className="w-full bg-white border border-navy-200 rounded-xl px-3.5 py-2.5 text-sm text-navy-700 outline-none focus:border-accent-400 cursor-pointer"
              >
                <option>English (US)</option>
                <option>English (UK)</option>
                <option>Spanish</option>
                <option>French</option>
                <option>German</option>
                <option>Japanese</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-navy-700 mb-1.5">Plan</label>
              <div className="flex items-center h-[42px]">
                <Badge tone="accent">Pro (Demo Placeholder)</Badge>
              </div>
            </div>
          </div>

          <div className="border-t border-navy-100 pt-4">
            <Toggle
              label="Auto-Moderation (Demo)"
              description="Simulated auto-moderation toggle — no real moderation actions are performed in this demo"
              enabled={workspace.autoModeration}
              onToggle={() => setWorkspace({ ...workspace, autoModeration: !workspace.autoModeration })}
            />
          </div>

          <div className="flex gap-3 mt-6">
            <Button onClick={() => handleSave('Workspace')}>Save Changes</Button>
            <Button variant="outline" onClick={() => addToast('info', 'Changes discarded (demo only).')}>
              Cancel
            </Button>
          </div>
        </Card>
      )}

      {tab === 'notifications' && (
        <div className="space-y-6 animate-fade-in">
          <Card className="p-6">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-navy-100 flex items-center justify-center">
                <Mail className="w-5 h-5 text-navy-600" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-navy-900">Email Notifications</h3>
                <p className="text-sm text-navy-400">Choose what to receive via email</p>
              </div>
            </div>
            <div className="divide-y divide-navy-100 mt-4">
              <Toggle
                label="Spam Alerts"
                description="Get notified when spam comments are detected"
                enabled={notifications.emailSpamAlerts}
                onToggle={() => toggleNotification('emailSpamAlerts')}
              />
              <Toggle
                label="High Toxicity Alerts"
                description="Get notified when highly toxic comments are detected"
                enabled={notifications.emailToxicity}
                onToggle={() => toggleNotification('emailToxicity')}
              />
              <Toggle
                label="Weekly Digest"
                description="Receive a weekly summary of your moderation activity"
                enabled={notifications.emailDigest}
                onToggle={() => toggleNotification('emailDigest')}
              />
            </div>
          </Card>

          <Card className="p-6">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-navy-100 flex items-center justify-center">
                <Smartphone className="w-5 h-5 text-navy-600" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-navy-900">Push Notifications</h3>
                <p className="text-sm text-navy-400">Real-time alerts on your devices</p>
              </div>
            </div>
            <div className="divide-y divide-navy-100 mt-4">
              <Toggle
                label="Spam Alerts"
                description="Instant push when spam is detected"
                enabled={notifications.pushSpamAlerts}
                onToggle={() => toggleNotification('pushSpamAlerts')}
              />
              <Toggle
                label="High Toxicity Alerts"
                description="Instant push for toxic comments"
                enabled={notifications.pushToxicity}
                onToggle={() => toggleNotification('pushToxicity')}
              />
              <Toggle
                label="Daily Digest"
                description="Daily summary push notification"
                enabled={notifications.pushDigest}
                onToggle={() => toggleNotification('pushDigest')}
              />
            </div>
          </Card>

          <Card className="p-6">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-navy-100 flex items-center justify-center">
                <Webhook className="w-5 h-5 text-navy-600" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-navy-900">Webhook Integration</h3>
                <p className="text-sm text-navy-400">Forward moderation events to your endpoint</p>
              </div>
            </div>
            <div className="mt-4">
              <Toggle
                label="Enable Webhook"
                description="Send event payloads to a configured URL (coming soon)"
                enabled={notifications.webhookEnabled}
                onToggle={() => toggleNotification('webhookEnabled')}
              />
            </div>
          </Card>

          <div className="flex gap-3">
            <Button onClick={() => handleSave('Notification')}>Save Preferences</Button>
          </div>
        </div>
      )}

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}
