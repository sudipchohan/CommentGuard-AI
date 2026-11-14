import { ShieldCheck } from 'lucide-react';

export function Logo({
  className = 'w-8 h-8',
  showText = true,
  textClassName = 'text-lg font-bold text-navy-900',
}: {
  className?: string;
  showText?: boolean;
  textClassName?: string;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <div
        className={`flex items-center justify-center rounded-xl bg-gradient-to-br from-accent-500 to-accent-700 ${className}`}
      >
        <ShieldCheck className="w-1/2 h-1/2 text-white" />
      </div>
      {showText && (
        <span className={textClassName}>
          CommentGuard<span className="text-accent-600"> AI</span>
        </span>
      )}
    </div>
  );
}
