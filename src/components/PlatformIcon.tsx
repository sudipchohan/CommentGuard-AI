import type { Platform } from '@/types';
import {
  Youtube,
  Instagram,
  Facebook,
  Linkedin,
  Twitter,
  Music2,
  type LucideIcon,
} from 'lucide-react';

export const PLATFORM_ICONS: Record<Platform, LucideIcon> = {
  YouTube: Youtube,
  Instagram: Instagram,
  Facebook: Facebook,
  TikTok: Music2,
  X: Twitter,
  LinkedIn: Linkedin,
};

export function PlatformIcon({
  platform,
  className = 'w-5 h-5',
}: {
  platform: Platform;
  className?: string;
}) {
  const Icon = PLATFORM_ICONS[platform];
  return <Icon className={className} />;
}
