import { useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { getPublicApi } from './deriv-public-api';
import { useStore } from '@/hooks/useStore';
import {
    ActiveSymbolsRequest,
    ServerTimeRequest,
    TicksHistoryResponse,
    TicksStreamRequest,
    TradingTimesRequest,
} from '@deriv/api-types';
import { ChartTitle, SmartChart } from '@deriv/deriv-charts';
import { useDevice } from '@deriv-com/ui';
import ToolbarWidgets from './toolbar-widgets';
import MarketAnalysis from './market-analysis';
import '@deriv/deriv-charts/dist/smartcharts.css';

type TSubscription = {
    [key: string]: null | {
        unsubscribe?: () => void;
    };
};

type TError = null | {
    error?: {
        code?: string;
        message?: string;
    };
};

const subscriptions: TSubscription = {};

/* ------------------------------------------------------------------ */
/* New Deriv API -> SmartCharts compatibility                          */
/* The new API renamed symbol -> underlying_symbol, display_name ->     */
/* underlying_symbol_name, dropped the translated display fields, and   */
/* made echo_req optional. SmartCharts still reads the legacy names.   */
/* ------------------------------------------------------------------ */

const MARKET_NAMES: Record<string, string> = {
    synthetic_index: 'Derived',
    forex: 'Forex',
    indices: 'Stock Indices',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    basket_index: 'Baskets',
};

const titleCase = (code?: string) =>
    (code || '')
        .split('_')
        .filter(Boolean)
        .map(word => word[0].toUpperCase() + word.slice(1))
        .join(' ');

// Adds legacy aliases (symbol, display_name, symbol_type) wherever the new names appear
const withLegacySymbolFields = (value: any): any => {
    if (Array.isArray(value)) return value.map(withLegacySymbolFields);
    if (!value || typeof value !== 'object') return value;
    const out: any = {};
    Object.keys(value).forEach(key => {
        out[key] = withLegacySymbolFields(value[key]);
    });
    if (out.underlying_symbol !== undefined && out.symbol === undefined) out.symbol = out.underlying_symbol;
    if (out.underlying_symbol_name !== undefined && out.display_name === undefined) {
        out.display_name = out.underlying_symbol_name;
    }
    if (out.underlying_symbol_type !== undefined && out.symbol_type === undefined) {
        out.symbol_type = out.underlying_symbol_type;
    }
    return out;
};

// Fills the display fields SmartCharts uses to group markets in its symbol picker
const withActiveSymbolDefaults = (s: any) => ({
    ...s,
    pip: s.pip ?? s.pip_size,
    market_display_name: s.market_display_name ?? MARKET_NAMES[s.market] ?? titleCase(s.market),
    submarket_display_name: s.submarket_display_name ?? titleCase(s.submarket),
    subgroup_display_name: s.subgroup_display_name ?? titleCase(s.subgroup || 'none'),
    exchange_is_open: s.exchange_is_open ?? 1,
    is_trading_suspended: s.is_trading_suspended ?? 0,
});

const normalizeApiResponse = (response: any) => {
    if (!response || typeof response !== 'object') return response;
    const normalized = withLegacySymbolFields(response);
    if (Array.isArray(normalized.active_symbols)) {
        normalized.active_symbols = normalized.active_symbols.map(withActiveSymbolDefaults);
    }
    return normalized;
};

// echo_req is no longer guaranteed, so put the original request back for SmartCharts
const withEchoReq = (data: any, req: TicksStreamRequest) =>
    data && typeof data === 'object' && !data.echo_req ? { ...data, echo_req: req } : data;

// Gives up on a request that never answers (e.g. a dead legacy connection)
const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject({ error: { code: 'Timeout', message: 'Request timed out' } }), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            reason => {
                clearTimeout(timer);
                reject(reason);
            }
        );
    });

// A real reply from Deriv (e.g. MarketIsClosed) vs. the connection itself not working
const isServerReply = (e: any) => !!e?.error?.code && !['Timeout', 'ConnectionError', 'ConnectionClosed'].includes(e.error.code);

