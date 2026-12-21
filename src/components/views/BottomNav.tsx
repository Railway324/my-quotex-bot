import React from 'react';
import { Brain, Clock, Home, User, Zap } from 'lucide-react';
import type { AppCopy } from '../../i18n/translations';
import type { AppTab } from './types';

interface BottomNavProps {
  activeTab: AppTab;
  onChangeTab: (tab: AppTab) => void;
  copy: AppCopy;
  hasActiveSignal: boolean;
}

export function BottomNav({ activeTab, onChangeTab, copy, hasActiveSignal }: BottomNavProps) {
  const items: Array<{ id: AppTab; label: string; Icon: React.FC<{ className?: string }> }> = [
    { id: 'dashboard', label: copy.navDashboard, Icon: Home },
    { id: 'signals', label: copy.navSignals, Icon: Zap },
    { id: 'ai', label: copy.navAiLab, Icon: Brain },
    { id: 'history', label: copy.navHistory, Icon: Clock },
    { id: 'profile', label: copy.navProfile, Icon: User },
  ];

  return (
    <nav
      aria-label="Primary Navigation"
      className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-800/90 bg-[#080E1C]/95 backdrop-blur-md"
    >
      <div className="max-w-4xl mx-auto grid grid-cols-5 h-[58px] px-1">
        {items.map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              data-testid={`nav-tab-${id}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onChangeTab(id)}
              className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition cursor-pointer ${
                active ? 'text-[#16C784]' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 w-10 h-[2.5px] rounded-b-full bg-gradient-to-r from-[#22D3EE] to-[#16C784]"
                />
              )}
              <span className="relative inline-flex items-center justify-center">
                <Icon className="w-5 h-5" />
                {id === 'signals' && hasActiveSignal && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-1.5 w-2 h-2 rounded-full bg-[#16C784]"
                  />
                )}
              </span>
              <span className="text-[11px] font-semibold tracking-tight whitespace-nowrap">
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
