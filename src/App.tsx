import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { AuthScreen } from './components/AuthScreen';
import { OtcAnalysisPage } from './components/OtcAnalysisPage';
import { PyQuotexPage } from './components/PyQuotexPage';
import { initAnalyticsSafely, subscribeAuth } from './services/firebaseClient';

type AppRoute = 'main' | 'console';

function resolveRoute(): AppRoute {
  if (typeof window === 'undefined') return 'main';
  const hash = window.location.hash.toLowerCase();
  const path = window.location.pathname.toLowerCase();
  if (hash === '#console' || hash === '#pyquotex' || path === '/console' || path === '/pyquotex') {
    return 'console';
  }
  return 'main';
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [route, setRoute] = useState<AppRoute>(resolveRoute);

  useEffect(() => {
    initAnalyticsSafely();
    const unsub = subscribeAuth(
      (currentUser) => {
        setUser(currentUser);
        if (currentUser) setAuthNotice(null);
        setAuthReady(true);
      },
      (blockedMsg) => {
        setAuthNotice(blockedMsg);
      }
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(resolveRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = (next: AppRoute) => {
    setRoute(next);
    if (typeof window !== 'undefined') {
      window.location.hash = next === 'console' ? '#console' : '';
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#050912] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="font-display text-3xl font-extrabold bg-gradient-to-r from-[#22D3EE] via-[#16C784] to-[#F5B82E] bg-clip-text text-transparent">
            OTC analysis
          </div>
          <div className="text-xs font-mono text-slate-400">Loading account...</div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        initialError={authNotice}
        onAuthenticated={() => {
          setAuthNotice(null);
          navigate('main');
        }}
      />
    );
  }

  return (
    <>
      <div className={route === 'console' ? 'hidden' : 'block'}>
        <OtcAnalysisPage
          user={user}
          isVisible={route === 'main'}
          onOpenConsole={() => navigate('console')}
        />
      </div>
      {route === 'console' && (
        <PyQuotexPage onBackToDashboard={() => navigate('main')} />
      )}
    </>
  );
}
