import { Loader2 } from 'lucide-react';

export function LoadingSpinner({ message = 'Loading...' }: { message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-3">
      <Loader2 className="w-8 h-8 text-accent-500 animate-spin" />
      <p className="text-sm text-navy-500">{message}</p>
    </div>
  );
}
