import React, { useCallback, useEffect, useRef, useState } from 'react';
import './app-loader.scss';

interface AppLoaderProps {
    onLoadingComplete: () => void;
    duration?: number; // ms the splash is on screen, fade-out included; default 2000
}

const BRAND = 'elitetrader.site';
const TAGLINE = 'elitetrader.site Trading Workspace';

const MESSAGES = [
    'Initializing D-Bot...',
    'Initializing your account...',
    'Connecting markets...',
    'Syncing market data...',
    'Loading trading engine...',
    'Finalizing workspace...',
];

const FADE_MS = 400;

const AppLoader: React.FC<AppLoaderProps> = ({ onLoadingComplete, duration = 2000 }) => {
    // The bar fills, then the fade-out runs, finishing exactly at `duration`
    const total = Math.max(FADE_MS, duration - FADE_MS);
    const [progress, setProgress] = useState(0);
    const [leaving, setLeaving] = useState(false);
    const [mounted, setMounted] = useState(true);

    const doneRef = useRef(onLoadingComplete);
    doneRef.current = onLoadingComplete;
    const closingRef = useRef(false);
    const timersRef = useRef<number[]>([]);
    const rafRef = useRef(0);

    // Fade out, then hand over to the app. Runs only once.
    const close = useCallback(() => {
        if (closingRef.current) return;
        closingRef.current = true;
        cancelAnimationFrame(rafRef.current);
        timersRef.current.forEach(clearTimeout);
        setLeaving(true);
        timersRef.current = [
            window.setTimeout(() => {
                setMounted(false);
                doneRef.current();
            }, FADE_MS),
        ];
    }, []);

    // One smooth 0 → 100 run across the whole duration
    useEffect(() => {
        const start = performance.now();

        const tick = (now: number) => {
            // A frame's timestamp can be slightly earlier than `start`; never show a negative percentage
            const pct = Math.min(100, Math.max(0, Math.round(((now - start) / total) * 100)));
            setProgress(pct);
            if (pct < 100) rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
        timersRef.current = [window.setTimeout(close, total)];

        return () => {
            cancelAnimationFrame(rafRef.current);
            timersRef.current.forEach(clearTimeout);
        };
    }, [total, close]);

    // Click anywhere outside the card to skip the loader
    const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!(e.target as HTMLElement).closest('.ts-loader__card')) close();
    };

    if (!mounted) return null;

    const messageIndex = Math.min(MESSAGES.length - 1, Math.floor((progress / 100) * MESSAGES.length));

    return (
        <div
            className={`georgetown-loader${leaving ? ' is-leaving' : ''}`}
            role='status'
            aria-live='polite'
            onClick={handleBackdropClick}
        >
            <div className='ts-loader__card'>
                <h1 className='ts-loader__title'>{BRAND}</h1>
                <p className='ts-loader__tagline'>{TAGLINE}</p>

                <div className='ts-loader__dots' aria-hidden='true'>
                    <span />
                    <span />
                    <span />
                </div>

                <p className='ts-loader__message' key={messageIndex}>
                    {MESSAGES[messageIndex]}
                </p>

                <div
                    className='ts-loader__track'
                    role='progressbar'
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progress}
                >
                    <div className='ts-loader__fill' style={{ width: `${progress}%` }} />
                </div>

                <div className='ts-loader__meta'>
                    <span>Boot sequence</span>
                    <span className='ts-loader__pct'>{progress}%</span>
                </div>
            </div>
        </div>
    );
};

export default AppLoader;