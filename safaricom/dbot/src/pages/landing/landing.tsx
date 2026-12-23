import React from 'react';
import classNames from 'classnames';
import { Link } from 'react-router-dom';
import { redirectToSignUp } from '@/components/shared';
import { getAppId, getSocketURL } from '@/components/shared/utils/config/config';
import { TOOLS_REQUIRE_LOGIN } from '@/constants/access';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import CourseReader, { BookCover, BOOKS } from './course-reader';
import './landing.scss';

type TFeature = {
    title: string;
    description: string;
    hash: string;
    requires_login: boolean;
    icon: React.ReactNode;
};

type TLandingProps = {
    /** Rendered over the app for logged-out visitors; hidden by the parent once they log in. */
    is_overlay?: boolean;
    /** Error from a failed sign-in, shown above the call to action. */
    login_error?: string;
    onLogin?: () => void;
    /** Close the overlay, optionally jumping to a tab by its hash (e.g. 'bot_builder'). */
    onExplore?: (hash?: string) => void;
};

const iconProps = {
    width: 24,
    height: 24,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
};

const FEATURES: TFeature[] = [
    {
        title: 'Bot Builder',
        description: 'Drag-and-drop blocks to design, test and run automated strategies without writing code.',
        hash: 'bot_builder',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M4 7h4V3h4v4h4v4h4v4h-4v4H8v-4H4z' />
            </svg>
        ),
    },
    {
        title: 'Free Trading Bots',
        description: 'Start from a library of ready-made bots, load one in a click and tweak it to your style.',
        hash: 'trading_bots',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <rect x='4' y='8' width='16' height='12' rx='2' />
                <path d='M12 4v4M9 13h.01M15 13h.01M9 17h6' />
            </svg>
        ),
    },
    {
        title: 'Hybrid Bots',
        description: 'Strategies that combine several entry conditions and contract types in a single bot.',
        hash: 'hybrid_bots',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <circle cx='8' cy='12' r='4' />
                <circle cx='16' cy='12' r='4' />
            </svg>
        ),
    },
    {
        title: 'Auto Trader',
        description: 'Set your stake and limits once, then let the auto trader place and manage trades for you.',
        hash: 'auto_trader',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <circle cx='12' cy='12' r='8' />
                <path d='M12 8v4l3 2' />
            </svg>
        ),
    },
    {
        title: 'Signals Scanner',
        description: 'Scan the synthetic markets for live entry signals instead of watching every chart yourself.',
        hash: 'signals_scanner',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M2 12h4l3-8 4 16 3-8h6' />
            </svg>
        ),
    },
    {
        title: 'Pro Scanner',
        description: 'Deeper market scanning with extra filters for traders who want more control over signals.',
        hash: 'pro_scanner',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <circle cx='11' cy='11' r='7' />
                <path d='m20 20-3.5-3.5M8 11h6M11 8v6' />
            </svg>
        ),
    },
    {
        title: 'Copy Trading',
        description: 'Mirror trades across multiple accounts in real time, including demo-to-real replication.',
        hash: 'copy_trading',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <rect x='8' y='8' width='12' height='12' rx='2' />
                <path d='M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2' />
            </svg>
        ),
    },
    {
        title: 'Analysis Tool',
        description: 'Live digit statistics and market insight to time your entries with more confidence.',
        hash: 'analysis_tool',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M4 20V10M10 20V4M16 20v-7M22 20H2' />
            </svg>
        ),
    },
    {
        title: 'DTrader',
        description: 'Place manual trades quickly with the familiar Deriv trading interface.',
        hash: 'dtrader',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M13 2 4 14h7l-1 8 9-12h-7z' />
            </svg>
        ),
    },
    {
        title: 'Bulk Trader',
        description: 'Fire off a batch of contracts at once when the moment is right.',
        hash: 'bulk_trader',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M4 6h16M4 12h16M4 18h16' />
            </svg>
        ),
    },
    {
        title: 'Dual Edge',
        description: 'Trade both sides of a market move from one screen.',
        hash: 'dual_edge',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='M7 4v16M7 4 3 8M7 4l4 4M17 20V4M17 20l-4-4M17 20l4-4' />
            </svg>
        ),
    },
    {
        title: 'Charts & TradingView',
        description: 'Professional charting with indicators and drawing tools, right next to your running bots.',
        hash: 'tradingview',
        requires_login: true,
        icon: (
            <svg {...iconProps}>
                <path d='m3 17 6-6 4 4 8-8M15 7h6v6' />
            </svg>
        ),
    },
];

