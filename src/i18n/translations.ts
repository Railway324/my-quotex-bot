import type { AppLanguage } from '../services/firebaseClient';

export interface AppCopy {
  brandName: string;
  brandSubtitle: string;
  navDashboard: string;
  navSignals: string;
  navHistory: string;
  navProfile: string;
  heroTitleLine1: string;
  heroTitleLine2: string;
  heroSubtitle: string;
  kpiWinRate: string;
  kpiTotalSignals: string;
  kpiTotalProfit: string;
  kpiActiveMarket: string;
  liveMarketTitle: string;
  liveMarketSubtitle: string;
  analyzing: string;
  feedReady: string;
  feedOffline: string;
  autoSniperBadge: string;
  autoSniperTitle: string;
  autoSniperMeta: string;
  viewDetails: string;
  selectMarkets: string;
  selectMarketsHint: string;
  searchPair: string;
  top8: string;
  selectAll: string;
  clear: string;
  signalEngine: string;
  signalEngineSub: string;
  liveBadge: string;
  offlineBadge: string;
  livePriceLabel: string;
  superSignal: string;
  buyLabel: string;
  sellLabel: string;
  confidenceLabel: string;
  expiryTimeLabel: string;
  oneMinLabel: string;
  analysisSummary: string;
  expandQuant: string;
  hideQuant: string;
  modeEvery1m: string;
  modeEvery1mDesc: string;
  modeAutoAi: string;
  modeAutoAiDesc: string;
  mtgLabel: string;
  startAiSignal: string;
  stopAiSignal: string;
  readyForNextSignal: string;
  selectedMarketsScanning: string;
  preEntryLabel: string;
  signalActiveLabel: string;
  mtgActiveLabel: string;
  checkingResultLabel: string;
  analysisPausedBadge: string;
  analysisPausedHint: string;
  resultArrivedResuming: string;
  pausedShort: string;
  aiKnowledgeTitle: string;
  minPayoutBadge: string;
  signalHistory: string;
  signalHistorySub: string;
  filterAll: string;
  filterToday: string;
  filter7d: string;
  filter30d: string;
  totalWins: string;
  totalLoss: string;
  winRateLabel: string;
  profitLabel: string;
  resultLabel: string;
  winText: string;
  mtgWinText: string;
  lossText: string;
  drawText: string;
  pendingText: string;
  emptyHistory: string;
  clearHistory: string;
  cloudSynced: string;
  localCache: string;
  retrySync: string;
  accountActive: string;
  signalModeRow: string;
  riskMgmtRow: string;
  appSettingsRow: string;
  consoleRow: string;
  aboutRulesRow: string;
  logoutRow: string;
  quoteTitle: string;
  bestMarketLabel: string;
  bestStreakLabel: string;
  balanceLabel: string;
  addFundsLabel: string;
  targetProfitLabel: string;
  remainingTargetLabel: string;
  stopLossLabel: string;
  remainingSlLabel: string;
  aiStakeLabel: string;
  sessionPnlLabel: string;
  targetReachedBanner: string;
  stopLossReachedBanner: string;
  insufficientBalanceBanner: string;
  whyLostLabel: string;
  whatWouldPreventLabel: string;
  whatToFixLabel: string;
  cooldown15mLabel: string;
}

