/**
 * Trading Competition Services
 * 
 * This module provides core services for the trading competition system:
 * - Snapshot Service: Captures initial balance/equity at competition start
 * - Equity Tracking Service: Periodically tracks equity and calculates metrics
 * - Rule Engine: Detects violations (deposits, withdrawals, drawdowns)
 * - Leaderboard Service: Calculates scores and rankings
 */

const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

// Tolerance for deposit/withdrawal detection (±0.2% to avoid false positives)
const BALANCE_TOLERANCE_PERCENTAGE = 0.002; // 0.2%
const MIN_BALANCE_CHANGE_THRESHOLD = 1.0; // Minimum $1 change to consider

// ============================================================================
// TYPES
// ============================================================================

export type Competition = {
    id?: number;
    name: string;
    domain: string;
    required_starting_capital: number;
    target_return_percentage: number;
    max_drawdown_percentage: number;
    start_time: string;
    end_time: string;
    win_condition: 'first_to_target' | 'highest_score';
    is_active: boolean;
    created_at?: string;
    updated_at?: string;
};

export type CompetitionParticipant = {
    id?: number;
    competition_id: number;
    loginid: string;
    username?: string;
    currency: string;
    status: 'active' | 'disqualified' | 'target_reached' | 'completed';
    score: number;
    target_reached_at?: string;
    created_at?: string;
    updated_at?: string;
};

export type CompetitionSnapshot = {
    id?: number;
    competition_id: number;
    participant_id: number;
    loginid: string;
    starting_balance: number;
    starting_equity: number;
    snapshot_time: string;
    created_at?: string;
};

export type EquityHistory = {
    id?: number;
    competition_id: number;
    participant_id: number;
    loginid: string;
    balance: number;
    equity: number;
    realized_pnl: number;
    unrealized_pnl: number;
    timestamp: string;
    created_at?: string;
};

export type Disqualification = {
    id?: number;
    competition_id: number;
    participant_id: number;
    loginid: string;
    reason: 'deposit_detected' | 'withdrawal_detected' | 'max_drawdown_exceeded' | 'leverage_violation' | 'manual';
    details?: Record<string, any>;
    detected_at: string;
    created_at?: string;
};

export type DrawdownMetrics = {
    peak_equity: number;
    current_equity: number;
    max_drawdown: number;
    max_drawdown_percentage: number;
};

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

const getDomain = (): string => {
    return typeof window !== 'undefined' ? window.location.hostname : '';
};

// ============================================================================
// SNAPSHOT SERVICE
// ============================================================================

/**
 * Snapshot Service
 * Captures and stores initial balance/equity at competition start
 */