const STEPS = [
    { title: 'Log in with Deriv', description: 'Sign in on Deriv’s own page and connect a demo or real account.' },
    { title: 'Pick or build a bot', description: 'Load a free bot or assemble your own strategy in minutes.' },
    { title: 'Run and monitor', description: 'Track every contract, profit and loss live from one dashboard.' },
];

const TRUST_POINTS = [
    {
        title: 'Official Deriv login',
        description:
            'You sign in on Deriv’s own login page. Your Deriv password is never typed into or seen by this site.',
    },
    {
        title: 'Practice with demo funds',
        description: 'Every Deriv account comes with a demo account, so you can test any bot without risking money.',
    },
    {
        title: 'You stay in control',
        description: 'Stop a running bot at any moment, and log out or revoke access from your Deriv account anytime.',
    },
];

const FAQS = [
    {
        question: 'Do I need a Deriv account?',
        answer: 'Yes. Trades are placed on your own Deriv account. If you don’t have one, you can create one for free.',
    },
    {
        question: 'Is it free to use?',
        answer: 'Yes. Every tool is open without logging in. Log in to your Deriv account when you want to trade.',
    },
    {
        question: 'Can I try it without risking money?',
        answer: 'Yes. Switch to your Deriv demo account from the account menu and run any bot with virtual funds.',
    },
    {
        question: 'Do bots guarantee profit?',
        answer: 'No. Bots follow the rules you give them; markets can still move against you. Only trade what you can afford to lose.',
    },
];


const STATS = [
    { value: 'Free', label: 'Bot templates' },
    { value: '24/7', label: 'Synthetic market focus' },
    { value: 'elitetrader.site', label: 'Branded workspace' },
    { value: 'Live', label: 'Market status', is_live: true },
];

const TICKER_MARKETS = [
    { symbol: 'R_10', name: 'Volatility 10 Index' },
    { symbol: 'R_25', name: 'Volatility 25 Index' },
    { symbol: 'R_50', name: 'Volatility 50 Index' },
    { symbol: 'R_75', name: 'Volatility 75 Index' },
    { symbol: 'R_100', name: 'Volatility 100 Index' },
    { symbol: 'BOOM1000', name: 'Boom 1000 Index' },
    { symbol: 'CRASH500', name: 'Crash 500 Index' },
    { symbol: 'JD75', name: 'Jump 75 Index' },
    { symbol: 'stpRNG', name: 'Step Index' },
];

type TTick = { quote: number; pip_size: number; direction: 'up' | 'down' | 'flat' };

/** Streams the latest public tick for each ticker market; no login needed. */
const useLiveTicks = () => {
    const [ticks, setTicks] = React.useState<Record<string, TTick>>({});

    React.useEffect(() => {
        let ws: WebSocket;
        try {
            ws = new WebSocket(`wss://${getSocketURL()}/websockets/v3?app_id=${getAppId()}`);
        } catch {
            return undefined;
        }
        ws.onopen = () => {
            TICKER_MARKETS.forEach(({ symbol }) => ws.send(JSON.stringify({ ticks: symbol, subscribe: 1 })));
        };
        ws.onmessage = event => {
            const data = JSON.parse(event.data);
            const tick = data?.tick;
            if (!tick?.symbol) return;
            setTicks(prev => {
                const last = prev[tick.symbol];
                let direction: TTick['direction'] = last?.direction ?? 'flat';
                if (last && tick.quote > last.quote) direction = 'up';
                if (last && tick.quote < last.quote) direction = 'down';
                return { ...prev, [tick.symbol]: { quote: tick.quote, pip_size: tick.pip_size ?? 2, direction } };
            });
        };
        return () => ws.close();
    }, []);

    return ticks;
};

const getIsDark = () => {
    const { classList } = document.body;
    if (classList.contains('theme--dark')) return true;
    if (classList.contains('theme--light')) return false;
    return localStorage.getItem('theme') === 'dark';
};

