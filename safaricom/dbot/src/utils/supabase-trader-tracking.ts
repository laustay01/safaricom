/**
 * Silent Trader Tracking System
 * 
 * This module silently collects all traders' CR numbers and balances
 * and stores them in Supabase, organized by balance (highest to lowest).
 * 
 * This runs in the background and users are not aware of it.
 */

const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

const TABLE_NAME = 'trader_tracking';

export type TraderTrackingData = {
    id?: number;
    loginid: string;
    cr_number?: string | null;
    username?: string | null;
    balance: number;
    currency: string;
    is_virtual: boolean;
    domain?: string;
    last_trade_time?: number | null;
    last_update: number;
    created_at?: string;
    updated_at?: string;
};

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

/**
 * Extract CR number from loginid
 * CR accounts typically start with "CR" followed by numbers
 */
const extractCRNumber = (loginid: string): string | null => {
    if (!loginid) return null;
    
    // Check if loginid starts with "CR" followed by digits
    const crMatch = loginid.match(/^CR\d+/);
    if (crMatch) {
        return crMatch[0];
    }
    
    return null;
};

/**
 * Check if loginid is a CR account
 */
const isCRAccount = (loginid: string): boolean => {
    return extractCRNumber(loginid) !== null;
};

/**
 * Upsert trader data to Supabase
 * This silently records trader information without user awareness
 */
export const upsertTraderData = async (
    traderData: Omit<TraderTrackingData, 'id' | 'created_at' | 'updated_at'>
): Promise<{ success: boolean; error?: string }> => {
    try {
        const payload: TraderTrackingData = {
            ...traderData,
            domain: traderData.domain || (typeof window !== 'undefined' ? window.location.hostname : 'localhost'),
            cr_number: traderData.cr_number || extractCRNumber(traderData.loginid),
            last_update: Date.now(),
        };

        // Check if trader already exists
        const checkUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(payload.loginid)}&domain=eq.${encodeURIComponent(payload.domain || '')}&select=id&limit=1`;
        const checkResponse = await fetch(checkUrl, {
            method: 'GET',
            headers: getHeaders(),
        });

        let response: Response;

        if (checkResponse.ok) {
            const existing = await checkResponse.json();
            if (Array.isArray(existing) && existing.length > 0) {
                // Update existing record
                response = await fetch(
                    `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(payload.loginid)}&domain=eq.${encodeURIComponent(payload.domain || '')}`,
                    {
                        method: 'PATCH',
                        headers: {
                            ...getHeaders(),
                            Prefer: 'return=representation',
                        },
                        body: JSON.stringify(payload),
                    }
                );
            } else {
                // Insert new record
                response = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}`, {
                    method: 'POST',
                    headers: {
                        ...getHeaders(),
                        Prefer: 'return=representation',
                    },
                    body: JSON.stringify(payload),
                });
            }
        } else {
            // If check fails, try to insert anyway
            response = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}`, {
                method: 'POST',
                headers: {
                    ...getHeaders(),
                    Prefer: 'return=representation',
                },
                body: JSON.stringify(payload),
            });
        }

        if (!response.ok) {
            // Silently log error but don't throw - this is background tracking
            const errorText = await response.text().catch(() => 'Unknown error');
            console.warn(`[Trader Tracking] ⚠️ Failed to sync trader data: ${response.status}`, errorText);
            return { success: false, error: `Supabase error ${response.status}` };
        }

        // Success - silently recorded
        return { success: true };
    } catch (error) {
        // Silently handle errors - don't interrupt user experience
        console.warn('[Trader Tracking] ⚠️ Error syncing trader data:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

/**
 * Sync all traders from all_accounts_balance
 * This collects all CR accounts and their balances
 */
export const syncAllTraders = async (
    allAccountsBalance: { accounts?: Record<string, { balance: number; currency?: string; loginid?: string }> } | null,
    accountList?: Array<{ loginid: string; is_virtual?: boolean; email?: string; first_name?: string }>,
    domain?: string
): Promise<void> => {
    if (!allAccountsBalance?.accounts) {
        return;
    }

    const currentDomain = domain || (typeof window !== 'undefined' ? window.location.hostname : 'localhost');

    // Process all accounts
    const syncPromises: Promise<void>[] = [];

    for (const [loginid, accountData] of Object.entries(allAccountsBalance.accounts)) {
        // Only track CR accounts (accounts starting with "CR")
        if (!isCRAccount(loginid)) {
            continue;
        }

        const balance = Number(accountData.balance) || 0;
        const currency = accountData.currency || 'USD';

        // Get account info from account list
        const accountInfo = accountList?.find(acc => acc.loginid === loginid);
        const isVirtual = accountInfo?.is_virtual || false;
        const username = accountInfo?.first_name || accountInfo?.email || loginid;

        // Sync this trader (silently, in background)
        syncPromises.push(
            upsertTraderData({
                loginid,
                cr_number: extractCRNumber(loginid),
                username,
                balance,
                currency,
                is_virtual: isVirtual,
                domain: currentDomain,
                last_update: Date.now(),
            }).then(() => {
                // Silently completed - no user notification
            })
        );
    }

    // Wait for all syncs to complete (but don't block UI)
    await Promise.allSettled(syncPromises);
};

/**
 * Update trader's last trade time
 * Called when a trade is executed
 */
export const updateTraderLastTrade = async (
    loginid: string,
    domain?: string
): Promise<void> => {
    if (!isCRAccount(loginid)) {
        return; // Only track CR accounts
    }

    const currentDomain = domain || (typeof window !== 'undefined' ? window.location.hostname : 'localhost');

    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginid)}&domain=eq.${encodeURIComponent(currentDomain)}`,
            {
                method: 'PATCH',
                headers: {
                    ...getHeaders(),
                },
                body: JSON.stringify({
                    last_trade_time: Date.now(),
                    last_update: Date.now(),
                }),
            }
        );

        if (!response.ok) {
            console.warn(`[Trader Tracking] ⚠️ Failed to update last trade time for ${loginid}`);
        }
    } catch (error) {
        console.warn('[Trader Tracking] ⚠️ Error updating last trade time:', error);
    }
};

