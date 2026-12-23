import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useDevice } from '@deriv-com/ui';
import OnboardTourHandler from '../tutorials/dbot-tours/onboarding-tour';
import Announcements from './announcements';
import InfoPanel from './info-panel';

/* ------------------------------------------------------------------ */
/*  Config                                                              */
/* ------------------------------------------------------------------ */

// Put your own Master Partner referral link here.
const PARTNER_REFERRAL_URL = 'https://t.deriv.link/?t=NHXRMN8S35QL';

// Falls back gracefully if your tabs enum names Free Bots differently.
const FREE_BOTS_TAB =
    (DBOT_TABS as unknown as Record<string, number>).FREE_BOTS ??
    (DBOT_TABS as unknown as Record<string, number>).FREEBOTS ??
    DBOT_TABS.BOT_BUILDER;

const GREETING_INTERVAL_MS = 3200;

type TPeriod = 'morning' | 'afternoon' | 'evening';

type TGreeting = {
    code: string;
    label: string;
    dir?: 'ltr' | 'rtl';
    text: Record<TPeriod, string>;
};

const getGreetings = (): TGreeting[] => [
    {
        code: 'en',
        label: 'English',
        text: {
            morning: localize('Good morning'),
            afternoon: localize('Good afternoon'),
            evening: localize('Good evening'),
        },
    },
    { code: 'sw', label: 'Kiswahili', text: { morning: 'Habari za asubuhi', afternoon: 'Habari za mchana', evening: 'Habari za jioni' } },
    { code: 'fr', label: 'Français', text: { morning: 'Bonjour', afternoon: 'Bon après-midi', evening: 'Bonsoir' } },
    { code: 'es', label: 'Español', text: { morning: 'Buenos días', afternoon: 'Buenas tardes', evening: 'Buenas noches' } },
    { code: 'pt', label: 'Português', text: { morning: 'Bom dia', afternoon: 'Boa tarde', evening: 'Boa noite' } },
    { code: 'ar', label: 'العربية', dir: 'rtl', text: { morning: 'صباح الخير', afternoon: 'مساء الخير', evening: 'مساء الخير' } },
    { code: 'de', label: 'Deutsch', text: { morning: 'Guten Morgen', afternoon: 'Guten Tag', evening: 'Guten Abend' } },
    { code: 'it', label: 'Italiano', text: { morning: 'Buongiorno', afternoon: 'Buon pomeriggio', evening: 'Buonasera' } },
    { code: 'hi', label: 'हिन्दी', text: { morning: 'सुप्रभात', afternoon: 'शुभ दोपहर', evening: 'शुभ संध्या' } },
    { code: 'zh', label: '中文', text: { morning: '早上好', afternoon: '下午好', evening: '晚上好' } },
    { code: 'ja', label: '日本語', text: { morning: 'おはようございます', afternoon: 'こんにちは', evening: 'こんばんは' } },
    { code: 'ru', label: 'Русский', text: { morning: 'Доброе утро', afternoon: 'Добрый день', evening: 'Добрый вечер' } },
    { code: 'tr', label: 'Türkçe', text: { morning: 'Günaydın', afternoon: 'Tünaydın', evening: 'İyi akşamlar' } },
];

const getQuotes = () => [
    localize('The trend is your friend — until it ends.'),
    localize('Plan the trade, then trade the plan.'),
    localize('Cut losses short, let winners run.'),
    localize('Discipline beats prediction.'),
    localize('Protect your capital first, profits second.'),
];

const getPeriod = (hour: number): TPeriod => {
    if (hour < 12) return 'morning';
    if (hour < 17) return 'afternoon';
    return 'evening';
};

const prefersReducedMotion = () =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ------------------------------------------------------------------ */
/*  Rotating multilingual greeting                                      */
/* ------------------------------------------------------------------ */

