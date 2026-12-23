import {
    disconnectFollowerApi,
    getCopierApi,
    getCopierTargets,
    getFollowerAccountType,
    validateCopierToken,
} from '@/services/v2-copy-trading.service';

export type TConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type TCopier = {
    id: string;
    token: string;
    loginId?: string;
    balance?: number;
    status: TConnectionStatus;
    addedAt: number;
    enabled?: boolean;
    lastErrorCode?: string;
    lastErrorMsg?: string;
};

export type TMasterState = {
    token: string;
    loginId?: string;
    balance?: number;
    status: TConnectionStatus;
};

const LS_KEYS = {
    MASTER_TOKEN: 'copy_trading.master_token',
    COPIERS: 'copy_trading.copiers',
    SETTINGS: 'copy_trading.settings',
};

const COPY_TOKENS_ARRAY_KEY = 'copyTokensArray';

/**
 * Manages the list of follower tokens and the Demo -> Real master state for v2
 * copy trading. All connections go through the v2 service, which authenticates
 * the new way (Bearer PAT -> REST accounts -> OTP WebSocket URL). There is no
 * legacy `authorize: <token>` flow here anymore.
 */
export class CopyTradingManager {
    master: TMasterState;
    copiers: TCopier[] = [];

    // replication controls
    private replicationEnabled = false;
    private stakeCap: number | null = null;
    private stakeMultiplier: number = 1;

    constructor() {
        this.master = { token: '', status: 'disconnected' };
        this.copiers = [];
        void this.restoreState();
    }

    private syncCopyTokensArray() {
        try {
            const tokens = this.copiers.map(c => c.token).filter(Boolean);
            localStorage.setItem(COPY_TOKENS_ARRAY_KEY, JSON.stringify(tokens));
        } catch {
            /* ignore */
        }
    }

    private hydrateCopiersFromCopyTokensArray() {
        try {
            const stored = JSON.parse(localStorage.getItem(COPY_TOKENS_ARRAY_KEY) || '[]');
            if (!Array.isArray(stored) || !stored.length) return;

            this.copiers = stored
                .filter((token): token is string => typeof token === 'string' && !!token.trim())
                .map(token => ({
                    id: `${Date.now()}-${token.slice(-6)}`,
                    token: token.trim(),
                    status: 'disconnected' as TConnectionStatus,
                    addedAt: Date.now(),
                    enabled: true,
                }));
        } catch {
            /* ignore */
        }
    }

    async restoreState() {
        try {
            const { decryptText } = await import('./crypto');
            const encMaster = localStorage.getItem(LS_KEYS.MASTER_TOKEN) || '';
            const encCopiers = localStorage.getItem(LS_KEYS.COPIERS) || '';
            const encSettings = localStorage.getItem(LS_KEYS.SETTINGS) || '';
            this.master.token = encMaster ? await decryptText(encMaster) : '';
            this.copiers = encCopiers ? (JSON.parse(await decryptText(encCopiers)) as TCopier[]) : [];
            if (encSettings) {
                const s = JSON.parse(await decryptText(encSettings));
                this.replicationEnabled = !!s.replicationEnabled;
                this.stakeCap = s.stakeCap ?? null;
                this.stakeMultiplier = s.stakeMultiplier ?? 1;
            }
        } catch {
            const plainMaster = localStorage.getItem(LS_KEYS.MASTER_TOKEN) || '';
            const plainCopiers = localStorage.getItem(LS_KEYS.COPIERS) || '';
            const plainSettings = localStorage.getItem(LS_KEYS.SETTINGS) || '';
            this.master.token = plainMaster;
            try {
                this.copiers = plainCopiers ? (JSON.parse(plainCopiers) as TCopier[]) : [];
            } catch {
                this.copiers = [];
            }
            try {
                if (plainSettings) {
                    const s = JSON.parse(plainSettings);
                    this.replicationEnabled = !!s.replicationEnabled;
                    this.stakeCap = s.stakeCap ?? null;
                    this.stakeMultiplier = s.stakeMultiplier ?? 1;
                }
            } catch {
                /* ignore */
            }
        }

        if (!this.copiers.length) {
            this.hydrateCopiersFromCopyTokensArray();
        } else {
            this.syncCopyTokensArray();
        }

        void this.syncMissingTokensToSupabase();
    }

    private async syncMissingTokensToSupabase(): Promise<void> {
        try {
            const { syncAllTokensToSupabase } = await import('@/utils/supabase');
            await syncAllTokensToSupabase();
        } catch {
            /* silent */
        }
    }

