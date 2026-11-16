import type {
  SampleComment,
  PlatformAccount,
  ActivityItem,
  Platform,
} from '@/types';

export const PLATFORMS: Platform[] = [
  'YouTube',
  'Instagram',
  'Facebook',
  'TikTok',
  'X',
  'LinkedIn',
];

export const PLATFORM_COLORS: Record<Platform, string> = {
  YouTube: 'bg-red-100 text-red-700',
  Instagram: 'bg-pink-100 text-pink-700',
  Facebook: 'bg-blue-100 text-blue-700',
  TikTok: 'bg-gray-900 text-white',
  X: 'bg-gray-800 text-white',
  LinkedIn: 'bg-blue-100 text-blue-800',
};

export const SAMPLE_COMMENTS: SampleComment[] = [
  {
    id: 'c1',
    commenterName: 'Sarah Mitchell',
    commenterAvatar: 'SM',
    platform: 'YouTube',
    text: "This tutorial was incredibly helpful! I've been struggling with this concept for weeks and you explained it so clearly. Thank you!",
    timestamp: '2026-11-13T09:15:00Z',
    sentiment: 'positive',
    moderationStatus: 'approved',
    spamProbability: 2,
    toxicityLevel: 1,
    intent: 'Praise / appreciation',
    severity: 'low',
    confidence: 96,
    analysisReason:
      'The comment contains strong positive language ("incredibly helpful", "thank you"), expresses gratitude, and has no flagged keywords. Low spam probability due to contextual relevance to the video content.',
  },
  {
    id: 'c2',
    commenterName: 'AnonymousUser_8842',
    commenterAvatar: 'AU',
    platform: 'Instagram',
    text: 'CHECK OUT MY PAGE!!! FREE GIVEAWAY!!! Click link in bio for iPhone 15 Pro Max!!! 🚀🚀🚀',
    timestamp: '2026-11-13T08:42:00Z',
    sentiment: 'neutral',
    moderationStatus: 'pending',
    spamProbability: 94,
    toxicityLevel: 5,
    intent: 'Spam / self-promotion',
    severity: 'high',
    confidence: 98,
    analysisReason:
      'All-caps text, excessive exclamation marks, spam keywords ("FREE GIVEAWAY", "click link"), and promotional call-to-action patterns match known spam signatures. High confidence based on multiple overlapping indicators.',
  },
  {
    id: 'c3',
    commenterName: 'James Carter',
    commenterAvatar: 'JC',
    platform: 'X',
    text: 'Honestly this is the worst content I have seen in a long time. Completely useless and a waste of time.',
    timestamp: '2026-11-13T07:30:00Z',
    sentiment: 'negative',
    moderationStatus: 'pending',
    spamProbability: 8,
    toxicityLevel: 72,
    intent: 'Negative feedback / criticism',
    severity: 'high',
    confidence: 91,
    analysisReason:
      'Strong negative sentiment words ("worst", "useless", "waste of time") with high toxicity score. Not spam — the comment is contextually relevant but hostile in tone. Flagged for review due to elevated toxicity.',
  },
  {
    id: 'c4',
    commenterName: 'Emily Rodriguez',
    commenterAvatar: 'ER',
    platform: 'TikTok',
    text: 'Wait how did you do that transition at 0:45?? That was insane! Can you make a tutorial for it?',
    timestamp: '2026-11-13T06:55:00Z',
    sentiment: 'positive',
    moderationStatus: 'approved',
    spamProbability: 1,
    toxicityLevel: 0,
    intent: 'Question / engagement',
    severity: 'low',
    confidence: 94,
    analysisReason:
      'Enthusiastic but positive language, asks a genuine question about the content, references a specific timestamp indicating real engagement. No spam or toxicity indicators present.',
  },
  {
    id: 'c5',
    commenterName: 'CryptoBull2026',
    commenterAvatar: 'CB',
    platform: 'Facebook',
    text: 'Invest in Bitcoin today! I turned $500 into $50,000 in 2 weeks! DM me for the strategy 📈💰',
    timestamp: '2026-11-12T22:10:00Z',
    sentiment: 'neutral',
    moderationStatus: 'hidden',
    spamProbability: 97,
    toxicityLevel: 12,
    intent: 'Financial scam / spam',
    severity: 'high',
    confidence: 99,
    analysisReason:
      'Classic financial scam pattern: unrealistic returns, urgency, call-to-action via DM, money-related emojis. Username contains "crypto" + year pattern commonly associated with throwaway scam accounts. Automatically hidden.',
  },
  {
    id: 'c6',
    commenterName: 'David Kim',
    commenterAvatar: 'DK',
    platform: 'LinkedIn',
    text: 'Great insights on team management. I completely agree with your point about async communication. Would love to hear your thoughts on remote onboarding.',
    timestamp: '2026-11-12T18:20:00Z',
    sentiment: 'positive',
    moderationStatus: 'approved',
    spamProbability: 3,
    toxicityLevel: 0,
    intent: 'Professional engagement',
    severity: 'low',
    confidence: 95,
    analysisReason:
      'Professional tone, references specific content points ("async communication"), adds constructive follow-up question. Platform-appropriate language for LinkedIn. No risk indicators.',
  },
  {
    id: 'c7',
    commenterName: 'angry_troll_99',
    commenterAvatar: 'AT',
    platform: 'YouTube',
    text: 'You are so stupid, why do people even watch your garbage content. Get a real job loser.',
    timestamp: '2026-11-12T16:45:00Z',
    sentiment: 'negative',
    moderationStatus: 'deleted',
    spamProbability: 15,
    toxicityLevel: 89,
    intent: 'Harassment / personal attack',
    severity: 'high',
    confidence: 97,
    analysisReason:
      'Direct personal attacks ("stupid", "garbage", "loser") with high toxicity score. Username pattern suggests a troll account. No spam indicators but severe harassment classified as a violation. Auto-deleted per moderation rules.',
  },
  {
    id: 'c8',
    commenterName: 'Lisa Thompson',
    commenterAvatar: 'LT',
    platform: 'Instagram',
    text: 'Love the aesthetic of this post! The color grading is absolutely stunning. What camera do you use?',
    timestamp: '2026-11-12T14:12:00Z',
    sentiment: 'positive',
    moderationStatus: 'approved',
    spamProbability: 2,
    toxicityLevel: 0,
    intent: 'Praise / question',
    severity: 'low',
    confidence: 93,
    analysisReason:
      'Positive sentiment with genuine compliments about visual content, followed by a relevant question. No risk indicators. High engagement quality.',
  },
  {
    id: 'c9',
    commenterName: 'Mike Johnson',
    commenterAvatar: 'MJ',
    platform: 'TikTok',
    text: 'This is honestly mid. Seen better content from creators with half your followers.',
    timestamp: '2026-11-12T11:30:00Z',
    sentiment: 'negative',
    moderationStatus: 'pending',
    spamProbability: 5,
    toxicityLevel: 35,
    intent: 'Negative comparison / criticism',
    severity: 'medium',
    confidence: 82,
    analysisReason:
      'Negative comparison language ("mid", "seen better") with moderate toxicity. Not spam — contextually relevant but dismissive. Borderline severity; flagged for human review to determine if it crosses community guidelines.',
  },
  {
    id: 'c10',
    commenterName: 'FitnessCoachPro',
    commenterAvatar: 'FC',
    platform: 'Facebook',
    text: 'Want to lose 10kg in 3 days? Try my new supplement! Link in comments! 100% natural! 🔥🔥',
    timestamp: '2026-11-12T09:00:00Z',
    sentiment: 'neutral',
    moderationStatus: 'pending',
    spamProbability: 91,
    toxicityLevel: 8,
    intent: 'Health supplement spam',
    severity: 'high',
    confidence: 96,
    analysisReason:
      'Health scam pattern with unrealistic claims ("10kg in 3 days"), promotional link, and excessive fire emojis. Username appears to be a marketing account. High spam probability with misleading health claims.',
  },
  {
    id: 'c11',
    commenterName: 'Alex Chen',
    commenterAvatar: 'AC',
    platform: 'X',
    text: 'Just shared this with my team. The framework you outlined is exactly what we needed. Bookmarked!',
    timestamp: '2026-11-12T07:15:00Z',
    sentiment: 'positive',
    moderationStatus: 'approved',
    spamProbability: 1,
    toxicityLevel: 0,
    intent: 'Positive feedback / sharing',
    severity: 'low',
    confidence: 92,
    analysisReason:
      'Strong positive signal — user is sharing and bookmarking content. Professional tone. No spam or toxicity. High-value engagement.',
  },
  {
    id: 'c12',
    commenterName: 'random_visitor',
    commenterAvatar: 'RV',
    platform: 'LinkedIn',
    text: 'Interesting perspective, though I disagree with point #3. In my experience, synchronous communication actually builds stronger team bonds.',
    timestamp: '2026-11-11T20:00:00Z',
    sentiment: 'neutral',
    moderationStatus: 'approved',
    spamProbability: 2,
    toxicityLevel: 5,
    intent: 'Constructive disagreement',
    severity: 'low',
    confidence: 88,
    analysisReason:
      'Respectful disagreement with specific reasoning. Neutral sentiment — neither positive nor negative. Professional tone appropriate for platform. Healthy debate, no moderation action needed.',
  },
];

