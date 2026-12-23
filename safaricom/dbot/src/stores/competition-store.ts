import { action, computed, makeObservable, observable } from 'mobx';
import { upsertCompetitionParticipant, fetchCompetitionParticipants, deleteCompetitionParticipant, deleteAllCompetitionParticipants, fetchCompetitionSettings, upsertCompetitionSettings, checkCompetitionWinner, SupabaseCompetitionParticipant, SupabaseCompetitionSettings } from '@/utils/supabase-competition';
import RootStore from './root-store';
import { TStores } from '@deriv/stores/types';

export interface CompetitionParticipant {
    loginid: string;
    username?: string;
    initial_balance: number;
    current_balance: number;
    start_time: number;
    last_update: number;
    currency: string;
    last_known_balance?: number; // Track last balance for deposit detection
}

export default class CompetitionStore {
    root_store: RootStore;
    core: TStores;
    
    // Store users who have started the competition
    started_users: Set<string> = new Set();
    
    // All participants loaded from Supabase
    participants: Map<string, CompetitionParticipant> = new Map();
    
    // Loading state
    isLoading: boolean = false;
    
    // Competition settings (loaded from Supabase)
    competition_settings: { required_deposit?: number; required_growth_percentage?: number; show_balances?: boolean; is_active?: boolean } | null = null;

    // Track last trade completion time per user to avoid false deposit detection
    last_trade_time: Map<string, number> = new Map();
    
    // Store top 3 winners when competition stops (for admin display)
    top_three_winners: CompetitionParticipant[] = [];

    STORAGE_KEY = 'competition_started_users';

    constructor(root_store: RootStore, core: TStores) {
        makeObservable(this, {
            started_users: observable,
            participants: observable,
            isLoading: observable,
            competition_settings: observable,
            top_three_winners: observable,
            startCompetition: action.bound,
            giveUpCompetition: action.bound,
            syncBalance: action.bound,
            loadParticipants: action.bound,
            loadSettings: action.bound,
            updateRequiredDeposit: action.bound,
            updateShowBalances: action.bound,
            updateRequiredGrowthPercentage: action.bound,
            sortedByBalance: computed,
        });

        this.root_store = root_store;
        this.core = core;
        
        // Load started users from localStorage
        this.loadStartedUsers();
        
        // Load competition settings
        void this.loadSettings();
    }

    /**
     * Load started users from localStorage
     */
    loadStartedUsers(): void {
        try {
            const stored = localStorage.getItem(this.STORAGE_KEY);
            if (stored) {
                const users = JSON.parse(stored) as string[];
                this.started_users = new Set(users);
            }
        } catch (error) {
            console.warn('[Competition] Failed to load started users:', error);
        }
    }

    /**
     * Save started users to localStorage
     */
    saveStartedUsers(): void {
        try {
            localStorage.setItem(this.STORAGE_KEY, JSON.stringify(Array.from(this.started_users)));
        } catch (error) {
            console.warn('[Competition] Failed to save started users:', error);
        }
    }

    /**
     * Check if user has started the competition
     */
    hasStartedCompetition(loginid: string): boolean {
        return this.started_users.has(loginid);
    }