const EN_COPY: AppCopy = {
  brandName: 'OTC analysis',
  brandSubtitle: 'QUOTEX AI SIGNAL ENGINE',
  navDashboard: 'Dashboard',
  navSignals: 'Signals',
  navHistory: 'History',
  navProfile: 'Profile',
  heroTitleLine1: 'Smarter Analysis',
  heroTitleLine2: 'Higher Accuracy!',
  heroSubtitle: 'Live Chart Data · Self-Learning AI Knowledge',
  kpiWinRate: 'Win Rate',
  kpiTotalSignals: 'Total Signals',
  kpiTotalProfit: 'Total Profit',
  kpiActiveMarket: 'Active Market',
  liveMarketTitle: 'Live Market Analysis',
  liveMarketSubtitle: 'Real-Time · 1m Chart Feed',
  analyzing: 'Analyzing...',
  feedReady: 'Live Ready',
  feedOffline: 'Offline',
  autoSniperBadge: 'Auto High-Accuracy',
  autoSniperTitle: 'Super Sniper',
  autoSniperMeta: '1s Feed · Every 1m · Auto AI · AI Knowledge',
  viewDetails: 'View Details →',
  selectMarkets: 'Select Markets',
  selectMarketsHint: 'Only ≥77% payout markets stay selected (<77% auto-removed) · Tap name for chart',
  searchPair: 'Search pair...',
  top8: 'Top 8',
  selectAll: 'Select All',
  clear: 'Clear',
  signalEngine: 'Signal Engine',
  signalEngineSub: 'Live AI Analysis for Quotex (UTC+6 Dhaka)',
  liveBadge: 'Live',
  offlineBadge: 'Paused',
  livePriceLabel: 'Live Price:',
  superSignal: 'SUPER SIGNAL',
  buyLabel: 'BUY',
  sellLabel: 'SELL',
  confidenceLabel: 'Confidence',
  expiryTimeLabel: 'Expiry Time',
  oneMinLabel: '1 min',
  analysisSummary: 'Analysis Summary',
  expandQuant: 'Tap to inspect',
  hideQuant: 'Hide',
  modeEvery1m: 'Every 1 Min',
  modeEvery1mDesc: '1 signal per min after prior closes',
  modeAutoAi: 'Auto AI',
  modeAutoAiDesc: 'Continuous scan · fires on clean setup',
  mtgLabel: '1-Step MTG',
  startAiSignal: 'Start Ai auto Signal',
  stopAiSignal: 'Stop Ai auto Signal',
  readyForNextSignal: 'Waiting for 5-sec pre-entry window',
  selectedMarketsScanning: 'Selected Markets',
  preEntryLabel: 'PRE-ENTRY',
  signalActiveLabel: 'SIGNAL ACTIVE',
  mtgActiveLabel: 'MTG STEP 1 ACTIVE',
  checkingResultLabel: 'Checking result...',
  analysisPausedBadge: 'Signal Active · Paused',
  analysisPausedHint: 'Analysis stopped until this signal finishes and its result arrives',
  resultArrivedResuming: 'Result settled · Resuming AI analysis for next signal...',
  pausedShort: 'Paused',
  aiKnowledgeTitle: 'Self-Learning AI Knowledge',
  minPayoutBadge: '<77%',
  signalHistory: 'Signal History',
  signalHistorySub: 'Your Past Signals & Verified Chart Outcomes',
  filterAll: 'All Time',
  filterToday: 'Today',
  filter7d: 'Last 7 Days',
  filter30d: 'Last 30 Days',
  totalWins: 'Total Wins',
  totalLoss: 'Total Loss',
  winRateLabel: 'Win Rate',
  profitLabel: 'Profit',
  resultLabel: 'Result',
  winText: 'Win',
  mtgWinText: 'MTG Win',
  lossText: 'Loss',
  drawText: 'Draw',
  pendingText: 'Pending',
  emptyHistory: 'No signals recorded in this range yet. Start Ai auto Signal in the Signals tab.',
  clearHistory: 'Clear',
  cloudSynced: 'Cloud Synced',
  localCache: 'Local Cache',
  retrySync: 'Retry Sync',
  accountActive: 'Verified Trader',
  signalModeRow: 'Signal Strategy Mode',
  riskMgmtRow: 'Risk Management (MTG)',
  appSettingsRow: 'Market Feed & Language',
  consoleRow: 'PyQuotex System Console',
  aboutRulesRow: 'AI Engine & Trap Filter Rules',
  logoutRow: 'Logout',
  quoteTitle: 'Trade with Discipline, Powered by Live Data',
  bestMarketLabel: 'Best Pair',
  bestStreakLabel: 'Best Streak',
  balanceLabel: 'Balance',
  addFundsLabel: '+ Add',
  targetProfitLabel: 'Target (TP)',
  remainingTargetLabel: 'Left TP',
  stopLossLabel: 'Stop Loss (SL)',
  remainingSlLabel: 'SL Safe',
  aiStakeLabel: 'AI Stake',
  sessionPnlLabel: 'Session',
  targetReachedBanner: 'Target Profit completed! Auto signals stopped to lock your profit.',
  stopLossReachedBanner: 'Stop Loss limit reached! Auto signals stopped to protect capital.',
  insufficientBalanceBanner: 'Balance below $1.00 minimum per signal. Add funds to continue.',
  whyLostLabel: 'Why Lost',
  whatWouldPreventLabel: 'Preventable By',
  whatToFixLabel: 'What To Fix',
  cooldown15mLabel: '15m Cooldown',
};

