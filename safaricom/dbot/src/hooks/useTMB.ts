import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Cookies from 'js-cookie';
import { generateOAuthURL } from '@/components/shared';
import { V2_OAUTH_CLIENT_ID } from '@/components/shared/utils/config/config';
import { removeCookies } from '@/components/shared/utils/storage/storage';
import { api_base } from '@/external/bot-skeleton';
import { setAuthData } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { TAuthData } from '@/types/api-types';
import { authDebugLog } from '@/utils/auth-debug';
import { clearOAuthSession } from '@/utils/auth-utils';
import { requestSessionActive } from '@deriv-com/auth-client';

// Extend Window interface to include is_tmb_enabled property
declare global {
    interface Window {
        is_tmb_enabled?: boolean;
    }
}

type UseTMBReturn = {
    handleLogout: () => void;
    isOAuth2Enabled: boolean;
    is_tmb_enabled: boolean;
    onRenderTMBCheck: (fromLoginButton?: boolean, setIsAuthenticating?: (value: boolean) => void) => Promise<void>;
    isTmbEnabled: () => Promise<boolean>;
    isInitialized: boolean;
    isTmbCheckComplete: boolean;
};

interface TokenItem {
    loginid?: string;
    token?: string;
    cur?: string;
}

interface TMBWebsocketTokens {
    active: boolean;
    tokens: TokenItem[];
    [key: string]: any;
}

const TMBState = {
    isInitialized: false,
    checkInProgress: false,
};