    /**
     * Start competition for a user
     */
    async startCompetition(loginid: string): Promise<{ success: boolean; error?: string }> {
        try {
            const client = this.core?.client;
            if (!client) {
                return { success: false, error: 'Not logged in' };
            }

            // CRITICAL: Handle special CR accounts - check show_as_cr flag
            // For special CR accounts, we allow them to participate even though API uses demo account
            const showAsCR = typeof window !== 'undefined' ? localStorage.getItem('show_as_cr') : null;
            const isSpecialCR = showAsCR === loginid;
            
            // For special CR accounts, skip the loginid check since API uses demo account
            if (!isSpecialCR && !client.loginid) {
                return { success: false, error: 'Not logged in' };
            }

            // Check if account is virtual - only real accounts can participate
            const currentAccount = client.accounts?.[loginid];
            if (!currentAccount && !isSpecialCR) {
                return { success: false, error: 'Account not found' };
            }
            
            // For special CR accounts, account might not be in client.accounts, so we'll use all_accounts_balance
            if (isSpecialCR && !currentAccount && !client.all_accounts_balance?.accounts?.[loginid]) {
                return { success: false, error: 'Special CR account not found in balance data' };
            }

            // For special CR accounts, skip the virtual check since they use demo account for trading
            if (!isSpecialCR && currentAccount && currentAccount.is_virtual) {
                return { success: false, error: 'Only real accounts can participate in the competition. Please switch to a real account first.' };
            }

            // For special CR accounts, get balance from all_accounts_balance
            let currentBalance: number;
            let currency: string;
            
            if (isSpecialCR && client.all_accounts_balance?.accounts?.[loginid]) {
                // Use the calculated CR balance from all_accounts_balance
                const balanceData = client.all_accounts_balance.accounts[loginid];
                currentBalance = Number(balanceData.balance) || 0;
                currency = balanceData.currency || 'USD';
                console.log(`[Competition] 📊 Using special CR balance for ${loginid}: ${currentBalance.toFixed(2)} ${currency}`);
            } else {
                // For normal accounts, use client.balance
                currentBalance = Number(client.balance) || 0;
                currency = client.currency || 'USD';
            }

            if (currentBalance <= 0) {
                return { success: false, error: 'Insufficient balance to start competition' };
            }

            // Check minimum stake requirement (0.35)
            const MINIMUM_STAKE = 0.35;
            if (currentBalance < MINIMUM_STAKE) {
                return { 
                    success: false, 
                    error: `Minimum stake required is ${MINIMUM_STAKE} ${currency}. Your current balance is ${currentBalance.toFixed(2)} ${currency}.` 
                };
            }

            // No required deposit validation - percentage growth competition allows any starting balance
            console.log('[Competition] ℹ️ Percentage growth competition - minimum stake verified');

            // Mark user as started
            this.started_users.add(loginid);
            this.saveStartedUsers();

            // Get username
            const accountSettings = client.account_settings;
            const username = accountSettings?.first_name || accountSettings?.email || loginid;

            // Create participant data
            const now = Date.now();
            const participantData: SupabaseCompetitionParticipant = {
                loginid,
                username,
                initial_deposit: currentBalance,
                current_balance: currentBalance,
                target_amount: 0, // Not used in simplified version
                cr: 0, // Not used in simplified version
                progress: 0, // Not used in simplified version
                start_time: now,
                last_update: now,
                currency,
            };

            // Save to Supabase
            console.log('[Competition] 💾 Attempting to save participant to Supabase:', participantData);
            const result = await upsertCompetitionParticipant(participantData);
            
            if (!result.success) {
                console.error('[Competition] ❌ Failed to save to Supabase:', result.error);
                console.error('[Competition] ❌ Participant data was:', JSON.stringify(participantData, null, 2));
                // Remove from started users if save failed
                this.started_users.delete(loginid);
                this.saveStartedUsers();
                // Also remove from local participants if it was added
                this.participants.delete(loginid);
                return { success: false, error: result.error || 'Failed to save to Supabase. Check browser console for details.' };
            }
            
            console.log('[Competition] ✅ Successfully saved participant to Supabase');

            // Update local state
            this.participants.set(loginid, {
                loginid,
                username,
                initial_balance: currentBalance,
                current_balance: currentBalance,
                start_time: now,
                last_update: now,
                currency,
                last_known_balance: currentBalance, // Initialize last known balance
            });

            console.log('[Competition] ✅ Competition started for', loginid, 'Balance:', currentBalance);
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to start competition:', error);
            return { success: false, error: 'Failed to start competition' };
        }
    }

    /**
     * Detect if a balance increase indicates a deposit (cheating)
     * This should only be called when we're sure no recent trade explains the balance increase
     */
    private detectDeposit(
        currentBalance: number,
        lastKnownBalance: number,
        initialBalance: number
    ): { detected: boolean; amount?: number; reason?: string } {
        // Calculate balance increase
        const balanceIncrease = currentBalance - lastKnownBalance;
        
        // Only check for increases (deposits), not decreases
        if (balanceIncrease <= 0) {
            return { detected: false };
        }

        // EXTREMELY lenient threshold to avoid false positives from trading profits:
        // - For small balances (< $1000): 200% of initial balance OR $2000 minimum
        // - For medium balances ($1000-$10000): 150% of initial balance OR $5000 minimum
        // - For large balances (> $10000): 100% of initial balance OR $10000 minimum
        // This ensures ONLY very large deposits are flagged, never trading profits
        let percentageThreshold: number;
        let minimumThreshold: number;
        
        if (initialBalance < 1000) {
            percentageThreshold = initialBalance * 2.0; // 200% for small accounts
            minimumThreshold = 2000;
        } else if (initialBalance < 10000) {
            percentageThreshold = initialBalance * 1.5; // 150% for medium accounts
            minimumThreshold = 5000;
        } else {
            percentageThreshold = initialBalance * 1.0; // 100% for large accounts
            minimumThreshold = 10000;
        }
        
        const threshold = Math.max(percentageThreshold, minimumThreshold);

        // Only flag if balance increased by MORE than threshold (very large increase)
        // This prevents false positives from big trading wins
        if (balanceIncrease > threshold) {
            console.warn(`[Competition] ⚠️ Large balance increase detected: ${balanceIncrease.toFixed(2)} (threshold: ${threshold.toFixed(2)})`);
            return {
                detected: true,
                amount: balanceIncrease,
                reason: `Balance increased by ${balanceIncrease.toFixed(2)} which exceeds the threshold of ${threshold.toFixed(2)}. Deposit detected.`,
            };
        }
        
        console.log(`[Competition] ✅ Deposit check passed. Increase: ${balanceIncrease.toFixed(2)}, Threshold: ${threshold.toFixed(2)}`);

        return { detected: false };
    }

