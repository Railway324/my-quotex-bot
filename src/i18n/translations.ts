import type { AppLanguage } from '../services/firebaseClient';

export interface AppCopy {
  brandName: string;
  brandSubtitle: string;
  navDashboard: string;
  navSignals: string;
  navAiLab: string;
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
  historyDecoupledNote: string;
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
  navAiLab: 'AI Lab',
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
  autoSniperMeta: '1s Feed · Auto AI · AI Knowledge',
  viewDetails: 'View Details →',
  selectMarkets: 'Select Markets',
  selectMarketsHint: 'Auto Scan loads all ≥84% payout markets · Drops ≤77% during scan · 5m pause per signal',
  searchPair: 'Search pair...',
  top8: '84%+ All',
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
  modeAutoAi: 'Auto AI Signal',
  modeAutoAiDesc: 'Continuous scan · fires only on clean high-accuracy setups',
  mtgLabel: '1-Step MTG',
  startAiSignal: 'Start Ai auto Signal',
  stopAiSignal: 'Stop Ai auto Signal',
  readyForNextSignal: 'Waiting for 5-sec pre-entry window',
  selectedMarketsScanning: 'Selected Markets',
  preEntryLabel: 'PRE-ENTRY',
  signalActiveLabel: 'SIGNAL ACTIVE',
  mtgActiveLabel: 'MTG STEP 1 ACTIVE',
  checkingResultLabel: 'Checking result...',
  analysisPausedBadge: '5m Pause · Cooldown',
  analysisPausedHint: 'Scan paused for 5 minutes after signal — resumes automatically when timer finishes',
  resultArrivedResuming: 'Result settled · Waiting for 5m cooldown timer to auto-resume scan...',
  pausedShort: 'Paused',
  aiKnowledgeTitle: 'Self-Learning AI Knowledge',
  minPayoutBadge: '≤77%',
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
  historyDecoupledNote:
    'AI Knowledge & all loss lessons are saved separately from History — clearing History never deletes what the AI learned.',
  cloudSynced: 'Cloud Synced',
  localCache: 'Local Cache',
  retrySync: 'Retry Sync',
  accountActive: 'Verified Trader',
  signalModeRow: 'Signal Engine Mode',
  riskMgmtRow: 'Risk Management (MTG)',
  appSettingsRow: 'Market Feed & Language',
  consoleRow: 'PyQuotex System Console',
  aboutRulesRow: 'AI Engine & Trap Filter Rules',
  logoutRow: 'Logout',
  quoteTitle: 'Trade with Discipline, Powered by Live Data',
  bestMarketLabel: 'Best Pair',
  bestStreakLabel: 'Best Streak',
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
  navAiLab: 'এআই ল্যাব',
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
  autoSniperMeta: '১সেঃ ফিড · অটো AI · AI নলেজ',
  viewDetails: 'বিস্তারিত দেখুন →',
  selectMarkets: 'মার্কেট নির্বাচন',
  selectMarketsHint: 'অটো স্ক্যান চালু করলে ৮৪%+ সব মার্কেট একসাথে স্ক্যান হবে · ৭৭% বা নিচে নামলে বাদ · সিগন্যালের পর ৫মি বিরতি',
  searchPair: 'মার্কেট খুঁজুন...',
  top8: '৮৪%+ সবগুলো',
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
  modeAutoAi: 'অটো AI সিগন্যাল',
  modeAutoAiDesc: 'সার্বক্ষণিক এআই · নিখুঁত সেটাপে উচ্চ অ্যাকুরেসি সিগন্যাল',
  mtgLabel: '১-ধাপ MTG',
  startAiSignal: 'Ai auto Signal চালু করুন',
  stopAiSignal: 'Ai auto Signal বন্ধ করুন',
  readyForNextSignal: 'পরবর্তী ক্যান্ডেলের ৫ সেকেন্ড আগে প্রস্তুতি চলছে',
  selectedMarketsScanning: 'নির্বাচিত মার্কেট',
  preEntryLabel: 'প্রস্তুতি (PRE-ENTRY)',
  signalActiveLabel: 'সিগন্যাল চলমান',
  mtgActiveLabel: 'MTG ধাপ ১ চলমান',
  checkingResultLabel: 'রেজাল্ট যাচাই হচ্ছে...',
  analysisPausedBadge: '৫মি বিরতি · বন্ধ',
  analysisPausedHint: 'সিগন্যাল আসার পর স্ক্যান ৫ মিনিটের জন্য বন্ধ থাকবে — সময় শেষে অটোমেটিক আবার শুরু হবে',
  resultArrivedResuming: 'রেজাল্ট এসেছে · ৫ মিনিট পূর্ণ হলে স্বয়ংক্রিয়ভাবে স্ক্যান আবার শুরু হবে...',
  pausedShort: 'বিরতি',
  aiKnowledgeTitle: 'সেলফ-লার্নিং এআই নলেজ',
  minPayoutBadge: '≤৭৭%',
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
  historyDecoupledNote:
    'AI Knowledge ও সব ভুলের শিক্ষা History থেকে আলাদাভাবে সেভ থাকে — History ডিলিট করলেও AI-এর শেখা তথ্য কখনো মুছে যাবে না।',
  cloudSynced: 'ক্লাউড সেভড',
  localCache: 'লোকাল ক্যাশ',
  retrySync: 'রিট্রাই সিঙ্ক',
  accountActive: 'ভেরিফায়েড অ্যাকাউন্ট',
  signalModeRow: 'সিগন্যাল ইঞ্জিন (অটো AI)',
  riskMgmtRow: 'রিস্ক ম্যানেজমেন্ট (MTG)',
  appSettingsRow: 'মার্কেট ও ভাষা সেটিংস',
  consoleRow: 'সিস্টেম কনসোল (PyQuotex)',
  aboutRulesRow: 'এআই প্যাটার্ন ও ট্র্যাপ ফিল্টার নিয়মাবলি',
  logoutRow: 'লগ আউট',
  quoteTitle: 'আত্মবিশ্বাস ও রিয়েল চার্ট ডেটা দিয়ে স্মার্ট ট্রেড করুন',
  bestMarketLabel: 'সেরা মার্কেট',
  bestStreakLabel: 'সর্বোচ্চ স্ট্রিক',
  whyLostLabel: 'কেন লস হলো',
  whatWouldPreventLabel: 'কী করলে লস হতো না',
  whatToFixLabel: 'কী ফিক্স করতে হবে',
  cooldown15mLabel: '১৫মি কুলডাউন',
};

export function getAppCopy(lang: AppLanguage): AppCopy {
  return lang === 'bn' ? BN_COPY : EN_COPY;
}
