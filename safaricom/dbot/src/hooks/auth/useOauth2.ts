import { useState } from 'react';
import { useEffect } from 'react';
import Cookies from 'js-cookie';
import { generateOAuthURL } from '@/components/shared';
import { AUTH_CALLBACK_URL, AUTH_REDIRECT_BASE_URL } from '@/components/shared/utils/config/config';
import RootStore from '@/stores/root-store';
import { handleOidcAuthFailure } from '@/utils/auth-utils';
import { Analytics } from '@deriv-com/analytics';
import { OAuth2Logout } from '@deriv-com/auth-client';

/**
 * Provides an object with properties: `oAuthLogout`, `retriggerOAuth2Login`, and `isSingleLoggingIn`.
 *
 * `oAuthLogout` is a function that logs out the user of the OAuth2-enabled app.
 *
 * `retriggerOAuth2Login` is a function that retriggers the OAuth2 login flow to get a new token.
 *
 * `isSingleLoggingIn` is a boolean that indicates whether the user is currently logging in.
 *
 * The `handleLogout` argument is an optional function that will be called after logging out the user.
 * If `handleLogout` is not provided, the function will resolve immediately.
 *
 * @param {{ handleLogout?: () => Promise<void> }} [options] - An object with an optional `handleLogout` property.
 * @returns {{ oAuthLogout: () => Promise<void>; retriggerOAuth2Login: () => Promise<void>; isSingleLoggingIn: boolean }}
 */
export const useOauth2 = ({
    handleLogout,
    client,
}: {
    handleLogout?: () => Promise<void>;
    client?: RootStore['client'];
} = {}) => {
    const [isSingleLoggingIn, setIsSingleLoggingIn] = useState(false);
    const accountsList = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
    const isClientAccountsPopulated = Object.keys(accountsList).length > 0;
    const isSilentLoginExcluded =
        window.location.pathname.includes('callback') || window.location.pathname.includes('endpoint');

    const loggedState = Cookies.get('logged_state');

    useEffect(() => {
        window.addEventListener('unhandledrejection', event => {
            if (event?.reason?.error?.code === 'InvalidToken') {
                setIsSingleLoggingIn(false);
            }
        });
    }, []);

    useEffect(() => {
        const willEventuallySLO = loggedState === 'false' && isClientAccountsPopulated;

        if (!isSilentLoginExcluded && willEventuallySLO) {
            setIsSingleLoggingIn(true);
        } else {
            setIsSingleLoggingIn(false);
        }
    }, [isClientAccountsPopulated, loggedState, isSilentLoginExcluded]);

    const logoutHandler = async () => {
        client?.setIsLoggingOut(true);
        // OAuth2Logout normally runs the local logout itself; this makes sure it happens exactly
        // once, also when OAuth2Logout fails before getting that far.
        let has_logged_out = false;
        const logoutOnce = async () => {
            if (has_logged_out) return;
            has_logged_out = true;
            if (handleLogout) await handleLogout();
            else await client?.logout();
        };
        try {
            // OAuth2Logout ends a session on oauth.deriv.com, the legacy login server. A V2 login
            // lives on auth.deriv.com, so for it the call does nothing useful — it can only hang
            // on its config fetch and leave a message listener behind. Our own logout revokes the
            // V2 tokens and makes the next login ask for the password instead.
            const is_v2_login =
                localStorage.getItem('auth_mode') === 'v2' || sessionStorage.getItem('auth_mode') === 'v2';
            if (!is_v2_login) {
                const legacy_logout = OAuth2Logout({
                    redirectCallbackUri: AUTH_CALLBACK_URL,
                    WSLogoutAndRedirect: logoutOnce,
                    postLogoutRedirectUri: AUTH_REDIRECT_BASE_URL,
                }).catch(err => {
                    // eslint-disable-next-line no-console
                    console.error(err);
                });
                // Never let the legacy server hold up the local logout
                await Promise.race([legacy_logout, new Promise(resolve => setTimeout(resolve, 3000))]);
            }
            await logoutOnce().catch(err => {
                // eslint-disable-next-line no-console
                console.error('Logout failed:', err);
            });

            Analytics.reset();
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error(error);
        } finally {
            // A successful logout navigates away; if anything failed, give the button back
            client?.setIsLoggingOut(false);
        }
    };
    const retriggerOAuth2Login = async () => {
        try {
            window.location.replace(await generateOAuthURL());
        } catch (error) {
            handleOidcAuthFailure(error);
        }
    };

    return { oAuthLogout: logoutHandler, retriggerOAuth2Login, isSingleLoggingIn };
};
