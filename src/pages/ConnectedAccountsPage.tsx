import { useState, useEffect, useCallback } from 'react';
import type { PlatformInfo, Platform } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PlatformIcon } from '@/components/PlatformIcon';
import { ToastContainer, useToast } from '@/components/ui/Toast';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  fetchConnectedAccounts,
  initiateYouTubeConnect,
  disconnectYouTube,
} from '@/lib/connectedAccounts';
import { useAuth } from '@/lib/auth';
import { PLATFORMS } from '@/data/sampleData';
import {
  Link2,
  Info,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Youtube,
  ExternalLink,
  Users,
  Video,
  Eye,
} from 'lucide-react';

const ERROR_MESSAGES: Record<string, string> = {
  denied: 'You denied the YouTube connection request. No account was connected.',
  error: 'Google returned an error during the connection process. Please try again.',
  invalid_callback: 'The connection request was missing required information. Please try again.',
  invalid_state:
    'The security token for this connection was invalid. This may be a CSRF attempt — please try again.',
  expired_state:
    'The connection request expired. For security, OAuth state tokens are valid for 10 minutes. Please try again.',
  token_exchange_failed:
    'Could not complete the YouTube connection. The authorization code was rejected by Google.',
  no_channel:
    'No YouTube channel was found for this Google account. Make sure your Google account has a YouTube channel.',
  no_workspace: 'Your workspace could not be found. Please sign out and sign back in.',
};

const DEMO_PLATFORMS: Platform[] = ['Instagram', 'Facebook', 'TikTok', 'X', 'LinkedIn'];

// Sample platform cards rendered in demo mode. Built entirely from local data —
// no Supabase read, no OAuth, no token access.
const SAMPLE_DEMO_PLATFORMS: PlatformInfo[] = PLATFORMS.map((platform) => ({
  platform,
  status: 'demo',
  account: null,
  channel: null,
}));

