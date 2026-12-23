import { generateOAuthURL } from '@/components/shared';
import { OAUTH_REQUESTED_ACCOUNT_KEY, OAUTH_RETURN_PATH_KEY } from '@/utils/oauth-redirect-uri';
import { IS_EMBEDDED, requestLoginFromelitetrader } from '../embed/embedded';

let is_redirecting = false;

// Coming back to this page with the browser's Back button can restore it from cache with the
// flag still set; clear it so the Log in buttons work again.
if (typeof window !== 'undefined') {
    window.addEventListener('pageshow', () => {
        is_redirecting = false;
    });
}

/**
 * Sends the visitor to Deriv's sign-in page (OAuth 2 with PKCE on auth.deriv.com).
 * Deriv sends them back to /callback, where App exchanges the code for tokens.
 * Every "Log in" button uses this so they all behave the same; repeat clicks while the
 * redirect is starting are ignored.
 */
export const startDerivLogin = async (prompt?: string, returnTo = ''): Promise<void> => {
    // Embedded in elitetrader: Deriv's login page can't open in this frame, and the
    // session belongs to elitetrader anyway, so ask elitetrader to sign the user in.
    if (IS_EMBEDDED) {
        requestLoginFromelitetrader();
        return;
    }
    if (is_redirecting) return;
    is_redirecting = true;
    try {
        const account = new URLSearchParams(window.location.search).get('account');
        const requestedAccount = account || sessionStorage.getItem('query_param_currency') || '';
        if (requestedAccount) {
            sessionStorage.setItem(OAUTH_REQUESTED_ACCOUNT_KEY, requestedAccount);
        } else {
            sessionStorage.removeItem(OAUTH_REQUESTED_ACCOUNT_KEY);
        }

        const returnPath = returnTo || `${window.location.pathname}${window.location.search}${window.location.hash}`;
        sessionStorage.setItem(
            OAUTH_RETURN_PATH_KEY,
            returnPath.startsWith('/') && !returnPath.startsWith('//') && !returnPath.startsWith('/callback')
                ? returnPath
                : '/'
        );

        window.location.assign(await generateOAuthURL(prompt));
    } catch (error) {
        is_redirecting = false;
        // eslint-disable-next-line no-console
        console.error('Could not start the Deriv login:', error);
    }
};
