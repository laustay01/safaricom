/**
 * Competition Integration Service
 * 
 * This service integrates all competition components:
 * - SnapshotService
 * - EquityTrackingService
 * - RuleEngine
 * - LeaderboardService
 * 
 * Provides a unified API for the competition store to use
 */

import {
    SnapshotService,
    EquityTrackingService,
    RuleEngine,
    LeaderboardService,
    type DrawdownMetrics,
} from './competition-services';

import {
    getActiveCompetition,
    getParticipant,
    joinCompetition,
    getSnapshot,
    createSnapshot,
    recordEquityHistory,
    getEquityHistory,
    type Competition,
    type CompetitionParticipant,
    type CompetitionSnapshot,
} from './supabase-competition-advanced';

export type AccountData = {
    balance: number;
    equity: number;
    realizedPnl?: number;
    unrealizedPnl?: number;
};

export type CompetitionIntegrationResult = {
    success: boolean;
    error?: string;
    data?: any;
};

/**
 * Competition Integration Service
 * Main service for managing competition participation
 */
export class CompetitionIntegration {
    private previousBalance: Map<string, number> = new Map();
    private previousEquity: Map<string, number> = new Map();
    private trackingIntervals: Map<string, NodeJS.Timeout> = new Map();

    /**
     * Initialize competition for a user
     * 1. Get or create active competition
     * 2. Join competition
     * 3. Create snapshot
     * 4. Start tracking
     */
    async initializeCompetition(
        loginid: string,
        username: string,
        currency: string,
        balance: number,
        equity: number
    ): Promise<CompetitionIntegrationResult> {
        try {
            // Get active competition
            const competition = await getActiveCompetition();
            if (!competition || !competition.id) {
                return {
                    success: false,
                    error: 'No active competition found',
                };
            }

            // Check if competition has started
            const now = new Date();
            const startTime = new Date(competition.start_time);
            if (now < startTime) {
                return {
                    success: false,
                    error: 'Competition has not started yet',
                };
            }

            // Check if competition has ended
            const endTime = new Date(competition.end_time);
            if (now > endTime) {
                return {
                    success: false,
                    error: 'Competition has ended',
                };
            }

            // Check required starting capital
            if (balance < competition.required_starting_capital) {
                return {
                    success: false,
                    error: `Insufficient starting capital. Required: ${competition.required_starting_capital} ${currency}`,
                };
            }

            // Join competition
            let participant = await getParticipant(competition.id, loginid);
            if (!participant) {
                participant = await joinCompetition({
                    competition_id: competition.id,
                    loginid,
                    username,
                    currency,
                });

                if (!participant || !participant.id) {
                    return {
                        success: false,
                        error: 'Failed to join competition',
                    };
                }
            }

            // Check if already has snapshot
            let snapshot = await getSnapshot(competition.id, loginid);
            if (!snapshot && participant.id) {
                // Create snapshot
                snapshot = await SnapshotService.createSnapshot(
                    competition.id,
                    participant.id,
                    loginid,
                    balance,
                    equity
                );

                if (!snapshot) {
                    return {
                        success: false,
                        error: 'Failed to create snapshot',
                    };
                }
            }

            // Store initial values
            this.previousBalance.set(loginid, balance);
            this.previousEquity.set(loginid, equity);

            // Start periodic tracking
            this.startTracking(competition.id, participant.id!, loginid, competition.max_drawdown_percentage);

            return {
                success: true,
                data: {
                    competition,
                    participant,
                    snapshot,
                },
            };
        } catch (error) {
            console.error('[CompetitionIntegration] Initialize error:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
            };
        }
    }

    /**
     * Start periodic equity tracking
     */
    private startTracking(
        competitionId: number,
        participantId: number,
        loginid: string,
        maxDrawdownAllowed: number
    ): void {
        // Clear existing interval if any
        this.stopTracking(loginid);

        // Track every 5 seconds
        const interval = setInterval(async () => {
            await this.trackEquity(competitionId, participantId, loginid, maxDrawdownAllowed);
        }, 5000);

        this.trackingIntervals.set(loginid, interval);
    }

    /**
     * Stop tracking for a user
     */
    stopTracking(loginid: string): void {
        const interval = this.trackingIntervals.get(loginid);
        if (interval) {
            clearInterval(interval);
            this.trackingIntervals.delete(loginid);
        }
    }

