import React, { useState } from 'react';
import {
  BadgeCheck,
  ChevronRight,
  Cloud,
  CloudOff,
  Crown,
  Info,
  LogOut,
  RefreshCw,
  Settings,
  Shield,
  Terminal,
  Trophy,
  Zap,
} from 'lucide-react';
import traderAvatarImg from '../../assets/images/trader_avatar_1797742679258.jpg';
import trophyGrowthImg from '../../assets/images/profile_trophy_growth_1797742679697.jpg';
import { signOutUser } from '../../services/firebaseClient';
import type { SharedViewContext } from './types';

export function ProfileView({ ctx }: { ctx: SharedViewContext }) {
  const {
    user,
    copy,
    language,
    onChangeLanguage,
    marketType,
    onChangeMarketType,
    signalMode,
    onChangeSignalMode,
    mtgEnabled,
    onToggleMtg,
    aiKnowledge,
    perf,
    syncState,
    onRetrySync,
    onOpenConsole,
  } = ctx;

  const [rulesOpen, setRulesOpen] = useState(false);

  const displayName = user.displayName || user.email?.split('@')[0] || 'Trader';

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header matching Reference 4 */}
      <header className="sticky top-0 z-30 -mx-3 sm:-mx-6 px-3 sm:px-6 h-12 sm:h-14 flex items-center justify-between gap-3 bg-[#050912]/90 backdrop-blur-md border-b border-slate-800/70">
        <div className="font-display text-base sm:text-lg font-extrabold text-white">
          {copy.navProfile}
        </div>
        <button
          type="button"
          onClick={() => onChangeLanguage(language === 'en' ? 'bn' : 'en')}
          className="rounded-full border border-slate-700/80 bg-[#0B1220] px-3 py-1 text-xs font-bold text-slate-200 hover:border-[#22D3EE] transition cursor-pointer"
        >
          {language === 'bn' ? 'EN' : 'বাংলা'}
        </button>
      </header>

      {/* Profile Hero Card */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="relative shrink-0">
            <img
              src={traderAvatarImg}
              alt={displayName}
              className="w-16 h-16 rounded-full object-cover border-2 border-[#22D3EE] shadow-[0_0_20px_rgba(34,211,238,0.28)]"
            />
            <span
              aria-hidden="true"
              className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-[#050912] border border-[#F5B82E] flex items-center justify-center text-[#F5B82E]"
            >
              <Crown className="w-3.5 h-3.5" />
            </span>
          </div>

          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <h1 className="font-display text-lg sm:text-xl font-extrabold text-white truncate">
                {displayName}
              </h1>
              <BadgeCheck className="w-4.5 h-4.5 text-[#22D3EE] shrink-0" />
            </div>
            <div className="text-xs font-mono text-slate-400 truncate">{user.email}</div>
            <div className="inline-flex items-center gap-1 text-xs font-semibold text-[#F5B82E]">
              <Crown className="w-3.5 h-3.5" />
              <span>{copy.accountActive}</span>
            </div>
          </div>
        </div>

        {/* Cloud Sync / Account Status Badge */}
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 px-3.5 py-2 text-right">
          {syncState === 'SYNCED' ? (
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#16C784]">
              <Cloud className="w-4 h-4" />
              <span>{copy.cloudSynced}</span>
            </div>
          ) : syncState === 'PERMISSION_DENIED' || syncState === 'ERROR' ? (
            <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
              <CloudOff className="w-4 h-4" />
              <span>{copy.localCache}</span>
              <button
                type="button"
                onClick={onRetrySync}
                className="underline text-[#22D3EE] cursor-pointer"
              >
                {copy.retrySync}
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#22D3EE]">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>Syncing...</span>
            </div>
          )}
          <div className="text-[11px] font-mono text-slate-400 mt-0.5">Firebase Auth</div>
        </div>
      </section>

      {/* 3 Account Performance Stats Strip */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0B1220] p-4 grid grid-cols-3 gap-2 text-center">
        <div>
          <div className="text-[11px] text-slate-400">{copy.kpiTotalSignals}</div>
          <div className="font-mono text-lg sm:text-xl font-extrabold text-white tabular-nums mt-0.5">
            {perf.total}
          </div>
        </div>
        <div className="border-x border-slate-800/90 px-2">
          <div className="text-[11px] text-slate-400">{copy.kpiWinRate}</div>
          <div className="font-mono text-lg sm:text-xl font-extrabold text-[#F5B82E] tabular-nums mt-0.5">
            {perf.winRate}%
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-400">{copy.profitLabel}</div>
          <div
            className={`font-mono text-lg sm:text-xl font-extrabold tabular-nums mt-0.5 ${
              perf.netPnl >= 0 ? 'text-[#16C784]' : 'text-[#EA3943]'
            }`}
          >
            {perf.netPnl >= 0 ? '+' : '-'}${Math.abs(perf.netPnl).toFixed(2)}
          </div>
        </div>
      </section>

      {/* Two-Column Action List + Trophy Growth Card */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_0.9fr] gap-4">
        {/* Settings Menu Card */}
        <section className="rounded-2xl border border-slate-800/90 bg-[#0B1220] divide-y divide-slate-800/70 overflow-hidden">
          {/* Signal Mode Toggle Row */}
          <button
            type="button"
            onClick={() =>
              onChangeSignalMode(
                signalMode === '10m_funnel'
                  ? '1m'
                  : signalMode === '1m'
                  ? 'auto_ai'
                  : '10m_funnel'
              )
            }
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-emerald-500/15 text-[#16C784] flex items-center justify-center shrink-0">
                <Zap className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-semibold text-white truncate">{copy.signalModeRow}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-mono font-bold text-[#16C784]">
                {signalMode === '10m_funnel'
                  ? '10m Funnel'
                  : signalMode === '1m'
                  ? 'Every 1m'
                  : 'Auto AI'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>

          {/* Risk Management (1-Step MTG) */}
          <button
            type="button"
            onClick={onToggleMtg}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-cyan-500/15 text-[#22D3EE] flex items-center justify-center shrink-0">
                <Shield className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-semibold text-white truncate">{copy.riskMgmtRow}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`rounded-full border px-3 py-1 text-xs font-mono font-bold ${
                  mtgEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-[#16C784]'
                    : 'border-slate-700 bg-slate-900 text-slate-400'
                }`}
              >
                {mtgEnabled ? 'MTG ON' : 'Direct Only'}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>

          {/* App Settings: Market Pool + Language */}
          <button
            type="button"
            onClick={() => onChangeMarketType(marketType === 'OTC' ? 'REAL' : 'OTC')}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center shrink-0">
                <Settings className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-semibold text-white truncate">{copy.appSettingsRow}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-mono font-bold text-[#F5B82E]">
                {marketType} · {language.toUpperCase()}
              </span>
              <ChevronRight className="w-4 h-4 text-slate-500" />
            </div>
          </button>

          {/* System Console */}
          <button
            type="button"
            data-testid="profile-open-console-btn"
            onClick={onOpenConsole}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-cyan-500/15 text-[#22D3EE] flex items-center justify-center shrink-0">
                <Terminal className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-semibold text-white truncate">{copy.consoleRow}</span>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
          </button>

          {/* About / Quant Strategy Rules */}
          <button
            type="button"
            onClick={() => setRulesOpen((v) => !v)}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-300 flex items-center justify-center shrink-0">
                <Info className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-semibold text-white truncate">{copy.aboutRulesRow}</span>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-500 shrink-0 transition ${
                rulesOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {rulesOpen && (
            <div className="px-4 py-3 bg-[#070D19] text-xs text-slate-300 space-y-1.5 leading-relaxed">
              <div>• OTC Analysis uses strictly real PyQuotex OHLC candles displayed in UTC+6 Dhaka time.</div>
              <div>• Markets dropping below 77% payout or closing are automatically deselected.</div>
              <div>• 4-candle pattern + strict Hammer/Doji filter + Trendline + S/R + Trap avoidance checked 5s before close.</div>
              <div>
                • AI Knowledge protected across Cloud, Server backup &amp; Local storage: {aiKnowledge.totalVerified} trades ({aiKnowledge.wins}W / {aiKnowledge.losses}L · {aiKnowledge.directWins} direct wins) and {aiKnowledge.learnedRules.length} active rules.
              </div>
            </div>
          )}

          {/* Logout */}
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 hover:bg-rose-950/20 transition cursor-pointer text-left"
          >
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-rose-500/15 text-[#EA3943] flex items-center justify-center shrink-0">
                <LogOut className="w-4.5 h-4.5" />
              </span>
              <span className="text-sm font-bold text-[#EA3943] truncate">{copy.logoutRow}</span>
            </div>
            <ChevronRight className="w-4 h-4 text-rose-400/70 shrink-0" />
          </button>
        </section>

        {/* Trophy Visual Card matching Reference 4 */}
        <section className="relative overflow-hidden rounded-2xl border border-emerald-500/35 bg-[#070D19] p-5 flex flex-col justify-between min-h-[240px]">
          <img
            src={trophyGrowthImg}
            alt=""
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#050912]/90 via-[#050912]/60 to-[#050912]/70"
          />
          <div className="relative z-10 space-y-2">
            <span className="inline-flex items-center gap-1.5 text-amber-400 font-bold text-xs">
              <Trophy className="w-4 h-4" />
              <span>OTC analysis</span>
            </span>
            <p className="font-display text-lg font-extrabold text-white leading-snug max-w-[240px]">
              “{copy.quoteTitle}”
            </p>
          </div>

          <div className="relative z-10 pt-4 mt-4 border-t border-slate-700/60 grid grid-cols-2 gap-3 text-xs font-mono">
            <div>
              <div className="text-[11px] font-sans text-slate-300">{copy.bestMarketLabel}</div>
              <div className="font-bold text-[#16C784] truncate">{perf.bestMarket}</div>
            </div>
            <div>
              <div className="text-[11px] font-sans text-slate-300">{copy.bestStreakLabel}</div>
              <div className="font-bold text-[#F5B82E] tabular-nums">{perf.bestStreak}</div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
