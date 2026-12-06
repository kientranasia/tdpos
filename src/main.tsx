import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// A user can keep an old tab open while production is redeployed. If that tab
// later navigates to a lazy-loaded page, its old hashed chunk may have been
// removed. Recover once by loading the current HTML and asset manifest.
const PRELOAD_RECOVERY_KEY = 'hkdsmart:vite-preload-recovery-at';
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const now = Date.now();
  const previousAttempt = Number(sessionStorage.getItem(PRELOAD_RECOVERY_KEY) || 0);
  if (!previousAttempt || now - previousAttempt > 30_000) {
    sessionStorage.setItem(PRELOAD_RECOVERY_KEY, String(now));
    window.location.reload();
  } else {
    console.error('A production page chunk could not be loaded after refresh:', event.payload);
  }
});
window.setTimeout(() => {
  const previousAttempt = Number(sessionStorage.getItem(PRELOAD_RECOVERY_KEY) || 0);
  if (previousAttempt && Date.now() - previousAttempt > 30_000) {
    sessionStorage.removeItem(PRELOAD_RECOVERY_KEY);
  }
}, 31_000);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
      // PWA installation is optional; the web app remains usable if service workers are blocked.
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
