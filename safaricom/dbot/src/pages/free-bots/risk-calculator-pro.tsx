import React, { useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import './risk-calculator-pro.scss';

// Win chance per contract; profit is Deriv's usual payout for that chance (about 0.975 / chance).
// Payouts vary slightly, so the field stays editable.
const PRESETS = [
    { id: 'evenodd', label: 'Even / Odd', chance: 50 },
    { id: 'risefall', label: 'Rise / Fall', chance: 50 },
    { id: 'o1u8', label: 'Over 1 / Under 8', chance: 80 },
    { id: 'o2u7', label: 'Over 2 / Under 7', chance: 70 },
    { id: 'o3u6', label: 'Over 3 / Under 6', chance: 60 },
    { id: 'o4u5', label: 'Over 4 / Under 5', chance: 50 },
    { id: 'differs', label: 'Differs', chance: 90 },
    { id: 'matches', label: 'Matches', chance: 10 },
];
const profitFor = (chance: number) => Math.round((0.975 / (chance / 100) - 1) * 100);

const num = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const money = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '-');
const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;

const RiskCalculator = observer(() => {
    const store = useStore() as any;
    const currency: string = store?.client?.currency || 'USD';

    const [capital, setCapital] = useState('100');
    const [risk, setRisk] = useState('2');
    const [presetId, setPresetId] = useState('evenodd');
    const [chance, setChance] = useState('50');
    const [profit, setProfit] = useState(String(profitFor(50)));
    const [martingale, setMartingale] = useState('2');
    const [steps, setSteps] = useState('4');
    const [tpMultiple, setTpMultiple] = useState('5');

    const choosePreset = (id: string) => {
        setPresetId(id);
        const preset = PRESETS.find(p => p.id === id);
        if (preset) {
            setChance(String(preset.chance));
            setProfit(String(profitFor(preset.chance)));
        }
    };

    const r = useMemo(() => {
        const cap = Math.max(0, num(capital));
        const riskFrac = Math.max(0, num(risk)) / 100;
        const p = Math.min(Math.max(num(chance), 0), 100) / 100;
        const payout = Math.max(0, num(profit)) / 100;
        const m = Math.max(1, num(martingale));
        const n = Math.min(Math.max(Math.round(num(steps)), 1), 15);
        const base = Math.round(cap * riskFrac * 100) / 100;

        const ladder: { step: number; stake: number; spent: number; ifWin: number }[] = [];
        let spent = 0;
        for (let i = 1; i <= n; i += 1) {
            const stake = Math.round(base * Math.pow(m, i - 1) * 100) / 100;
            const before = spent;
            spent = Math.round((spent + stake) * 100) / 100;
            ladder.push({ step: i, stake, spent, ifWin: stake * payout - before });
        }

        const stopLoss = spent;
        return {
            cap,
            base,
            p,
            payout,
            m,
            n,
            ladder,
            stopLoss,
            takeProfit: Math.round(base * Math.max(0, num(tpMultiple)) * 100) / 100,
            stopLossShare: cap > 0 ? stopLoss / cap : 0,
            recoveryMultiplier: payout > 0 ? 1 + 1 / payout : Infinity,
            streakChance: Math.pow(1 - p, n),
            expected: p * payout - (1 - p), // per 1 unit of stake
            tooSmall: base > 0 && base < 0.35,
        };
    }, [capital, risk, chance, profit, martingale, steps, tpMultiple]);

    const field = (
        id: string,
        label: string,
        value: string,
        set: (v: string) => void,
        props: Record<string, any> = {},
        suffix?: string
    ) => (
        <label className='rc__field' htmlFor={id}>
            <span>{label}</span>
            <span className='rc__input'>
                <input id={id} type='number' inputMode='decimal' value={value} onChange={e => set(e.target.value)} {...props} />
                {suffix && <em>{suffix}</em>}
            </span>
        </label>
    );

    const severity = r.stopLossShare > 0.5 ? 'is-danger' : r.stopLossShare > 0.25 ? 'is-warn' : 'is-ok';

    return (
        <div className='rc'>
            <header className='rc__hero'>
                <h2>Martingale risk calculator</h2>
                <p>See your stake, stop loss and take profit before you start a bot, and how far a losing streak can go.</p>
            </header>

            <div className='rc__layout'>
                <section className='rc__panel' aria-label='Your settings'>
                    <h3>Your settings</h3>
                    <div className='rc__grid'>
                        {field('rc-capital', 'Capital', capital, setCapital, { min: 0, step: 0.01 }, currency)}
                        {field('rc-risk', 'Risk per trade', risk, setRisk, { min: 0, max: 100, step: 0.1 }, '%')}
                    </div>

                    <label className='rc__field' htmlFor='rc-contract'>
                        <span>Contract</span>
                        <select id='rc-contract' value={presetId} onChange={e => choosePreset(e.target.value)}>
                            {PRESETS.map(p => (
                                <option key={p.id} value={p.id}>
                                    {p.label} ({p.chance}% win chance)
                                </option>
                            ))}
                            <option value='custom'>Custom</option>
                        </select>
                    </label>

                    <div className='rc__grid'>
                        {field('rc-chance', 'Win chance', chance, v => { setChance(v); setPresetId('custom'); }, { min: 1, max: 99 }, '%')}
                        {field('rc-profit', 'Profit on win', profit, v => { setProfit(v); setPresetId('custom'); }, { min: 1, step: 1 }, '% of stake')}
                        {field('rc-martingale', 'Martingale', martingale, setMartingale, { min: 1, step: 0.1 }, 'x')}
                        {field('rc-steps', 'Losses to cover', steps, setSteps, { min: 1, max: 15, step: 1 })}
                        {field('rc-tp', 'Take profit', tpMultiple, setTpMultiple, { min: 0, step: 1 }, 'x stake')}
                    </div>
                    <p className='rc__hint'>Profit on win is filled in from Deriv's usual payout. Check the payout shown before you buy and adjust if it differs.</p>
                </section>

                <section className='rc__results' aria-label='Results'>
                    <div className='rc__tiles'>
                        <div className='rc__tile rc__tile--stake'>
                            <span>Starting stake</span>
                            <strong>{money(r.base)}</strong>
                            <small>{currency}</small>
                        </div>
                        <div className='rc__tile rc__tile--tp'>
                            <span>Take profit</span>
                            <strong>{money(r.takeProfit)}</strong>
                            <small>{currency}</small>
                        </div>
                        <div className='rc__tile rc__tile--sl'>
                            <span>Stop loss</span>
                            <strong>{money(r.stopLoss)}</strong>
                            <small>
                                {currency} - {r.n} losses in a row
                            </small>
                        </div>
                    </div>

                    <div className={`rc__meter ${severity}`}>
                        <div className='rc__meter-head'>
                            <span>Stop loss uses</span>
                            <strong>{pct(r.stopLossShare)} of your capital</strong>
                        </div>
                        <div className='rc__meter-track'>
                            <span style={{ width: `${Math.min(100, r.stopLossShare * 100)}%` }} />
                        </div>
                    </div>

                    <dl className='rc__facts'>
                        <div>
                            <dt>Chance of {r.n} losses in a row</dt>
                            <dd>{pct(r.streakChance, 2)} each time a run starts</dd>
                        </div>
                        <div>
                            <dt>Martingale needed to recover in one win</dt>
                            <dd>{Number.isFinite(r.recoveryMultiplier) ? `${r.recoveryMultiplier.toFixed(2)}x or more` : '-'}</dd>
                        </div>
                        <div>
                            <dt>Average result per trade</dt>
                            <dd className={r.expected < 0 ? 'is-neg' : 'is-pos'}>
                                {r.expected >= 0 ? '+' : ''}
                                {pct(r.expected)} of the stake
                            </dd>
                        </div>
                    </dl>

                    {r.tooSmall && <p className='rc__alert is-warn'>Deriv's minimum stake is 0.35. Raise your capital or risk per trade.</p>}
                    {r.stopLossShare > 0.5 && (
                        <p className='rc__alert is-danger'>One full losing streak would cost more than half your capital. Lower the martingale or the losses to cover.</p>
                    )}
                    {r.m < r.recoveryMultiplier && r.m > 1 && (
                        <p className='rc__alert is-info'>
                            With {r.m}x, a win after several losses won't fully recover them. Use {r.recoveryMultiplier.toFixed(2)}x or
                            more for full recovery, which also raises the stop loss.
                        </p>
                    )}

                    <div className='rc__table-wrap'>
                        <table className='rc__table'>
                            <thead>
                                <tr>
                                    <th>Trade</th>
                                    <th>Stake</th>
                                    <th>Spent so far</th>
                                    <th>Net if this wins</th>
                                </tr>
                            </thead>
                            <tbody>
                                {r.ladder.map(row => (
                                    <tr key={row.step}>
                                        <td>{row.step === 1 ? '1 (start)' : `${row.step} (after ${row.step - 1} loss${row.step > 2 ? 'es' : ''})`}</td>
                                        <td>{money(row.stake)}</td>
                                        <td>{money(row.spent)}</td>
                                        <td className={row.ifWin >= 0 ? 'is-pos' : 'is-neg'}>
                                            {row.ifWin >= 0 ? '+' : ''}
                                            {money(row.ifWin)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <p className='rc__note'>
                        Every contract here pays a little less than its true odds, so the average result per trade is
                        slightly negative whatever the martingale. Martingale changes how wins and losses are spread out,
                        not the average.
                    </p>
                </section>
            </div>
        </div>
    );
});

export default RiskCalculator;