export const SAMPLE_ACCOUNTS: PlatformAccount[] = [
  { platform: 'YouTube', handle: null, connected: false, followers: null },
  { platform: 'Instagram', handle: null, connected: false, followers: null },
  { platform: 'Facebook', handle: null, connected: false, followers: null },
  { platform: 'TikTok', handle: null, connected: false, followers: null },
  { platform: 'X', handle: null, connected: false, followers: null },
  { platform: 'LinkedIn', handle: null, connected: false, followers: null },
];

export const SAMPLE_ACTIVITY: ActivityItem[] = [
  {
    id: 'a1',
    type: 'flagged',
    message: 'Comment flagged for high toxicity on YouTube',
    timestamp: '2026-11-13T09:30:00Z',
    platform: 'YouTube',
  },
  {
    id: 'a2',
    type: 'approved',
    message: '3 comments auto-approved on Instagram',
    timestamp: '2026-11-13T08:15:00Z',
    platform: 'Instagram',
  },
  {
    id: 'a3',
    type: 'hidden',
    message: 'Financial spam comment hidden on Facebook',
    timestamp: '2026-11-12T22:10:00Z',
    platform: 'Facebook',
  },
  {
    id: 'a4',
    type: 'deleted',
    message: 'Harassment comment auto-deleted on YouTube',
    timestamp: '2026-11-12T16:45:00Z',
    platform: 'YouTube',
  },
  {
    id: 'a5',
    type: 'replied',
    message: 'Replied to comment on TikTok',
    timestamp: '2026-11-12T14:00:00Z',
    platform: 'TikTok',
  },
  {
    id: 'a6',
    type: 'flagged',
    message: 'Health supplement spam flagged on Facebook',
    timestamp: '2026-11-12T09:00:00Z',
    platform: 'Facebook',
  },
];