const Chart = observer(({ show_digits_stats }: { show_digits_stats: boolean }) => {
    const barriers: [] = [];
    const { common, ui } = useStore();
    const { chart_store, run_panel, dashboard } = useStore();
    const [isSafari, setIsSafari] = useState(false);

    const {
        chart_type,
        getMarketsOrder,
        granularity,
        onSymbolChange,
        setChartStatus,
        symbol,
        updateChartType,
        updateGranularity,
        updateSymbol,
        setChartSubscriptionId,
        chart_subscription_id,
    } = chart_store;
    const chartSubscriptionIdRef = useRef(chart_subscription_id);
    const { isDesktop, isMobile } = useDevice();
    const { is_drawer_open } = run_panel;
    const { is_chart_modal_visible } = dashboard;
    const settings = {
        assetInformation: false, // ui.is_chart_asset_info_visible,
        countdown: true,
        isHighestLowestMarkerEnabled: false, // TODO: Pending UI,
        language: common.current_language.toLowerCase(),
        position: ui.is_chart_layout_default ? 'bottom' : 'left',
        theme: ui.is_dark_mode_on ? 'dark' : 'light',
    };

    useEffect(() => {
        // Safari browser detection
        const isSafariBrowser = () => {
            const ua = navigator.userAgent.toLowerCase();
            return ua.indexOf('safari') !== -1 && ua.indexOf('chrome') === -1 && ua.indexOf('android') === -1;
        };

        setIsSafari(isSafariBrowser());

        return () => {
            Object.keys(subscriptions).forEach(id => {
                subscriptions[id]?.unsubscribe?.();
                delete subscriptions[id];
            });
            try {
                apiRef.current?.forgetAll?.('ticks');
            } catch {
                /* noop */
            }
        };
    }, []);

    useEffect(() => {
        chartSubscriptionIdRef.current = chart_subscription_id;
    }, [chart_subscription_id]);

    useEffect(() => {
        if (!symbol) updateSymbol();
    }, [symbol, updateSymbol]);

    // Uses the app's chart connection first. If it is missing or doesn't answer (legacy connection
    // on the new API), the chart switches to the new API's public market-data channel.
    const publicApi = getPublicApi();
    const apiRef = useRef<any>(chart_api?.api || publicApi);

    const sendRequest = async (req: any) => {
        const api = apiRef.current;
        if (api && api !== publicApi) {
            try {
                return await withTimeout(api.send(req), 8000);
            } catch (e) {
                if (isServerReply(e)) throw e;
                // eslint-disable-next-line no-console
                console.warn('Chart: app chart connection not responding, switching to public market data');
                apiRef.current = publicApi;
            }
        }
        return publicApi.send(req);
    };

    // chart_store picks its default symbol from active_symbols using the legacy `symbol` field.
    // On the new API that field is `underlying_symbol`, so the store can end up with no symbol and
    // the chart never renders. If that happens, pick one here from the normalized list.
    const [fallbackSymbol, setFallbackSymbol] = useState('');
    useEffect(() => {
        if (symbol) return undefined;
        let cancelled = false;
        const timer = setTimeout(async () => {
            if (cancelled) return;
            try {
                const response = await requestAPI({ active_symbols: 'brief' } as ActiveSymbolsRequest);
                const list: any[] = response?.active_symbols ?? [];
                const open = list.filter(s => s.symbol && Number(s.exchange_is_open) !== 0);
                const pick =
                    open.find(s => s.symbol === 'R_100') ||
                    open.find(s => s.market === 'synthetic_index') ||
                    open[0] ||
                    list[0];
                if (cancelled || !pick?.symbol) return;
                setFallbackSymbol(pick.symbol);
                try {
                    onSymbolChange?.(pick.symbol); // let the store remember it too
                } catch {
                    /* store may expect a different argument; the local fallback still works */
                }
            } catch (e) {
                // eslint-disable-next-line no-console
                console.error('Chart: could not load symbols', (e as TError)?.error?.message || e);
            }
        }, 1500);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbol]);

    const chart_symbol = symbol || fallbackSymbol;

    async function requestAPI(req: ServerTimeRequest | ActiveSymbolsRequest | TradingTimesRequest) {
        const response = await sendRequest(req);
        return normalizeApiResponse(response);
    }

    const requestForgetStream = (subscription_id: string) => {
        if (!subscription_id) return;
        // Stop forwarding the old stream to the chart, then cancel it on the server
        subscriptions[subscription_id]?.unsubscribe?.();
        delete subscriptions[subscription_id];
        try {
            apiRef.current?.forget?.(subscription_id);
        } catch {
            /* noop */
        }
    };

    const requestSubscribe = async (req: TicksStreamRequest, callback: (data: any) => void) => {
        try {
            requestForgetStream(chartSubscriptionIdRef.current);
            const history = await sendRequest(req);
            const subscription_id = history?.subscription?.id;
            setChartSubscriptionId(subscription_id);
            if (history) callback(withEchoReq(history, req));
            if (req.subscribe === 1) {
                const stream_symbol = (req as any).ticks_history;
                const key = subscription_id || `symbol:${stream_symbol}`;
                subscriptions[key]?.unsubscribe?.();
                subscriptions[key] = apiRef.current
                    .onMessage()
                    ?.subscribe(({ data }: { data: TicksHistoryResponse }) => {
                        const msg = data as any;
                        // Only pass on this stream's messages (echo_req can't be relied on to filter any more).
                        // Match by subscription id, or by symbol for tick/candle updates when no id came back.
                        const same_stream = subscription_id
                            ? msg?.subscription?.id === subscription_id
                            : (msg?.msg_type === 'tick' && msg?.tick?.symbol === stream_symbol) ||
                              (msg?.msg_type === 'ohlc' && msg?.ohlc?.symbol === stream_symbol);
                        if (!same_stream) return;
                        callback(withEchoReq(msg, req));
                    });
            }
        } catch (e) {
            // eslint-disable-next-line no-console
            (e as TError)?.error?.code === 'MarketIsClosed' && callback([]); //if market is closed sending a empty array  to resolve
            console.log((e as TError)?.error?.message);
        }
    };

    if (!chart_symbol) return null;
    // Always true now: the public channel is available even when the app's chart connection isn't
    const is_connection_opened = true;
    return (
        <div
            className={classNames('dashboard__chart-wrapper', {
                'dashboard__chart-wrapper--expanded': is_drawer_open && isDesktop,
                'dashboard__chart-wrapper--modal': is_chart_modal_visible && isDesktop,
                'dashboard__chart-wrapper--safari': isSafari,
            })}
            dir='ltr'
        >
            <div className='chart-with-analysis'>
                <div className='chart-with-analysis__chart'>
            <SmartChart
                id='dbot'
                barriers={barriers}
                showLastDigitStats={show_digits_stats}
                chartControlsWidgets={null}
                enabledChartFooter={false}
                chartStatusListener={(v: boolean) => setChartStatus(!v)}
                toolbarWidget={() => (
                    <ToolbarWidgets
                        updateChartType={updateChartType}
                        updateGranularity={updateGranularity}
                        position={!isDesktop ? 'bottom' : 'top'}
                        isDesktop={isDesktop}
                    />
                )}
                chartType={chart_type}
                isMobile={isMobile}
                enabledNavigationWidget={isDesktop}
                granularity={granularity}
                requestAPI={requestAPI}
                requestForget={() => {}}
                requestForgetStream={() => {}}
                requestSubscribe={requestSubscribe}
                settings={settings}
                symbol={chart_symbol}
                topWidgets={() => <ChartTitle onChange={onSymbolChange} />}
                isConnectionOpened={is_connection_opened}
                getMarketsOrder={getMarketsOrder}
                isLive
                leftMargin={80}
            />
                </div>
                <MarketAnalysis symbol={chart_symbol} docked />
            </div>
        </div>
    );
});

export default Chart;