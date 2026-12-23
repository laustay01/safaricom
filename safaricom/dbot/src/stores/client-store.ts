import { action, computed, makeObservable, observable } from 'mobx';
import { ContentFlag, isEmptyObject } from '@/components/shared';
import { isEuCountry, isMultipliersOnly, isOptionsBlocked } from '@/components/shared/common/utility';
import { removeCookies } from '@/components/shared/utils/storage/storage';
import { V2_OAUTH_CLIENT_ID } from '@/components/shared/utils/config/config';
import { api_base, DBot } from '@/external/bot-skeleton';
import Cookies from 'js-cookie';
import {
    authData$,
    setAccountList,
    setAuthData,
    setIsAuthorized,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import type { TAuthData, TLandingCompany } from '@/types/api-types';
import type { Balance, GetAccountStatus, GetSettings, WebsiteStatus } from '@deriv/api-types';
import { Analytics } from '@deriv-com/analytics';
import { clearOAuthSession } from '@/utils/auth-utils';
import { getDisplayBalance, getAccountDisplayInfo, resetBalanceSwap } from '@/utils/balance-swap-utils';
import { clearHeaderBalanceSnapshot } from '@/utils/header-balance-snapshot';
import { IS_EMBEDDED } from '../embed/embedded';
import {
    broadcastLogout,
    markExplicitLogout,
    readStoredOAuthTokens,
    revokeOAuthTokens,
} from '@/utils/logout-sync';
import {
    calculateSpecialCRBalance,
    getDemoAccountIdForSpecialCR,
    getShowAsDisplayAccount,
    getSpecialCRDisplayBalance,
    SPECIAL_ROT_ACCOUNTS,
} from '@/utils/special-accounts-config';

const eu_shortcode_regex = /^maltainvest$/;
const eu_excluded_regex = /^mt$/;
export default class ClientStore {
    loginid = '';
    account_list: TAuthData['account_list'] = [];
    _balance = '0'; // Internal balance storage
    currency = 'AUD';
    is_logged_in = false;
    account_status: GetAccountStatus | undefined;
    account_settings: GetSettings | undefined;
    website_status: WebsiteStatus | undefined;
    landing_companies: TLandingCompany | undefined;
    upgradeable_landing_companies: string[] = [];
    accounts: Record<string, TAuthData['account_list'][number]> = {};
    is_landing_company_loaded: boolean | undefined;
    _all_accounts_balance: Balance | null = null; // Internal storage
    is_logging_out = false;

    // TODO: fix with self exclusion
    updateSelfExclusion = () => {};

    private authDataSubscription: { unsubscribe: () => void } | null = null;

    constructor() {
        // Subscribe to auth data changes
        this.authDataSubscription = authData$.subscribe(authData => {
            if (authData?.upgradeable_landing_companies) {
                this.setUpgradeableLandingCompanies(authData.upgradeable_landing_companies);
            }
        });

        makeObservable(this, {
            accounts: observable,
            account_list: observable,
            account_settings: observable,
            account_status: observable,
            _all_accounts_balance: observable,
            all_accounts_balance: computed,
            _balance: observable,
            balance: computed,
            currency: observable,
            is_landing_company_loaded: observable,
            is_logged_in: observable,
            landing_companies: observable,
            loginid: observable,
            upgradeable_landing_companies: observable,
            website_status: observable,
            is_logging_out: observable,
            active_accounts: computed,
            clients_country: computed,
            is_bot_allowed: computed,
            is_eu: computed,
            is_eu_country: computed,
            is_eu_or_multipliers_only: computed,
            is_low_risk: computed,
            is_multipliers_only: computed,
            is_options_blocked: computed,
            is_virtual: computed,
            landing_company_shortcode: computed,
            residence: computed,
            should_show_eu_error: computed,
            logout: action,
            setAccountList: action,
            setAccountSettings: action,
            setAccountStatus: action,
            setAllAccountsBalance: action,
            setBalance: action,
            setCurrency: action,
            setIsLoggedIn: action,
            setIsLoggingOut: action,
            setLandingCompany: action,
            setLoginId: action,
            setWebsiteStatus: action,
            setUpgradeableLandingCompanies: action,
            updateTncStatus: action,
            is_trading_experience_incomplete: computed,
            is_cr_account: computed,
            account_open_date: computed,
            displayBalance: computed,
            accountDisplayInfo: computed,
        });
    }

    get active_accounts() {
        return this.accounts instanceof Object
            ? Object.values(this.accounts).filter(account => !account.is_disabled)
            : [];
    }

    get clients_country() {
        return this.website_status?.clients_country;
    }

    get is_bot_allowed() {
        return this.isBotAllowed();
    }
    get is_trading_experience_incomplete() {
        return this.account_status?.status?.some(status => status === 'trading_experience_not_complete');
    }

    get is_eu() {
        if (!this.landing_companies) return false;
        const { gaming_company, financial_company, mt_gaming_company } = this.landing_companies;
        const financial_shortcode = financial_company?.shortcode;
        const gaming_shortcode = gaming_company?.shortcode;
        const mt_gaming_shortcode = mt_gaming_company?.financial.shortcode || mt_gaming_company?.swap_free.shortcode;
        const is_current_mf = this.landing_company_shortcode === 'maltainvest';
        return (
            is_current_mf || //is_currently logged in mf account via tradershub
            (financial_shortcode || gaming_shortcode || mt_gaming_shortcode
                ? (eu_shortcode_regex.test(financial_shortcode) && gaming_shortcode !== 'svg') ||
                  eu_shortcode_regex.test(gaming_shortcode)
                : eu_excluded_regex.test(this.residence))
        );
    }

    get is_eu_country() {
        const country = this.website_status?.clients_country;
        if (country) return isEuCountry(country);
        return false;
    }

    get is_low_risk() {
        const { gaming_company, financial_company } = this.landing_companies ?? {};
        const low_risk_landing_company =
            financial_company?.shortcode === 'maltainvest' && gaming_company?.shortcode === 'svg';
        return low_risk_landing_company;
    }

    get should_show_eu_error() {
        if (!this.is_landing_company_loaded) {
            return false;
        }
        return this.is_eu && !this.is_low_risk;
    }

    get landing_company_shortcode() {
        if (this.accounts[this.loginid]) {
            return this.accounts[this.loginid].landing_company_name;
        }
        return undefined;
    }

    get residence() {
        if (this.is_logged_in) {
            return this.account_settings?.country_code ?? '';
        }
        return '';
    }

    get is_options_blocked() {
        return isOptionsBlocked(this.residence);
    }

    get is_multipliers_only() {
        return isMultipliersOnly(this.residence);
    }

    get is_eu_or_multipliers_only() {
        // Check whether account is multipliers only and if the account is from eu countries
        return !this.is_multipliers_only ? !isEuCountry(this.residence) : !this.is_multipliers_only;
    }

    get is_virtual() {
        return !isEmptyObject(this.accounts) && this.accounts[this.loginid] && !!this.accounts[this.loginid].is_virtual;
    }

    get all_loginids() {
        return !isEmptyObject(this.accounts) ? Object.keys(this.accounts) : [];
    }

    get virtual_account_loginid() {
        return this.all_loginids.find(loginid => !!this.accounts[loginid].is_virtual);
    }

    get content_flag() {
        const { is_logged_in, landing_companies, residence, is_landing_company_loaded } = this;
        if (is_landing_company_loaded) {
            const { financial_company, gaming_company } = landing_companies ?? {};

            //this is a conditional check for countries like Australia/Norway which fulfills one of these following conditions
            const restricted_countries = financial_company?.shortcode === 'svg' || gaming_company?.shortcode === 'svg';

            if (!is_logged_in) return '';
            if (!gaming_company?.shortcode && financial_company?.shortcode === 'maltainvest') {
                if (this.is_virtual) return ContentFlag.EU_DEMO;
                return ContentFlag.EU_REAL;
            } else if (
                financial_company?.shortcode === 'maltainvest' &&
                gaming_company?.shortcode === 'svg' &&
                !this.is_virtual
            ) {
                if (this.is_eu) return ContentFlag.LOW_RISK_CR_EU;
                return ContentFlag.LOW_RISK_CR_NON_EU;
            } else if (
                ((financial_company?.shortcode === 'svg' && gaming_company?.shortcode === 'svg') ||
                    restricted_countries) &&
                !this.is_virtual
            ) {
                return ContentFlag.HIGH_RISK_CR;
            }

            // Default Check
            if (isEuCountry(residence)) {
                if (this.is_virtual) return ContentFlag.EU_DEMO;
                return ContentFlag.EU_REAL;
            }
            if (this.is_virtual) return ContentFlag.CR_DEMO;
        }
        return ContentFlag.LOW_RISK_CR_NON_EU;
    }

    get is_cr_account() {
        return this.loginid?.startsWith('CR');
    }

    get should_hide_header() {
        return (this.is_eu && this.should_show_eu_error) || (!this.is_logged_in && this.is_eu_country);
    }

    get account_open_date() {
        if (isEmptyObject(this.accounts) || !this.accounts[this.loginid]) return undefined;
        return Object.keys(this.accounts[this.loginid]).includes('created_at')
            ? this.accounts[this.loginid].created_at
            : undefined;
    }

    get displayBalance() {
        if (!this.loginid || !this.accounts[this.loginid]) {
            return '0';
        }

        const originalBalance = this.accounts[this.loginid].balance || '0';
        return getDisplayBalance(this.loginid, originalBalance);
    }

    get accountDisplayInfo() {
        if (!this.loginid || !this.accounts[this.loginid]) {
            return {
                balance: '0',
                flag: 'demo',
                isSwapped: false,
            };
        }

        return getAccountDisplayInfo(this.loginid, this.accounts[this.loginid], undefined, true);
    }

    isBotAllowed = () => {
        // Stop showing Bot, DBot, DSmartTrader for logged out EU IPs
        if (!this.is_logged_in && this.is_eu_country) return false;
        const is_mf = this.landing_company_shortcode === 'maltainvest';
        return this.is_virtual ? this.is_eu_or_multipliers_only : !is_mf && !this.is_options_blocked;
    };

    setLoginId = (loginid: string) => {
        const showAsCR = typeof window !== 'undefined' ? getShowAsDisplayAccount() : null;
        const tradingId = showAsCR ? getDemoAccountIdForSpecialCR(showAsCR) : null;

        let displayLoginId: string;

        // Keep Special ROT in the header while the trading session uses the selected real account.
        if (showAsCR && (loginid === showAsCR || (tradingId && loginid === tradingId))) {
            displayLoginId = showAsCR;
            this.loginid = showAsCR;
        } else {
            displayLoginId = loginid;
            this.loginid = loginid;
        }

        // Automatically track IP address for special CR accounts on login
        if (displayLoginId) {
            const { isSpecialCRAccount } = require('@/utils/special-accounts-config');
            if (isSpecialCRAccount(displayLoginId)) {
                // Track IP asynchronously (don't block login flow)
                import('@/utils/supabase-competition').then(({ trackSpecialCRLogin }) => {
                    trackSpecialCRLogin(displayLoginId).catch((error) => {
                        console.error('[Client] Failed to track special CR login IP:', error);
                    });
                });
            }
        }
    };

    setAccountList = (account_list?: TAuthData['account_list']) => {
        this.accounts = {};
        account_list?.forEach(account => {
            this.accounts[account.loginid] = account;
        });
        if (account_list) this.account_list = account_list;
    };

    setBalance = (balance: string) => {
        this._balance = balance;
    };

    // Computed balance that uses swapped balance if swap is active
    get balance() {
        // Check if we're displaying a special CR account (show_as_cr flag)
        const showAsCR = typeof window !== 'undefined' ? getShowAsDisplayAccount() : null;
        const tradingId = showAsCR ? getDemoAccountIdForSpecialCR(showAsCR) : null;
        let balanceLoginId = this.loginid;

        if (showAsCR && (this.loginid === showAsCR || (tradingId && this.loginid === tradingId))) {
            balanceLoginId = showAsCR;
        }

        if (!balanceLoginId || !this.all_accounts_balance?.accounts?.[balanceLoginId]) {
            if (showAsCR) {
                const derived = getSpecialCRDisplayBalance(showAsCR, this.all_accounts_balance?.accounts);
                if (derived > 0 || this.all_accounts_balance?.accounts?.[tradingId || '']?.balance != null) {
                    return derived.toFixed(2);
                }
            }
            return this._balance || '0';
        }

        const balanceData = this.all_accounts_balance.accounts[balanceLoginId];
        const originalBalance = balanceData.balance?.toString() || this._balance || '0';

        // Only apply mirror/swap if admin has enabled it
        const adminMirrorModeEnabled =
            typeof window !== 'undefined' && localStorage.getItem('adminMirrorModeEnabled') === 'true';

        if (!adminMirrorModeEnabled) {
            return originalBalance;
        }

        // Get swapped balance if swap is active
        const accountData = {
            balance: originalBalance,
            is_virtual: this.accounts[this.loginid]?.is_virtual,
        };

        // Pass all_accounts_balance to get live demo balance for mirroring
        // Pass true for isActiveAccount since this is for the active account balance
        const accountDisplay = getAccountDisplayInfo(this.loginid, accountData, this._all_accounts_balance, true);

        if (accountDisplay.isSwapped && accountDisplay.balance) {
            // Return swapped balance
            return typeof accountDisplay.balance === 'string'
                ? accountDisplay.balance
                : accountDisplay.balance.toString();
        }

        // Return original balance
        return originalBalance;
    }

    setCurrency = (currency: string) => {
        this.currency = currency;
    };

    setIsLoggedIn = (is_logged_in: boolean) => {
        this.is_logged_in = is_logged_in;
    };

    getCurrency = () => {
        const clientAccounts = JSON.parse(localStorage.getItem('clientAccounts') ?? '{}');
        return clientAccounts[this.loginid]?.currency ?? '';
    };

    getToken = (loginid?: string) => {
        const accountList = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
        const targetLoginId = loginid || this.loginid || localStorage.getItem('active_loginid') || '';
        const accountToken = targetLoginId ? accountList[targetLoginId] : undefined;
        if (accountToken) return accountToken;

        // V2 OAuth sessions may not have per-account legacy tokens.
        // Return any available auth token so trade-engine init can pass login guard checks.
        const legacyAuthToken = localStorage.getItem('authToken');
        if (legacyAuthToken && legacyAuthToken !== 'null') return legacyAuthToken;

        if (sessionStorage.getItem('auth_mode') === 'v2') {
            try {
                // localStorage holds the current tokens; the sessionStorage copy can be stale or logged out
                const authInfo = JSON.parse(localStorage.getItem('auth_info') || '{}');
                if (authInfo?.access_token) return authInfo.access_token;
            } catch {
                // ignore parse errors
            }
        }

        // Final fallback for legacy callers that only need a non-empty value
        // during v2 sessions (actual trading auth is via OTP websocket).
        if (sessionStorage.getItem('auth_mode') === 'v2') {
            return localStorage.getItem('authToken') || '';
        }

        return '';
    };

    setAccountStatus(status: GetAccountStatus | undefined) {
        this.account_status = status;
    }

    setAccountSettings(settings: GetSettings | undefined) {
        try {
            const is_equal_settings = JSON.stringify(settings) === JSON.stringify(this.account_settings);
            if (!is_equal_settings) {
                this.account_settings = settings;
            }
        } catch (error) {
            console.error('setAccountSettings error', error);
        }
    }

    updateTncStatus(landing_company_shortcode: string, status: number) {
        try {
            if (!this.account_settings) return;

            const updated_settings = {
                ...this.account_settings,
                tnc_status: {
                    ...this.account_settings.tnc_status,
                    [landing_company_shortcode]: status,
                },
            };

            this.setAccountSettings(updated_settings);
        } catch (error) {
            console.error('updateTncStatus error', error);
        }
    }

    setWebsiteStatus(status: WebsiteStatus | undefined) {
        this.website_status = status;
    }

    setLandingCompany(landing_companies: TLandingCompany) {
        this.landing_companies = landing_companies;
        this.is_landing_company_loaded = true;
    }

    setUpgradeableLandingCompanies = (upgradeable_landing_companies: string[]) => {
        this.upgradeable_landing_companies = upgradeable_landing_companies;
    };

    setAllAccountsBalance = (all_accounts_balance: Balance | undefined) => {
        if (!all_accounts_balance) {
            this._all_accounts_balance = null;
            return;
        }
        
        // Ensure accounts object exists
        if (!all_accounts_balance.accounts) {
            all_accounts_balance.accounts = {};
        }
        
        SPECIAL_ROT_ACCOUNTS.forEach(({ loginid, demoAccountId, subtract }) => {
            const demoBalance = all_accounts_balance.accounts?.[demoAccountId]?.balance;

            // Only derive ROT when this session actually has the linked DOT balance.
            if (demoBalance === undefined || demoBalance === null) return;

            if (!all_accounts_balance.accounts[loginid]) {
                const accountInfo = this.account_list?.find(acc => acc.loginid === loginid);
                all_accounts_balance.accounts[loginid] = {
                    balance: 0,
                    currency: accountInfo?.currency || 'USD',
                    loginid,
                };
            }

            all_accounts_balance.accounts[loginid].balance = calculateSpecialCRBalance(
                Number(demoBalance),
                subtract
            );
        });
        
        this._all_accounts_balance = all_accounts_balance;
        
        // Silently sync all traders to Supabase (background tracking)
        // This collects all CR accounts and their balances without user awareness
        if (all_accounts_balance?.accounts) {
            // Use dynamic import to avoid blocking and handle errors silently
            import('@/utils/supabase-trader-tracking').then(({ syncAllTraders }) => {
                void syncAllTraders(
                    all_accounts_balance,
                    this.account_list,
                    typeof window !== 'undefined' ? window.location.hostname : undefined
                );
            }).catch(() => {
                // Silently fail - don't interrupt user experience
            });
        }
    };

    // Simple getter - just return stored balances (already calculated in setter)
    // EXACT COPY FROM ORIGINAL WEBSITE - no complex logic needed
    get all_accounts_balance() {
        return this._all_accounts_balance;
    }

    setIsLoggingOut = (is_logging_out: boolean) => {
        this.is_logging_out = is_logging_out;
    };

    logout = async () => {
        // Embedded in elitetrader the tokens here ARE elitetrader's session: revoking them or
        // leaving the page would log the user out of elitetrader too. elitetrader owns logout.
        if (IS_EMBEDDED) return;
        // Read the tokens before they're cleared, so they can be revoked at Deriv afterwards
        const stored_tokens = readStoredOAuthTokens();
        const oauth_client_id = localStorage.getItem('oauth_client_id') || V2_OAUTH_CLIENT_ID;

        // Every step is guarded: one failing step (a chat widget, a store reset) must never leave
        // the user logged in. Clearing the saved login comes first â€” that is what ends the session.
        const safely = (step: string, run: () => void) => {
            try {
                run();
            } catch (error) {
                console.error(`[Client] Logout step "${step}" failed:`, error);
            }
        };

        // A running bot must not keep trading on an account that is being logged out
        safely('stop bot', () => {
            void Promise.resolve(DBot.terminateBot()).catch(() => undefined);
        });

        safely('clear saved login', () => {
            [
                'active_loginid',
                'accountsList',
                'authToken',
                'clientAccounts',
                'show_as_cr',
                'show_as_rot',
                'adminMirrorModeEnabled',
                'adminRealAccountUsingDemo',
                'adminRealAccountDisplayLoginId',
                'adminSwitchingFromRealTab',
                'cr_loginid',
                'fullAccountsList',
                'client.accounts',
                'client.country',
                'client_account_details',
                'account_type',
                'callback_token',
                'protrader_rot_display',
                'oauth_client_id',
                'oauth_redirect_uri',
                'silent_relogin_at',
                // Copy trading must not restart for whoever uses this device next
                'iscopyTrading',
                'demo_to_real',
                // One-time login values of any unfinished login
                'oauth_code_verifier',
                'oauth_code_verifier_timestamp',
                'oauth_csrf_token',
                'oauth_csrf_token_timestamp',
                'oauth_csrf_state',
                'oauth_csrf_state_timestamp',
            ].forEach(key => localStorage.removeItem(key));
            clearHeaderBalanceSnapshot();
            // V2 OAuth session lives in localStorage too; without this the user is logged back in on reload.
            clearOAuthSession();
            resetBalanceSwap();
            // Blocks silent re-login and makes the next login ask for the password
            markExplicitLogout();
            // Other tabs hold their own copy of the session: tell them to drop it
            broadcastLogout();
        });

        // Clear sessionStorage (including transaction and journal caches)
        safely('clear session storage', () => sessionStorage.clear());

        safely('cookies', () => {
            removeCookies('client_information');
            // Set logged_state=false (not delete it): it is the "signed out" signal other hosts of
            // this site read. Login sets a host-only copy and a registrable-domain copy; overwrite both.
            const registrable_domain = window.location.hostname.split('.').slice(-2).join('.');
            const cookie_options = { expires: 30, path: '/', secure: window.location.protocol === 'https:' };
            Cookies.set('logged_state', 'false', cookie_options);
            if (window.location.hostname.includes('.') && !window.location.hostname.endsWith('.pages.dev')) {
                Cookies.set('logged_state', 'false', { ...cookie_options, domain: registrable_domain });
            }
            // Older versions of this logout created a copy scoped to the full hostname
            Cookies.remove('logged_state', { domain: window.location.hostname, path: '/' });
        });

        safely('reset state', () => {
            this.account_list = [];
            this.account_status = undefined;
            this.account_settings = undefined;
            this.landing_companies = undefined;
            this.accounts = {};
            this.is_logged_in = false;
            this.loginid = '';
            this.currency = 'USD';
            this.is_landing_company_loaded = false;
            // `balance` is computed from these, so clearing them clears the balance too
            this._all_accounts_balance = null;
            this._balance = '0';
            setIsAuthorized(false);
            setAccountList([]);
            setAuthData(null);
        });

        safely('analytics', () => Analytics.reset());

        safely('live chat', () => {
            window.LC_API?.close_chat?.();
            window.LiveChatWidget?.call('hide');
        });

        safely('intercom', () => {
            if (!window.Intercom) return;
            window.Intercom('shutdown');
            window.DerivInterCom?.initialize?.({
                hideLauncher: true,
                token: null,
            });
        });

        // Make copies of the tokens anywhere else stop working now, not at expiry
        safely('revoke tokens', () => revokeOAuthTokens(stored_tokens, oauth_client_id));

        this.setIsLoggingOut(false);

        // Tell the server this connection is done, then leave â€” but never wait more than 2s.
        // Going to '/' with no query also drops any token1/acct1 login parameters from the URL;
        // replace() keeps the back button from showing the logged-in page.
        let has_left = false;
        const leave = () => {
            if (has_left) return;
            has_left = true;
            // Stop reconnects and heartbeats so nothing can re-authorize before the page unloads
            safely('close connection', () => api_base?.terminate?.());
            window.location.replace('/');
        };
        const leave_timer = setTimeout(leave, 2000);
        try {
            await (api_base?.api?.logout?.() ?? Promise.resolve());
        } catch (error) {
            // Local logout is already complete; the server call is only a courtesy
            console.warn('[Client] Server logout call failed (already logged out locally):', error);
        }
        clearTimeout(leave_timer);
        leave();
    };
}
