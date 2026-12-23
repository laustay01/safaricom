/**
 * Utility functions for authentication-related operations
 */
import Cookies from 'js-cookie';
import { IS_EMBEDDED, requestLoginFromelitetrader } from '../embed/embedded';

/**
 * Removes the V2 (OAuth) session. It is mirrored into localStorage so it survives new tabs,
 * so clearing sessionStorage alone leaves the user logged in on the next load.
 */
export const clearOAuthSession = (): void => {
    ['auth_info', 'auth_mode'].forEach(key => {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
    });
};

/**
 * Clears authentication data from local storage and reloads the page
 */
export const clearAuthData = (): void => {
    // Embedded: the session belongs to elitetrader; clearing shared keys and reloading
    // would only loop on the same token. Let elitetrader sign the user in again.
    if (IS_EMBEDDED) {
        requestLoginFromelitetrader();
        return;
    }
    clearOAuthSession();
    localStorage.removeItem('accountsList');
    localStorage.removeItem('clientAccounts');
    localStorage.removeItem('callback_token');
    localStorage.removeItem('authToken');
    localStorage.removeItem('active_loginid');
    localStorage.removeItem('client.accounts');
    localStorage.removeItem('client.country');
    localStorage.removeItem('special_rot_trade_account_id');
    // Clear PKCE keys from both storages (now written to sessionStorage, mirrored to localStorage).
    ['oauth_code_verifier', 'oauth_code_verifier_timestamp', 'oauth_csrf_state',
     'oauth_csrf_state_timestamp', 'oauth_csrf_token', 'oauth_csrf_token_timestamp',
     'oauth_client_id', 'oauth_redirect_uri'].forEach(key => {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
    });
    sessionStorage.removeItem('auth_info');
    sessionStorage.removeItem('deriv_accounts');
    sessionStorage.removeItem('v2_ws_url');
    sessionStorage.removeItem('auth_mode');
    location.reload();
};

/**
 * Handles OIDC authentication failure by clearing auth data and showing logged out view
 * @param error - The error that occurred during OIDC authentication
 */
export const handleOidcAuthFailure = (error: any): void => {
    // Log the error
    console.error('OIDC authentication failed:', error);

    // Embedded: see clearAuthData. Don't wipe shared keys or reload into a loop.
    if (IS_EMBEDDED) {
        requestLoginFromelitetrader();
        return;
    }

    // Clear auth data
    clearOAuthSession();
    localStorage.removeItem('authToken');
    localStorage.removeItem('active_loginid');
    localStorage.removeItem('clientAccounts');
    localStorage.removeItem('accountsList');
    localStorage.removeItem('special_rot_trade_account_id');
    // Clear PKCE keys from both storages.
    ['oauth_code_verifier', 'oauth_code_verifier_timestamp', 'oauth_csrf_state',
     'oauth_csrf_state_timestamp', 'oauth_csrf_token', 'oauth_csrf_token_timestamp',
     'oauth_client_id', 'oauth_redirect_uri'].forEach(key => {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
    });
    sessionStorage.removeItem('auth_info');
    sessionStorage.removeItem('deriv_accounts');
    sessionStorage.removeItem('v2_ws_url');
    sessionStorage.removeItem('auth_mode');

    // Set logged_state cookie to false (mirrors how OAuthTokenExchangeService sets it to true)
    const hostname = window.location.hostname;
    const cookieOptions = {
        expires: 30,
        path: '/',
        secure: window.location.protocol === 'https:',
    };
    Cookies.set('logged_state', 'false', cookieOptions);
    // Don't set domain=.pages.dev — browsers reject the public suffix and the cookie never sticks.
    if (!hostname.endsWith('.pages.dev') && hostname.includes('.')) {
        Cookies.set('logged_state', 'false', { ...cookieOptions, domain: hostname.split('.').slice(-2).join('.') });
    }

    // Reload the page to show the logged out view
    window.location.reload();
};
