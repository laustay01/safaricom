import Cookies from 'js-cookie';
import { useEffect, useMemo, useState } from 'react';
import { crypto_currencies_display_order, fiat_currencies_display_order } from '@/components/shared';
import {
    AUTH_REDIRECT_BASE_URL,
    clearCodeVerifier,
    clearOAuthState,
    validateCSRFToken,
} from '@/components/shared/utils/config/config';
import { generateDerivApiInstance } from '@/external/bot-skeleton/services/api/appId';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { setLoginError } from '@/hooks/useOAuthCallback';
import OAuthTokenExchangeService from '@/services/oauth-token-exchange.service';
import { clearAuthData } from '@/utils/auth-utils';
import { clearExplicitLogout, hasExplicitLogout } from '@/utils/logout-sync';
import { OAUTH_RETURN_PATH_KEY } from '@/utils/oauth-redirect-uri';
import { handleSilentReloginError } from '@/utils/silent-relogin';
import { Callback } from '@deriv-com/auth-client';
import { Button } from '@deriv-com/ui';

/**
 * Gets the selected currency or falls back to appropriate defaults
 */
const getSelectedCurrency = (
    tokens: Record<string, string>,
    clientAccounts: Record<string, any>,
    state: any
): string => {
    const getQueryParams = new URLSearchParams(window.location.search);
    const currency =
        (state && state?.account) ||
        getQueryParams.get('account') ||
        sessionStorage.getItem('query_param_currency') ||
        '';
    const firstAccountKey = tokens.acct1;
    const firstAccountCurrency = clientAccounts[firstAccountKey]?.currency;

    const validCurrencies = [...fiat_currencies_display_order, ...crypto_currencies_display_order];
    if (tokens.acct1?.startsWith('VR') || currency === 'demo') return 'demo';
    if (currency && validCurrencies.includes(currency.toUpperCase())) return currency;
    return firstAccountCurrency || 'USD';
};

