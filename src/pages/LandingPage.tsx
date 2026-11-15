import type { Page } from '@/types';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { FEATURES, PRICING_PLANS } from '@/data/sampleData';
import { PlatformIcon } from '@/components/PlatformIcon';
import { PLATFORMS } from '@/data/sampleData';
import {
  ShieldCheck,
  ArrowRight,
  Play,
  Check,
  Menu,
  X,
  Github,
  Twitter,
  Linkedin,
  Sparkles,
  MessageSquare,
  Brain,
  Zap,
  BarChart3,
  Globe,
} from 'lucide-react';
import { useState } from 'react';
import type { LucideIcon } from 'lucide-react';

const ICON_MAP: Record<string, LucideIcon> = {
  Shield: ShieldCheck,
  MessageSquare: MessageSquare,
  Brain: Brain,
  Zap: Zap,
  BarChart3: BarChart3,
  Globe: Globe,
};

interface LandingPageProps {
  onNavigate: (page: Page) => void;
  onEnterDemo: () => void;
}

export function LandingPage({ onNavigate, onEnterDemo }: LandingPageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <div className="min-h-screen bg-white">
      {/* Nav */}
      <nav className="sticky top-0 z-50 bg-white/80 backdrop-blur-md border-b border-navy-100">
        <div className="max-w-7xl mx-auto px-4 lg:px-6 h-16 flex items-center justify-between">
          <Logo />
          <div className="hidden md:flex items-center gap-8">
            <a href="#features" className="text-sm font-medium text-navy-600 hover:text-navy-900 transition-colors">
              Features
            </a>
            <a href="#platforms" className="text-sm font-medium text-navy-600 hover:text-navy-900 transition-colors">
              Platforms
            </a>
            <a href="#pricing" className="text-sm font-medium text-navy-600 hover:text-navy-900 transition-colors">
              Pricing
            </a>
            <Button variant="ghost" size="sm" onClick={() => onNavigate('auth')}>
              Sign In
            </Button>
            <Button size="sm" onClick={() => onNavigate('auth')}>
              Get Started
            </Button>
          </div>
          <button
            className="md:hidden p-2 rounded-lg text-navy-600 hover:bg-navy-100"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-navy-100 bg-white px-4 py-4 space-y-3 animate-fade-in">
            <a href="#features" className="block text-sm font-medium text-navy-600" onClick={() => setMobileMenuOpen(false)}>
              Features
            </a>
            <a href="#platforms" className="block text-sm font-medium text-navy-600" onClick={() => setMobileMenuOpen(false)}>
              Platforms
            </a>
            <a href="#pricing" className="block text-sm font-medium text-navy-600" onClick={() => setMobileMenuOpen(false)}>
              Pricing
            </a>
            <Button size="sm" className="w-full" onClick={() => { setMobileMenuOpen(false); onNavigate('auth'); }}>
              Get Started
            </Button>
          </div>
        )}
      </nav>

      {/* Hero */}
      <section className="relative overflow-hidden bg-navy-950 text-white">
        <div className="absolute inset-0 bg-gradient-to-br from-navy-950 via-navy-900 to-accent-950/40" />
        <div
          className="absolute inset-0 opacity-30"
          style={{
            backgroundImage:
              'radial-gradient(circle at 25% 50%, rgba(139, 92, 246, 0.15) 0%, transparent 50%), radial-gradient(circle at 75% 50%, rgba(30, 42, 68, 0.3) 0%, transparent 50%)',
          }}
        />
        <div className="relative max-w-7xl mx-auto px-4 lg:px-6 py-20 lg:py-28">
          <div className="max-w-3xl">
            <Badge tone="accent" className="bg-accent-500/20 text-accent-300 border border-accent-500/30 mb-6">
              <Sparkles className="w-3.5 h-3.5" />
              AI-Powered Comment Moderation
            </Badge>
            <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold leading-tight tracking-tight mb-6">
              Take Control of Every Comment.
            </h1>
            <p className="text-lg md:text-xl text-navy-200 leading-relaxed mb-8 max-w-2xl">
              CommentGuard AI uses advanced artificial intelligence to automatically detect spam,
              toxicity, and harassment across all your social media platforms — so you can focus on
              creating great content, not moderating comments.
            </p>
            <div className="flex flex-col sm:flex-row gap-4">
              <Button
                size="lg"
                className="bg-accent-600 hover:bg-accent-700"
                onClick={() => onNavigate('auth')}
              >
                Get Started Free
                <ArrowRight className="w-4 h-4" />
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="bg-white/10 border-white/20 text-white hover:bg-white/20"
                onClick={onEnterDemo}
              >
                <Play className="w-4 h-4" />
                View Demo
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 mt-12 text-sm text-navy-300">
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-400" />
                No credit card required
              </div>
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-400" />
                6 platforms supported
              </div>
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-400" />
                Free forever plan
              </div>
            </div>
          </div>
        </div>

        {/* Hero stats bar */}
        <div className="relative border-t border-navy-800/50">
          <div className="max-w-7xl mx-auto px-4 lg:px-6 py-8 grid grid-cols-2 md:grid-cols-4 gap-6">
            {[
              { label: 'Comments Analyzed', value: '12M+' },
              { label: 'Spam Detected', value: '1.9M+' },
              { label: 'Avg. Response Time', value: '<2s' },
              { label: 'Platforms Supported', value: '6' },
            ].map((stat) => (
              <div key={stat.label}>
                <p className="text-2xl md:text-3xl font-bold text-white">{stat.value}</p>
                <p className="text-sm text-navy-400 mt-1">{stat.label}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="py-20 lg:py-28 bg-navy-50">
        <div className="max-w-7xl mx-auto px-4 lg:px-6">
          <div className="text-center max-w-2xl mx-auto mb-14">
            <Badge tone="accent" className="mb-4">Features</Badge>
            <h2 className="text-3xl md:text-4xl font-bold text-navy-900 mb-4">
              Everything you need to manage comments
            </h2>
            <p className="text-lg text-navy-500">
              Powerful AI tools that help you keep your community safe and engaged.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {FEATURES.map((feature) => {
              const Icon = ICON_MAP[feature.icon] || ShieldCheck;
              return (
                <Card key={feature.title} hover className="p-6">
                  <div className="w-12 h-12 rounded-xl bg-accent-100 flex items-center justify-center mb-4">
                    <Icon className="w-6 h-6 text-accent-600" />
                  </div>
                  <h3 className="text-lg font-semibold text-navy-900 mb-2">{feature.title}</h3>
                  <p className="text-sm text-navy-500 leading-relaxed">{feature.description}</p>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* Platforms */}
      <section id="platforms" className="py-20 lg:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 lg:px-6">
          <div className="text-center max-w-2xl mx-auto mb-14">
            <Badge tone="accent" className="mb-4">Platforms</Badge>
            <h2 className="text-3xl md:text-4xl font-bold text-navy-900 mb-4">
              All your platforms, one dashboard
            </h2>
            <p className="text-lg text-navy-500">
              Connect your accounts and manage comments from every platform in one place.
            </p>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            {PLATFORMS.map((platform) => (
              <div
                key={platform}
                className="flex flex-col items-center gap-3 p-6 rounded-2xl border border-navy-100 bg-white hover:border-accent-200 hover:shadow-md transition-all duration-200"
              >
                <div className="w-14 h-14 rounded-2xl bg-navy-50 flex items-center justify-center">
                  <PlatformIcon platform={platform} className="w-7 h-7 text-navy-700" />
                </div>
                <span className="text-sm font-medium text-navy-700">{platform}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="py-20 lg:py-28 bg-navy-50">
        <div className="max-w-7xl mx-auto px-4 lg:px-6">
          <div className="text-center max-w-2xl mx-auto mb-14">
            <Badge tone="accent" className="mb-4">Pricing</Badge>
            <h2 className="text-3xl md:text-4xl font-bold text-navy-900 mb-4">
              Simple, transparent pricing
            </h2>
            <p className="text-lg text-navy-500">
              Choose the plan that fits your needs. Upgrade anytime.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
            {PRICING_PLANS.map((plan) => (
              <Card
                key={plan.name}
                className={`p-7 relative ${plan.highlighted ? 'border-accent-300 ring-2 ring-accent-500/20' : ''}`}
              >
                {plan.highlighted && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                    <Badge tone="accent" className="bg-accent-600 text-white shadow-md">
                      Most Popular
                    </Badge>
                  </div>
                )}
                <h3 className="text-xl font-bold text-navy-900">{plan.name}</h3>
                <p className="text-sm text-navy-500 mt-1 mb-4">{plan.description}</p>
                <div className="flex items-baseline gap-1 mb-6">
                  <span className="text-4xl font-bold text-navy-900">{plan.price}</span>
                  <span className="text-sm text-navy-400">{plan.period}</span>
                </div>
                <Button
                  variant={plan.highlighted ? 'primary' : 'outline'}
                  className="w-full"
                  onClick={() => onNavigate('auth')}
                >
                  {plan.cta}
                </Button>
                <ul className="mt-6 space-y-3">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5 text-sm text-navy-600">
                      <Check className="w-4 h-4 text-accent-600 flex-shrink-0 mt-0.5" />
                      {feat}
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
          <p className="text-center text-xs text-navy-400 mt-8">
            Pricing plans shown are placeholders and not yet available for purchase.
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="py-20 bg-navy-950 text-white relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-accent-900/30 to-navy-950" />
        <div className="relative max-w-3xl mx-auto px-4 lg:px-6 text-center">
          <h2 className="text-3xl md:text-4xl font-bold mb-4">
            Ready to take control of your comments?
          </h2>
          <p className="text-lg text-navy-200 mb-8">
            Join thousands of creators who trust CommentGuard AI to keep their communities safe.
          </p>
          <Button
            size="lg"
            className="bg-accent-600 hover:bg-accent-700"
            onClick={() => onNavigate('auth')}
          >
            Get Started Free
            <ArrowRight className="w-4 h-4" />
          </Button>
        </div>
      </section>

      {/* Footer */}
      <footer className="bg-navy-950 text-navy-300 border-t border-navy-800">
        <div className="max-w-7xl mx-auto px-4 lg:px-6 py-12">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-8">
            <div className="col-span-2 md:col-span-1">
              <Logo className="w-8 h-8" textClassName="text-lg font-bold text-white" />
              <p className="text-sm text-navy-400 mt-3 max-w-xs">
                AI-powered comment management for creators and businesses.
              </p>
              <div className="flex items-center gap-3 mt-4">
                <a href="#" className="w-9 h-9 rounded-lg bg-navy-800 flex items-center justify-center hover:bg-navy-700 transition-colors">
                  <Twitter className="w-4 h-4" />
                </a>
                <a href="#" className="w-9 h-9 rounded-lg bg-navy-800 flex items-center justify-center hover:bg-navy-700 transition-colors">
                  <Linkedin className="w-4 h-4" />
                </a>
                <a href="#" className="w-9 h-9 rounded-lg bg-navy-800 flex items-center justify-center hover:bg-navy-700 transition-colors">
                  <Github className="w-4 h-4" />
                </a>
              </div>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-white mb-3">Product</h4>
              <ul className="space-y-2 text-sm">
                <li><a href="#features" className="hover:text-white transition-colors">Features</a></li>
                <li><a href="#pricing" className="hover:text-white transition-colors">Pricing</a></li>
                <li><button onClick={() => onNavigate('auth')} className="hover:text-white transition-colors">Dashboard</button></li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-white mb-3">Company</h4>
              <ul className="space-y-2 text-sm">
                <li><a href="#" className="hover:text-white transition-colors">About</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Blog</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Careers</a></li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-white mb-3">Legal</h4>
              <ul className="space-y-2 text-sm">
                <li><a href="#" className="hover:text-white transition-colors">Privacy Policy</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Terms of Service</a></li>
                <li><a href="#" className="hover:text-white transition-colors">Cookie Policy</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-navy-800 mt-10 pt-6 flex flex-col md:flex-row items-center justify-between gap-3">
            <p className="text-xs text-navy-400">© 2026 CommentGuard AI. All rights reserved.</p>
            <p className="text-xs text-navy-500">Demo product — not yet available for production use.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
