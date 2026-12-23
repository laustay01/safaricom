import React from 'react';
import { createPortal } from 'react-dom';
import { redirectToSignUp } from '@/components/shared';
import './install-prompt.scss';

type BeforeInstallPromptEvent = Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

type Mode = 'native' | 'ios' | 'android' | 'in-app';
type OS = 'ios' | 'android' | 'other';
type Browser = 'safari' | 'chrome' | 'firefox' | 'edge' | 'samsung' | 'opera' | 'other';
type Spot = 'bottom-center' | 'bottom-right' | 'top-right';

type Platform = {
    os: OS;
    browser: Browser;
    inApp: boolean;
    isIPad: boolean;
    safariVersion: number;
};

type InstallPromptProps = {
    appName?: string;
    iconSrc?: string;
    delayMs?: number;
    snoozeDays?: number;
    showButton?: boolean; // floating "Add to Home Screen" / "Install app" button
};

type PwaWindow = Window & { __deferredInstallPrompt?: BeforeInstallPromptEvent | null };
const pwaWindow = window as PwaWindow;

const SNOOZE_KEY = 'pwa_install_dismissed_at';
const INSTALLED_KEY = 'pwa_installed';

// ---------------------------------------------------------------- helpers
const safeGet = (key: string) => {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

const safeSet = (key: string, value: string) => {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* storage unavailable */
    }
};

const isStandalone = () =>
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

const isSnoozed = (days: number) => {
    if (days <= 0) return false;
    const at = Number(safeGet(SNOOZE_KEY) || 0);
    return Date.now() - at < days * 24 * 60 * 60 * 1000;
};

