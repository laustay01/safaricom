import { useCallback, useEffect, useState } from 'react';
import { clearCodeVerifier, clearCSRFToken, validateCSRFToken } from '@/components/shared/utils/config/config';
import { clearExplicitLogout, hasExplicitLogout } from '@/utils/logout-sync';
import { handleSilentReloginError } from '@/utils/silent-relogin';

// Read by the login gate so a failed sign-in is shown instead of silently landing logged out.
export const LOGIN_ERROR_KEY = 'login_error';

export const setLoginError = (message: string) => {
    try {
        sessionStorage.setItem(LOGIN_ERROR_KEY, message);
    } catch {
        // ignore unavailable storage
    }
};

export interface OAuthCallbackParams {
    code: string | null;
    state: string | null;
    error: string | null;
    error_description: string | null;
}

export interface OAuthCallbackResult {
    isProcessing: boolean;
    isValid: boolean;
    params: OAuthCallbackParams;
    error: string | null;
    cleanupURL: () => void;
}

export const useOAuthCallback = (): OAuthCallbackResult => {
    const [result, setResult] = useState<Omit<OAuthCallbackResult, 'cleanupURL'>>({
        isProcessing: true,
        isValid: false,
        params: {
            code: null,
            state: null,
            error: null,
            error_description: null,
        },
        error: null,
    });

    const cleanupURL = useCallback(() => {
        const url = new URL(window.location.href);
        url.searchParams.delete('code');
        url.searchParams.delete('state');
        url.searchParams.delete('scope');
        url.searchParams.delete('error');
        url.searchParams.delete('error_description');
        if (window.location.pathname === '/callback') {
            url.pathname = '/';
            window.location.replace(url.toString());
            return;
        }
        window.history.replaceState({}, '', url.toString());
    }, []);

    useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        const code = urlParams.get('code');
        const state = urlParams.get('state');
        const error = urlParams.get('error');
        const error_description = urlParams.get('error_description');
        const isOAuthCallback = code !== null || error !== null || state !== null;

        if (!isOAuthCallback) {
            setResult({
                isProcessing: false,
                isValid: false,
                params: { code: null, state: null, error: null, error_description: null },
                error: null,
            });
            return;
        }

        if (error) {
            // This attempt is over: its one-time state and PKCE verifier must not be reusable
            clearCSRFToken();
            clearCodeVerifier();
            // If Deriv refused the prompt=login we add after a logout, don't keep adding it:
            // the next attempt goes through as a normal login
            if (error !== 'access_denied' && hasExplicitLogout()) clearExplicitLogout();
            // The answer to a background re-login is handled quietly, not shown as a failed sign-in
            const was_silent = handleSilentReloginError(error);
            if (!was_silent && error !== 'access_denied') setLoginError(error_description || error);
            setResult({
                isProcessing: false,
                isValid: false,
                params: { code, state, error, error_description },
                error: error_description || error,
            });
            cleanupURL();
            return;
        }

        if (!state) {
            window.location.replace(window.location.origin);
            return;
        }

        // Only accept a state this browser issued; never take a PKCE verifier from the URL (login CSRF).
        if (!validateCSRFToken(state)) {
            window.location.replace('/start-login');
            return;
        }

        clearCSRFToken();

        if (!code) {
            setLoginError('Missing authorization code. Please try logging in again.');
            setResult({
                isProcessing: false,
                isValid: false,
                params: { code, state, error, error_description },
                error: 'Missing authorization code',
            });
            cleanupURL();
            return;
        }

        setResult({
            isProcessing: false,
            isValid: true,
            params: { code, state, error, error_description },
            error: null,
        });
    }, [cleanupURL]);

    return {
        ...result,
        cleanupURL,
    };
};