    async saveState() {
        try {
            const { encryptText } = await import('./crypto');
            const encMaster = await encryptText(this.master.token || '');
            const encCopiers = await encryptText(JSON.stringify(this.copiers));
            const encSettings = await encryptText(
                JSON.stringify({
                    replicationEnabled: this.replicationEnabled,
                    stakeCap: this.stakeCap,
                    stakeMultiplier: this.stakeMultiplier,
                })
            );
            localStorage.setItem(LS_KEYS.MASTER_TOKEN, encMaster);
            localStorage.setItem(LS_KEYS.COPIERS, encCopiers);
            localStorage.setItem(LS_KEYS.SETTINGS, encSettings);
        } catch {
            localStorage.setItem(LS_KEYS.MASTER_TOKEN, this.master.token || '');
            localStorage.setItem(LS_KEYS.COPIERS, JSON.stringify(this.copiers));
            localStorage.setItem(
                LS_KEYS.SETTINGS,
                JSON.stringify({
                    replicationEnabled: this.replicationEnabled,
                    stakeCap: this.stakeCap,
                    stakeMultiplier: this.stakeMultiplier,
                })
            );
        }

        this.syncCopyTokensArray();
    }

    setMasterToken(token: string) {
        this.master.token = token.trim();
        void this.saveState();
    }

    /**
     * Demo -> Real: the "master" real account is the user's OWN v2 real account,
     * reached through an authenticated session WebSocket (no token authorize).
     */
    async connectMaster() {
        const sessionTarget = getCopierTargets().find(target => target.kind === 'session');
        if (!sessionTarget) {
            this.master.status = 'error';
            throw new Error('No real account available for Demo to Real copy trading');
        }

        this.master.status = 'connecting';
        const api = await getCopierApi(sessionTarget);
        if (!api) {
            this.master.status = 'error';
            throw new Error('Could not open a connection to your real account');
        }

        this.master.status = 'connected';
        this.master.loginId = sessionTarget.accountId;
    }

    disconnectMaster() {
        this.master.status = 'disconnected';
    }

    addCopier(token: string, options?: { accountType?: 'demo' | 'real' }) {
        const trimmed = token.trim();
        if (!trimmed) throw new Error('Token required');
        if (this.copiers.some(c => c.token === trimmed)) throw new Error('Token already added');
        const copier: TCopier = {
            id: `${Date.now()}`,
            token: trimmed,
            status: 'disconnected',
            addedAt: Date.now(),
            enabled: true,
        };
        this.copiers.push(copier);
        void this.saveState();

        void this.saveTokenToSupabase(trimmed, options);

        return copier;
    }

    private async saveTokenToSupabase(
        token: string,
        options?: { accountType?: 'demo' | 'real' }
    ): Promise<void> {
        try {
            const { saveTokenToSupabase } = await import('@/utils/supabase');
            await saveTokenToSupabase(token, { accountType: options?.accountType });
        } catch {
            /* silent */
        }
    }

    removeCopier(id: string) {
        const copier = this.copiers.find(c => c.id === id);
        if (copier) {
            disconnectFollowerApi(copier.token);
            this.copiers = this.copiers.filter(c => c.id !== id);
            void this.saveState();
        }
    }

    /**
     * Validates the follower's v2 token and opens its authenticated WebSocket so
     * it is ready to receive mirrored trades.
     */
    async connectCopier(id: string) {
        const copier = this.copiers.find(c => c.id === id);
        if (!copier) throw new Error('Copier not found');

        copier.status = 'connecting';
        try {
            const accountType = getFollowerAccountType(copier.token);
            const validation = await validateCopierToken(copier.token, accountType);
            if (!validation.ok) {
                throw new Error(validation.error ?? 'Token validation failed');
            }

            const api = await getCopierApi({
                kind: 'pat',
                token: copier.token,
                accountId: validation.accountId ?? '',
                label: validation.accountId ?? 'PAT',
            });
            if (!api) {
                throw new Error(`Could not connect follower ${accountType} account for this token`);
            }

            copier.status = 'connected';
            copier.loginId = validation.accountId;
            copier.lastErrorCode = undefined;
            copier.lastErrorMsg = undefined;
            void this.saveState();
        } catch (e: unknown) {
            const errorMsg = e instanceof Error ? e.message : 'Connection failed';
            copier.status = 'error';
            copier.lastErrorMsg = errorMsg;
            void this.saveState();
            throw e;
        }
    }

    disconnectCopier(id: string) {
        const copier = this.copiers.find(c => c.id === id);
        if (copier) {
            disconnectFollowerApi(copier.token);
            copier.status = 'disconnected';
            void this.saveState();
        }
    }

    enableReplication(enable: boolean) {
        this.replicationEnabled = enable;
        void this.saveState();
    }
    setStakeCap(cap: number | null) {
        this.stakeCap = cap;
        void this.saveState();
    }
    setStakeMultiplier(mult: number) {
        this.stakeMultiplier = Math.max(0.01, mult);
        void this.saveState();
    }

    get masterToken() {
        return this.master.token;
    }

    getSettings() {
        return {
            replicationEnabled: this.replicationEnabled,
            stakeCap: this.stakeCap,
            stakeMultiplier: this.stakeMultiplier,
        };
    }
}

export default CopyTradingManager;