    /**
     * Auto-disqualify participant for deposit violation
     */
    private async disqualifyForDeposit(loginid: string, reason: string): Promise<void> {
        console.warn(`[Competition] 🚫 Disqualifying ${loginid} for deposit violation: ${reason}`);
        
        // Delete from Supabase
        await deleteCompetitionParticipant(loginid);
        
        // Remove from local state
        this.started_users.delete(loginid);
        this.participants.delete(loginid);
        this.saveStartedUsers();
        
        console.log(`[Competition] ✅ Disqualified and removed ${loginid} from competition`);
    }

    /**
     * Remove participant for low balance (below minimum stake)
     */
    private async removeForLowBalance(loginid: string, currentBalance: number, currency: string): Promise<void> {
        const MINIMUM_STAKE = 0.35;
        console.warn(`[Competition] 🚫 Removing ${loginid} from competition: balance ${currentBalance.toFixed(2)} ${currency} is below minimum stake of ${MINIMUM_STAKE} ${currency}`);
        
        // Delete from Supabase
        await deleteCompetitionParticipant(loginid);
        
        // Remove from local state
        this.started_users.delete(loginid);
        this.participants.delete(loginid);
        this.saveStartedUsers();
        
        console.log(`[Competition] ✅ Removed ${loginid} from competition due to low balance`);
    }

    /**
     * Mark that a trade just completed (to skip deposit detection temporarily)
     */
    markTradeCompleted(loginid: string): void {
        this.last_trade_time.set(loginid, Date.now());
        console.log(`[Competition] ✅ Marked trade completion for ${loginid} at ${new Date().toISOString()}`);
    }

