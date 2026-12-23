import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  className?: string;
}

export function PWAInstallButton({ className = '' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        return;
      }
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        data-testid="pwa-install-btn"
        onClick={() => void handleClick()}
        className={`w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-cyan-500/35 bg-[#07111F] hover:bg-cyan-950/35 hover:border-cyan-400/60 active:scale-[0.99] text-cyan-200 font-semibold text-sm transition cursor-pointer ${className}`}
      >
        <Download className="w-4 h-4 text-[#22D3EE]" />
        <span>Install Apps</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Install OTC analysis on phone"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-700/80 bg-[#0B1220] p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-[#22D3EE]" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white leading-tight">Install Apps</h3>
                  <p className="text-xs text-slate-400">
                    {isIOS ? 'iPhone / iPad (Safari)' : 'Android / Mobile Browser'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowGuide(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                <li>
                  Open the published app link in <strong className="text-white">Safari</strong>.
                </li>
                <li>
                  Tap the <strong className="text-white">Share</strong> button at the bottom bar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-white">Add</strong> to download the app icon onto your phone.
                </li>
              </ol>
            ) : (
              <ol className="space-y-2 text-xs text-slate-300 leading-relaxed list-decimal list-inside">
                <li>
                  Open the published app link in <strong className="text-white">Chrome</strong> on your phone.
                </li>
                <li>
                  Tap the browser menu (<strong className="text-white">⋮</strong>) in the top-right corner.
                </li>
                <li>
                  Tap <strong className="text-white">Install app</strong> or{' '}
                  <strong className="text-white">Add to Home screen</strong>.
                </li>
                <li>
                  Confirm <strong className="text-white">Install</strong> — the app will open fullscreen like a native phone app.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E] text-slate-950 font-bold text-sm hover:brightness-110 transition cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
