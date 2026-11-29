import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './lib/install'; // start listening for the install prompt before the menu mounts
import { loadPrefs } from './lib/storage';

declare const __STATIC__: boolean;

// Apply the saved felt / colour-blind mode before the first paint so there's no green flash.
{ const p = loadPrefs(); if (p.felt && p.felt !== 'classic') document.documentElement.setAttribute('data-felt', p.felt); if (p.colorBlind) document.documentElement.setAttribute('data-cb', ''); }

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

// Progressive Web App: offline shell + "Add to Home Screen". The site is fully playable without it.
if (!__STATIC__ && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}); });
}