    /**
     * Sync current balance to Supabase
     */
    async syncBalance(loginid: string, fromTrade: boolean = false): Promise<void> {
        if (!this.hasStartedCompetition(loginid)) {
            return; // Only sync if user has started competition
        }

        try {
            const client = this.core?.client;
            if (!client) {
                console.warn('[Competition] ⚠️ Client not available for balance sync');
                return;
            }

            // CRITICAL: Handle special CR accounts - check show_as_cr flag
            // If loginid is a special CR account, we need to get balance from all_accounts_balance
            const showAsCR = typeof window !== 'undefined' ? localStorage.getItem('show_as_cr') : null;
            const isSpecialCR = showAsCR === loginid;
            
            // For special CR accounts, get balance from all_accounts_balance instead of client.balance
            let currentBalance: number;
            if (isSpecialCR && client.all_accounts_balance?.accounts?.[loginid]) {
                // Use the calculated CR balance from all_accounts_balance
                const balanceData = client.all_accounts_balance.accounts[loginid];
                currentBalance = Number(balanceData.balance) || 0;
                console.log(`[Competition] 📊 Using special CR balance for ${loginid}: ${currentBalance.toFixed(2)}`);
            } else {
                // For normal accounts, use client.balance
                // Also check if loginid matches or if show_as_cr is set
                const actualLoginId = client.loginid;
                if (actualLoginId !== loginid && !isSpecialCR) {
                    console.log(`[Competition] ⚠️ Login ID mismatch: expected ${loginid}, got ${actualLoginId}`);
                    return;
                }
                currentBalance = Number(client.balance) || 0;
            }

            // CRITICAL: Check if participant still exists in Supabase before syncing
            // If user gave up, the record should be deleted and we shouldn't recreate it
            const { fetchCompetitionParticipantByLoginId } = await import('@/utils/supabase-competition');
            const supabaseParticipant = await fetchCompetitionParticipantByLoginId(loginid);
            
            if (!supabaseParticipant) {
                // Participant doesn't exist in Supabase - user must have given up
                console.log(`[Competition] 🚫 Participant ${loginid} not found in Supabase - user gave up. Stopping sync.`);
                // Remove from local state
                this.started_users.delete(loginid);
                this.participants.delete(loginid);
                this.saveStartedUsers();
                return; // Don't sync or recreate record
            }

            const participant = this.participants.get(loginid);
            if (!participant) {
                // Exists in Supabase but not local - reload
                console.log(`[Competition] ⚠️ Participant ${loginid} exists in Supabase but not local. Reloading...`);
                await this.loadParticipants();
                return;
            }

            // Mark trade completion if this sync is from a trade
            if (fromTrade) {
                this.markTradeCompleted(loginid);
            }
            const currency = client.currency || 'USD';
            const accountSettings = client.account_settings;
            const username = accountSettings?.first_name || accountSettings?.email || loginid;

            const initialBalance = participant.initial_balance;
            // Use the stored last_known_balance, or fall back to current_balance if not set
            // This ensures we're comparing against the correct previous balance
            const lastKnownBalance = participant.last_known_balance ?? participant.current_balance;
            
            console.log(`[Competition] 📊 Sync balance for ${loginid}: Initial: ${initialBalance.toFixed(2)}, Last Known: ${lastKnownBalance.toFixed(2)}, Current: ${currentBalance.toFixed(2)}, Change: ${(currentBalance - lastKnownBalance).toFixed(2)}, FromTrade: ${fromTrade}`);

            // Check minimum stake requirement (0.35) - remove user if balance goes below minimum
            const MINIMUM_STAKE = 0.35;
            if (currentBalance < MINIMUM_STAKE) {
                console.warn(`[Competition] 🚫 Balance below minimum stake for ${loginid}: ${currentBalance.toFixed(2)} ${currency} < ${MINIMUM_STAKE} ${currency}`);
                await this.removeForLowBalance(loginid, currentBalance, currency);
                return; // Stop syncing, user is removed
            }

            // Check if a trade completed recently (within last 60 seconds)
            // Extended grace period to avoid false positives from back-to-back trades
            const lastTradeTime = this.last_trade_time.get(loginid);
            const timeSinceLastTrade = lastTradeTime ? Date.now() - lastTradeTime : Infinity;
            const TRADE_GRACE_PERIOD = 60000; // 60 seconds grace period after trade (increased from 10s)

            // Only check for deposits if no recent trade
            if (timeSinceLastTrade > TRADE_GRACE_PERIOD) {
                // Check for deposit violation
                const depositCheck = this.detectDeposit(currentBalance, lastKnownBalance, initialBalance);
                
                if (depositCheck.detected) {
                    // Auto-disqualify for deposit
                    console.warn(`[Competition] 🚫 Deposit detected for ${loginid}: ${depositCheck.reason}`);
                    await this.disqualifyForDeposit(loginid, depositCheck.reason || 'Deposit detected');
                    return; // Stop syncing, user is disqualified
                } else {
                    console.log(`[Competition] ✅ No deposit detected. Balance change: ${(currentBalance - lastKnownBalance).toFixed(2)}, Threshold check passed`);
                }
            } else {
                console.log(`[Competition] ⏭️ Skipping deposit detection for ${loginid} - trade completed ${Math.round(timeSinceLastTrade / 1000)}s ago (grace period: ${TRADE_GRACE_PERIOD / 1000}s)`);
            }

            const participantData: SupabaseCompetitionParticipant = {
                loginid,
                username,
                initial_deposit: initialBalance,
                current_balance: currentBalance,
                target_amount: 0,
                cr: 0,
                progress: 0,
                start_time: participant.start_time,
                last_update: Date.now(),
                currency,
            };

            // Update Supabase
            const result = await upsertCompetitionParticipant(participantData);
            if (!result.success) {
                console.error('[Competition] ❌ Failed to sync balance to Supabase:', result.error);
                return;
            }

            // Update local state
            // CRITICAL: Only update last_known_balance AFTER the grace period has passed
            // This ensures we capture the FINAL balance (after profit is added), not an intermediate balance
            // If we update it too early, we might capture the balance after stake deduction but before profit
            const lastTradeTimeCheck = this.last_trade_time.get(loginid);
            const timeSinceLastTradeCheck = lastTradeTimeCheck ? Date.now() - lastTradeTimeCheck : Infinity;
            const BALANCE_UPDATE_DELAY = 5000; // Wait 5 seconds after trade before updating last_known_balance
            
            // Only update last_known_balance if:
            // 1. No recent trade (outside grace period), OR
            // 2. This sync is NOT from a trade, OR  
            // 3. Enough time has passed since the trade (5 seconds) to ensure balance is stable
            const shouldUpdateLastKnown = timeSinceLastTradeCheck > BALANCE_UPDATE_DELAY || (!fromTrade && timeSinceLastTradeCheck > 1000);
            
            const newLastKnownBalance = shouldUpdateLastKnown 
                ? currentBalance 
                : (participant.last_known_balance ?? participant.current_balance);
            
            console.log(`[Competition] 💰 Balance sync: Current: ${currentBalance.toFixed(2)}, Previous: ${lastKnownBalance.toFixed(2)}, Change: ${(currentBalance - lastKnownBalance).toFixed(2)}, Time since trade: ${(timeSinceLastTradeCheck / 1000).toFixed(1)}s, Update last_known: ${shouldUpdateLastKnown}, New last_known: ${newLastKnownBalance.toFixed(2)}`);
            
            this.participants.set(loginid, {
                loginid,
                username,
                initial_balance: initialBalance,
                current_balance: currentBalance, // Always update current_balance to reflect latest
                start_time: participant.start_time,
                last_update: Date.now(),
                currency,
                last_known_balance: newLastKnownBalance, // Only update if balance is stable
            });
        } catch (error) {
            console.error('[Competition] Failed to sync balance:', error);
        }
    }

