import type { ReactNode } from 'react';

type Tone = 'neutral' | 'positive' | 'negative' | 'warning' | 'accent' | 'danger';

interface BadgeProps {
  children: ReactNode;
  tone?: Tone;
  className?: string;
}

const TONES: Record<Tone, string> = {
  neutral: 'bg-navy-100 text-navy-600',
  positive: 'bg-emerald-100 text-emerald-700',
  negative: 'bg-red-100 text-red-700',
  warning: 'bg-amber-100 text-amber-700',
  accent: 'bg-accent-100 text-accent-700',
  danger: 'bg-red-600 text-white',
};

export function Badge({ children, tone = 'neutral', className = '' }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
