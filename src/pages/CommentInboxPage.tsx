import { useState, useMemo } from 'react';
import type {
  SampleComment,
  Platform,
  Sentiment,
  ModerationStatus,
} from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ToastContainer, useToast } from '@/components/ui/Toast';
import { PlatformIcon } from '@/components/PlatformIcon';
import { SAMPLE_COMMENTS, PLATFORMS } from '@/data/sampleData';
import {
  Search,
  CheckCircle2,
  EyeOff,
  Trash2,
  Reply,
  X,
  Inbox as InboxIcon,
  Info,
  ShieldAlert,
  ArrowLeft,
  BrainCircuit,
} from 'lucide-react';
import type { Page } from '@/types';

const SENTIMENT_TONES: Record<Sentiment, 'positive' | 'neutral' | 'negative'> = {
  positive: 'positive',
  neutral: 'neutral',
  negative: 'negative',
};

const STATUS_TONES: Record<ModerationStatus, 'positive' | 'warning' | 'neutral' | 'danger'> = {
  approved: 'positive',
  pending: 'warning',
  hidden: 'neutral',
  deleted: 'danger',
};

const STATUS_LABELS: Record<ModerationStatus, string> = {
  approved: 'Approved',
  pending: 'Pending Review',
  hidden: 'Hidden',
  deleted: 'Deleted',
};

