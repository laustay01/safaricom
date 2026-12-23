import React from 'react';
import { createPortal } from 'react-dom';
import './risk-disclaimer.scss';

type Pos = { x: number; y: number };
type Size = { w: number; h: number };

const POS_KEY = 'risk_disclaimer_pos_v2';
const MARGIN = 8; // gap from screen edges
const DRAG_THRESHOLD = 6; // px moved before it counts as a drag
const FALLBACK_SIZE: Size = { w: 150, h: 36 };

const clamp = (p: Pos, s: Size): Pos => ({
    x: Math.min(Math.max(MARGIN, p.x), window.innerWidth - s.w - MARGIN),
    y: Math.min(Math.max(MARGIN, p.y), window.innerHeight - s.h - MARGIN),
});

const defaultPos = (s: Size): Pos => clamp({ x: MARGIN, y: window.innerHeight - s.h - 150 }, s);

const loadPos = (): Pos => {
    try {
        const raw = localStorage.getItem(POS_KEY);
        if (raw) {
            const p = JSON.parse(raw);
            if (typeof p?.x === 'number' && typeof p?.y === 'number') return clamp(p, FALLBACK_SIZE);
        }
    } catch {
        /* ignore */
    }
    return defaultPos(FALLBACK_SIZE);
};

const savePos = (p: Pos) => {
    try {
        localStorage.setItem(POS_KEY, JSON.stringify(p));
    } catch {
        /* ignore */
    }
};

const WarningIcon = () => (
    <svg viewBox='0 0 24 24' aria-hidden='true'>
        <path fill='none' stroke='currentColor' strokeWidth='2' strokeLinejoin='round' d='M12 3 2 20h20L12 3z' />
        <path d='M12 10v4' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
        <circle cx='12' cy='17' r='1.2' fill='currentColor' />
    </svg>
);

const RiskDisclaimerInner = () => {
    const [pos, setPos] = React.useState<Pos>(loadPos);
    const [dragging, setDragging] = React.useState(false);
    const [open, setOpen] = React.useState(false);
    const btnRef = React.useRef<HTMLButtonElement>(null);
    const posRef = React.useRef(pos);
    const drag = React.useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(
        null
    );
    const justDragged = React.useRef(false);

    posRef.current = pos;

    const getSize = (): Size => {
        const el = btnRef.current;
        return el ? { w: el.offsetWidth, h: el.offsetHeight } : FALLBACK_SIZE;
    };

    // Measure the real button size and keep it on screen (also on rotate / resize)
    React.useLayoutEffect(() => {
        const fit = () => setPos(p => clamp(p, getSize()));
        fit();
        window.addEventListener('resize', fit);
        window.addEventListener('orientationchange', fit);
        return () => {
            window.removeEventListener('resize', fit);
            window.removeEventListener('orientationchange', fit);
        };
    }, []);

    // Escape closes the disclaimer
    React.useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);

    const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: posRef.current.x,
            origY: posRef.current.y,
            moved: false,
        };
    };

    const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        if (!d.moved) {
            d.moved = true;
            setDragging(true);
        }
        setPos(clamp({ x: d.origX + dx, y: d.origY + dy }, getSize()));
    };

    const endDrag = () => {
        const d = drag.current;
        drag.current = null;
        if (!d?.moved) return;
        justDragged.current = true;
        setDragging(false);
        // Stay exactly where it was dropped (kept on screen)
        const snapped = clamp(posRef.current, getSize());
        setPos(snapped);
        savePos(snapped);
    };

    const onClick = () => {
        if (justDragged.current) {
            justDragged.current = false; // a drag is not a tap
            return;
        }
        setOpen(true);
    };

    return (
        <>
            <button
                ref={btnRef}
                type='button'
                className={`risk-fab${dragging ? ' risk-fab--dragging' : ''}`}
                style={{ left: pos.x, top: pos.y }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onClick={onClick}
            >
                <WarningIcon />
                <span>Risk Disclaimer</span>
            </button>

            {open && (
                <div className='risk-modal__overlay' onClick={() => setOpen(false)}>
                    <div
                        className='risk-modal'
                        role='dialog'
                        aria-modal='true'
                        aria-labelledby='risk-modal-title'
                        onClick={e => e.stopPropagation()}
                    >
                        <h2 id='risk-modal-title' className='risk-modal__title'>
                            <WarningIcon />
                            Risk Disclaimer
                        </h2>

                        <div className='risk-modal__body'>
                            <p>
                                Deriv offers complex derivatives, such as options and contracts for difference
                                (&ldquo;CFDs&rdquo;). These products may not be suitable for all clients, and trading
                                them puts you at risk. Please make sure that you understand the following risks before
                                trading Deriv products:
                            </p>
                            <ul>
                                <li>You may lose some or all of the money you invest in the trade.</li>
                                <li>
                                    If your trade involves currency conversion, exchange rates will affect your profit
                                    and loss.
                                </li>
                            </ul>
                            <p className='risk-modal__strong'>
                                You should never trade with borrowed money or with money that you cannot afford to
                                lose.
                            </p>
                        </div>

                        <button type='button' className='risk-modal__close' onClick={() => setOpen(false)}>
                            Close
                        </button>
                    </div>
                </div>
            )}
        </>
    );
};

// Render into <body> so no layout can hide or clip it
const RiskDisclaimer = () => createPortal(<RiskDisclaimerInner />, document.body);

export default RiskDisclaimer;