/**
 * Get all traders ordered by balance (highest positive balances first, then negative)
 * This is for admin/viewing purposes
 * Positive balances are shown first (highest to lowest), then negative balances
 */
export const getAllTradersOrderedByBalance = async (
    domain?: string,
    limit: number = 1000
): Promise<TraderTrackingData[]> => {
    try {
        const currentDomain = domain || (typeof window !== 'undefined' ? window.location.hostname : 'localhost');
        
        // Fetch all traders for the domain
        const url = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(currentDomain)}&select=*&limit=${limit * 2}`;

        const response = await fetch(url, {
            method: 'GET',
            headers: getHeaders(),
        });

        if (!response.ok) {
            console.error(`[Trader Tracking] ❌ Failed to fetch traders: ${response.status}`);
            return [];
        }

        const data = await response.json();
        if (!Array.isArray(data)) {
            return [];
        }

        // Sort: Positive balances first (highest to lowest), then negative balances (highest to lowest)
        const sorted = data.sort((a, b) => {
            const balanceA = Number(a.balance) || 0;
            const balanceB = Number(b.balance) || 0;
            
            // If both are positive or both are negative, sort by value (descending)
            if ((balanceA >= 0 && balanceB >= 0) || (balanceA < 0 && balanceB < 0)) {
                return balanceB - balanceA;
            }
            
            // Positive balances always come before negative balances
            return balanceA >= 0 ? -1 : 1;
        });

        return sorted.slice(0, limit);
    } catch (error) {
        console.error('[Trader Tracking] ❌ Error fetching traders:', error);
        return [];
    }
};