export function ConnectedAccountsPage() {
  const { demo } = useAuth();
  const [platforms, setPlatforms] = useState<PlatformInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [connectingYouTube, setConnectingYouTube] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<PlatformInfo | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const { toasts, addToast, removeToast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    // Demo mode never touches Supabase — it renders local sample cards only.
    if (demo) {
      setPlatforms(SAMPLE_DEMO_PLATFORMS);
      setLoading(false);
      return;
    }
    const { data, error } = await fetchConnectedAccounts();
    if (error) {
      addToast('error', error);
    } else {
      setPlatforms(data);
    }
    setLoading(false);
  }, [addToast, demo]);

  useEffect(() => {
    load();
  }, [load]);

  // Handle OAuth callback params
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const success = params.get('oauth_success');
    const error = params.get('oauth_error');

    if (success === 'youtube') {
      addToast('success', 'YouTube account connected successfully.');
      load();
    }
    if (error) {
      addToast('error', ERROR_MESSAGES[error] ?? 'An error occurred during the connection process.');
    }

    if (success || error) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, '', cleanUrl);
    }
  }, [addToast, load]);

  const handleConnectYouTube = async () => {
    // Demo mode must never start a real Google OAuth flow.
    if (demo) {
      addToast('info', 'Demo mode: connecting real accounts is disabled.');
      return;
    }
    // Open the popup synchronously (within the click gesture) so the browser
    // does not block it. We navigate the already-opened window directly once we
    // have the URL — no document.write and no injected inline script, both of
    // which are blocked inside sandboxed/embedded previews.
    const popup = window.open('', '_blank', 'width=500,height=650');
    setConnectingYouTube(true);
    const { authUrl, error } = await initiateYouTubeConnect();

    if (error || !authUrl) {
      popup?.close();
      addToast('error', error ?? 'Could not generate the authorization URL.');
      setConnectingYouTube(false);
      return;
    }

    if (popup) {
      popup.location.href = authUrl;
    } else {
      // Popup was blocked by the browser — fall back to a full-page redirect.
      window.location.href = authUrl;
    }
  };

  const handleDisconnect = async () => {
    if (!disconnectTarget) return;
    // Demo mode must never call the real disconnect / token-removal endpoint.
    if (demo) {
      addToast('info', 'Demo mode: disconnecting real accounts is disabled.');
      setDisconnectTarget(null);
      return;
    }
    setDisconnecting(true);
    const { error } = await disconnectYouTube();
    if (error) {
      addToast('error', error);
    } else {
      addToast('success', 'YouTube account disconnected successfully.');
      setDisconnectTarget(null);
      load();
    }
    setDisconnecting(false);
  };

  const youtubePlatform = platforms?.find((p) => p.platform === 'YouTube');

  return (
    <div className="space-y-6">
      {/* Info banner */}
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-navy-50 border border-navy-100 text-navy-700 text-sm">
        <Info className="w-4 h-4 flex-shrink-0 mt-0.5 text-navy-400" />
        <div>
          <p className="font-medium">Manage your social media connections.</p>
          <p className="text-navy-500 mt-0.5">
            Connect your YouTube channel through a secure Google OAuth flow. Other platforms will be
            available once their integrations are built.
          </p>
        </div>
      </div>

      {/* OAuth error / success handled via toasts above */}

      {/* Loading state */}
      {loading && <LoadingSpinner message="Loading connected accounts..." />}

      {/* Error / empty state */}
      {!loading && !platforms && (
        <EmptyState
          icon={<AlertTriangle className="w-7 h-7" />}
          title="Could not load accounts"
          description="There was a problem loading your connected accounts. Please try again."
          action={
            <Button variant="outline" size="sm" onClick={load}>
              Retry
            </Button>
          }
        />
      )}

      {/* Accounts grid */}
      {!loading && platforms && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {platforms.map((info) => (
            <PlatformCard
              key={info.platform}
              info={info}
              demo={demo}
              connectingYouTube={connectingYouTube}
              onConnectYouTube={handleConnectYouTube}
              onDisconnect={() => setDisconnectTarget(info)}
            />
          ))}
        </div>
      )}

      {/* Disconnect confirmation modal */}
      {disconnectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 animate-fade-in px-4">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 animate-slide-up">
            <div className="flex items-start gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center flex-shrink-0">
                <AlertTriangle className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-navy-900">Disconnect YouTube?</h3>
                <p className="text-sm text-navy-500 mt-1">
                  This will revoke authorization for{' '}
                  <span className="font-medium text-navy-700">
                    {disconnectTarget.channel?.title ?? disconnectTarget.account?.channel_handle}
                  </span>{' '}
                  and remove all stored tokens. Comment moderation for this channel will stop. You
                  can reconnect at any time.
                </p>
              </div>
            </div>
            <div className="flex gap-3 justify-end">
              <Button
                variant="outline"
                size="md"
                onClick={() => setDisconnectTarget(null)}
                disabled={disconnecting}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="md"
                onClick={handleDisconnect}
                disabled={disconnecting}
              >
                {disconnecting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Disconnecting...
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4" />
                    Disconnect
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}

interface PlatformCardProps {
  info: PlatformInfo;
  demo: boolean;
  connectingYouTube: boolean;
  onConnectYouTube: () => void;
  onDisconnect: () => void;
}

function PlatformCard({
  info,
  demo,
  connectingYouTube,
  onConnectYouTube,
  onDisconnect,
}: PlatformCardProps) {
  const { platform, status, account, channel } = info;
  const isYouTube = platform === 'YouTube';
  const isDemo = DEMO_PLATFORMS.includes(platform);

  return (
    <Card className="p-5 flex flex-col">
      {/* Header */}
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-navy-50 flex items-center justify-center border border-navy-100">
            <PlatformIcon platform={platform} className="w-6 h-6 text-navy-700" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-navy-900">{platform}</h3>
            {status === 'connected' && account ? (
              <p className="text-xs text-navy-400">{account.channel_handle ?? 'Connected'}</p>
            ) : status === 'demo' ? (
              <p className="text-xs text-navy-400">Not yet available</p>
            ) : (
              <p className="text-xs text-navy-400">No account linked</p>
            )}
          </div>
        </div>
        {status === 'connected' ? (
          <Badge tone="positive">
            <CheckCircle2 className="w-3 h-3" />
            Connected
          </Badge>
        ) : status === 'demo' ? (
          <Badge tone="neutral">
            <Info className="w-3 h-3" />
            Demo
          </Badge>
        ) : (
          <Badge tone="neutral">Not Connected</Badge>
        )}
      </div>

      {/* Body: channel info for connected YouTube */}
      {status === 'connected' && channel && (
        <div className="flex items-center gap-3 py-3 border-y border-navy-100 mb-4">
          {channel.thumbnail_url && (
            <img
              src={channel.thumbnail_url}
              alt={channel.title}
              className="w-10 h-10 rounded-full object-cover border border-navy-100"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-navy-800 truncate">{channel.title}</p>
            <p className="text-xs text-navy-400">Channel ID: {channel.youtube_channel_id}</p>
          </div>
        </div>
      )}

      {/* Stats for connected YouTube */}
      {status === 'connected' && channel && (
        <div className="grid grid-cols-3 gap-2 mb-4">
          <div className="flex flex-col items-center gap-1 py-2 rounded-lg bg-navy-50">
            <Users className="w-3.5 h-3.5 text-navy-400" />
            <span className="text-xs font-semibold text-navy-700">
              {channel.subscriber_count?.toLocaleString() ?? '—'}
            </span>
            <span className="text-[10px] text-navy-400">Subscribers</span>
          </div>
          <div className="flex flex-col items-center gap-1 py-2 rounded-lg bg-navy-50">
            <Video className="w-3.5 h-3.5 text-navy-400" />
            <span className="text-xs font-semibold text-navy-700">
              {channel.video_count?.toLocaleString() ?? '—'}
            </span>
            <span className="text-[10px] text-navy-400">Videos</span>
          </div>
          <div className="flex flex-col items-center gap-1 py-2 rounded-lg bg-navy-50">
            <Eye className="w-3.5 h-3.5 text-navy-400" />
            <span className="text-xs font-semibold text-navy-700">
              {channel.view_count?.toLocaleString() ?? '—'}
            </span>
            <span className="text-[10px] text-navy-400">Views</span>
          </div>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between pt-4 border-t border-navy-100 mt-auto">
        <div className="text-xs text-navy-400">
          {status === 'connected'
            ? `Connected ${account?.connected_at ? formatDate(account.connected_at) : ''}`
            : status === 'demo'
              ? 'Integration coming soon'
              : 'Connect to start moderating'}
        </div>
        {demo ? (
          <Button size="sm" variant="outline" disabled>
            <Link2 className="w-3.5 h-3.5" />
            Demo Account
          </Button>
        ) : isYouTube && status === 'connected' ? (
          <Button size="sm" variant="outline" onClick={onDisconnect}>
            <XCircle className="w-3.5 h-3.5" />
            Disconnect
          </Button>
        ) : isYouTube && status === 'not_connected' ? (
          <Button size="sm" onClick={onConnectYouTube} disabled={connectingYouTube}>
            {connectingYouTube ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Connecting...
              </>
            ) : (
              <>
                <Youtube className="w-3.5 h-3.5" />
                Connect YouTube
              </>
            )}
          </Button>
        ) : isDemo ? (
          <Button size="sm" variant="outline" disabled>
            <Link2 className="w-3.5 h-3.5" />
            Coming Soon
          </Button>
        ) : (
          <Button size="sm" variant="primary" onClick={onConnectYouTube} disabled={connectingYouTube}>
            <Link2 className="w-3.5 h-3.5" />
            Connect Account
          </Button>
        )}
      </div>
    </Card>
  );
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}
