import { useState } from 'react';
import type { Platform, PlatformAccount } from '@/types';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PlatformIcon } from '@/components/PlatformIcon';
import { ToastContainer, useToast } from '@/components/ui/Toast';
import { SAMPLE_ACCOUNTS } from '@/data/sampleData';
import { Link2, Info, CheckCircle2 } from 'lucide-react';

export function ConnectedAccountsPage() {
  const [accounts] = useState<PlatformAccount[]>(SAMPLE_ACCOUNTS);
  const { toasts, addToast, removeToast } = useToast();

  const handleConnect = (platform: Platform) => {
    addToast(
      'info',
      `${platform} account connection requires real platform authorization (OAuth), which will be implemented in a future version. This is a demo.`
    );
  };

  return (
    <div className="space-y-6">
      {/* Info banner */}
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-accent-50 border border-accent-100 text-accent-700 text-sm">
        <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
        <div>
          <p className="font-medium">Platform connections are not yet available.</p>
          <p className="text-accent-600 mt-0.5">
            In a future version, clicking Connect will initiate a secure OAuth authorization flow
            with each platform. No real accounts will be connected in this demo.
          </p>
        </div>
      </div>

      {/* Accounts grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {accounts.map((account) => (
          <Card key={account.platform} className="p-5">
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-navy-50 flex items-center justify-center border border-navy-100">
                  <PlatformIcon platform={account.platform} className="w-6 h-6 text-navy-700" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-navy-900">{account.platform}</h3>
                  <p className="text-xs text-navy-400">
                    {account.connected ? `@${account.handle}` : 'No account linked'}
                  </p>
                </div>
              </div>
              {account.connected ? (
                <Badge tone="positive">
                  <CheckCircle2 className="w-3 h-3" />
                  Connected
                </Badge>
              ) : (
                <Badge tone="neutral">Not Connected</Badge>
              )}
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-navy-100">
              <div className="text-xs text-navy-400">
                {account.connected
                  ? `${account.followers?.toLocaleString() ?? 0} followers`
                  : 'Connect to start moderating'}
              </div>
              <Button
                size="sm"
                variant={account.connected ? 'outline' : 'primary'}
                onClick={() => handleConnect(account.platform)}
                disabled={account.connected}
              >
                <Link2 className="w-3.5 h-3.5" />
                {account.connected ? 'Connected' : 'Connect Account'}
              </Button>
            </div>
          </Card>
        ))}
      </div>

      <ToastContainer toasts={toasts} onClose={removeToast} />
    </div>
  );
}