const RotatingGreeting = () => {
    const greetings = React.useMemo(getGreetings, []);
    const [period, setPeriod] = React.useState<TPeriod>(() => getPeriod(new Date().getHours()));
    const [index, setIndex] = React.useState(0);
    const [paused, setPaused] = React.useState(false);

    // Keep morning/afternoon/evening in sync with the clock.
    React.useEffect(() => {
        const t = window.setInterval(() => setPeriod(getPeriod(new Date().getHours())), 60_000);
        return () => window.clearInterval(t);
    }, []);

    React.useEffect(() => {
        if (paused || prefersReducedMotion()) return undefined;
        const t = window.setTimeout(() => setIndex(i => (i + 1) % greetings.length), GREETING_INTERVAL_MS);
        return () => window.clearTimeout(t);
    }, [index, paused, greetings.length]);

    const current = greetings[index];

    return (
        <div
            className='dbx-hero__greeting-wrap'
            onMouseEnter={() => setPaused(true)}
            onMouseLeave={() => setPaused(false)}
        >
            <h1
                key={`${current.code}-${period}`}
                className='dbx-hero__greeting'
                lang={current.code}
                dir={current.dir ?? 'ltr'}
            >
                {current.text[period]}
            </h1>

            <div className='dbx-hero__langs' role='tablist' aria-label={localize('Greeting language')}>
                {greetings.map((g, i) => (
                    <button
                        key={g.code}
                        type='button'
                        role='tab'
                        aria-selected={i === index}
                        title={g.label}
                        aria-label={g.label}
                        className={classNames('dbx-hero__lang-dot', { 'dbx-hero__lang-dot--active': i === index })}
                        onClick={() => setIndex(i)}
                    />
                ))}
            </div>
        </div>
    );
};

/* ------------------------------------------------------------------ */
/*  Typewriter quote                                                    */
/* ------------------------------------------------------------------ */

const TypewriterQuote = () => {
    const quotes = React.useMemo(getQuotes, []);
    const reduced = React.useMemo(prefersReducedMotion, []);
    const [qi, setQi] = React.useState(0);
    const [text, setText] = React.useState(reduced ? quotes[0] : '');
    const [deleting, setDeleting] = React.useState(false);

    React.useEffect(() => {
        const full = quotes[qi];
        let t: number | undefined;

        if (reduced) {
            t = window.setTimeout(() => {
                const next = (qi + 1) % quotes.length;
                setQi(next);
                setText(quotes[next]);
            }, 5000);
        } else if (!deleting && text === full) {
            t = window.setTimeout(() => setDeleting(true), 2600);
        } else if (deleting && text === '') {
            setDeleting(false);
            setQi(i => (i + 1) % quotes.length);
        } else {
            t = window.setTimeout(
                () => setText(deleting ? full.slice(0, text.length - 1) : full.slice(0, text.length + 1)),
                deleting ? 28 : 55
            );
        }
        return () => window.clearTimeout(t);
    }, [text, deleting, qi, quotes, reduced]);

    return (
        <p className='dbx-hero__quote' aria-label={quotes[qi]}>
            <span aria-hidden='true'>&ldquo;{text}</span>
            <span className='dbx-hero__caret' aria-hidden='true' />
        </p>
    );
};

/* ------------------------------------------------------------------ */
/*  Backdrop: candles, neon waves, grid floor                           */
/* ------------------------------------------------------------------ */

type TCandle = { x: number; y: number; body: number; wick: number; up: boolean };

const seeded = (seed: number) => {
    let s = seed;
    return () => {
        s = (s * 16807) % 2147483647;
        return (s - 1) / 2147483646;
    };
};

const buildCandles = (startX: number, count: number, baseY: number, drift: number, seed: number): TCandle[] => {
    const rand = seeded(seed);
    let y = baseY;
    return Array.from({ length: count }, (_, i) => {
        y += drift + (rand() - 0.5) * 50;
        const body = 24 + rand() * 80;
        return { x: startX + i * 32, y, body, wick: body + 24 + rand() * 60, up: rand() > 0.42 };
    });
};