const BN_COPY: AppCopy = {
  brandName: 'OTC analysis',
  brandSubtitle: 'কোটেক্স এআই সিগন্যাল ইঞ্জিন',
  navDashboard: 'ড্যাশবোর্ড',
  navSignals: 'সিগন্যাল',
  navHistory: 'হিস্ট্রি',
  navProfile: 'প্রোফাইল',
  heroTitleLine1: 'স্মার্ট অ্যানালাইসিস',
  heroTitleLine2: 'সঠিক অ্যাকুরেসি!',
  heroSubtitle: 'রিয়েল চার্ট ডেটা · সেলফ-লার্নিং এআই নলেজ',
  kpiWinRate: 'উইন রেট',
  kpiTotalSignals: 'মোট সিগন্যাল',
  kpiTotalProfit: 'মোট প্রফিট',
  kpiActiveMarket: 'সক্রিয় মার্কেট',
  liveMarketTitle: 'লাইভ মার্কেট অ্যানালাইসিস',
  liveMarketSubtitle: 'রিয়েল-টাইম · ১ মিনিট চার্ট ফিড',
  analyzing: 'অ্যানালাইসিস চলছে...',
  feedReady: 'লাইভ প্রস্তুত',
  feedOffline: 'অফলাইন',
  autoSniperBadge: 'অটো হাই-অ্যাকুরেসি',
  autoSniperTitle: 'সুপার স্নাইপার',
  autoSniperMeta: '১সেঃ ফিড · ১মি · অটো AI · AI নলেজ',
  viewDetails: 'বিস্তারিত দেখুন →',
  selectMarkets: 'মার্কেট নির্বাচন',
  selectMarketsHint: '৭৭%+ পেআউট মার্কেট নির্বাচন করুন (<৭৭% অটো আনসিলেক্ট হবে) · নামে ট্যাপ করলে চার্ট খুলবে',
  searchPair: 'মার্কেট খুঁজুন...',
  top8: 'সেরা ৮টি',
  selectAll: 'সব সিলেক্ট',
  clear: 'রিসেট',
  signalEngine: 'সিগন্যাল ইঞ্জিন',
  signalEngineSub: 'কোটেক্স লাইভ এআই অ্যানালাইসিস (UTC+6 ঢাকা)',
  liveBadge: 'লাইভ',
  offlineBadge: 'বিরতি',
  livePriceLabel: 'লাইভ প্রাইস:',
  superSignal: 'সুপার সিগন্যাল',
  buyLabel: 'BUY',
  sellLabel: 'SELL',
  confidenceLabel: 'কনফিডেন্স',
  expiryTimeLabel: 'সময়সীমা',
  oneMinLabel: '১ মিনিট',
  analysisSummary: 'অ্যানালাইসিস সামারি',
  expandQuant: 'বিস্তারিত',
  hideQuant: 'লুকান',
  modeEvery1m: 'প্রতি ১ মিনিটে',
  modeEvery1mDesc: 'সিগন্যাল শেষ হলেই প্রতি মিনিটে ১টি',
  modeAutoAi: 'অটো AI',
  modeAutoAiDesc: 'সার্বক্ষণিক এআই · ভালো সেটাপে সিগন্যাল',
  mtgLabel: '১-ধাপ MTG',
  startAiSignal: 'Ai auto Signal চালু করুন',
  stopAiSignal: 'Ai auto Signal বন্ধ করুন',
  readyForNextSignal: 'পরবর্তী ক্যান্ডেলের ৫ সেকেন্ড আগে প্রস্তুতি চলছে',
  selectedMarketsScanning: 'নির্বাচিত মার্কেট',
  preEntryLabel: 'প্রস্তুতি (PRE-ENTRY)',
  signalActiveLabel: 'সিগন্যাল চলমান',
  mtgActiveLabel: 'MTG ধাপ ১ চলমান',
  checkingResultLabel: 'রেজাল্ট যাচাই হচ্ছে...',
  analysisPausedBadge: 'সিগন্যাল চলমান · বন্ধ',
  analysisPausedHint: 'সিগন্যাল শেষ হয়ে রেজাল্ট না আসা পর্যন্ত অ্যানালাইসিস বন্ধ থাকবে',
  resultArrivedResuming: 'রেজাল্ট এসেছে · পরবর্তী সিগন্যালের জন্য অ্যানালাইসিস শুরু হচ্ছে...',
  pausedShort: 'বিরতি',
  aiKnowledgeTitle: 'সেলফ-লার্নিং এআই নলেজ',
  minPayoutBadge: '<৭৭%',
  signalHistory: 'সিগন্যাল হিস্ট্রি',
  signalHistorySub: 'পূর্ববর্তী সিগন্যাল ও দ্রুত ভেরিফায়েড ফলাফল',
  filterAll: 'সবগুলো',
  filterToday: 'আজকে',
  filter7d: 'গত ৭ দিন',
  filter30d: 'গত ৩০ দিন',
  totalWins: 'মোট উইন',
  totalLoss: 'মোট লস',
  winRateLabel: 'উইন রেট',
  profitLabel: 'প্রফিট',
  resultLabel: 'ফলাফল',
  winText: 'Win',
  mtgWinText: 'MTG Win',
  lossText: 'Loss',
  drawText: 'Draw',
  pendingText: 'চলমান',
  emptyHistory: 'এই সময়ে কোনো সিগন্যাল নেই। সিগন্যাল ট্যাব থেকে Ai auto Signal চালু করুন।',
  clearHistory: 'মুছুন',
  cloudSynced: 'ক্লাউড সেভড',
  localCache: 'লোকাল ক্যাশ',
  retrySync: 'রিট্রাই সিঙ্ক',
  accountActive: 'ভেরিফায়েড অ্যাকাউন্ট',
  signalModeRow: 'সিগন্যাল মোড (১মি / অটো AI)',
  riskMgmtRow: 'রিস্ক ম্যানেজমেন্ট (MTG)',
  appSettingsRow: 'মার্কেট ও ভাষা সেটিংস',
  consoleRow: 'সিস্টেম কনসোল (PyQuotex)',
  aboutRulesRow: 'এআই প্যাটার্ন ও ট্র্যাপ ফিল্টার নিয়মাবলি',
  logoutRow: 'লগ আউট',
  quoteTitle: 'আত্মবিশ্বাস ও রিয়েল চার্ট ডেটা দিয়ে স্মার্ট ট্রেড করুন',
  bestMarketLabel: 'সেরা মার্কেট',
  bestStreakLabel: 'সর্বোচ্চ স্ট্রিক',
  balanceLabel: 'ব্যালেন্স',
  addFundsLabel: '+ যোগ',
  targetProfitLabel: 'টার্গেট (TP)',
  remainingTargetLabel: 'বাকি টার্গেট',
  stopLossLabel: 'লস টার্গেট (SL)',
  remainingSlLabel: 'SL বাকি',
  aiStakeLabel: 'AI স্টেক',
  sessionPnlLabel: 'সেশন',
  targetReachedBanner: 'টার্গেট প্রফিট পূরণ হয়েছে! প্রফিট সুরক্ষিত রাখতে সিগন্যাল অটো বন্ধ করা হয়েছে।',
  stopLossReachedBanner: 'স্টপ লস (SL) সীমা পূর্ণ হয়েছে! মূলধন বাঁচাতে সিগন্যাল অটো বন্ধ করা হয়েছে।',
  insufficientBalanceBanner: 'প্রতি সিগন্যালে ন্যূনতম $1.00 প্রয়োজন। ব্যালেন্স যোগ করুন।',
  whyLostLabel: 'কেন লস হলো',
  whatWouldPreventLabel: 'কী করলে লস হতো না',
  whatToFixLabel: 'কী ফিক্স করতে হবে',
  cooldown15mLabel: '১৫মি কুলডাউন',
};

export function getAppCopy(lang: AppLanguage): AppCopy {
  return lang === 'bn' ? BN_COPY : EN_COPY;
}
