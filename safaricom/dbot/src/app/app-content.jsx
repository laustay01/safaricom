import React, { useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { ToastContainer } from 'react-toastify';
import useLiveChat from '@/components/chat/useLiveChat';
import { BOT_RESTRICTED_COUNTRIES_LIST } from '@/components/layout/header/utils';
import ChunkLoader from '@/components/loader/chunk-loader';
import { getUrlBase } from '@/components/shared';
import TncStatusUpdateModal from '@/components/tnc-status-update-modal';
import TransactionDetailsModal from '@/components/transaction-details';
import { api_base, ApiHelpers, ServerTime } from '@/external/bot-skeleton';
import { V2GetActiveToken } from '@/external/bot-skeleton/services/api/appId';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import useIntercom from '@/hooks/useIntercom';
import { useStore } from '@/hooks/useStore';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import useTrackjs from '@/hooks/useTrackjs';
import initDatadog from '@/utils/datadog';
import initHotjar from '@/utils/hotjar';
import { IS_EMBEDDED } from '../embed/embedded';
import { setSmartChartsPublicPath } from '@deriv/deriv-charts';
import { ThemeProvider } from '@deriv-com/quill-ui';
import { localize } from '@deriv-com/translations';
import Audio from '../components/audio';
import BlocklyLoading from '../components/blockly-loading';
import BotResultModal from '../components/bot-result-modal/bot-result-modal';
import BotStopped from '../components/bot-stopped';
import BotBuilder from '../pages/bot-builder';
import Main from '../pages/main';
import './app.scss';
import 'react-toastify/dist/ReactToastify.css';
import '../components/bot-notification/bot-notification.scss';

const BOOT_TIMEOUT_MS = 15000;
const SYMBOLS_TIMEOUT_MS = 10000;

const AppContent = observer(() => {
    const [is_api_initialized, setIsApiInitialized] = React.useState(false);
    const [is_loading, setIsLoading] = React.useState(true);
    const bootReleasedRef = React.useRef(false);
    const symbolPollRef = React.useRef(null);
    const [is_eu_error_loading, setIsEuErrorLoading] = React.useState(true);
    const store = useStore();
    const { app, transactions, common, client } = store;
    const { showDigitalOptionsMaltainvestError } = app;
    const { is_dark_mode_on } = useThemeSwitcher();

    const { recovered_transactions, recoverPendingContracts } = transactions;
    const is_subscribed_to_msg_listener = React.useRef(false);
    const msg_listener = React.useRef(null);
    const { connectionStatus } = useApiBase();
    const { initTrackJS } = useTrackjs();

    initTrackJS(client.loginid);

    const livechat_client_information = {
        is_client_store_initialized: client?.is_logged_in ? !!client?.account_settings?.email : !!client,
        is_logged_in: client?.is_logged_in,
        loginid: client?.loginid,
        landing_company_shortcode: client?.landing_company_shortcode,
        currency: client?.currency,
        residence: client?.residence,
        email: client?.account_settings?.email,
        first_name: client?.account_settings?.first_name,
        last_name: client?.account_settings?.last_name,
    };

    useLiveChat(livechat_client_information);

    const token = V2GetActiveToken() ?? null;
    useIntercom(token);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED) {
            setIsApiInitialized(true);
            common.setSocketOpened(true);
        } else if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            common.setSocketOpened(false);
        }
    }, [common, connectionStatus]);

    const { current_language } = common;
    const html = document.documentElement;
    React.useEffect(() => {
        html?.setAttribute('lang', current_language.toLowerCase());
        html?.setAttribute('dir', current_language.toLowerCase() === 'ar' ? 'rtl' : 'ltr');
    }, [current_language, html]);

    // Check for EU client error early
    const is_eu_country = client?.is_eu_country;
    const clients_logged_out_country_code = client?.clients_country;
    const clients_logged_in_country_code = client?.account_settings?.country_code;
    const is_client_logged_in = client?.is_logged_in;

    useEffect(() => {
        const bot_restricted_countries = BOT_RESTRICTED_COUNTRIES_LIST();

        if (!client.is_logged_in) {
            // For logged out users
            if (clients_logged_out_country_code) {
                const is_restricted = !!bot_restricted_countries[clients_logged_out_country_code];
                setIsEuErrorLoading(client.is_eu_country && is_restricted);
            }
        } else {
            // For logged in users
            if (clients_logged_in_country_code) {
                const is_restricted = !!bot_restricted_countries[clients_logged_in_country_code];
                setIsEuErrorLoading(is_restricted);
            }
        }
    }, [is_eu_country, clients_logged_out_country_code, clients_logged_in_country_code, is_client_logged_in]);

    const handleMessage = React.useCallback(
        ({ data }) => {
            if (data?.msg_type === 'proposal_open_contract' && !data?.error) {
                const { proposal_open_contract } = data;
                if (
                    proposal_open_contract?.status !== 'open' &&
                    !recovered_transactions?.includes(proposal_open_contract?.contract_id)
                ) {
                    recoverPendingContracts(proposal_open_contract);
                }
            }
        },
        [recovered_transactions, recoverPendingContracts]
    );

    React.useEffect(() => {
        setSmartChartsPublicPath(getUrlBase('/js/smartcharts/'));
    }, []);

    React.useEffect(() => {
        // Subscribe to API messages only once the user is logged in and not already subscribed
        if (!is_subscribed_to_msg_listener.current && client.is_logged_in && is_api_initialized && api_base?.api) {
            is_subscribed_to_msg_listener.current = true;
            msg_listener.current = api_base.api.onMessage()?.subscribe(handleMessage);
        }
        return () => {
            if (is_subscribed_to_msg_listener.current && msg_listener.current) {
                is_subscribed_to_msg_listener.current = false;
                msg_listener.current.unsubscribe?.();
            }
        };
    }, [is_api_initialized, client.is_logged_in, client.loginid, handleMessage, connectionStatus]);

    React.useEffect(() => {
        showDigitalOptionsMaltainvestError(client, common);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [client.is_options_blocked, client.account_settings?.country_code, client.clients_country]);

    const init = () => {
        ServerTime.init(common);
        app.setDBotEngineStores();
        ApiHelpers.setInstance(app.api_helpers_store);
        import('@/utils/gtm').then(({ default: GTM }) => {
            GTM.init(store);
        });
    };

    const finishBoot = () => {
        bootReleasedRef.current = true;
        setIsLoading(false);
    };

    const changeActiveSymbolLoadingState = () => {
        init();

        const retrieveActiveSymbols = () => {
            const active_symbols = ApiHelpers?.instance?.active_symbols;
            if (!active_symbols?.retrieveActiveSymbols) {
                finishBoot();
                return;
            }

            let timeoutId = 0;
            const timeout = new Promise((_, reject) => {
                timeoutId = window.setTimeout(
                    () => reject(new Error('Active symbols boot timed out')),
                    SYMBOLS_TIMEOUT_MS
                );
            });
            const symbolsPromise = active_symbols.retrieveActiveSymbols(true);
            symbolsPromise.catch(() => undefined);

            Promise.race([symbolsPromise, timeout])
                .catch(error => {
                    console.error('Failed to load markets during startup:', error);
                })
                .finally(() => {
                    window.clearTimeout(timeoutId);
                    finishBoot();
                });
        };

        if (symbolPollRef.current) {
            clearInterval(symbolPollRef.current);
            symbolPollRef.current = null;
        }

        if (ApiHelpers?.instance?.active_symbols) {
            retrieveActiveSymbols();
            return;
        }

        symbolPollRef.current = setInterval(() => {
            if (ApiHelpers?.instance?.active_symbols) {
                clearInterval(symbolPollRef.current);
                symbolPollRef.current = null;
                retrieveActiveSymbols();
            }
        }, 1000);
    };

    React.useEffect(() => {
        const timeoutId = window.setTimeout(() => {
            if (symbolPollRef.current) {
                clearInterval(symbolPollRef.current);
                symbolPollRef.current = null;
            }
            finishBoot();
        }, BOOT_TIMEOUT_MS);

        return () => {
            window.clearTimeout(timeoutId);
            if (symbolPollRef.current) {
                clearInterval(symbolPollRef.current);
                symbolPollRef.current = null;
            }
        };
        // Boot watchdog must run once. finishBoot only flips refs and state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    React.useEffect(() => {
        if (is_api_initialized) {
            init();
            if (!bootReleasedRef.current) {
                setIsLoading(true);
            }
            if (!client.is_logged_in) {
                changeActiveSymbolLoadingState();
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_api_initialized]);

    React.useEffect(() => {
        // Match V2 behavior: don't block UI on landing_company flag during refresh.
        if (client.is_logged_in && is_api_initialized) {
            changeActiveSymbolLoadingState();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_api_initialized, client.loginid, client.is_logged_in]);

    useEffect(() => {
        // Embedded in elitetrader: no session recording or monitoring into the
        // stand-alone app's Hotjar / Datadog accounts. elitetrader owns analytics.
        if (IS_EMBEDDED) return;
        initDatadog(true);
        if (client) {
            initHotjar(client);
        }
    }, []);

    if (common?.error) return null;

    // AuthLoadingWrapper removed: it held back the Bot Builder and its components
    // for logged-out visitors. Everything now renders as soon as boot finishes,
    // logged in or not.
    return is_loading ? (
        <ChunkLoader message={is_eu_error_loading ? '' : localize('Initializing Deriv Bot account...')} />
    ) : (
        <ThemeProvider theme={is_dark_mode_on ? 'dark' : 'light'}>
            <BlocklyLoading />
            <div className='bot-dashboard bot' data-testid='dt_bot_dashboard'>
                <Audio />
                <Main />
                <BotBuilder />
                <BotStopped />
                <BotResultModal />
                <TransactionDetailsModal />
                <ToastContainer limit={3} draggable={false} />
                <TncStatusUpdateModal />
            </div>
        </ThemeProvider>
    );
});

export default AppContent;