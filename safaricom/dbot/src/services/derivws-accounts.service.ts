import { getDecimalPlaces } from '@/components/shared/utils/currency/currency';
import { getOAuthClientId } from '@/components/shared/utils/config/config';
import { isStaging } from '@/components/shared/utils/url/helpers';
import { api_base } from '@/external/bot-skeleton';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';
import { isDemoAccount } from '@/utils/account-helpers';
import { getDemoAccountIdForSpecialROT } from '@/utils/special-accounts-config';
import type { Balance } from '@deriv/api-types';

export interface DerivAccount {
    account_id: string;
    balance: string;
    currency: string;
    status: string;
    account_type: 'demo' | 'real';
}

type AccountsResponse = {
    data?: DerivAccount[];
};

type OTPResponse = {
    data?: {
        url?: string;
    };
};

const DERIV_ACCOUNTS_SESSION_KEY = 'deriv_accounts';

/** Minimal client surface for merging REST account balances (avoids circular imports). */
type V2BalanceClient = {
    all_accounts_balance?: Balance | null;
    setAllAccountsBalance: (b: Balance | undefined) => void;
    setBalance?: (balance: string) => void;
    setCurrency?: (currency: string) => void;
    currency?: string;
    loginid?: string;
};

/** Error thrown by REST helpers so callers can branch on HTTP status (401 vs 5xx vs network). */
export class DerivAPIHttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'DerivAPIHttpError';
        this.status = status;
    }
}

export class DerivWSAccountsService {
    private static getBaseURL(): string {
        // Must match the auth server the token came from (generateOAuthURL uses isStaging() too):
        // a production token sent to the staging API is always rejected, e.g. on localhost.
        return isStaging() ? 'https://staging-api.derivws.com/trading/v1/' : 'https://api.derivws.com/trading/v1/';
    }

    private static buildBearerHeaders(bearerToken: string): Record<string, string> {
        return {
            Authorization: `Bearer ${bearerToken}`,
            'Deriv-App-ID': getOAuthClientId(),
            Accept: 'application/json',
        };
    }

    static storeAccounts(accounts: DerivAccount[]) {
        sessionStorage.setItem(DERIV_ACCOUNTS_SESSION_KEY, JSON.stringify(accounts));
    }

    static getStoredAccounts(): DerivAccount[] | null {
        try {
            const raw = sessionStorage.getItem(DERIV_ACCOUNTS_SESSION_KEY);
            return raw ? (JSON.parse(raw) as DerivAccount[]) : null;
        } catch {
            return null;
        }
    }

    /**
     * Fetch options accounts for any bearer (OAuth access token or follower PAT).
     * Does not overwrite the logged-in session unless persistToSession is true.
     */
    static async fetchAccountsListForBearer(
        bearerToken: string,
        options: { persistToSession?: boolean } = {}
    ): Promise<DerivAccount[]> {
        const response = await fetch(`${this.getBaseURL()}options/accounts`, {
            method: 'GET',
            headers: this.buildBearerHeaders(bearerToken),
        });

        if (!response.ok) {
            const body = await response.text().catch(() => '');
            throw new DerivAPIHttpError(
                response.status,
                `Failed to fetch accounts: ${response.status}${body ? ` — ${body.slice(0, 200)}` : ''}`
            );
        }

        const payload = (await response.json()) as AccountsResponse;
        const accounts = payload?.data ?? [];

        if (options.persistToSession && accounts.length > 0) {
            this.storeAccounts(accounts);
        }

        return accounts;
    }

    static async fetchAccountsList(accessToken: string): Promise<DerivAccount[]> {
        return this.fetchAccountsListForBearer(accessToken, { persistToSession: true });
    }

    static async fetchOTPWebSocketURL(accessToken: string, accountId: string): Promise<string> {
        const response = await fetch(`${this.getBaseURL()}options/accounts/${accountId}/otp`, {
            method: 'POST',
            headers: this.buildBearerHeaders(accessToken),
        });

        if (!response.ok) {
            throw new DerivAPIHttpError(response.status, `Failed to fetch otp websocket url: ${response.status}`);
        }

        const payload = (await response.json()) as OTPResponse;
        const wsUrl = payload?.data?.url;
        if (!wsUrl) {
            throw new Error('OTP websocket url missing');
        }
        return wsUrl;
    }

    /**
     * V2 uses a per-account OTP websocket, so `balance` subscriptions only update the active account.
     * The trading REST `options/accounts` list has every account's balance — overlay it so the switcher
     * can show demo + real correctly (avoids stale 0.00 on inactive accounts).
     */
    static mergePersistedDerivAccountsIntoClient(client: V2BalanceClient) {
        const derivAccounts = this.getStoredAccounts();
        if (!derivAccounts?.length || !client) return;

        const existing = client.all_accounts_balance?.accounts ?? {};
        const merged = { ...existing } as unknown as Record<
            string,
            { loginid: string; currency: string; balance: number }
        >;

        derivAccounts.forEach(account => {
            if (!account?.account_id) return;
            const bal =
                typeof account.balance === 'number'
                    ? account.balance
                    : parseFloat(String(account.balance ?? '0')) || 0;
            merged[account.account_id] = {
                loginid: account.account_id,
                currency: account.currency || merged[account.account_id]?.currency || 'USD',
                balance: bal,
            };
        });

        client.setAllAccountsBalance({ accounts: merged } as unknown as Balance);
    }

