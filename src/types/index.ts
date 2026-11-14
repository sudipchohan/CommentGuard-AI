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