    /**
     * Track equity and evaluate rules
     */
    async trackEquity(
        competitionId: number,
        participantId: number,
        loginid: string,
        maxDrawdownAllowed: number,
        accountData?: AccountData
    ): Promise<void> {
        try {
            // Get current account data (if not provided, fetch from client)
            let balance: number;
            let equity: number;
            let realizedPnl = 0;
            let unrealizedPnl = 0;

            if (accountData) {
                balance = accountData.balance;
                equity = accountData.equity;
                realizedPnl = accountData.realizedPnl || 0;
                unrealizedPnl = accountData.unrealizedPnl || 0;
            } else {
                // In a real implementation, you would fetch from Deriv API
                // For now, we'll use stored values
                balance = this.previousBalance.get(loginid) || 0;
                equity = this.previousEquity.get(loginid) || 0;
            }

            // Get previous values
            const previousBalance = this.previousBalance.get(loginid) || balance;
            const previousEquity = this.previousEquity.get(loginid) || equity;

            // Record equity history
            await EquityTrackingService.recordEquity(
                competitionId,
                participantId,
                loginid,
                balance,
                equity,
                realizedPnl,
                unrealizedPnl
            );

            // Get equity history for drawdown calculation
            const history = await EquityTrackingService.getEquityHistory(participantId, 100);
            const drawdownMetrics = EquityTrackingService.calculateDrawdown(history);

            // Get snapshot for starting values
            const snapshot = await getSnapshot(competitionId, loginid);
            if (!snapshot) {
                console.warn('[CompetitionIntegration] No snapshot found for', loginid);
                return;
            }

            // Evaluate rules
            const ruleResult = await RuleEngine.evaluateRules(
                competitionId,
                participantId,
                loginid,
                previousBalance,
                balance,
                previousEquity,
                equity,
                realizedPnl + unrealizedPnl, // Expected PnL
                0, // Expected fees (can be calculated from trades)
                drawdownMetrics.max_drawdown_percentage,
                maxDrawdownAllowed
            );

            // Disqualify if rules violated
            if (ruleResult.violated) {
                for (const violation of ruleResult.violations) {
                    await RuleEngine.disqualifyParticipant(
                        competitionId,
                        participantId,
                        loginid,
                        violation.reason,
                        violation.details
                    );
                }
                this.stopTracking(loginid);
                return;
            }

            // Check if target reached
            const targetReturn = await getActiveCompetition();
            if (targetReturn) {
                const targetReached = LeaderboardService.checkTargetReached(
                    snapshot.starting_equity,
                    equity,
                    targetReturn.target_return_percentage
                );

                if (targetReached) {
                    await LeaderboardService.markTargetReached(participantId);

                    // If win condition is "first_to_target", competition might end
                    if (targetReturn.win_condition === 'first_to_target') {
                        // Competition ends - winner determined
                        console.log('[CompetitionIntegration] 🏆 Target reached by', loginid);
                    }
                }
            }

            // Update score
            const score = LeaderboardService.calculateScore(
                snapshot.starting_equity,
                equity,
                drawdownMetrics.max_drawdown_percentage,
                false // Set to true to apply drawdown penalty
            );

            await LeaderboardService.updateScore(participantId, score);

            // Update previous values
            this.previousBalance.set(loginid, balance);
            this.previousEquity.set(loginid, equity);
        } catch (error) {
            console.error('[CompetitionIntegration] Track equity error:', error);
        }
    }

    /**
     * Manually update account data (called from client store)
     */
    async updateAccountData(
        loginid: string,
        accountData: AccountData
    ): Promise<void> {
        // Get active competition and participant
        const competition = await getActiveCompetition();
        if (!competition || !competition.id) {
            return;
        }

        const participant = await getParticipant(competition.id, loginid);
        if (!participant || !participant.id || participant.status !== 'active') {
            return;
        }

        // Track equity with new data
        await this.trackEquity(
            competition.id,
            participant.id,
            loginid,
            competition.max_drawdown_percentage,
            accountData
        );
    }

    /**
     * Get leaderboard
     */
    async getLeaderboard(includeDisqualified: boolean = false): Promise<any[]> {
        const competition = await getActiveCompetition();
        if (!competition || !competition.id) {
            return [];
        }

        return LeaderboardService.getLeaderboard(competition.id, includeDisqualified);
    }

    /**
     * Get participant status
     */
    async getParticipantStatus(loginid: string): Promise<{
        participant: CompetitionParticipant | null;
        snapshot: CompetitionSnapshot | null;
        drawdown: DrawdownMetrics | null;
        isActive: boolean;
    }> {
        const competition = await getActiveCompetition();
        if (!competition || !competition.id) {
            return {
                participant: null,
                snapshot: null,
                drawdown: null,
                isActive: false,
            };
        }

        const participant = await getParticipant(competition.id, loginid);
        if (!participant || !participant.id) {
            return {
                participant: null,
                snapshot: null,
                drawdown: null,
                isActive: false,
            };
        }

        const snapshot = await getSnapshot(competition.id, loginid);
        const history = await EquityTrackingService.getEquityHistory(participant.id, 100);
        const drawdown = EquityTrackingService.calculateDrawdown(history);

        return {
            participant,
            snapshot,
            drawdown,
            isActive: participant.status === 'active',
        };
    }

    /**
     * Cleanup - stop all tracking
     */
    cleanup(): void {
        for (const loginid of this.trackingIntervals.keys()) {
            this.stopTracking(loginid);
        }
    }
}

// Singleton instance
export const competitionIntegration = new CompetitionIntegration();