const detectPlatform = (): Platform => {
    const ua = navigator.userAgent;
    const isIPad = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const os: OS = isIPad || /iphone|ipod/i.test(ua) ? 'ios' : /android/i.test(ua) ? 'android' : 'other';

    let browser: Browser = 'other';
    if (os === 'ios') {
        if (/CriOS/.test(ua)) browser = 'chrome';
        else if (/FxiOS/.test(ua)) browser = 'firefox';
        else if (/EdgiOS/.test(ua)) browser = 'edge';
        else if (/OPiOS|OPT\//.test(ua)) browser = 'opera';
        else browser = 'safari';
    } else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
    else if (/Firefox/.test(ua)) browser = 'firefox';
    else if (/EdgA|Edg\//.test(ua)) browser = 'edge';
    else if (/OPR|Opera/.test(ua)) browser = 'opera';
    else if (/Chrome/.test(ua)) browser = 'chrome';

    const inApp =
        /FBAN|FBAV|FB_IAB|Instagram|Line\/|Twitter|TikTok|musical_ly|Snapchat|MicroMessenger|Telegram|; wv\)/i.test(ua) ||
        (os === 'ios' && !/Safari/i.test(ua)); // iOS WebViews drop the "Safari" token

    const version = ua.match(/Version\/(\d+)/);
    return { os, browser, inApp, isIPad, safariVersion: version ? Number(version[1]) : 0 };
};

// ---------------------------------------------------------------- icons
const ShareIcon = () => (
    <svg className='install-prompt__glyph' viewBox='0 0 24 24' aria-hidden='true'>
        <path
            fill='none'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinecap='round'
            strokeLinejoin='round'
            d='M12 3v12M7 8l5-5 5 5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7'
        />
    </svg>
);

const AddSquareIcon = () => (
    <svg className='install-prompt__glyph' viewBox='0 0 24 24' aria-hidden='true'>
        <rect x='3' y='3' width='18' height='18' rx='4' fill='none' stroke='currentColor' strokeWidth='2' />
        <path d='M12 8v8M8 12h8' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
    </svg>
);

const DotsIcon = () => (
    <svg className='install-prompt__glyph' viewBox='0 0 24 24' aria-hidden='true'>
        <circle cx='12' cy='5' r='2' fill='currentColor' />
        <circle cx='12' cy='12' r='2' fill='currentColor' />
        <circle cx='12' cy='19' r='2' fill='currentColor' />
    </svg>
);

const DotsHIcon = () => (
    <svg className='install-prompt__glyph' viewBox='0 0 24 24' aria-hidden='true'>
        <circle cx='5' cy='12' r='2' fill='currentColor' />
        <circle cx='12' cy='12' r='2' fill='currentColor' />
        <circle cx='19' cy='12' r='2' fill='currentColor' />
    </svg>
);

const MenuIcon = () => (
    <svg className='install-prompt__glyph' viewBox='0 0 24 24' aria-hidden='true'>
        <path d='M4 6h16M4 12h16M4 18h16' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
    </svg>
);

const DownloadIcon = () => (
    <svg viewBox='0 0 24 24' aria-hidden='true'>
        <path
            fill='none'
            stroke='currentColor'
            strokeWidth='2.2'
            strokeLinecap='round'
            strokeLinejoin='round'
            d='M12 4v11M7 10l5 5 5-5M5 20h14'
        />
    </svg>
);

// Where Safari's Share button is, so the arrow can point at it
const getGuide = (p: Platform): { spot: Spot; text: React.ReactNode } | null => {
    if (p.os !== 'ios' || p.inApp) return null;
    if (p.browser === 'safari') {
        if (p.isIPad) {
            return {
                spot: 'top-right',
                text: (
                    <>
                        Tap <ShareIcon /> <strong>Share</strong> at the top, then <AddSquareIcon />{' '}
                        <strong>Add to Home Screen</strong>
                    </>
                ),
            };
        }
        if (p.safariVersion >= 26) {
            return {
                spot: 'bottom-right',
                text: (
                    <>
                        Tap <DotsHIcon /> below, then <ShareIcon /> <strong>Share</strong> and <AddSquareIcon />{' '}
                        <strong>Add to Home Screen</strong>
                    </>
                ),
            };
        }
        return {
            spot: 'bottom-center',
            text: (
                <>
                    Tap <ShareIcon /> below, then <AddSquareIcon /> <strong>Add to Home Screen</strong>
                </>
            ),
        };
    }
    if (p.browser === 'chrome' || p.browser === 'edge') {
        return {
            spot: 'top-right',
            text: (
                <>
                    Tap <ShareIcon /> <strong>Share</strong> in the address bar, then <AddSquareIcon />{' '}
                    <strong>Add to Home Screen</strong>
                </>
            ),
        };
    }
    return null;
};

// ---------------------------------------------------------------- component
const InstallPromptInner = ({
    appName = 'elitetrader.site',
    iconSrc = '/deriv-logo.svg',
    delayMs = 2000,
    snoozeDays = 0,
    showButton = true,
}: InstallPromptProps) => {
    const platform = React.useMemo(detectPlatform, []);
    const guide = React.useMemo(() => getGuide(platform), [platform]);
    const [mode, setMode] = React.useState<Mode | null>(null);
    const [guideOpen, setGuideOpen] = React.useState(false);
    const [hasNative, setHasNative] = React.useState(() => !!pwaWindow.__deferredInstallPrompt);
    const [installed, setInstalled] = React.useState(() => isStandalone());
    const [copied, setCopied] = React.useState(false);
    const timerDone = React.useRef(false);
    const closedByUser = React.useRef(false);

    const pickMode = React.useCallback((): Mode | null => {
        if (platform.inApp) return 'in-app';
        if (pwaWindow.__deferredInstallPrompt) return 'native';
        if (platform.os === 'ios') return 'ios';
        if (platform.os === 'android') return 'android';
        return null;
    }, [platform]);

    const close = React.useCallback(() => {
        closedByUser.current = true;
        safeSet(SNOOZE_KEY, String(Date.now()));
        setMode(null);
    }, []);

    // Auto-open the popup after the delay
    React.useEffect(() => {
        if (isStandalone()) return;

        const onAvailable = () => {
            if (platform.inApp) return;
            setHasNative(true);
            setInstalled(false);
            setMode(current => {
                if (current === 'android') return 'native';
                if (current === null && timerDone.current && !closedByUser.current) return 'native';
                return current;
            });
        };

        const onInstalled = () => {
            safeSet(INSTALLED_KEY, '1');
            setInstalled(true);
            setHasNative(false);
            setMode(null);
            setGuideOpen(false);
        };

        window.addEventListener('pwa-install-available', onAvailable);
        window.addEventListener('appinstalled', onInstalled);

        const timer = setTimeout(() => {
            timerDone.current = true;
            if (isSnoozed(snoozeDays)) return;
            // Android: never show the menu guide, wait for Chrome's real install prompt instead
            if (platform.os === 'android' && !platform.inApp && !pwaWindow.__deferredInstallPrompt) return;
            const next = pickMode();
            if (next) setMode(next);
        }, delayMs);

        return () => {
            clearTimeout(timer);
            window.removeEventListener('pwa-install-available', onAvailable);
            window.removeEventListener('appinstalled', onInstalled);
        };
    }, [delayMs, snoozeDays, platform, pickMode]);

    // Escape closes whatever is open
    React.useEffect(() => {
        if (!mode && !guideOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (guideOpen) setGuideOpen(false);
            else close();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [mode, guideOpen, close]);

    const install = async () => {
        const prompt = pwaWindow.__deferredInstallPrompt;
        if (!prompt) return;
        setMode(null);
        try {
            await prompt.prompt();
            const { outcome } = await prompt.userChoice;
            if (outcome === 'accepted') {
                safeSet(INSTALLED_KEY, '1');
                setInstalled(true);
            } else {
                safeSet(SNOOZE_KEY, String(Date.now()));
            }
        } catch (err) {
            console.warn('Install prompt failed', err);
        }
        pwaWindow.__deferredInstallPrompt = null; // a prompt can only be used once
        setHasNative(false);
    };

    const startGuide = () => {
        setMode(null);
        setGuideOpen(true);
    };

    const copyLink = async () => {
        const url = window.location.origin + window.location.pathname;
        try {
            await navigator.clipboard.writeText(url);
        } catch {
            const field = document.createElement('textarea');
            field.value = url;
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            document.execCommand('copy');
            document.body.removeChild(field);
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const openInChrome = () => {
        const { host, pathname, search } = window.location;
        const fallback = encodeURIComponent(window.location.href);
        window.location.href = `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
    };

    // Floating button: native prompt on Android/desktop, arrow guide on iPhone
    const onButton = () => {
        if (!platform.inApp && pwaWindow.__deferredInstallPrompt) {
            void install();
            return;
        }
        if (guide) {
            startGuide();
            return;
        }
        const next = pickMode();
        if (next) setMode(next);
    };

    const buttonVisible =
        showButton &&
        !installed &&
        !mode &&
        !guideOpen &&
        (platform.os === 'ios' || hasNative || (platform.os === 'android' && platform.inApp));

    // ---------------------------------------------------------------- popup content per mode
    let body: React.ReactNode = null;
    let primary: { label: string; onClick: () => void } = { label: 'Got it', onClick: close };
    let secondary: { label: string; onClick: () => void } = { label: 'Not now', onClick: close };

    if (mode === 'native') {
        body = (
            <p className='install-prompt__text'>
                Install the app for quicker access, a full-screen view and one-tap launch from your home screen.
            </p>
        );
        primary = { label: 'Install', onClick: install };
    } else if (mode === 'ios' && guide) {
        body = (
            <p className='install-prompt__text'>
                Add {appName} to your Home Screen for one-tap access and a full-screen view. No App Store needed.
            </p>
        );
        primary = { label: 'Add to Home Screen', onClick: startGuide };
    } else if (mode === 'ios') {
        body = (
            <>
                <p className='install-prompt__text'>Add {appName} to your home screen:</p>
                <ol className='install-prompt__steps'>
                    <li>
                        Tap <ShareIcon /> <strong>Share</strong> in the address bar or browser menu
                    </li>
                    <li>
                        Scroll down and tap <AddSquareIcon /> <strong>Add to Home Screen</strong>
                    </li>
                    <li>
                        Tap <strong>Add</strong> in the top-right corner
                    </li>
                </ol>
                <p className='install-prompt__note'>
                    Don&apos;t see &ldquo;Add to Home Screen&rdquo;? Copy the link and open it in Safari.
                </p>
            </>
        );
        secondary = { label: copied ? 'Copied!' : 'Copy link', onClick: copyLink };
    } else if (mode === 'android') {
        const isSamsung = platform.browser === 'samsung';
        body = (
            <>
                <p className='install-prompt__text'>Add {appName} to your home screen:</p>
                <ol className='install-prompt__steps'>
                    {isSamsung ? (
                        <>
                            <li>
                                Tap the <MenuIcon /> <strong>menu</strong> at the bottom right
                            </li>
                            <li>
                                Tap <strong>Add page to</strong>, then <strong>Home screen</strong>
                            </li>
                            <li>
                                Tap <strong>Add</strong>
                            </li>
                        </>
                    ) : (
                        <>
                            <li>
                                Tap the <DotsIcon /> <strong>browser menu</strong>
                            </li>
                            <li>
                                Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>
                            </li>
                            <li>
                                Tap <strong>Install</strong> to confirm
                            </li>
                        </>
                    )}
                </ol>
            </>
        );
    } else if (mode === 'in-app') {
        const isAndroid = platform.os === 'android';
        body = isAndroid ? (
            <p className='install-prompt__text'>
                You&apos;re viewing this inside another app, which can&apos;t install web apps. Open it in Chrome to
                install {appName}.
            </p>
        ) : (
            <>
                <p className='install-prompt__text'>
                    You&apos;re viewing this inside another app, which can&apos;t install web apps.
                </p>
                <ol className='install-prompt__steps'>
                    <li>
                        Tap the <strong>&middot;&middot;&middot;</strong> or <ShareIcon /> button in this app
                    </li>
                    <li>
                        Choose <strong>Open in Safari</strong> (or <strong>Open in browser</strong>)
                    </li>
                    <li>Then tap Add to Home Screen</li>
                </ol>
            </>
        );
        primary = isAndroid
            ? { label: 'Open in Chrome', onClick: openInChrome }
            : { label: copied ? 'Copied!' : 'Copy link', onClick: copyLink };
        secondary = isAndroid
            ? { label: copied ? 'Copied!' : 'Copy link', onClick: copyLink }
            : { label: 'Close', onClick: close };
    }

    return (
        <>
            {buttonVisible && (
                <button className='install-fab' onClick={onButton}>
                    <DownloadIcon />
                    {platform.os === 'ios' ? 'Add to Home Screen' : 'Install app'}
                </button>
            )}

            {mode && (
                <div className='install-prompt__overlay' onClick={close}>
                    <div
                        className='install-prompt'
                        role='dialog'
                        aria-modal='true'
                        aria-labelledby='install-prompt-title'
                        onClick={e => e.stopPropagation()}
                    >
                        <button className='install-prompt__close' aria-label='Close' onClick={close}>
                            &times;
                        </button>

                        <img className='install-prompt__icon' src={iconSrc} alt='' height={64} />

                        <h2 id='install-prompt-title' className='install-prompt__title'>
                            Install {appName}
                        </h2>

                        {body}

                        <div className='install-prompt__actions'>
                            <button
                                className='install-prompt__btn install-prompt__btn--secondary'
                                onClick={secondary.onClick}
                            >
                                {secondary.label}
                            </button>
                            <button
                                className='install-prompt__btn install-prompt__btn--primary'
                                onClick={primary.onClick}
                            >
                                {primary.label}
                            </button>
                        </div>

                        <button type='button' className='install-prompt__signup' onClick={redirectToSignUp}>
                            Create account
                        </button>
                    </div>
                </div>
            )}

            {guideOpen && guide && (
                <div className='install-guide' role='dialog' aria-label='How to add to Home Screen' onClick={() => setGuideOpen(false)}>
                    <div className={`install-guide__bubble install-guide__bubble--${guide.spot}`}>
                        {guide.text}
                        <span className='install-guide__hint'>Tap anywhere to close</span>
                    </div>
                    <div className={`install-guide__arrow install-guide__arrow--${guide.spot}`} aria-hidden='true'>
                        <svg viewBox='0 0 24 24'>
                            <path
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='3'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                                d='M12 3v17M5 13l7 7 7-7'
                            />
                        </svg>
                    </div>
                </div>
            )}
        </>
    );
};

// ---------------------------------------------------------------- debug box (add ?pwadebug to the URL)
const showPwaDebug = () => window.location.href.includes('pwadebug');

const PwaDebug = () => {
    const [, tick] = React.useState(0);
    React.useEffect(() => {
        const id = setInterval(() => tick(n => n + 1), 1000);
        return () => clearInterval(id);
    }, []);
    const p = detectPlatform();
    const sw = !('serviceWorker' in navigator)
        ? 'unsupported'
        : navigator.serviceWorker.controller
          ? 'active'
          : 'not active';
    const rows = [
        'PWA DEBUG (popup code is loaded)',
        `os: ${p.os}  browser: ${p.browser}  inApp: ${p.inApp}`,
        `standalone: ${isStandalone()}`,
        `nativePrompt: ${!!pwaWindow.__deferredInstallPrompt}`,
        `serviceWorker: ${sw}`,
        `snoozedAt: ${safeGet(SNOOZE_KEY) || '-'}  installedFlag: ${safeGet(INSTALLED_KEY) || '-'}`,
        `width: ${window.innerWidth}`,
        `UA: ${navigator.userAgent}`,
    ];
    return (
        <div
            style={{
                position: 'fixed',
                top: 8,
                left: 8,
                zIndex: 2147483647,
                maxWidth: '90vw',
                padding: 8,
                borderRadius: 6,
                background: 'rgba(0,0,0,0.85)',
                color: '#00ff66',
                font: '11px/1.4 monospace',
                whiteSpace: 'pre-wrap',
                pointerEvents: 'none',
            }}
        >
            {rows.join('\n')}
        </div>
    );
};

// Render straight into <body> so no layout, loader or overflow can hide it
const InstallPrompt = (props: InstallPromptProps) =>
    createPortal(
        <>
            <InstallPromptInner {...props} />
            {showPwaDebug() && <PwaDebug />}
        </>,
        document.body
    );

export default InstallPrompt;