type DeferredPrompt = Event & { prompt: () => Promise<void> };
const w = window as Window & { __deferredInstallPrompt?: DeferredPrompt | null };

// Capture the install prompt before React mounts, so the popup can never miss it
window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    w.__deferredInstallPrompt = e as DeferredPrompt;
    window.dispatchEvent(new Event('pwa-install-available'));
});

window.addEventListener('appinstalled', () => {
    w.__deferredInstallPrompt = null;
});

if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(err => console.warn('SW registration failed', err));
    });
}

export {};