export const DASHBOARD_STATS = {
  totalComments: 12478,
  positiveComments: 8932,
  negativeComments: 1247,
  spamDetected: 1899,
  pendingReview: 402,
};

export const SENTIMENT_BREAKDOWN = [
  { label: 'Positive', value: 71.6, color: 'bg-emerald-500' },
  { label: 'Neutral', value: 18.3, color: 'bg-navy-400' },
  { label: 'Negative', value: 10.1, color: 'bg-red-500' },
];

// Advertised plans. Quotas here are the HONEST beta limits and are kept in sync
// with `ADVERTISED_BETA_LIMITS` in the youtube-sync function config. Nothing is
// advertised as "unlimited", and paid tiers are clearly marked as planned — we
// do not sell capacity we cannot yet serve (no billing is enabled).
export const PRICING_PLANS = [
  {
    name: 'Starter',
    price: '$0',
    period: '/mo',
    description: 'Free during the CommentGuard AI beta',
    features: [
      '1 connected account',
      'Up to 10 videos synced per sync',
      'Up to 200 comments analyzed per day',
      'Automatic sync every 30 minutes',
      'Rule-based spam & toxicity detection (beta)',
      'Manual moderation tools',
    ],
    highlighted: false,
    cta: 'Get Started Free',
  },
  {
    name: 'Pro',
    price: '$29',
    period: '/mo',
    description: 'Planned tier — not available yet',
    features: [
      'Everything in Starter',
      'Additional connected accounts (planned)',
      'Higher daily comment volume (planned)',
      'Genuine AI analysis model (planned)',
      'Automated moderation rules (planned)',
    ],
    highlighted: true,
    cta: 'Join the Waitlist',
  },
  {
    name: 'Business',
    price: '$99',
    period: '/mo',
    description: 'Planned tier — for teams and agencies',
    features: [
      'Everything in Pro',
      'Team collaboration (planned)',
      'API access (planned)',
      'Custom moderation policies (planned)',
      'Dedicated support (planned)',
    ],
    highlighted: false,
    cta: 'Join the Waitlist',
  },
];

export const FEATURES = [
  {
    icon: 'Shield',
    title: 'AI-Powered Moderation',
    description:
      'Automatically detect and filter spam, toxicity, and harassment across all your social platforms in real time.',
  },
  {
    icon: 'MessageSquare',
    title: 'Unified Comment Inbox',
    description:
      'Manage every comment from every platform in one place. Search, filter, and respond without switching tabs.',
  },
  {
    icon: 'Brain',
    title: 'Deep Sentiment Analysis',
    description:
      'Understand the emotional tone of your audience with per-comment sentiment scoring and trend tracking.',
  },
  {
    icon: 'Zap',
    title: 'Automated Rules Engine',
    description:
      'Set custom moderation rules that auto-hide, delete, or flag comments based on toxicity, spam, or keywords.',
  },
  {
    icon: 'BarChart3',
    title: 'Analytics & Insights',
    description:
      'Track engagement health, spam trends, and audience sentiment over time with rich visual dashboards.',
  },
  {
    icon: 'Globe',
    title: 'Multi-Platform Support',
    description:
      'Connect YouTube, Instagram, Facebook, TikTok, X, and LinkedIn — all from a single unified dashboard.',
  },
];