const useTMB = (): UseTMBReturn => {
    const hasLoggedRef = useRef(false);

    if (!hasLoggedRef.current) {
        hasLoggedRef.current = true;
    }

    // const isEndpointPage = useMemo(() => window.location.pathname.includes('endpoint'), []);
    const isCallbackPage = useMemo(() => window.location.pathname === '/callback', []);
    const domains = useMemo(
        () => ['deriv.com', 'deriv.dev', 'binary.sx', 'pages.dev', 'localhost', 'deriv.be', 'deriv.me'],
        []
    );
    const currentDomain = useMemo(() => window.location.hostname.split('.').slice(-2).join('.'), []);
    const isFirstPartyDerivDomain = useMemo(() => domains.includes(currentDomain), [domains, currentDomain]);

    const is_staging = useMemo(() => window.location.hostname.includes('staging'), []);
    const is_production = useMemo(() => !is_staging, [is_staging]);
    const isOAuth2Enabled = useMemo(() => is_production || is_staging, [is_production, is_staging]);
    const [is_tmb_enabled, setIsTmbEnabled] = useState(false);
    const [, setIsApiInitialized] = useState(false);
    const [isInitialized, setIsInitialized] = useState(false);
    const [isTmbCheckComplete, setIsTmbCheckComplete] = useState(false);
    const authTokenRef = useRef(localStorage.getItem('authToken'));
    const activeSessionsRef = useRef<TMBWebsocketTokens | undefined>(undefined);

    const getActiveSessions = useCallback(async (): Promise<TMBWebsocketTokens | undefined> => {
        if (isCallbackPage) return undefined;
        if (!isFirstPartyDerivDomain) {
            authDebugLog('skip_request_session_active_non_deriv_domain', { currentDomain });
            return undefined;
        }
        try {
            // Ensure auth-client always receives OAuth client id for session-active checks.
            // Some environments throw "Missing required parameter client_id" otherwise.
            return (await (requestSessionActive as any)({
                client_id: V2_OAUTH_CLIENT_ID,
            })) as TMBWebsocketTokens;
        } catch (error) {
            try {
                // Fallback signature for auth-client versions expecting camelCase.
                return (await (requestSessionActive as any)({
                    clientId: V2_OAUTH_CLIENT_ID,
                })) as TMBWebsocketTokens;
            } catch (fallbackError) {
                // eslint-disable-next-line no-console
                console.error('Failed to get active sessions', fallbackError);
                authDebugLog('request_session_active_failed', {
                    error: (fallbackError as Error)?.message || String(fallbackError),
                    client_id_present: !!V2_OAUTH_CLIENT_ID,
                });
                return undefined;
            }
        }
    }, [isCallbackPage, isFirstPartyDerivDomain, currentDomain]);

    const processTokens = useCallback((tokens: TokenItem[]) => {
        const accountsList: Record<string, string> = {};
        const clientAccounts: Record<string, { loginid: string; token: string; currency: string }> = {};

        tokens.forEach((token: TokenItem) => {
            if (token.loginid && token.token) {
                accountsList[token.loginid] = token.token;
                clientAccounts[token.loginid] = {
                    loginid: token.loginid,
                    token: token.token,
                    currency: token.cur || '',
                };
            }
        });

        return { accountsList, clientAccounts };
    }, []);

    // Use a ref to track if we've already determined TMB status
    const tmbStatusDeterminedRef = useRef(false);
    const tmbStatusPromiseRef = useRef<Promise<boolean> | null>(null);

    const isTmbEnabled = useCallback(async () => {
        // TMB active-session endpoint is first-party Deriv flow and fails with CORS on custom partner domains.
        // For white-label domains, keep TMB disabled and use the local OAuth/callback flow.
        if (!isFirstPartyDerivDomain) {
            // IMPORTANT: do not call React state setters from here because some callers
            // invoke isTmbEnabled() during render (e.g. header), which would cause
            // infinite re-render loops in production.
            window.is_tmb_enabled = false;
            authDebugLog('tmb_forced_off_non_deriv_domain', { currentDomain });
            return false;
        }

        // If we've already determined the status, return the cached value
        if (tmbStatusDeterminedRef.current) {
            return window.is_tmb_enabled === true;
        }

        // If we're already in the process of determining the status, wait for that promise
        if (tmbStatusPromiseRef.current) {
            return tmbStatusPromiseRef.current;
        }

        // Create a new promise to determine the status
        tmbStatusPromiseRef.current = (async () => {
            try {
                // Check if we have a manually set value in localStorage
                const storedValue = localStorage.getItem('is_tmb_enabled');

                // If localStorage value is explicitly set, use that value
                if (storedValue === 'true') {
                    window.is_tmb_enabled = true;
                    setIsTmbEnabled(true);
                    tmbStatusDeterminedRef.current = true;
                    return true;
                } else if (storedValue === 'false') {
                    window.is_tmb_enabled = false;
                    setIsTmbEnabled(false);
                    tmbStatusDeterminedRef.current = true;
                    return false;
                }

                // Otherwise, use the API value
                const url = is_staging
                    ? 'https://app-config-staging.firebaseio.com/remote_config/oauth/is_tmb_enabled.json'
                    : 'https://app-config-prod.firebaseio.com/remote_config/oauth/is_tmb_enabled.json';
                const response = await fetch(url);
                const result = await response.json();

                const isEnabled = !!result.dbot;

                // Update window property with API value and mark as determined
                window.is_tmb_enabled = isEnabled;
                setIsTmbEnabled(isEnabled);
                tmbStatusDeterminedRef.current = true;
                return isEnabled;
            } catch (e) {
                // eslint-disable-next-line no-console
                console.error(e);

                // Check if we have a manually set value in localStorage
                const storedValue = localStorage.getItem('is_tmb_enabled');

                // If localStorage value is explicitly set, use that value
                if (storedValue === 'true') {
                    window.is_tmb_enabled = true;
                    setIsTmbEnabled(true);
                    tmbStatusDeterminedRef.current = true;
                    return true;
                } else if (storedValue === 'false') {
                    window.is_tmb_enabled = false;
                    setIsTmbEnabled(false);
                    tmbStatusDeterminedRef.current = true;
                    return false;
                }

                // By default it will fallback to false if firebase error happens
                window.is_tmb_enabled = false;
                setIsTmbEnabled(false);
                tmbStatusDeterminedRef.current = true;
                return false;
            }
        })();

        return tmbStatusPromiseRef.current;
    }, [is_staging, isFirstPartyDerivDomain, currentDomain]);

    // Initialize the hook and check TMB status - only run once
    useEffect(() => {
        if (TMBState.isInitialized) {
            return; // Only run initialization once
        }

        TMBState.isInitialized = true;

        // Don't set states to true until all async operations are complete
        setIsInitialized(false);
        setIsTmbCheckComplete(false);

        // Add a safety timeout to ensure the hook always completes initialization
        const safetyTimeout = setTimeout(() => {
            setIsInitialized(true);
            setIsTmbCheckComplete(true);
        }, 2500);

        const initializeHook = async () => {
            try {
                // Pre-fetch active sessions if needed
                if (!isCallbackPage && window.is_tmb_enabled) {
                    try {
                        // This is a critical step - we need to await this
                        const activeSessions = await getActiveSessions();
                        activeSessionsRef.current = activeSessions;

                        // Process tokens in advance if available
                        if (
                            activeSessions?.active &&
                            Array.isArray(activeSessions.tokens) &&
                            activeSessions.tokens.length > 0
                        ) {
                            const { accountsList, clientAccounts } = processTokens(activeSessions.tokens);
                            localStorage.setItem('accountsList', JSON.stringify(accountsList));
                            localStorage.setItem('clientAccounts', JSON.stringify(clientAccounts));
                        }
                    } catch (error) {
                        console.error('Failed to pre-fetch active sessions:', error);
                    } finally {
                        setIsApiInitialized(true);
                    }
                } else {
                    setIsApiInitialized(true);
                }

                // Only after all operations are complete, mark as initialized
                setIsInitialized(true);
                setIsTmbCheckComplete(true);

                // Clear the safety timeout since we completed normally
                clearTimeout(safetyTimeout);
            } catch (error) {
                console.error('Failed to initialize TMB hook:', error);
                // Still mark as initialized to avoid blocking the app completely
                setIsInitialized(true);
                setIsTmbCheckComplete(true);

                // Clear the safety timeout since we're handling the error
                clearTimeout(safetyTimeout);
            }
        };

        // Start initialization immediately
        initializeHook();

        // Clean up the safety timeout if the component unmounts
        return () => {
            clearTimeout(safetyTimeout);
        };
    }, [isTmbEnabled, isCallbackPage, processTokens, getActiveSessions]);

    const logout = useCallback(async () => {
        try {
            localStorage.removeItem('authToken');
            localStorage.removeItem('active_loginid');
            localStorage.removeItem('clientAccounts');
            localStorage.removeItem('accountsList');
            localStorage.removeItem('special_rot_trade_account_id');
            clearOAuthSession();
            // Go to logged out version of the app instead of redirecting to OAuth
            window.location.reload();
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Failed to logout:', error);
            return handleLogout();
        }
    }, []);

    const handleLogout = useCallback(async () => {
        try {
            if (authTokenRef.current) await logout();
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Failed to logout', error);
        }
        removeCookies('affiliate_token', 'affiliate_tracking', 'utm_data', 'onfido_token', 'gclid');
        if (domains.includes(currentDomain)) {
            Cookies.set('logged_state', 'false', {
                domain: currentDomain,
                expires: 30,
                path: '/',
                secure: true,
            });
        }
    }, [logout, domains, currentDomain]);

    // Get account from URL query parameter
    const getAccountFromURL = useCallback(() => {
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('account');
    }, []);

    const onRenderTMBCheck = useCallback(
        async (fromLoginButton = false, setIsAuthenticating?: (value: boolean) => void) => {
            if (isCallbackPage) return;
            if (TMBState.checkInProgress) return;

            TMBState.checkInProgress = true;

            try {
                // Use pre-fetched active sessions if available, otherwise fetch them
                if (!window.is_tmb_enabled) {
                    console.warn('TMB is not enabled, skipping TMB check');
                    return;
                }
                let activeSessions = activeSessionsRef.current;

                if (!activeSessions && window.is_tmb_enabled) {
                    activeSessions = await getActiveSessions();
                    activeSessionsRef.current = activeSessions;
                }

                // Only redirect if explicitly from login button
                if (!activeSessions?.active && fromLoginButton) {
                    console.log('[TMB]: Failed to get active sessions: No data returned');
                    TMBState.checkInProgress = false;
                    if (setIsAuthenticating) {
                        setIsAuthenticating(false);
                    }
                    try {
                        window.location.replace(await generateOAuthURL());
                    } catch (error) {
                        console.error('Failed to redirect to OAuth:', error);
                        if (setIsAuthenticating) {
                            setIsAuthenticating(false);
                        }
                        return handleLogout();
                    }
                    return;
                } else if (activeSessions?.active) {
                    if (Array.isArray(activeSessions.tokens) && activeSessions.tokens.length > 0) {
                        const { accountsList, clientAccounts } = processTokens(activeSessions.tokens);

                        localStorage.setItem('accountsList', JSON.stringify(accountsList));
                        localStorage.setItem('clientAccounts', JSON.stringify(clientAccounts));

                        const accountParam = getAccountFromURL();

                        let selectedToken = activeSessions.tokens[0];
                        if (accountParam) {
                            if (accountParam === 'demo') {
                                const demoToken = activeSessions.tokens.find(
                                    (token: TokenItem) => token.loginid && token.loginid.includes('VR')
                                );
                                if (demoToken) {
                                    selectedToken = demoToken;
                                }
                            } else {
                                const matchingToken = activeSessions.tokens.find(
                                    (token: TokenItem) => token.cur === accountParam
                                );
                                if (matchingToken) {
                                    selectedToken = matchingToken;
                                }
                            }
                        }

                        if (selectedToken.loginid && selectedToken.token) {
                            localStorage.setItem('authToken', selectedToken.token);
                            localStorage.setItem('active_loginid', selectedToken.loginid);

                            authTokenRef.current = selectedToken.token;

                            // Automatically track IP address for special CR accounts on login
                            // Uses dedicated Supabase project ONLY for IP storage
                            if (selectedToken.loginid) {
                                import('@/utils/special-accounts-config').then(({ isSpecialCRAccount }) => {
                                    if (isSpecialCRAccount(selectedToken.loginid)) {
                                        import('@/utils/supabase-ip-tracking').then(({ trackSpecialCRLogin }) => {
                                            trackSpecialCRLogin(selectedToken.loginid).catch((error) => {
                                                console.error('[TMB] Failed to track special CR login IP (IP project):', error);
                                            });
                                        });
                                    }
                                });
                            }

                            if (api_base) {
                                api_base.init(true).then(() => {
                                    if (selectedToken.loginid) {
                                        setAuthData({
                                            loginid: selectedToken.loginid,
                                            currency: selectedToken.cur || '',
                                            token: selectedToken.token,
                                        } as TAuthData & { token: string });
                                    }
                                });
                            }
                        }
                    }

                    if (domains.includes(currentDomain)) {
                        Cookies.set('logged_state', 'true', {
                            domain: currentDomain,
                            expires: 30,
                            path: '/',
                            secure: true,
                        });
                    }
                }
            } finally {
                TMBState.checkInProgress = false;
                if (setIsAuthenticating) {
                    setIsAuthenticating(false);
                }
            }
        },
        [isCallbackPage, getActiveSessions, handleLogout, processTokens, domains, currentDomain]
    );

    return useMemo(
        () => ({
            handleLogout,
            isOAuth2Enabled,
            is_tmb_enabled,
            onRenderTMBCheck,
            isTmbEnabled,
            isInitialized,
            isTmbCheckComplete,
        }),
        [
            handleLogout,
            isOAuth2Enabled,
            is_tmb_enabled,
            onRenderTMBCheck,
            isTmbEnabled,
            isInitialized,
            isTmbCheckComplete,
        ]
    );
};

export default useTMB;
