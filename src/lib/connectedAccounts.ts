import { supabase } from '@/lib/supabase';
import type { ConnectedAccount, YouTubeChannel, PlatformInfo, Platform } from '@/types';

const DEMO_PLATFORMS: Platform[] = ['Instagram', 'Facebook', 'TikTok', 'X', 'LinkedIn'];

export async function fetchConnectedAccounts(): Promise<{
  data: PlatformInfo[] | null;
  error: string | null;
}> {
  const { data: accounts, error: accountsError } = await supabase
    .from('connected_accounts')
    .select(
      'id, workspace_id, platform, status, channel_handle, channel_id, follower_count, scopes, last_synced_at, connected_at, disconnected_at',
    );

  if (accountsError) {
    console.error('connected_accounts query error:', accountsError);
    return { data: null, error: 'Could not load connected accounts.' };
  }

  const { data: channels, error: channelsError } = await supabase
    .from('youtube_channels')
    .select(
      'id, connected_account_id, youtube_channel_id, title, description, thumbnail_url, subscriber_count, video_count, view_count',
    );

  if (channelsError) {
    console.error('youtube_channels query error:', channelsError);
  }

  const channelByAccountId = new Map<string, YouTubeChannel>();
  for (const ch of channels ?? []) {
    channelByAccountId.set(ch.connected_account_id, ch as YouTubeChannel);
  }

  const accountByPlatform = new Map<Platform, ConnectedAccount>();
  for (const acc of accounts ?? []) {
    accountByPlatform.set(acc.platform, acc as ConnectedAccount);
  }

  const allPlatforms: Platform[] = [
    'YouTube',
    'Instagram',
    'Facebook',
    'TikTok',
    'X',
    'LinkedIn',
  ];

  const result: PlatformInfo[] = allPlatforms.map((platform) => {
    const account = accountByPlatform.get(platform) ?? null;
    const channel = account ? channelByAccountId.get(account.id) ?? null : null;

    let status: PlatformInfo['status'] = 'not_connected';
    if (DEMO_PLATFORMS.includes(platform)) {
      status = 'demo';
    } else if (account?.status === 'connected') {
      status = 'connected';
    }

    return { platform, status, account, channel };
  });

  return { data: result, error: null };
}

export async function initiateYouTubeConnect(): Promise<{
  authUrl: string | null;
  error: string | null;
}> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    return { authUrl: null, error: 'You must be signed in to connect an account.' };
  }

  const origin = encodeURIComponent(window.location.origin);
  const functionUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/youtube-oauth?action=auth&origin=${origin}`;
  const response = await fetch(functionUrl, {
    headers: {
      Authorization: `Bearer ${sessionData.session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
  });

  if (!response.ok) {
    return { authUrl: null, error: 'Could not start the YouTube connection process.' };
  }

  const data = await response.json();
  if (!data.authUrl) {
    return { authUrl: null, error: data.error ?? 'Could not generate authorization URL.' };
  }

  return { authUrl: data.authUrl, error: null };
}

export async function disconnectYouTube(): Promise<{ error: string | null }> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    return { error: 'You must be signed in.' };
  }

  const functionUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/youtube-oauth?action=disconnect`;
  const response = await fetch(functionUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionData.session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
  });

  if (!response.ok) {
    return { error: 'Could not disconnect the YouTube account.' };
  }

  const data = await response.json();
  if (data.error) {
    return { error: data.error };
  }

  return { error: null };
}