const CallbackPage = () => {
    const OAUTH_LAST_PROCESSED_CODE_KEY = 'oauth_last_processed_code';
    const has_legacy_callback_payload = useMemo(() => {
        const params = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const hasAccountTokens =
            ['acct1', 'token1', 'cur1'].some(key => params.has(key)) ||
            ['acct1', 'token1', 'cur1'].some(key => hashParams.has(key));
        return hasAccountTokens;
    }, []);
    const has_oauth_code_param = useMemo(() => {
        const params = new URLSearchParams(window.location.search);
        return Boolean(params.get('code'));
    }, []);
    const has_oauth_error = useMemo(() => {
        const params = new URLSearchParams(window.location.search);
        return Boolean(params.get('error'));
    }, []);
    const [code_error, setCodeError] = useState('');

    useEffect(() => {
        if (has_oauth_error) {
            const params = new URLSearchParams(window.location.search);
            const error = params.get('error');
            const description = params.get('error_description');
            clearOAuthState();
            clearCodeVerifier();

            if (error && error !== 'access_denied' && hasExplicitLogout()) clearExplicitLogout();
            if (!handleSilentReloginError(error) && error !== 'access_denied') {
                setLoginError(description || error || 'Login failed.');
            }

            window.location.replace(AUTH_REDIRECT_BASE_URL);
            return;
        }

        if (!has_oauth_code_param && !has_legacy_callback_payload) {
            window.location.replace(AUTH_REDIRECT_BASE_URL);
        }
    }, [has_legacy_callback_payload, has_oauth_code_param, has_oauth_error]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code');
        const returnedState = params.get('state');
        if (!code) return;
        const lastProcessedCode = sessionStorage.getItem(OAUTH_LAST_PROCESSED_CODE_KEY);
        if (lastProcessedCode === code) {
            // Prevent reusing one-time OAuth code on refresh/replay.
            window.history.replaceState({}, '', '/callback');
            setCodeError('This login link was already used. Please login again.');
            setLoginError('This login link was already used. Please login again.');
            return;
        }

        // generateOAuthURL stores the state as the CSRF token.
        if (!returnedState || !validateCSRFToken(returnedState)) {
            setCodeError('Login validation failed. Please try again.');
            setLoginError('Login validation failed. Please try again.');
            return;
        }

        // Remove sensitive query params immediately to prevent accidental code replay.
        window.history.replaceState({}, '', '/callback');
        sessionStorage.setItem(OAUTH_LAST_PROCESSED_CODE_KEY, code);

        OAuthTokenExchangeService.exchangeCodeForToken(code)
            .then(response => {
                if (response?.access_token) {
                    const returnPath = sessionStorage.getItem(OAUTH_RETURN_PATH_KEY) || '/';
                    sessionStorage.removeItem(OAUTH_RETURN_PATH_KEY);
                    const destination = new URL(returnPath, AUTH_REDIRECT_BASE_URL);
                    if (destination.origin !== AUTH_REDIRECT_BASE_URL) {
                        window.location.replace(AUTH_REDIRECT_BASE_URL);
                        return;
                    }
                    window.location.replace(destination.toString());
                    return;
                }

                const message = response?.error_description || response?.error || 'Failed to complete login';
                setLoginError(message);
                setCodeError(message);
            })
            .catch(error => {
                const message = (error as Error)?.message || 'Failed to complete login';
                setLoginError(message);
                setCodeError(message);
            })
            .finally(() => {
                clearOAuthState();
            });
    }, []);

    if (has_oauth_code_param) {
        // V2 (PKCE): token exchange runs in useEffect — never redirect here or the code is never exchanged.
        if (code_error) {
            return (
                <div style={{ padding: '24px' }}>
                    <p>{code_error}</p>
                    <a href={AUTH_REDIRECT_BASE_URL} style={{ color: 'var(--text-general, #c2c2c2)' }}>
                        Return to app
                    </a>
                </div>
            );
        }
        return <div style={{ padding: '24px' }}>Completing sign in…</div>;
    }

    if (!has_legacy_callback_payload) {
        return <div style={{ padding: '24px' }}>Redirecting...</div>;
    }

    return (
        <Callback
            onSignInSuccess={async (tokens: Record<string, string>, rawState: unknown) => {
                const state = rawState as { account?: string } | null;
                const accountsList: Record<string, string> = {};
                const clientAccounts: Record<string, { loginid: string; token: string; currency: string }> = {};

                for (const [key, value] of Object.entries(tokens)) {
                    if (key.startsWith('acct')) {
                        const tokenKey = key.replace('acct', 'token');
                        if (tokens[tokenKey]) {
                            accountsList[value] = tokens[tokenKey];
                            clientAccounts[value] = {
                                loginid: value,
                                token: tokens[tokenKey],
                                currency: '',
                            };
                        }
                    } else if (key.startsWith('cur')) {
                        const accKey = key.replace('cur', 'acct');
                        if (tokens[accKey]) {
                            clientAccounts[tokens[accKey]].currency = value;
                        }
                    }
                }

                localStorage.setItem('accountsList', JSON.stringify(accountsList));
                localStorage.setItem('clientAccounts', JSON.stringify(clientAccounts));
                // Legacy callback path must keep legacy websocket/app_id auth mode.
                sessionStorage.setItem('auth_mode', 'legacy');
                sessionStorage.removeItem('v2_ws_url');
                sessionStorage.removeItem('auth_info');

                let is_token_set = false;
                const api = await generateDerivApiInstance();
                if (api) {
                    const { authorize, error } = await api.authorize(tokens.token1);
                    api.disconnect();
                    if (error) {
                        // Check if the error is due to an invalid token
                        if (error.code === 'InvalidToken') {
                            is_token_set = true;
                            const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';
                            // Hooks can't be called inside this async callback; read the flag useTMB sets.
                            const is_tmb_enabled = Boolean(window.is_tmb_enabled);
                            if (!isV2Session && Cookies.get('logged_state') === 'true' && !is_tmb_enabled) {
                                globalObserver.emit('InvalidToken', { error });
                            }
                            if (Cookies.get('logged_state') === 'false') {
                                clearAuthData();
                            }
                        }
                    } else {
                        localStorage.setItem('callback_token', authorize.toString());
                        const clientAccountsArray = Object.values(clientAccounts);
                        const firstId = authorize?.account_list[0]?.loginid;
                        const filteredTokens = clientAccountsArray.filter(account => account.loginid === firstId);
                        if (filteredTokens.length) {
                            localStorage.setItem('authToken', filteredTokens[0].token);
                            localStorage.setItem('active_loginid', filteredTokens[0].loginid);
                            is_token_set = true;
                        }
                    }
                }
                if (!is_token_set) {
                    localStorage.setItem('authToken', tokens.token1);
                    localStorage.setItem('active_loginid', tokens.acct1);
                }

                // Determine the appropriate currency to use
                const selected_currency = getSelectedCurrency(tokens, clientAccounts, state);
                window.location.replace(`${AUTH_REDIRECT_BASE_URL}/?account=${selected_currency}`);
            }}
            renderReturnButton={() => {
                return (
                    <Button
                        className='callback-return-button'
                        onClick={() => {
                            window.location.href = '/';
                        }}
                    >
                        {'Return to Bot'}
                    </Button>
                );
            }}
        />
    );
};

export default CallbackPage;
