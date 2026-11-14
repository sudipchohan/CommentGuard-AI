import { useState } from 'react';
import type { SampleComment } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PlatformIcon } from '@/components/PlatformIcon';
import { SAMPLE_COMMENTS } from '@/data/sampleData';
import {
  BrainCircuit,
  ShieldAlert,
  Info,
  ThumbsUp,
  ThumbsDown,
  Minus,
  AlertTriangle,
  Gauge,
  Target,
  TrendingUp,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

const SENTIMENT_TONES = {
  positive: 'positive',
  neutral: 'neutral',
  negative: 'negative',
} as const;

const SENTIMENT_ICONS: Record<string, LucideIcon> = {
  positive: ThumbsUp,
  neutral: Minus,
  negative: ThumbsDown,
};

const SEVERITY_TONES = {
  low: 'positive',
  medium: 'warning',
  high: 'danger',
} as const;

function MetricBar({
  label,
  value,
  icon: Icon,
  max = 100,
  unit = '%',
  tone,
}: {
  label: string;
  value: number;
  icon: LucideIcon;
  max?: number;
  unit?: string;
  tone: 'low' | 'medium' | 'high';
}) {
  const percentage = Math.min((value / max) * 100, 100);
  const barColor =
    tone === 'high' ? 'bg-red-500' : tone === 'medium' ? 'bg-amber-500' : 'bg-emerald-500';

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-sm text-navy-600">
          <Icon className="w-4 h-4 text-navy-400" />
          {label}
        </div>
        <span className="text-sm font-semibold text-navy-900">
          {value}
          {unit}
        </span>
      </div>
      <div className="h-2 bg-navy-100 rounded-full overflow-hidden">
        <div
          className={`h-full ${barColor} rounded-full transition-all duration-500`}
          style={{ width: `${percentage}%` }}
        />
      </div>
    </div>
  );
}

function getMetricTone(value: number, thresholds: [number, number]): 'low' | 'medium' | 'high' {
  if (value >= thresholds[1]) return 'high';
  if (value >= thresholds[0]) return 'medium';
  return 'low';
}

export function AIAnalysisPage() {
  const [selectedId, setSelectedId] = useState(SAMPLE_COMMENTS[1].id);
  const selected = SAMPLE_COMMENTS.find((c) => c.id === selectedId) || SAMPLE_COMMENTS[0];
  const SentimentIcon = SENTIMENT_ICONS[selected.sentiment];

  return (
    <div className="space-y-6">
      {/* Disclaimer */}
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-100 text-amber-800 text-sm">
        <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
        <div>
          <p className="font-medium">This is a simulated AI analysis on sample data.</p>
          <p className="text-amber-700 mt-0.5">
            No real AI API is connected. The analysis below is pre-generated to demonstrate what the
            full product will look like. Real AI-powered analysis will be available in a future version.
          </p>
        </div>
      </div>

      {/* Comment selector */}
      <Card className="p-4">
        <p className="text-sm font-medium text-navy-700 mb-3">Select a sample comment to analyze:</p>
        <div className="flex flex-wrap gap-2">
          {SAMPLE_COMMENTS.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className={`px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                c.id === selectedId
                  ? 'bg-accent-600 text-white shadow-sm'
                  : 'bg-navy-50 text-navy-600 hover:bg-navy-100 border border-navy-100'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <PlatformIcon platform={c.platform} className="w-3 h-3" />
                {c.commenterName}
              </span>
            </button>
          ))}
        </div>
      </Card>

      {/* Analysis display */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Comment preview */}
        <Card className="p-5 lg:col-span-1">
          <div className="flex items-center gap-2 mb-4">
            <BrainCircuit className="w-5 h-5 text-accent-600" />
            <h3 className="text-base font-semibold text-navy-900">Comment</h3>
          </div>
          <div className="flex items-start gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-accent-400 to-accent-600 flex items-center justify-center text-white text-sm font-semibold flex-shrink-0">
              {selected.commenterAvatar}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-navy-900">{selected.commenterName}</p>
              <div className="flex items-center gap-1.5 mt-0.5">
                <Badge tone="neutral" className="text-xs">
                  <PlatformIcon platform={selected.platform} className="w-3 h-3" />
                  {selected.platform}
                </Badge>
              </div>
            </div>
          </div>
          <div className="bg-navy-50 rounded-xl p-3.5">
            <p className="text-sm text-navy-700 leading-relaxed">{selected.text}</p>
          </div>
        </Card>

        {/* Analysis metrics */}
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-2">
              <BrainCircuit className="w-5 h-5 text-accent-600" />
              <h3 className="text-base font-semibold text-navy-900">AI Analysis Results</h3>
            </div>
            <Badge tone="accent">Simulated</Badge>
          </div>

          {/* Top metrics grid */}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-6">
            <div className="rounded-xl border border-navy-100 p-4">
              <div className="flex items-center gap-2 mb-2">
                <SentimentIcon className="w-4 h-4 text-navy-400" />
                <span className="text-xs text-navy-400">Sentiment</span>
              </div>
              <Badge tone={SENTIMENT_TONES[selected.sentiment]}>{selected.sentiment}</Badge>
            </div>
            <div className="rounded-xl border border-navy-100 p-4">
              <div className="flex items-center gap-2 mb-2">
                <Target className="w-4 h-4 text-navy-400" />
                <span className="text-xs text-navy-400">Intent</span>
              </div>
              <p className="text-sm font-semibold text-navy-900">{selected.intent}</p>
            </div>
            <div className="rounded-xl border border-navy-100 p-4">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="w-4 h-4 text-navy-400" />
                <span className="text-xs text-navy-400">Severity</span>
              </div>
              <Badge tone={SEVERITY_TONES[selected.severity]}>{selected.severity}</Badge>
            </div>
          </div>

          {/* Metric bars */}
          <div className="space-y-4">
            <MetricBar
              label="Spam Probability"
              value={selected.spamProbability}
              icon={ShieldAlert}
              tone={getMetricTone(selected.spamProbability, [30, 70])}
            />
            <MetricBar
              label="Toxicity Level"
              value={selected.toxicityLevel}
              icon={AlertTriangle}
              tone={getMetricTone(selected.toxicityLevel, [25, 60])}
            />
            <MetricBar
              label="Confidence Score"
              value={selected.confidence}
              icon={Gauge}
              tone={getMetricTone(100 - selected.confidence, [10, 25])}
            />
          </div>

          {/* Explanation */}
          <div className="mt-6 pt-5 border-t border-navy-100">
            <div className="flex items-center gap-2 mb-2">
              <Info className="w-4 h-4 text-accent-600" />
              <h4 className="text-sm font-semibold text-navy-900">Why this comment received its analysis</h4>
            </div>
            <p className="text-sm text-navy-600 leading-relaxed">{selected.analysisReason}</p>
          </div>

          {/* Moderation recommendation */}
          <div className="mt-4 p-4 rounded-xl bg-navy-50 border border-navy-100">
            <div className="flex items-center gap-2 mb-1">
              <TrendingUp className="w-4 h-4 text-accent-600" />
              <span className="text-sm font-semibold text-navy-900">Recommended Action</span>
            </div>
            <p className="text-sm text-navy-600">
              {selected.spamProbability > 70
                ? 'Auto-hide or delete — high spam probability detected.'
                : selected.toxicityLevel > 60
                  ? 'Flag for human review — elevated toxicity with potential community guideline violation.'
                  : selected.severity === 'medium'
                    ? 'Review manually — borderline content that may require contextual judgment.'
                    : 'Auto-approve — low risk comment with positive or neutral indicators.'}
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