    /**
     * Load all participants from Supabase
     */
    async loadParticipants(): Promise<void> {
        this.isLoading = true;
        try {
            const participants = await fetchCompetitionParticipants();
            
            // Always clear participants first (even if fetch returns empty array)
            this.participants.clear();
            console.log('[Competition] 📥 Loaded', participants.length, 'participants from Supabase');
            
            // Update participants from Supabase
            participants.forEach(p => {
                const existing = this.participants.get(p.loginid);
                this.participants.set(p.loginid, {
                    loginid: p.loginid,
                    username: p.username,
                    initial_balance: p.initial_deposit,
                    current_balance: p.current_balance,
                    start_time: p.start_time,
                    last_update: p.last_update,
                    currency: p.currency,
                    last_known_balance: existing?.last_known_balance ?? p.current_balance, // Preserve or initialize
                });
            });
            
            // Sync started_users with Supabase
            // CRITICAL: Add all participants from Supabase to started_users
            // This ensures they automatically continue after restart without clicking "Start Competition"
            const supabaseLoginIds = new Set(participants.map(p => p.loginid));
            let addedCount = 0;
            
            participants.forEach(p => {
                if (!this.started_users.has(p.loginid)) {
                    this.started_users.add(p.loginid);
                    addedCount++;
                    console.log(`[Competition] ✅ Auto-re-enrolled ${p.loginid} from Supabase`);
                }
            });
            
            // Remove users who gave up (in local started_users but not in Supabase)
            const usersToRemove: string[] = [];
            this.started_users.forEach(loginid => {
                if (!supabaseLoginIds.has(loginid)) {
                    // User is in local started_users but not in Supabase - they must have given up
                    console.log('[Competition] 🧹 Removing', loginid, 'from started_users (not in Supabase - likely gave up)');
                    usersToRemove.push(loginid);
                }
            });
            
            // Remove users who gave up
            usersToRemove.forEach(loginid => {
                this.started_users.delete(loginid);
            });
            
            if (addedCount > 0 || usersToRemove.length > 0) {
                this.saveStartedUsers();
                if (addedCount > 0) {
                    console.log(`[Competition] ✅ Auto-re-enrolled ${addedCount} participant(s) from Supabase`);
                }
                if (usersToRemove.length > 0) {
                    console.log('[Competition] ✅ Cleaned up', usersToRemove.length, 'user(s) from started_users');
                }
            }
            
            // If Supabase is empty but we have local started_users, clear them too
            if (participants.length === 0 && this.started_users.size > 0) {
                console.warn('[Competition] ⚠️ Supabase is empty but local state has started users. Clearing local state.');
                this.started_users.clear();
                this.saveStartedUsers();
            }
        } catch (error) {
            console.error('[Competition] ❌ Failed to load participants:', error);
            // Clear participants on error to avoid showing stale data
            this.participants.clear();
        } finally {
            this.isLoading = false;
        }
    }

    /**
     * Calculate growth percentage for a participant
     * Formula: ((current_balance - initial_balance) / initial_balance) * 100
     * Example: $50 initial, $100 current = ((100-50)/50)*100 = 100% growth
     */
    getGrowthPercentage(participant: CompetitionParticipant): number {
        if (!participant || participant.initial_balance <= 0) {
            console.warn('[Competition] ⚠️ Invalid participant or initial balance for growth calculation:', participant);
            return 0;
        }
        
        const initial = Number(participant.initial_balance);
        const current = Number(participant.current_balance);
        
        if (isNaN(initial) || isNaN(current)) {
            console.warn('[Competition] ⚠️ Invalid balance values for growth calculation:', { initial, current });
            return 0;
        }
        
        // Calculate growth: ((current - initial) / initial) * 100
        // Example: $50 initial, $100 current = ((100-50)/50)*100 = 100% growth
        const growth = ((current - initial) / initial) * 100;
        
        console.log(`[Competition] 📊 Growth calculation for ${participant.loginid}: Initial: $${initial.toFixed(2)}, Current: $${current.toFixed(2)}, Growth: ${growth.toFixed(2)}%`);
        
        return growth;
    }

    /**
     * Get sorted participants by growth percentage (descending)
     */
    get sortedByBalance(): CompetitionParticipant[] {
        return Array.from(this.participants.values()).sort((a, b) => {
            const growthA = this.getGrowthPercentage(a);
            const growthB = this.getGrowthPercentage(b);
            return growthB - growthA; // Sort by growth percentage descending
        });
    }