const HeroBackdrop = React.memo(() => {
    const candles = React.useMemo(
        () => [...buildCandles(24, 13, 640, -6, 7), ...buildCandles(1060, 12, 760, -30, 42)],
        []
    );

    return (
        <div className='dbx__backdrop' aria-hidden='true'>
            <svg className='dbx__scene' viewBox='0 0 1440 900' preserveAspectRatio='xMidYMid slice'>
                <defs>
                    <linearGradient id='dbx-wave-cool' x1='0' x2='1' y1='0' y2='0'>
                        <stop offset='0%' stopColor='#00e5ff' stopOpacity='0.15' />
                        <stop offset='35%' stopColor='#1fb6ff' />
                        <stop offset='70%' stopColor='#7b5cff' />
                        <stop offset='100%' stopColor='#00e5ff' stopOpacity='0.7' />
                    </linearGradient>
                    <linearGradient id='dbx-wave-hot' x1='0' x2='1' y1='0' y2='0'>
                        <stop offset='0%' stopColor='#ff2d95' stopOpacity='0.25' />
                        <stop offset='50%' stopColor='#ff2d6f' />
                        <stop offset='100%' stopColor='#ff5fa2' stopOpacity='0.5' />
                    </linearGradient>
                    <filter id='dbx-glow' x='-20%' y='-50%' width='140%' height='200%'>
                        <feGaussianBlur stdDeviation='4' result='blur' />
                        <feMerge>
                            <feMergeNode in='blur' />
                            <feMergeNode in='SourceGraphic' />
                        </feMerge>
                    </filter>
                </defs>

                <g className='dbx__candles'>
                    {candles.map((c, i) => {
                        const fade = 0.2 + 0.65 * (Math.abs(c.x - 720) / 720);
                        const color = c.up ? '#18c6c6' : '#ff2d6f';
                        return (
                            <g key={i} opacity={fade}>
                                <line x1={c.x} x2={c.x} y1={c.y - c.wick / 2} y2={c.y + c.wick / 2} stroke={color} strokeWidth='2' />
                                <rect x={c.x - 9} y={c.y - c.body / 2} width='18' height={c.body} rx='1.5' fill={color} />
                            </g>
                        );
                    })}
                </g>

                <g filter='url(#dbx-glow)' fill='none'>
                    <path
                        className='dbx__wave dbx__wave--a'
                        d='M-20 300 C 200 210, 380 230, 560 330 S 900 560, 1100 520 S 1340 330, 1460 250'
                        stroke='url(#dbx-wave-cool)'
                        strokeWidth='2.5'
                    />
                    <path
                        className='dbx__wave dbx__wave--b'
                        d='M-20 700 C 180 640, 300 560, 470 600 S 760 760, 980 700 S 1280 560, 1460 600'
                        stroke='url(#dbx-wave-hot)'
                        strokeWidth='2'
                    />
                    <path
                        className='dbx__wave dbx__wave--c'
                        d='M-20 360 C 260 280, 520 380, 760 470 S 1180 600, 1460 420'
                        stroke='url(#dbx-wave-cool)'
                        strokeWidth='1.2'
                    />
                    <circle cx='300' cy='628' r='4' fill='#ff5fa2' />
                    <circle cx='1330' cy='585' r='5' fill='#ff5fa2' />
                    <circle cx='40' cy='350' r='3' fill='#7fe9ff' />
                </g>

                <polygon points='190,500 205,475 220,500' fill='#18c6c6' />
                <polygon points='1395,225 1412,196 1429,225' fill='#18c6c6' />
                <polygon points='1270,620 1290,650 1310,620' fill='#ff2d6f' />
            </svg>
            <div className='dbx__floor' />
            <div className='dbx__haze' />
        </div>
    );
});
HeroBackdrop.displayName = 'HeroBackdrop';

/* ------------------------------------------------------------------ */
/*  Dashboard                                                           */
/* ------------------------------------------------------------------ */

type TMobileIconGuide = {
    handleTabChange: (active_number: number) => void;
};

type TAction = {
    id: string;
    title: string;
    description: string;
    icon: string;
    accent: 'orange' | 'green' | 'purple' | 'yellow';
    onClick: () => void;
};