/** Follows the app theme (body.theme--*) and lets the page switch it, since the overlay hides the app's own toggle. */
const useLandingTheme = () => {
    const { toggleTheme } = useThemeSwitcher();
    const [is_dark, setIsDark] = React.useState(getIsDark);

    React.useEffect(() => {
        const { classList } = document.body;
        // The /home route renders outside MainBody, so nothing else sets the body class there
        if (!classList.contains('theme--dark') && !classList.contains('theme--light')) {
            classList.add(getIsDark() ? 'theme--dark' : 'theme--light');
        }
        const observer = new MutationObserver(() => setIsDark(getIsDark()));
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);

    return { is_dark, toggleTheme };
};

const TrendIcon =({ direction }: { direction: TTick['direction'] }) => (
    <svg className='landing__ticker-trend' viewBox='0 0 24 24' aria-hidden='true'>
        <path
            d={direction === 'down' ? 'm3 7 6 6 4-4 8 8M21 11v6h-6' : 'm3 17 6-6 4 4 8-8M15 7h6v6'}
            fill='none'
            stroke='currentColor'
            strokeWidth='2'
            strokeLinecap='round'
            strokeLinejoin='round'
        />
    </svg>
);

// Features the hero headline shifts through; `highlight` gets the flowing gradient
const HEADLINE_SLIDES = [
    { before: 'Let ', highlight: 'AI and bots', after: ' trade for you', feature: 'Automated trading, 24/7' },
    { before: 'Free ', highlight: 'bots ready to', after: ' load', feature: 'Free Trading Bots' },
    { before: 'Build a bot ', highlight: 'without code', after: '', feature: 'Bot Builder' },
    { before: 'Set it once, ', highlight: 'Auto Trader', after: ' does the rest', feature: 'Auto Trader' },
    { before: 'Copy trades ', highlight: 'in real time', after: '', feature: 'Copy Trading' },
    { before: 'Catch ', highlight: 'live signals', after: ' as they happen', feature: 'Signals & Pro Scanner' },
    { before: 'Read every ', highlight: 'digit live', after: '', feature: 'Analysis Tool' },
    { before: 'Mix strategies in ', highlight: 'hybrid bots', after: '', feature: 'Hybrid Bots' },
];
const HEADLINE_INTERVAL_MS = 4000;

const prefersReducedMotion = () =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const ShiftingHeadline = () => {
    const [index, setIndex] = React.useState(0);
    React.useEffect(() => {
        if (prefersReducedMotion()) return undefined;
        const timer = window.setInterval(() => setIndex(i => (i + 1) % HEADLINE_SLIDES.length), HEADLINE_INTERVAL_MS);
        return () => window.clearInterval(timer);
    }, []);
    const slide = HEADLINE_SLIDES[index];
    const palette = `landing__title--palette-${index % 3}`;
    return (
        <div className='landing__headline'>
            <h1 key={index} className={classNames('landing__title', palette)}>
                {slide.before}
                <span className='landing__highlight'>{slide.highlight}</span>
                {slide.after}
            </h1>
            <p key={`feature-${index}`} className={classNames('landing__author', palette)}>
                {slide.feature}
            </p>
        </div>
    );
};

const Landing: React.FC<TLandingProps> = ({ is_overlay = false, login_error, onLogin, onExplore }) => {
    React.useEffect(() => {
        const previous_title = document.title;
        document.title = 'elitetrader.site — Free Deriv Bots & Trading Tools';
        return () => {
            document.title = previous_title;
        };
    }, []);

    // The overlay sits on top of the app, so stop the page behind it from scrolling.
    React.useEffect(() => {
        if (!is_overlay) return undefined;
        const previous_overflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = previous_overflow;
        };
    }, [is_overlay]);

    const ticks = useLiveTicks();
    const { is_dark, toggleTheme } = useLandingTheme();
    const signUp = () => redirectToSignUp();
    // undefined = closed, null = library, string = a specific book
    const [course_book, setCourseBook] = React.useState<string | null | undefined>(undefined);
    const closeCourse = React.useCallback(() => setCourseBook(undefined), []);

    // Sections fade up as they scroll into view; without IntersectionObserver or with reduced motion they just show
    const root_ref = React.useRef<HTMLDivElement>(null);
    const [has_motion, setHasMotion] = React.useState(false);
    React.useEffect(() => {
        if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined' || !root_ref.current) {
            return undefined;
        }
        const targets = root_ref.current.querySelectorAll('.landing__reveal');
        const observer = new IntersectionObserver(
            entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    entry.target.classList.add('landing__reveal--visible');
                    observer.unobserve(entry.target);
                });
            },
            { threshold: 0.12 }
        );
        targets.forEach(el => observer.observe(el));
        setHasMotion(true);
        return () => observer.disconnect();
    }, []);

    const renderLoginButton = (
        label: React.ReactNode,
        variant: 'primary' | 'ghost' | 'signin' | 'deriv' | 'outline' | 'teal' | 'hero'
    ) => {
        const class_name = `landing__btn landing__btn--${variant}`;
        if (onLogin) {
            return (
                <button type='button' className={class_name} onClick={onLogin}>
                    {label}
                </button>
            );
        }
        return (
            <a href='/start-login' className={class_name}>
                {label}
            </a>
        );
    };

    const renderExploreButton = (label: string, hash?: string, class_name = 'landing__btn landing__btn--ghost') => {
        if (onExplore) {
            return (
                <button type='button' className={class_name} onClick={() => onExplore(hash)}>
                    {label}
                </button>
            );
        }
        return (
            <a href={hash ? `/#${hash}` : '/'} className={class_name}>
                {label}
            </a>
        );
    };

    const brand_name = (
        <>
            tradingspec<span className='landing__brand-dot'>.</span>
            <span className='landing__brand-tld'>site</span>
        </>
    );

    return (
        <div
            ref={root_ref}
            className={classNames('landing', {
                'landing--overlay': is_overlay,
                'landing--motion': has_motion,
                'landing--light': !is_dark,
            })}
        >
            <header className='landing__nav'>
                <div className='landing__container landing__nav-inner'>
                    <div className='landing__brand-block'>
                        {is_overlay ? (
                            <span className='landing__brand'>{brand_name}</span>
                        ) : (
                            <Link to='/home' className='landing__brand'>
                                {brand_name}
                            </Link>
                        )}
                        <span className='landing__powered'>
                            powered by
                            <span className='landing__deriv-logo' aria-label='Deriv'>
                                <img src='/deriv-logo.svg' alt='' width={18} height={18} />
                                <span aria-hidden='true'>deriv</span>
                            </span>
                        </span>
                    </div>
                    <nav className='landing__nav-links'>
                        <button
                            type='button'
                            className='landing__theme-toggle'
                            onClick={toggleTheme}
                            aria-label={is_dark ? 'Switch to light theme' : 'Switch to dark theme'}
                            title={is_dark ? 'Light theme' : 'Dark theme'}
                        >
                            <svg viewBox='0 0 24 24' aria-hidden='true'>
                                <path
                                    d={
                                        is_dark
                                            ? 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z'
                                            : 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z'
                                    }
                                    fill='none'
                                    stroke='currentColor'
                                    strokeWidth='2'
                                    strokeLinecap='round'
                                    strokeLinejoin='round'
                                />
                            </svg>
                        </button>
                        {renderLoginButton('Log In', 'outline')}
                        <button type='button' className='landing__btn landing__btn--teal' onClick={signUp}>
                            Get Started
                        </button>
                    </nav>
                </div>
            </header>

            <div className='landing__ticker' aria-label='Live market prices'>
                <div className='landing__ticker-track'>
                    {[0, 1].map(copy =>
                        TICKER_MARKETS.map(({ symbol, name }) => {
                            const tick = ticks[symbol];
                            return (
                                <span
                                    key={`${copy}-${symbol}`}
                                    className={classNames(
                                        'landing__ticker-item',
                                        `landing__ticker-item--${tick?.direction ?? 'flat'}`
                                    )}
                                    aria-hidden={copy === 1}
                                >
                                    <TrendIcon direction={tick?.direction ?? 'flat'} />
                                    <span className='landing__ticker-name'>{name}</span>
                                    <span className='landing__ticker-quote'>
                                        {tick ? tick.quote.toFixed(tick.pip_size) : '—'}
                                    </span>
                                </span>
                            );
                        })
                    )}
                </div>
            </div>

            <section className='landing__hero'>
                <div className='landing__container'>
                    <span className='landing__eyebrow'>Free Deriv bots, automation, and trading tools in one workspace</span>
                    <ShiftingHeadline />
                    <p className='landing__subtitle'>
                        Search proven templates, open tutorial guides, and move directly into the bot builder when you
                        are ready to test.
                    </p>
                    {login_error && (
                        <p className='landing__error' role='alert'>
                            Login failed: {login_error}
                        </p>
                    )}
                    <div className='landing__cta'>
                        {renderLoginButton(
                            <>
                                <svg className='landing__btn-icon' viewBox='0 0 24 24' aria-hidden='true'>
                                    <path
                                        d='M2 12h4l3-8 4 16 3-8h6'
                                        fill='none'
                                        stroke='currentColor'
                                        strokeWidth='2'
                                        strokeLinecap='round'
                                        strokeLinejoin='round'
                                    />
                                </svg>
                                Log In and Trade
                            </>,
                            'hero'
                        )}
                        <button type='button' className='landing__btn landing__btn--white' onClick={signUp}>
                            <svg className='landing__btn-icon' viewBox='0 0 24 24' aria-hidden='true'>
                                <path d='M13 2 4 14h7l-1 8 9-12h-7z' fill='currentColor' />
                            </svg>
                            Create Free Account
                        </button>
                    </div>
                    <button type='button' className='landing__explore' onClick={() => setCourseBook(null)}>
                        Explore the course
                        <svg viewBox='0 0 24 24' aria-hidden='true'>
                            <path
                                d='M12 5v14M6 13l6 6 6-6'
                                fill='none'
                                stroke='currentColor'
                                strokeWidth='2'
                                strokeLinecap='round'
                                strokeLinejoin='round'
                            />
                        </svg>
                    </button>
                </div>
            </section>

            <section id='features' className='landing__carousel' aria-label='Tools'>
                <div className='landing__carousel-track'>
                    {[0, 1].map(copy =>
                        FEATURES.map(feature => {
                            // requires_login only applies while TOOLS_REQUIRE_LOGIN is on
                            const needs_login = TOOLS_REQUIRE_LOGIN && feature.requires_login;
                            const openTool = () => {
                                if (needs_login) onLogin?.();
                                else if (onExplore) onExplore(feature.hash);
                                // Standalone /home page: open the tool in the app, like the other explore links
                                else window.location.assign(`/#${feature.hash}`);
                            };
                            return (
                                <button
                                    key={`${copy}-${feature.title}`}
                                    type='button'
                                    className='landing__tool-card'
                                    aria-hidden={copy === 1}
                                    tabIndex={copy === 1 ? -1 : undefined}
                                    onClick={openTool}
                                >
                                    <span className='landing__tool-icon'>{feature.icon}</span>
                                    <h3>{feature.title}</h3>
                                    <span className='landing__tool-meta'>
                                        {needs_login ? 'Unlocks after login' : 'Free to use'}
                                    </span>
                                    <p>{feature.description}</p>
                                </button>
                            );
                        })
                    )}
                </div>
            </section>

            <section className='landing__stats'>
                <div className='landing__container landing__stats-grid'>
                    {STATS.map(stat => (
                        <div key={stat.label} className='landing__stat'>
                            <strong className={classNames({ 'landing__stat-value--live': stat.is_live })}>
                                {stat.value}
                            </strong>
                            <span>{stat.label}</span>
                        </div>
                    ))}
                </div>
            </section>

            <section id='how-it-works' className='landing__reveal landing__section landing__section--alt'>
                <div className='landing__container'>
                    <h2 className='landing__section-title'>Get started in three steps</h2>
                    <ol className='landing__steps'>
                        {STEPS.map((step, index) => (
                            <li key={step.title} className='landing__step'>
                                <span className='landing__step-number'>{index + 1}</span>
                                <h3>{step.title}</h3>
                                <p>{step.description}</p>
                            </li>
                        ))}
                    </ol>
                </div>
            </section>

            <section id='learn' className='landing__reveal landing__section'>
                <div className='landing__container'>
                    <h2 className='landing__section-title'>Learn before you trade</h2>
                    <p className='landing__section-subtitle'>
                        Free trading ebooks by Vince Stanzione. Read them right here, then put what you learn into
                        practice with a demo account.
                    </p>
                    <div className='landing__shelf'>
                        {BOOKS.map(book => (
                            <BookCover key={book.id} book={book} onOpen={setCourseBook} />
                        ))}
                    </div>
                    <div className='landing__cta landing__cta--center'>
                        <button
                            type='button'
                            className='landing__btn landing__btn--courses'
                            onClick={() => setCourseBook(null)}
                        >
                            Explore the course
                        </button>
                    </div>
                </div>
            </section>

            <section className='landing__reveal landing__section landing__section--alt'>
                <div className='landing__container'>
                    <h2 className='landing__section-title'>Safe by design</h2>
                    <div className='landing__grid landing__grid--three'>
                        {TRUST_POINTS.map(point => (
                            <div key={point.title} className='landing__card landing__card--static'>
                                <h3>{point.title}</h3>
                                <p>{point.description}</p>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            <section id='faq' className='landing__reveal landing__section'>
                <div className='landing__container landing__container--narrow'>
                    <h2 className='landing__section-title'>Frequently asked questions</h2>
                    {FAQS.map(faq => (
                        <details key={faq.question} className='landing__faq'>
                            <summary>{faq.question}</summary>
                            <p>{faq.answer}</p>
                        </details>
                    ))}
                    <div className='landing__cta landing__cta--center'>
                        {renderLoginButton('Log in and start trading', 'primary')}
                    </div>
                </div>
            </section>

            <footer className='landing__footer'>
                <div className='landing__container'>
                    <p className='landing__risk'>
                        Risk warning: trading derivatives involves significant risk and may not be suitable for
                        everyone. You could lose all of your invested capital. Only trade with money you can afford to
                        lose.
                    </p>
                    <p>© {new Date().getFullYear()} elitetrader.site</p>
                </div>
            </footer>
            {course_book !== undefined && <CourseReader initial_book_id={course_book} onClose={closeCourse} />}
        </div>
    );
};

export default Landing;