    /**
     * Resets a demo account balance via Deriv REST.
     * @see https://developers.deriv.com/docs/options/reset-demo-balance/
     */
    static async resetDemoBalance(accessToken: string, accountId: string): Promise<DerivAccount | null> {
        const response = await fetch(`${this.getBaseURL()}options/accounts/${accountId}/reset-demo-balance`, {
            method: 'POST',
            headers: this.buildBearerHeaders(accessToken),
        });

        if (!response.ok) {
            const body = await response.text().catch(() => '');
            throw new DerivAPIHttpError(
                response.status,
                `Failed to reset demo balance: ${response.status}${body ? ` — ${body.slice(0, 200)}` : ''}`
            );
        }

        try {
            const payload = (await response.json()) as { data?: DerivAccount | DerivAccount[] };
            const data = payload?.data;
            if (Array.isArray(data)) return data[0] ?? null;
            return data ?? null;
        } catch {
            return null;
        }
    }

    /** Demo account id to pass to reset-demo-balance. Special ROT maps to its linked DOT. */
    static resolveDemoAccountIdForReset(loginId?: string | null): string | null {
        if (!loginId) return null;
        const mappedDemo = getDemoAccountIdForSpecialROT(loginId);
        if (mappedDemo) return mappedDemo;
        if (isDemoAccount(loginId)) return loginId;
        return null;
    }

    static syncClientDisplayBalance(client: V2BalanceClient, activeLoginId?: string): void {
        const headerLoginId = activeLoginId || client.loginid;
        if (!headerLoginId || !client.setBalance) return;

        const headerBalance = client.all_accounts_balance?.accounts?.[headerLoginId]?.balance;
        if (headerBalance === undefined || headerBalance === null) return;

        const currency =
            client.all_accounts_balance?.accounts?.[headerLoginId]?.currency || client.currency || 'USD';

        client.setBalance(Number(headerBalance).toFixed(getDecimalPlaces(currency)));
        client.setCurrency?.(currency);
    }

    static async refreshClientBalanceFromWebSocket(client: V2BalanceClient, activeLoginId?: string): Promise<void> {
        if (!api_base?.api || !api_base.is_authorized) return;

        const balanceResponse = await api_base.api.balance();
        const balance = (
            balanceResponse as {
                balance?: { loginid?: string; balance?: number | string; currency?: string };
                error?: { message?: string };
            }
        )?.balance;

        if (!balance?.loginid || balance.balance === undefined) return;

        const resetLoginId = balance.loginid;
        const resetBalance =
            typeof balance.balance === 'number' ? balance.balance : parseFloat(String(balance.balance ?? '0'));

        const existingAccounts = { ...(client.all_accounts_balance?.accounts ?? {}) } as NonNullable<Balance['accounts']>;
        existingAccounts[resetLoginId] = {
            ...(existingAccounts[resetLoginId] || {}),
            loginid: resetLoginId,
            currency: balance.currency || existingAccounts[resetLoginId]?.currency || 'USD',
            balance: resetBalance,
        } as NonNullable<Balance['accounts']>[string];

        client.setAllAccountsBalance(
            {
                ...(client.all_accounts_balance || {}),
                accounts: existingAccounts,
            } as unknown as Balance
        );
        this.syncClientDisplayBalance(client, activeLoginId);
    }

    /**
     * POST reset-demo-balance, then refresh the account list.
     * Falls back to the legacy websocket topup when there is no OAuth token.
     */
    static async resetDemoBalanceAndRefreshClient(
        client: V2BalanceClient,
        accountId: string,
        activeLoginId?: string
    ): Promise<void> {
        const accessToken = OAuthTokenExchangeService.getAccessToken();

        if (accessToken) {
            try {
                await this.resetDemoBalance(accessToken, accountId);
                await this.fetchAccountsList(accessToken);
                this.mergePersistedDerivAccountsIntoClient(client);
                await this.refreshClientBalanceFromWebSocket(client, activeLoginId);
                this.syncClientDisplayBalance(client, activeLoginId);
                return;
            } catch (error) {
                console.warn('[RESET BALANCE] REST reset failed, trying WebSocket fallback:', error);
            }
        }

        if (!api_base?.api) {
            throw new Error('No OAuth token or WebSocket API available for demo reset');
        }

        const topupResponse = await api_base.api.send({ topup_virtual: 1 });
        const topupError = (topupResponse as { error?: { message?: string } })?.error;
        if (topupError) {
            throw new Error(topupError.message || 'Failed to reset demo balance');
        }

        await this.refreshClientBalanceFromWebSocket(client, activeLoginId);
    }
}

export default DerivWSAccountsService;
