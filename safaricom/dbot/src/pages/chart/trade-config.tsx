import React, { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import './trade-config.scss';

type TSide = { type: string; label: string };
type TContract = { key: string; label: string; sides: TSide[]; needsDigit: boolean };
type TTrade = { id: string; label: string; stake: number; currency: string; status: 'open' | 'won' | 'lost' | 'error'; profit?: number; note?: string };

const CONTRACTS: TContract[] = [
    { key: 'evenodd', label: 'Even / Odd', needsDigit: false, sides: [{ type: 'DIGITEVEN', label: 'Even' }, { type: 'DIGITODD', label: 'Odd' }] },
    { key: 'overunder', label: 'Over / Under', needsDigit: true, sides: [{ type: 'DIGITOVER', label: 'Over' }, { type: 'DIGITUNDER', label: 'Under' }] },
    { key: 'matchdiff', label: 'Matches / Differs', needsDigit: true, sides: [{ type: 'DIGITMATCH', label: 'Matches' }, { type: 'DIGITDIFF', label: 'Differs' }] },
    { key: 'risefall', label: 'Rise / Fall', needsDigit: false, sides: [{ type: 'CALL', label: 'Rise' }, { type: 'PUT', label: 'Fall' }] },
];

// The app's API rejects with the whole response when it has `error`; always resolve instead
const call = async (fn: () => Promise<any>): Promise<any> => {
    try {
        return (await fn()) || {};
    } catch (e: any) {
        return e && e.error ? e : { error: { message: e?.message || String(e) } };
    }
};

// Listens to every message on the app's connection; returns an unsubscribe function
const listen = (api: any, fn: (data: any) => void) => {
    if (typeof api?.onMessage === 'function') {
        const sub = api.onMessage().subscribe(({ data }: { data: any }) => fn(data));
        return () => sub?.unsubscribe?.();
    }
    const handler = (evt: MessageEvent) => {
        try {
            fn(JSON.parse(evt.data));
        } catch {
            /* ignore */
        }
    };
    api?.connection?.addEventListener('message', handler);
    return () => api?.connection?.removeEventListener('message', handler);
};

const isSettled = (poc: any) => Boolean(Number(poc?.is_sold)) || ['sold', 'won', 'lost'].includes(poc?.status);

// Over needs a digit 0-8, Under 1-9 (Deriv's limits)
const sideAllowed = (type: string, digit: number) => {
    if (type === 'DIGITOVER') return digit <= 8;
    if (type === 'DIGITUNDER') return digit >= 1;
    return true;
};

const TradeConfig = observer(({ symbol, marketName }: { symbol: string; marketName?: string }) => {
    const store = useStore() as any;
    const client = store?.client;
    const loginid: string = client?.loginid || '';
    const currency: string = client?.currency || 'USD';
    const isLoggedIn = !!(client?.is_logged_in ?? loginid);
    const isDemo = client?.is_virtual ?? /^VR/i.test(loginid);

    const [open, setOpen] = useState(true);
    const [contractKey, setContractKey] = useState('evenodd');
    const [digit, setDigit] = useState(4);
    const [stake, setStake] = useState('1');
    const [ticks, setTicks] = useState('1');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [trades, setTrades] = useState<TTrade[]>([]);

    const contract = CONTRACTS.find(c => c.key === contractKey) || CONTRACTS[0];
    const amount = Number(stake);
    const duration = Math.round(Number(ticks));
    const stakeValid = Number.isFinite(amount) && amount >= 0.35;
    const ticksValid = Number.isInteger(duration) && duration >= 1 && duration <= 10;

    const updateTrade = (id: string, patch: Partial<TTrade>) =>
        setTrades(list => list.map(t => (t.id === id ? { ...t, ...patch } : t)));

    const watchContract = (api: any, contractId: string | number, id: string) => {
        const target = String(contractId);
        let subId: string | null = null;
        let done = false;
        const finish = () => {
            done = true;
            stop();
            clearTimeout(timer);
            if (subId) call(() => api.send({ forget: subId }));
        };
        const stop = listen(api, data => {
            if (done || data?.msg_type !== 'proposal_open_contract') return;
            const poc = data.proposal_open_contract;
            if (String(poc?.contract_id) !== target) return;
            if (!subId && data?.subscription?.id) subId = data.subscription.id;
            try {
                store?.transactions?.onBotContractEvent?.({
                    ...poc,
                    buy_price: Number(poc.buy_price),
                    sell_price: poc.sell_price !== undefined ? Number(poc.sell_price) : poc.sell_price,
                    profit: poc.profit !== undefined ? Number(poc.profit) : poc.profit,
                    underlying: poc.underlying || poc.underlying_symbol || symbol,
                    display_name: poc.display_name || marketName || symbol,
                });
            } catch {
                /* transactions panel is optional */
            }
            if (isSettled(poc)) {
                const profit = Number(poc.profit ?? Number(poc.sell_price || 0) - Number(poc.buy_price || 0));
                updateTrade(id, { status: profit > 0 ? 'won' : 'lost', profit });
                finish();
            }
        });
        const timer = setTimeout(() => {
            if (!done) {
                updateTrade(id, { note: 'Result not received - check your statement' });
                finish();
            }
        }, 90000);
        call(() => api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 })).then(res => {
            if (res?.subscription?.id) subId = res.subscription.id;
            if (done && subId) call(() => api.send({ forget: subId }));
        });
    };

    const buy = async (side: TSide) => {
        const api = (api_base as any)?.api;
        if (!api || !isLoggedIn) {
            setMessage('Log in to place trades.');
            return;
        }
        if (!stakeValid || !ticksValid) {
            setMessage('Stake must be at least 0.35 and ticks between 1 and 10.');
            return;
        }

        setBusy(true);
        setMessage('');
        const id = `${Date.now()}-${side.type}`;
        const label = `${side.label}${contract.needsDigit ? ` ${digit}` : ''} - ${duration} tick${duration > 1 ? 's' : ''}`;
        setTrades(list => [{ id, label, stake: amount, currency, status: 'open' as const }, ...list].slice(0, 6));

        const parameters: Record<string, any> = {
            amount,
            basis: 'stake',
            contract_type: side.type,
            currency,
            duration,
            duration_unit: 't',
            underlying_symbol: symbol, // new API name
            ...(contract.needsDigit ? { barrier: String(digit) } : {}),
        };

        let res = await call(() => api.send({ buy: '1', price: amount, parameters }));
        // Connection still on the legacy API: it expects `symbol` instead of `underlying_symbol`
        if (res.error && /symbol/i.test(String(res.error.message || ''))) {
            const { underlying_symbol, ...rest } = parameters;
            res = await call(() => api.send({ buy: '1', price: amount, parameters: { ...rest, symbol: underlying_symbol } }));
        }

        if (res.error || !res.buy?.contract_id) {
            const note = res.error?.message || 'Purchase failed';
            updateTrade(id, { status: 'error', note });
            setMessage(note);
        } else {
            try {
                store?.transactions?.onBotContractEvent?.({
                    contract_id: res.buy.contract_id,
                    transaction_ids: { buy: res.buy.transaction_id },
                    buy_price: Number(res.buy.buy_price),
                    currency,
                    contract_type: side.type,
                    underlying: symbol,
                    display_name: marketName || symbol,
                    date_start: res.buy.start_time || Math.floor(Date.now() / 1000),
                    status: 'open',
                });
            } catch {
                /* optional */
            }
            watchContract(api, res.buy.contract_id, id);
        }
        setBusy(false);
    };

    return (
        <section className='trade-config'>
            <button type='button' className='trade-config__head' onClick={() => setOpen(o => !o)} aria-expanded={open}>
                <h3>Trade</h3>
                <span className={`trade-config__account ${isDemo ? 'is-demo' : 'is-real'}`}>
                    {isLoggedIn ? `${isDemo ? 'Demo' : 'Real'} ${loginid}` : 'Not logged in'}
                </span>
                <span className='trade-config__chevron'>{open ? '\u2212' : '+'}</span>
            </button>

            {open && (
                <div className='trade-config__body'>
                    <div className='trade-config__types' role='radiogroup' aria-label='Trade type'>
                        {CONTRACTS.map(c => (
                            <button
                                key={c.key}
                                type='button'
                                role='radio'
                                aria-checked={contractKey === c.key}
                                className={contractKey === c.key ? 'is-active' : ''}
                                onClick={() => setContractKey(c.key)}
                            >
                                {c.label}
                            </button>
                        ))}
                    </div>

                    <div className='trade-config__fields'>
                        <label>
                            <span>Stake ({currency})</span>
                            <input type='number' min={0.35} step={0.01} value={stake} onChange={e => setStake(e.target.value)} />
                        </label>
                        <label>
                            <span>Ticks</span>
                            <input type='number' min={1} max={10} step={1} value={ticks} onChange={e => setTicks(e.target.value)} />
                        </label>
                        {contract.needsDigit && (
                            <label>
                                <span>Digit</span>
                                <select value={digit} onChange={e => setDigit(Number(e.target.value))}>
                                    {Array.from({ length: 10 }, (_, d) => (
                                        <option key={d} value={d}>
                                            {d}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>

                    <div className='trade-config__buy'>
                        {contract.sides.map((side, i) => (
                            <button
                                key={side.type}
                                type='button'
                                className={i === 0 ? 'is-first' : 'is-second'}
                                onClick={() => buy(side)}
                                disabled={busy || !symbol || !isLoggedIn || !sideAllowed(side.type, digit)}
                            >
                                Buy {side.label}
                                {contract.needsDigit ? ` ${digit}` : ''}
                            </button>
                        ))}
                    </div>

                    <p className='trade-config__hint'>
                        {marketName || symbol} - each click places one trade at the stake above.
                    </p>
                    {message && <p className='trade-config__message'>{message}</p>}

                    {trades.length > 0 && (
                        <ul className='trade-config__trades'>
                            {trades.map(t => (
                                <li key={t.id} className={`is-${t.status}`}>
                                    <span>{t.label}</span>
                                    <span>
                                        {t.status === 'open' && 'Open'}
                                        {t.status === 'error' && 'Failed'}
                                        {(t.status === 'won' || t.status === 'lost') &&
                                            `${(t.profit ?? 0) >= 0 ? '+' : ''}${(t.profit ?? 0).toFixed(2)} ${t.currency}`}
                                    </span>
                                    {t.note && <small>{t.note}</small>}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </section>
    );
});

export default TradeConfig;