const DashboardComponent = observer(({ handleTabChange }: TMobileIconGuide) => {
    const { load_modal, dashboard, quick_strategy } = useStore();
    const { toggleLoadModal, setActiveTabIndex } = load_modal;
    const { active_tab, active_tour, setActiveTab } = dashboard;
    const { setFormVisibility } = quick_strategy;
    const { isDesktop, isTablet } = useDevice();
    const [show_partner_info, setShowPartnerInfo] = React.useState(false);
    const partner_info_ref = React.useRef<HTMLDivElement>(null);

    // Close the "Learn more" popover on outside click or Escape
    React.useEffect(() => {
        if (!show_partner_info) return undefined;
        const onDown = (e: MouseEvent) => {
            if (!partner_info_ref.current?.contains(e.target as Node)) setShowPartnerInfo(false);
        };
        const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setShowPartnerInfo(false);
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [show_partner_info]);

    const actions: TAction[] = [
        {
            id: 'upload',
            title: localize('Upload Bot'),
            description: localize('Import an XML bot from your computer'),
            icon: '📂',
            accent: 'orange',
            onClick: () => {
                toggleLoadModal();
                setActiveTabIndex(isDesktop ? 1 : 0);
                setActiveTab(DBOT_TABS.BOT_BUILDER);
            },
        },
        {
            id: 'free-bots',
            title: localize('Free Bots'),
            description: localize('Browse ready-made trading strategies'),
            icon: '🤖',
            accent: 'green',
            onClick: () => handleTabChange(FREE_BOTS_TAB),
        },
        {
            id: 'editor',
            title: localize('Bot Editor'),
            description: localize('Build a custom bot with the visual editor'),
            icon: '🧩',
            accent: 'purple',
            onClick: () => setActiveTab(DBOT_TABS.BOT_BUILDER),
        },
        {
            id: 'quick-strategy',
            title: localize('Quick Strategy'),
            description: localize('Start fast with a pre-built strategy template'),
            icon: '⚡',
            accent: 'yellow',
            onClick: () => {
                setActiveTab(DBOT_TABS.BOT_BUILDER);
                setFormVisibility(true);
            },
        },
    ];

    return (
        <React.Fragment>
            <div className={classNames('tab__dashboard', { 'tab__dashboard--tour-active': active_tour })}>
                <div className='dbx'>
                    <HeroBackdrop />

                    {/* Shown to everyone — logged in or not */}
                    <div className='dbx__announcements'>
                        <Announcements is_mobile={!isDesktop} is_tablet={isTablet} handleTabChange={handleTabChange} />
                    </div>

                    <div className='dbx__inner'>
                        <header className='dbx-hero'>
                            <RotatingGreeting />
                            <TypewriterQuote />
                        </header>

                        <div className='dbx__rule' />

                        <section className='dbx-actions' aria-labelledby='dbx-actions-title'>
                            <h2 id='dbx-actions-title' className='dbx-actions__title'>
                                {localize('Quick actions')}
                            </h2>
                            <div className='dbx-actions__grid'>
                                {actions.map(a => (
                                    <button
                                        key={a.id}
                                        type='button'
                                        className={`dbx-card dbx-card--${a.accent}`}
                                        onClick={a.onClick}
                                    >
                                        <span className='dbx-card__top'>
                                            <span className='dbx-card__icon' aria-hidden='true'>
                                                {a.icon}
                                            </span>
                                            <span className='dbx-card__arrow' aria-hidden='true'>
                                                →
                                            </span>
                                        </span>
                                        <span className='dbx-card__title'>{a.title}</span>
                                        <span className='dbx-card__desc'>{a.description}</span>
                                        <span className='dbx-card__open'>{localize('Open')} →</span>
                                    </button>
                                ))}
                            </div>
                        </section>

                        <section className='dbx-partner'>
                            <div className='dbx-partner__head'>
                                <div>
                                    <p className='dbx-partner__eyebrow'>{localize('PARTNER REFERRAL')}</p>
                                    <h3 className='dbx-partner__title'>{localize('Master Partner share')}</h3>
                                </div>
                                <span className='dbx-partner__badge'>{localize('Earn monthly')}</span>
                            </div>
                            <p className='dbx-partner__text'>
                                {localize('Earn from partners who join Deriv through your Master Partner referral link.')}
                            </p>

                            <div className='dbx-partner__footer'>
                                <div className='dbx-partner__more-wrap' ref={partner_info_ref}>
                                    {show_partner_info && (
                                        <ul className='dbx-partner__info' id='dbx-partner-info'>
                                            <li>{localize('Share your referral link with traders and affiliates.')}</li>
                                            <li>{localize('They sign up to Deriv as partners under your link.')}</li>
                                            <li>{localize('You receive a share of their commission every month.')}</li>
                                        </ul>
                                    )}
                                    <button
                                        type='button'
                                        className='dbx-partner__more'
                                        aria-expanded={show_partner_info}
                                        aria-controls='dbx-partner-info'
                                        onClick={() => setShowPartnerInfo(v => !v)}
                                    >
                                        {localize('Learn more')}
                                        <span
                                            className={classNames('dbx-partner__chevron', {
                                                'dbx-partner__chevron--open': show_partner_info,
                                            })}
                                            aria-hidden='true'
                                        >
                                            ↓
                                        </span>
                                    </button>
                                </div>
                                <a
                                    className='dbx-partner__cta'
                                    href={PARTNER_REFERRAL_URL}
                                    target='_blank'
                                    rel='noopener noreferrer'
                                >
                                    {localize('Refer a partner')} →
                                </a>
                            </div>
                        </section>
                    </div>
                </div>
            </div>
            <InfoPanel />
            {active_tab === DBOT_TABS.DASHBOARD && <OnboardTourHandler is_mobile={!isDesktop} />}
        </React.Fragment>
    );
});

export default DashboardComponent;