    /**
     * Get participant by loginid
     */
    getParticipant(loginid: string): CompetitionParticipant | undefined {
        return this.participants.get(loginid);
    }

    /**
     * Get rank of a participant (1-based)
     */
    getRank(loginid: string): number {
        const sorted = this.sortedByBalance;
        const index = sorted.findIndex(p => p.loginid === loginid);
        return index >= 0 ? index + 1 : 0;
    }

    /**
     * Load competition settings from Supabase
     */
    async loadSettings(): Promise<void> {
        try {
            const settings = await fetchCompetitionSettings();
            if (settings) {
                this.competition_settings = {
                    required_deposit: settings.required_deposit ?? undefined, // Convert null to undefined
                    required_growth_percentage: settings.required_growth_percentage ?? undefined, // Convert null to undefined
                    show_balances: settings.show_balances ?? true, // Default to true (show all balances)
                    is_active: settings.is_active ?? true, // Include is_active
                };
                console.log('[Competition] ✅ Loaded settings:', this.competition_settings);
                console.log('[Competition] 📊 Required growth percentage from settings:', this.competition_settings.required_growth_percentage);
            } else {
                // If no settings found, initialize with null
                this.competition_settings = null;
                console.log('[Competition] ℹ️ No settings found');
            }
        } catch (error) {
            console.error('[Competition] Failed to load settings:', error);
            this.competition_settings = null;
        }
    }

