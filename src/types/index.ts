export type Platform =
  | 'YouTube'
  | 'Instagram'
  | 'Facebook'
  | 'TikTok'
  | 'X'
  | 'LinkedIn';

export type Sentiment = 'positive' | 'neutral' | 'negative';

export type ModerationStatus = 'approved' | 'pending' | 'hidden' | 'deleted';

export interface SampleComment {
  id: string;
  commenterName: string;
  commenterAvatar: string;
  platform: Platform;
  text: string;
  timestamp: string;
  sentiment: Sentiment;
  moderationStatus: ModerationStatus;
  spamProbability: number;
  toxicityLevel: number;
  intent: string;
  severity: 'low' | 'medium' | 'high';
  confidence: number;
  analysisReason: string;
}

export interface PlatformAccount {
  platform: Platform;
  handle: string | null;
  connected: boolean;
  followers: number | null;
}

export interface ActivityItem {
  id: string;
  type: 'approved' | 'hidden' | 'deleted' | 'flagged' | 'connected' | 'replied';
  message: string;
  timestamp: string;
  platform: Platform;
}

export type Page =
  | 'landing'
  | 'auth'
  | 'dashboard'
  | 'accounts'
  | 'inbox'
  | 'analysis'
  | 'settings';

export interface ConnectedAccount {
  id: string;
  workspace_id: string;
  platform: Platform;
  status: 'connected' | 'not_connected' | 'demo';
  channel_handle: string | null;
  channel_id: string | null;
  follower_count: number | null;
  scopes: string[] | null;
  last_synced_at: string | null;
  connected_at: string | null;
  disconnected_at: string | null;
}

export interface YouTubeChannel {
  id: string;
  connected_account_id: string;
  youtube_channel_id: string;
  title: string;
  description: string | null;
  thumbnail_url: string | null;
  subscriber_count: number | null;
  video_count: number | null;
  view_count: number | null;
}

export type PlatformStatus = 'connected' | 'not_connected' | 'demo';

export interface PlatformInfo {
  platform: Platform;
  status: PlatformStatus;
  account: ConnectedAccount | null;
  channel: YouTubeChannel | null;
}