function formatTimestamp(ts: string): string {
  const date = new Date(ts);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

interface InboxPageProps {
  onNavigate: (page: Page) => void;
}

export function CommentInboxPage({ onNavigate }: InboxPageProps) {
  const [comments, setComments] = useState<SampleComment[]>(SAMPLE_COMMENTS);
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState<Platform | 'all'>('all');
  const [sentimentFilter, setSentimentFilter] = useState<Sentiment | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<ModerationStatus | 'all'>('all');
  const [selectedComment, setSelectedComment] = useState<SampleComment | null>(null);
  const { toasts, addToast, removeToast } = useToast();

  const filtered = useMemo(() => {
    return comments.filter((c) => {
      if (platformFilter !== 'all' && c.platform !== platformFilter) return false;
      if (sentimentFilter !== 'all' && c.sentiment !== sentimentFilter) return false;
      if (statusFilter !== 'all' && c.moderationStatus !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        if (
          !c.text.toLowerCase().includes(q) &&
          !c.commenterName.toLowerCase().includes(q)
        )
          return false;
      }
      return true;
    });
  }, [comments, platformFilter, sentimentFilter, statusFilter, search]);

  const updateStatus = (id: string, status: ModerationStatus, action: string) => {
    setComments((prev) =>
      prev.map((c) => (c.id === id ? { ...c, moderationStatus: status } : c))
    );
    if (selectedComment?.id === id) {
      setSelectedComment((prev) => (prev ? { ...prev, moderationStatus: status } : null));
    }
    addToast('success', `Demo action: Comment "${action}". This is a simulated moderation action on sample data.`);
  };

  const handleReply = (comment: SampleComment) => {
    addToast('info', `Demo action: Reply to ${comment.commenterName}. Real reply functionality will be available once platforms are connected.`);
  };

  const resetFilters = () => {
    setSearch('');
    setPlatformFilter('all');
    setSentimentFilter('all');
    setStatusFilter('all');
  };

  const hasActiveFilters =
    search || platformFilter !== 'all' || sentimentFilter !== 'all' || statusFilter !== 'all';

  // Detail view
  if (selectedComment) {
    const c = selectedComment;
    return (
      <div className="space-y-4 animate-fade-in">
        <button
          onClick={() => setSelectedComment(null)}
          className="flex items-center gap-2 text-sm text-navy-500 hover:text-navy-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Inbox
        </button>

        <Card className="p-6">
          <div className="flex items-start gap-4 mb-5">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-accent-400 to-accent-600 flex items-center justify-center text-white font-semibold flex-shrink-0">
              {c.commenterAvatar}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-semibold text-navy-900">{c.commenterName}</h3>
                <Badge tone="neutral">
                  <PlatformIcon platform={c.platform} className="w-3 h-3" />
                  {c.platform}
                </Badge>
                <Badge tone={STATUS_TONES[c.moderationStatus]}>
                  {STATUS_LABELS[c.moderationStatus]}
                </Badge>
              </div>
              <p className="text-xs text-navy-400 mt-1">{formatTimestamp(c.timestamp)}</p>
            </div>
          </div>

          <div className="bg-navy-50 rounded-xl p-4 mb-5">
            <p className="text-sm text-navy-700 leading-relaxed">{c.text}</p>
          </div>

          {/* AI quick summary */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
            <div className="rounded-xl border border-navy-100 p-3">
              <p className="text-xs text-navy-400 mb-1">Sentiment</p>
              <Badge tone={SENTIMENT_TONES[c.sentiment]}>{c.sentiment}</Badge>
            </div>
            <div className="rounded-xl border border-navy-100 p-3">
              <p className="text-xs text-navy-400 mb-1">Spam Probability</p>
              <p className="text-sm font-semibold text-navy-900">{c.spamProbability}%</p>
            </div>
            <div className="rounded-xl border border-navy-100 p-3">
              <p className="text-xs text-navy-400 mb-1">Toxicity</p>
              <p className="text-sm font-semibold text-navy-900">{c.toxicityLevel}%</p>
            </div>
            <div className="rounded-xl border border-navy-100 p-3">
              <p className="text-xs text-navy-400 mb-1">Confidence</p>
              <p className="text-sm font-semibold text-navy-900">{c.confidence}%</p>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-2 pt-4 border-t border-navy-100">
            <Button
              size="sm"
              variant={c.moderationStatus === 'approved' ? 'outline' : 'primary'}
              onClick={() => updateStatus(c.id, 'approved', 'approved')}
              disabled={c.moderationStatus === 'approved'}
            >
              <CheckCircle2 className="w-4 h-4" />
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => updateStatus(c.id, 'hidden', 'hidden')}
              disabled={c.moderationStatus === 'hidden'}
            >
              <EyeOff className="w-4 h-4" />
              Hide
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => updateStatus(c.id, 'deleted', 'deleted')}
              disabled={c.moderationStatus === 'deleted'}
            >
              <Trash2 className="w-4 h-4" />
              Delete
            </Button>
            <Button size="sm" variant="secondary" onClick={() => handleReply(c)}>
              <Reply className="w-4 h-4" />
              Reply
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => onNavigate('analysis')}
            >
              <BrainCircuit className="w-4 h-4" />
              Full AI Analysis
            </Button>
          </div>
        </Card>

        <ToastContainer toasts={toasts} onClose={removeToast} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Demo notice */}
      <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-accent-50 border border-accent-100 text-accent-700 text-sm">
        <ShieldAlert className="w-4 h-4 flex-shrink-0" />
        Showing sample comments with demo moderation actions. No real comments are being modified.
      </div>

      {/* Filters bar */}
      <Card className="p-4">
        <div className="flex flex-col lg:flex-row gap-3">
          <div className="flex items-center gap-2 bg-navy-50 rounded-xl px-3 py-2 border border-navy-100 flex-1">
            <Search className="w-4 h-4 text-navy-400 flex-shrink-0" />
            <input
              type="text"
              placeholder="Search comments or commenters..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="bg-transparent text-sm text-navy-700 placeholder-navy-400 outline-none w-full"
            />
            {search && (
              <button onClick={() => setSearch('')} className="text-navy-400 hover:text-navy-600">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex gap-2 flex-wrap">
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as Platform | 'all')}
              className="text-sm bg-white border border-navy-200 rounded-xl px-3 py-2 text-navy-700 outline-none focus:border-accent-400 cursor-pointer"
            >
              <option value="all">All Platforms</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>

            <select
              value={sentimentFilter}
              onChange={(e) => setSentimentFilter(e.target.value as Sentiment | 'all')}
              className="text-sm bg-white border border-navy-200 rounded-xl px-3 py-2 text-navy-700 outline-none focus:border-accent-400 cursor-pointer"
            >
              <option value="all">All Sentiment</option>
              <option value="positive">Positive</option>
              <option value="neutral">Neutral</option>
              <option value="negative">Negative</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ModerationStatus | 'all')}
              className="text-sm bg-white border border-navy-200 rounded-xl px-3 py-2 text-navy-700 outline-none focus:border-accent-400 cursor-pointer"
            >
              <option value="all">All Status</option>
              <option value="approved">Approved</option>
              <option value="pending">Pending Review</option>
              <option value="hidden">Hidden</option>
              <option value="deleted">Deleted</option>
            </select>

            {hasActiveFilters && (
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                <X className="w-3.5 h-3.5" />
                Clear
              </Button>
            )}
          </div>
        </div>
      </Card>

      {/* Results count */}
      <div className="flex items-center justify-between px-1">
        <p className="text-sm text-navy-500">
          {filtered.length} {filtered.length === 1 ? 'comment' : 'comments'} found
        </p>
      </div>

      {/* Comment list */}
      {filtered.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            icon={<InboxIcon className="w-7 h-7" />}
            title="No comments match your filters"
            description="Try adjusting your search or filter criteria to see more comments."
            action={
              <Button variant="outline" size="sm" onClick={resetFilters}>
                Clear All Filters
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map((comment) => (
            <Card
              key={comment.id}
              hover
              className="p-4"
              onClick={() => setSelectedComment(comment)}
            >
              <div className="flex items-start gap-4">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent-400 to-accent-600 flex items-center justify-center text-white text-sm font-semibold flex-shrink-0">
                  {comment.commenterAvatar}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className="text-sm font-semibold text-navy-900">{comment.commenterName}</span>
                    <Badge tone="neutral" className="text-xs">
                      <PlatformIcon platform={comment.platform} className="w-3 h-3" />
                      {comment.platform}
                    </Badge>
                    <Badge tone={SENTIMENT_TONES[comment.sentiment]} className="text-xs">
                      {comment.sentiment}
                    </Badge>
                    <Badge tone={STATUS_TONES[comment.moderationStatus]} className="text-xs">
                      {STATUS_LABELS[comment.moderationStatus]}
                    </Badge>
                  </div>
                  <p className="text-sm text-navy-600 line-clamp-2 mb-2">{comment.text}</p>
                  <div className="flex items-center gap-4 text-xs text-navy-400">
                    <span>{formatTimestamp(comment.timestamp)}</span>
                    {comment.spamProbability > 50 && (
                      <span className="flex items-center gap-1 text-amber-600">
                        <ShieldAlert className="w-3 h-3" />
                        Spam: {comment.spamProbability}%
                      </span>
                    )}
                    {comment.toxicityLevel > 50 && (
                      <span className="flex items-center gap-1 text-red-600">
                        <ShieldAlert className="w-3 h-3" />
                        Toxicity: {comment.toxicityLevel}%
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}