export class SnapshotService {
    /**
     * Create a snapshot for a participant when they join a competition
     */
    static async createSnapshot(
        competitionId: number,
        participantId: number,
        loginid: string,
        balance: number,
        equity: number
    ): Promise<CompetitionSnapshot | null> {
        try {
            const snapshot: Omit<CompetitionSnapshot, 'id' | 'created_at'> = {
                competition_id: competitionId,
                participant_id: participantId,
                loginid,
                starting_balance: balance,
                starting_equity: equity,
                snapshot_time: new Date().toISOString(),
            };

            const response = await fetch(`${SUPABASE_URL}/rest/v1/competition_snapshots`, {
                method: 'POST',
                headers: {
                    ...getHeaders(),
                    Prefer: 'resolution=merge-duplicates',
                },
                body: JSON.stringify(snapshot),
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(`[SnapshotService] Error ${response.status}:`, errorText);
                return null;
            }

            const data = (await response.json()) as CompetitionSnapshot[];
            return Array.isArray(data) && data.length > 0 ? data[0] : null;
        } catch (error) {
            console.error('[SnapshotService] Failed to create snapshot:', error);
            return null;
        }
    }

    /**
     * Get snapshot for a participant in a competition
     */
    static async getSnapshot(
        competitionId: number,
        loginid: string
    ): Promise<CompetitionSnapshot | null> {
        try {
            const response = await fetch(
                `${SUPABASE_URL}/rest/v1/competition_snapshots?competition_id=eq.${competitionId}&loginid=eq.${encodeURIComponent(loginid)}&select=*`,
                {
                    method: 'GET',
                    headers: getHeaders(),
                }
            );

            if (!response.ok) {
                return null;
            }

            const data = (await response.json()) as CompetitionSnapshot[];
            return Array.isArray(data) && data.length > 0 ? data[0] : null;
        } catch (error) {
            console.error('[SnapshotService] Failed to get snapshot:', error);
            return null;
        }
    }
}

// ============================================================================
// EQUITY TRACKING SERVICE
// ============================================================================

/**
 * Equity Tracking Service
 * Periodically tracks equity, calculates PnL, and stores history
 */
export class EquityTrackingService {
    /**
     * Record equity snapshot for a participant
     */
    static async recordEquity(
        competitionId: number,
        participantId: number,
        loginid: string,
        balance: number,
        equity: number,
        realizedPnl: number = 0,
        unrealizedPnl: number = 0
    ): Promise<EquityHistory | null> {
        try {
            const history: Omit<EquityHistory, 'id' | 'created_at'> = {
                competition_id: competitionId,
                participant_id: participantId,
                loginid,
                balance,
                equity,
                realized_pnl: realizedPnl,
                unrealized_pnl: unrealizedPnl,
                timestamp: new Date().toISOString(),
            };

            const response = await fetch(`${SUPABASE_URL}/rest/v1/equity_history`, {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify(history),
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(`[EquityTrackingService] Error ${response.status}:`, errorText);
                return null;
            }

            const data = (await response.json()) as EquityHistory[];
            return Array.isArray(data) && data.length > 0 ? data[0] : null;
        } catch (error) {
            console.error('[EquityTrackingService] Failed to record equity:', error);
            return null;
        }
    }

    /**
     * Get equity history for a participant
     */
    static async getEquityHistory(
        participantId: number,
        limit: number = 100
    ): Promise<EquityHistory[]> {
        try {
            const response = await fetch(
                `${SUPABASE_URL}/rest/v1/equity_history?participant_id=eq.${participantId}&order=timestamp.desc&limit=${limit}&select=*`,
                {
                    method: 'GET',
                    headers: getHeaders(),
                }
            );

            if (!response.ok) {
                return [];
            }

            const data = (await response.json()) as EquityHistory[];
            return Array.isArray(data) ? data : [];
        } catch (error) {
            console.error('[EquityTrackingService] Failed to get equity history:', error);
            return [];
        }
    }

    /**
     * Calculate drawdown metrics from equity history
     */
    static calculateDrawdown(equityHistory: EquityHistory[]): DrawdownMetrics {
        if (equityHistory.length === 0) {
            return {
                peak_equity: 0,
                current_equity: 0,
                max_drawdown: 0,
                max_drawdown_percentage: 0,
            };
        }

        // Sort by timestamp ascending
        const sorted = [...equityHistory].sort(
            (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );

        const currentEquity = sorted[sorted.length - 1].equity;
        let peakEquity = sorted[0].equity;
        let maxDrawdown = 0;
        let maxDrawdownPercentage = 0;

        for (const record of sorted) {
            if (record.equity > peakEquity) {
                peakEquity = record.equity;
            }

            const drawdown = peakEquity - record.equity;
            const drawdownPercentage = peakEquity > 0 ? (drawdown / peakEquity) * 100 : 0;

            if (drawdown > maxDrawdown) {
                maxDrawdown = drawdown;
            }
            if (drawdownPercentage > maxDrawdownPercentage) {
                maxDrawdownPercentage = drawdownPercentage;
            }
        }

        return {
            peak_equity: peakEquity,
            current_equity: currentEquity,
            max_drawdown: maxDrawdown,
            max_drawdown_percentage: maxDrawdownPercentage,
        };
    }
}

// ============================================================================
// RULE ENGINE
// ============================================================================

/**
 * Rule Engine
 * Detects violations: deposits, withdrawals, drawdowns, leverage violations
 */
export class RuleEngine {
    /**
     * Check if a balance change indicates a deposit
     * Returns true if deposit detected, false otherwise
     */
    static detectDeposit(
        previousBalance: number,
        currentBalance: number,
        previousEquity: number,
        currentEquity: number,
        expectedPnL: number = 0
    ): { detected: boolean; amount?: number; reason?: string } {
        const balanceChange = currentBalance - previousBalance;
        const equityChange = currentEquity - previousEquity;

        // If balance increased more than expected from trading
        const expectedBalanceChange = expectedPnL;
        const unexpectedBalanceIncrease = balanceChange - expectedBalanceChange;

        // Apply tolerance (±0.2%)
        const tolerance = Math.max(
            previousBalance * BALANCE_TOLERANCE_PERCENTAGE,
            MIN_BALANCE_CHANGE_THRESHOLD
        );

        // Detect deposit if:
        // 1. Balance increased significantly beyond expected PnL
        // 2. The increase is above the tolerance threshold
        if (
            unexpectedBalanceIncrease > tolerance &&
            balanceChange > MIN_BALANCE_CHANGE_THRESHOLD
        ) {
            return {
                detected: true,
                amount: unexpectedBalanceIncrease,
                reason: `Balance increased by ${unexpectedBalanceIncrease.toFixed(2)} beyond expected PnL`,
            };
        }

        return { detected: false };
    }

    /**
     * Check if a balance change indicates a withdrawal
     * Returns true if withdrawal detected, false otherwise
     */
    static detectWithdrawal(
        previousBalance: number,
        currentBalance: number,
        previousEquity: number,
        currentEquity: number,
        expectedPnL: number = 0,
        expectedFees: number = 0
    ): { detected: boolean; amount?: number; reason?: string } {
        const balanceChange = currentBalance - previousBalance;
        const equityChange = currentEquity - previousEquity;

        // Expected change from trading (PnL - fees)
        const expectedBalanceChange = expectedPnL - expectedFees;
        const unexpectedBalanceDecrease = expectedBalanceChange - balanceChange;

        // Apply tolerance (±0.2%)
        const tolerance = Math.max(
            previousBalance * BALANCE_TOLERANCE_PERCENTAGE,
            MIN_BALANCE_CHANGE_THRESHOLD
        );

        // Detect withdrawal if:
        // 1. Balance decreased more than expected from trading losses/fees
        // 2. The decrease is above the tolerance threshold
        if (
            unexpectedBalanceDecrease > tolerance &&
            Math.abs(balanceChange) > MIN_BALANCE_CHANGE_THRESHOLD
        ) {
            return {
                detected: true,
                amount: unexpectedBalanceDecrease,
                reason: `Balance decreased by ${unexpectedBalanceDecrease.toFixed(2)} beyond expected losses/fees`,
            };
        }

        return { detected: false };
    }

    /**
     * Check if max drawdown is exceeded
     */
    static checkMaxDrawdown(
        maxDrawdownPercentage: number,
        allowedMaxDrawdown: number
    ): { violated: boolean; currentDrawdown: number; allowedDrawdown: number } {
        return {
            violated: maxDrawdownPercentage > allowedMaxDrawdown,
            currentDrawdown: maxDrawdownPercentage,
            allowedDrawdown: allowedMaxDrawdown,
        };
    }

    /**
     * Evaluate all rules for a participant
     */
    static async evaluateRules(
        competitionId: number,
        participantId: number,
        loginid: string,
        previousBalance: number,
        currentBalance: number,
        previousEquity: number,
        currentEquity: number,
        expectedPnL: number = 0,
        expectedFees: number = 0,
        maxDrawdownPercentage: number = 0,
        allowedMaxDrawdown: number = 20
    ): Promise<{ violated: boolean; violations: Array<{ reason: Disqualification['reason']; details: any }> }> {
        const violations: Array<{ reason: Disqualification['reason']; details: any }> = [];

        // Check for deposit
        const depositCheck = this.detectDeposit(
            previousBalance,
            currentBalance,
            previousEquity,
            currentEquity,
            expectedPnL
        );
        if (depositCheck.detected) {
            violations.push({
                reason: 'deposit_detected',
                details: {
                    amount: depositCheck.amount,
                    reason: depositCheck.reason,
                    previous_balance: previousBalance,
                    current_balance: currentBalance,
                },
            });
        }

        // Check for withdrawal
        const withdrawalCheck = this.detectWithdrawal(
            previousBalance,
            currentBalance,
            previousEquity,
            currentEquity,
            expectedPnL,
            expectedFees
        );
        if (withdrawalCheck.detected) {
            violations.push({
                reason: 'withdrawal_detected',
                details: {
                    amount: withdrawalCheck.amount,
                    reason: withdrawalCheck.reason,
                    previous_balance: previousBalance,
                    current_balance: currentBalance,
                },
            });
        }

        // Check max drawdown
        const drawdownCheck = this.checkMaxDrawdown(maxDrawdownPercentage, allowedMaxDrawdown);
        if (drawdownCheck.violated) {
            violations.push({
                reason: 'max_drawdown_exceeded',
                details: {
                    current_drawdown: drawdownCheck.currentDrawdown,
                    allowed_drawdown: drawdownCheck.allowedDrawdown,
                },
            });
        }

        return {
            violated: violations.length > 0,
            violations,
        };
    }

    /**
     * Disqualify a participant
     */
    static async disqualifyParticipant(
        competitionId: number,
        participantId: number,
        loginid: string,
        reason: Disqualification['reason'],
        details?: Record<string, any>
    ): Promise<boolean> {
        try {
            // Create disqualification record
            const disqualification: Omit<Disqualification, 'id' | 'created_at'> = {
                competition_id: competitionId,
                participant_id: participantId,
                loginid,
                reason,
                details,
                detected_at: new Date().toISOString(),
            };

            const response = await fetch(`${SUPABASE_URL}/rest/v1/disqualifications`, {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify(disqualification),
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(`[RuleEngine] Disqualification error ${response.status}:`, errorText);
                return false;
            }

            // Update participant status
            await this.updateParticipantStatus(participantId, 'disqualified');

            console.log(`[RuleEngine] ✅ Disqualified participant ${loginid}:`, reason);
            return true;
        } catch (error) {
            console.error('[RuleEngine] Failed to disqualify participant:', error);
            return false;
        }
    }

    /**
     * Update participant status
     */
    private static async updateParticipantStatus(
        participantId: number,
        status: CompetitionParticipant['status']
    ): Promise<boolean> {
        try {
            const response = await fetch(
                `${SUPABASE_URL}/rest/v1/competition_participants?id=eq.${participantId}`,
                {
                    method: 'PATCH',
                    headers: getHeaders(),
                    body: JSON.stringify({ status, updated_at: new Date().toISOString() }),
                }
            );

            return response.ok;
        } catch (error) {
            console.error('[RuleEngine] Failed to update participant status:', error);
            return false;
        }
    }
}

// ============================================================================
// LEADERBOARD SERVICE
// ============================================================================

/**
 * Leaderboard Service
 * Calculates scores and generates rankings
 */
export class LeaderboardService {
    /**
     * Calculate score for a participant
     * Score = (final_equity - starting_equity) / starting_equity
     * Optionally subtract drawdown penalty
     */
    static calculateScore(
        startingEquity: number,
        currentEquity: number,
        maxDrawdownPercentage: number = 0,
        drawdownPenalty: boolean = false
    ): number {
        if (startingEquity <= 0) {
            return 0;
        }

        const baseScore = (currentEquity - startingEquity) / startingEquity;

        // Optionally apply drawdown penalty
        if (drawdownPenalty && maxDrawdownPercentage > 0) {
            const penalty = maxDrawdownPercentage / 100; // Convert percentage to decimal
            return baseScore - penalty;
        }

        return baseScore;
    }

    /**
     * Update participant score
     */
    static async updateScore(
        participantId: number,
        score: number
    ): Promise<boolean> {
        try {
            const response = await fetch(
                `${SUPABASE_URL}/rest/v1/competition_participants?id=eq.${participantId}`,
                {
                    method: 'PATCH',
                    headers: getHeaders(),
                    body: JSON.stringify({
                        score,
                        updated_at: new Date().toISOString(),
                    }),
                }
            );

            return response.ok;
        } catch (error) {
            console.error('[LeaderboardService] Failed to update score:', error);
            return false;
        }
    }

    /**
     * Check if participant reached target return
     */
    static checkTargetReached(
        startingEquity: number,
        currentEquity: number,
        targetReturnPercentage: number
    ): boolean {
        if (startingEquity <= 0) {
            return false;
        }

        const returnPercentage = ((currentEquity - startingEquity) / startingEquity) * 100;
        return returnPercentage >= targetReturnPercentage;
    }

    /**
     * Mark participant as target reached
     */
    static async markTargetReached(
        participantId: number
    ): Promise<boolean> {
        try {
            const response = await fetch(
                `${SUPABASE_URL}/rest/v1/competition_participants?id=eq.${participantId}`,
                {
                    method: 'PATCH',
                    headers: getHeaders(),
                    body: JSON.stringify({
                        status: 'target_reached',
                        target_reached_at: new Date().toISOString(),
                        updated_at: new Date().toISOString(),
                    }),
                }
            );

            return response.ok;
        } catch (error) {
            console.error('[LeaderboardService] Failed to mark target reached:', error);
            return false;
        }
    }

    /**
     * Get leaderboard for a competition
     */
    static async getLeaderboard(
        competitionId: number,
        includeDisqualified: boolean = false
    ): Promise<any[]> {
        try {
            let url = `${SUPABASE_URL}/rest/v1/leaderboard_view?competition_id=eq.${competitionId}&order=score.desc`;
            
            if (!includeDisqualified) {
                url += '&status=eq.active';
            }

            const response = await fetch(url, {
                method: 'GET',
                headers: getHeaders(),
            });

            if (!response.ok) {
                return [];
            }

            const data = await response.json();
            return Array.isArray(data) ? data : [];
        } catch (error) {
            console.error('[LeaderboardService] Failed to get leaderboard:', error);
            return [];
        }
    }
}