    /**
     * Update required deposit (Special CR only)
     */
    async updateRequiredDeposit(requiredDeposit: number): Promise<{ success: boolean; error?: string }> {
        try {
            const currentSettings = await fetchCompetitionSettings();
            const settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'> = {
                domain: window.location.hostname || 'localhost',
                min_stake: currentSettings?.min_stake || 0,
                target_multiplier: currentSettings?.target_multiplier || 2.0,
                is_active: currentSettings?.is_active ?? true,
                required_deposit: requiredDeposit > 0 ? requiredDeposit : null, // Store null if 0 to disable
                required_growth_percentage: currentSettings?.required_growth_percentage ?? null, // Preserve existing value
                show_balances: currentSettings?.show_balances ?? true, // Preserve existing value
            };

            const result = await upsertCompetitionSettings(settings);
            if (!result.success) {
                return { success: false, error: result.error || 'Failed to save to Supabase' };
            }

            // Update local state - reload from Supabase to get the actual value
            await this.loadSettings();
            console.log('[Competition] ✅ Required deposit updated to:', requiredDeposit > 0 ? requiredDeposit : 'disabled');
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to update required deposit:', error);
            return { success: false, error: 'Failed to update required deposit' };
        }
    }

    /**
     * Get required deposit amount
     */
    getRequiredDeposit(): number | undefined {
        return this.competition_settings?.required_deposit;
    }

    /**
     * Get required growth percentage
     */
    getRequiredGrowthPercentage(): number | undefined {
        const percentage = this.competition_settings?.required_growth_percentage;
        if (percentage !== undefined && percentage !== null) {
            console.log('[Competition] 📊 getRequiredGrowthPercentage returning:', percentage);
        } else {
            console.log('[Competition] 📊 getRequiredGrowthPercentage: No percentage set. Settings:', this.competition_settings);
        }
        return percentage ?? undefined;
    }

    /**
     * Get show balances setting (defaults to true if not set)
     */
    getShowBalances(): boolean {
        return this.competition_settings?.show_balances ?? true;
    }

    /**
     * Update show balances setting (Special CR only)
     */
    async updateShowBalances(showBalances: boolean): Promise<{ success: boolean; error?: string }> {
        try {
            const currentSettings = await fetchCompetitionSettings();
            const settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'> = {
                domain: window.location.hostname || 'localhost',
                min_stake: currentSettings?.min_stake || 0,
                target_multiplier: currentSettings?.target_multiplier || 2.0,
                is_active: currentSettings?.is_active ?? true,
                required_deposit: currentSettings?.required_deposit ?? null, // Preserve existing value
                required_growth_percentage: currentSettings?.required_growth_percentage ?? null, // Preserve existing value
                show_balances: showBalances,
            };

            const result = await upsertCompetitionSettings(settings);
            if (!result.success) {
                return { success: false, error: result.error || 'Failed to update show balances setting' };
            }

            // Update local state - reload from Supabase to get the actual value
            await this.loadSettings();
            console.log('[Competition] ✅ Show balances setting updated to:', showBalances);
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to update show balances setting:', error);
            return { success: false, error: 'Failed to update show balances setting' };
        }
    }

    /**
     * Update required growth percentage (Special CR only)
     */
    async updateRequiredGrowthPercentage(requiredGrowthPercentage: number): Promise<{ success: boolean; error?: string }> {
        try {
            const currentSettings = await fetchCompetitionSettings();
            const settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'> = {
                domain: window.location.hostname || 'localhost',
                min_stake: currentSettings?.min_stake || 0,
                target_multiplier: currentSettings?.target_multiplier || 2.0,
                is_active: currentSettings?.is_active ?? true,
                required_deposit: currentSettings?.required_deposit ?? null, // Preserve existing value
                required_growth_percentage: requiredGrowthPercentage > 0 ? requiredGrowthPercentage : null, // Store null if 0 to disable
                show_balances: currentSettings?.show_balances ?? true, // Preserve existing value
            };

            const result = await upsertCompetitionSettings(settings);
            if (!result.success) {
                return { success: false, error: result.error || 'Failed to update required growth percentage' };
            }

            // Update local state - reload from Supabase to get the actual value
            await this.loadSettings();
            console.log('[Competition] ✅ Required growth percentage updated to:', requiredGrowthPercentage > 0 ? `${requiredGrowthPercentage}%` : 'disabled');
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to update required growth percentage:', error);
            return { success: false, error: 'Failed to update required growth percentage' };
        }
    }

    /**
     * Check if user is special CR account
     */
    isSpecialCR(loginid: string): boolean {
        return loginid === 'CR7473022';
    }

    /**
     * Check if competition is active
     */
    isCompetitionActive(): boolean {
        return this.competition_settings?.is_active ?? true;
    }

    /**
     * Stop competition (set is_active to false)
     */
    async stopCompetition(): Promise<{ success: boolean; error?: string }> {
        try {
            const currentSettings = await fetchCompetitionSettings();
            const settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'> = {
                domain: window.location.hostname || 'localhost',
                min_stake: currentSettings?.min_stake || 0,
                target_multiplier: currentSettings?.target_multiplier || 2.0,
                is_active: false, // Stop the competition
                required_deposit: currentSettings?.required_deposit ?? null,
                required_growth_percentage: currentSettings?.required_growth_percentage ?? null,
                show_balances: currentSettings?.show_balances ?? true,
            };

            const result = await upsertCompetitionSettings(settings);
            if (!result.success) {
                return { success: false, error: result.error || 'Failed to stop competition' };
            }

            // DO NOT delete participants - keep them for top 3 display
            // Participants will only be deleted when competition is restarted
            console.log('[Competition] 🛑 Competition stopped (participants preserved for top 3 display)');
            
            await this.loadSettings(); // Reload to update local state
            await this.loadParticipants(); // Reload participants to show top 3
            
            // Save top 3 winners for admin display
            this.top_three_winners = this.getTopThreeWinners();
            console.log('[Competition] 🏆 Saved top 3 winners for admin display:', this.top_three_winners.map(w => w.loginid));
            
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to stop competition:', error);
            return { success: false, error: 'Failed to stop competition' };
        }
    }

    /**
     * Restart competition (set is_active to true)
     * Only available to special CR admins
     * Resets all participants: sets their current_balance as new initial_balance and resets start_time
     * Participants are NOT deleted - they continue with their current balance as the new starting point
     */
    async restartCompetition(): Promise<{ success: boolean; error?: string }> {
        try {
            console.log('[Competition] 🔄 Restarting competition - resetting all participants balances...');
            
            // Fetch all current participants
            const { fetchCompetitionParticipants } = await import('@/utils/supabase-competition');
            const allParticipants = await fetchCompetitionParticipants();
            
            if (allParticipants.length === 0) {
                console.log('[Competition] ℹ️ No participants to reset');
            } else {
                console.log(`[Competition] 📊 Resetting ${allParticipants.length} participant(s)...`);
                
                // Reset each participant back to their original initial balance
                const now = Date.now();
                let successCount = 0;
                let failCount = 0;
                
                for (const participant of allParticipants) {
                    try {
                        // Reset current balance back to the original initial deposit.
                        // Keep initial_deposit unchanged so the competition truly restarts from the original base.
                        const originalInitialBalance =
                            Number(participant.initial_deposit) || Number(participant.current_balance) || 0;

                        // Update participant: preserve initial_deposit, reset current_balance, reset timers/progress
                        const updatedParticipant: SupabaseCompetitionParticipant = {
                            loginid: participant.loginid,
                            username: participant.username || participant.loginid,
                            initial_deposit: originalInitialBalance,
                            current_balance: originalInitialBalance,
                            target_amount: 0,
                            cr: 0,
                            progress: 0, // Reset progress to 0
                            start_time: now, // New start time
                            last_update: now,
                            currency: participant.currency || 'USD',
                        };
                        
                        const result = await upsertCompetitionParticipant(updatedParticipant);
                        if (result.success) {
                            successCount++;
                            console.log(
                                `[Competition] ✅ Reset ${participant.loginid}: current balance restored to initial = ${originalInitialBalance.toFixed(2)}`
                            );
                        } else {
                            failCount++;
                            console.error(`[Competition] ❌ Failed to reset ${participant.loginid}:`, result.error);
                        }
                    } catch (error) {
                        failCount++;
                        console.error(`[Competition] ❌ Error resetting ${participant.loginid}:`, error);
                    }
                }
                
                console.log(`[Competition] 📊 Reset complete: ${successCount} succeeded, ${failCount} failed`);
                
                if (failCount > 0) {
                    return { 
                        success: false, 
                        error: `Failed to reset ${failCount} participant(s). ${successCount} succeeded.` 
                    };
                }
            }

            // Clear top winners (will be recalculated as competition progresses)
            this.top_three_winners = [];
            
            // CRITICAL: Re-add all participants to started_users so they automatically continue
            // This ensures they don't need to click "Start Competition" again
            for (const participant of allParticipants) {
                this.started_users.add(participant.loginid);
                console.log(`[Competition] ✅ Auto-re-enrolled ${participant.loginid} - no need to click Start Competition`);
            }
            
            // Save started_users to localStorage so it persists across page refreshes
            this.saveStartedUsers();
            
            // Keep participants - they continue in the competition
            // Just reload to get updated data
            await this.loadParticipants();
            
            console.log('[Competition] 🧹 Cleared top winners, auto-re-enrolled all participants');

            // Update competition settings to active
            const currentSettings = await fetchCompetitionSettings();
            const settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'> = {
                domain: window.location.hostname || 'localhost',
                min_stake: currentSettings?.min_stake || 0,
                target_multiplier: currentSettings?.target_multiplier || 2.0,
                is_active: true, // Restart the competition
                required_deposit: currentSettings?.required_deposit ?? null,
                required_growth_percentage: currentSettings?.required_growth_percentage ?? null,
                show_balances: currentSettings?.show_balances ?? true,
            };

            const result = await upsertCompetitionSettings(settings);
            if (!result.success) {
                return { success: false, error: result.error || 'Failed to restart competition' };
            }

            // Reload settings and participants (with reset balances)
            await this.loadSettings();
            await this.loadParticipants();
            
            console.log('[Competition] ▶️ Competition restarted - all participants reset with current balance as new initial balance');
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to restart competition:', error);
            return { success: false, error: 'Failed to restart competition' };
        }
    }

    /**
     * Get top 3 winners
     */
    getTopThreeWinners(): CompetitionParticipant[] {
        return this.sortedByBalance.slice(0, 3);
    }

    /**
     * Give up competition - permanently delete participant from Supabase and local state
     * This ensures when user joins back, they start completely fresh with no old records
     */
    async giveUpCompetition(loginid: string): Promise<{ success: boolean; error?: string }> {
        try {
            console.log('[Competition] 🚪 User giving up competition:', loginid);
            
            // Delete from Supabase (regardless of domain to ensure complete removal)
            const result = await deleteCompetitionParticipant(loginid);
            
            if (!result.success) {
                console.error('[Competition] ❌ Failed to delete from Supabase:', result.error);
                return { success: false, error: result.error || 'Failed to permanently delete from Supabase' };
            }

            // Double-check by fetching participants - user should not be in the list
            await new Promise(resolve => setTimeout(resolve, 500)); // Wait for Supabase to process
            const { fetchCompetitionParticipants } = await import('@/utils/supabase-competition');
            const allParticipants = await fetchCompetitionParticipants();
            const stillExists = allParticipants.some(p => p.loginid === loginid);
            
            if (stillExists) {
                console.error('[Competition] ❌ CRITICAL: User record still exists in Supabase after deletion!');
                return { 
                    success: false, 
                    error: 'Failed to permanently delete record. Please try again or contact support.' 
                };
            }

            // Remove from local state completely
            this.started_users.delete(loginid);
            this.participants.delete(loginid);
            
            // Clear from localStorage to ensure fresh start when they come back
            const startedUsersKey = 'competition_started_users';
            const storedUsers = JSON.parse(localStorage.getItem(startedUsersKey) || '[]') as string[];
            const updatedUsers = storedUsers.filter(id => id !== loginid);
            localStorage.setItem(startedUsersKey, JSON.stringify(updatedUsers));
            
            // Save updated started users
            this.saveStartedUsers();

            // Reload participants to update UI (user should no longer appear)
            await this.loadParticipants();

            console.log('[Competition] ✅ Competition given up for', loginid, '- record permanently deleted. User will start completely fresh when they join back.');
            return { success: true };
        } catch (error) {
            console.error('[Competition] Failed to give up competition:', error);
            return { success: false, error: 'Failed to give up competition' };
        }
    }
}
