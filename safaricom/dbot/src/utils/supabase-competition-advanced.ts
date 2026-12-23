/**
 * Advanced Competition Supabase API
 * 
 * This module provides Supabase API functions for the advanced competition system
 * including competitions, participants, snapshots, equity history, and disqualifications
 */

const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

// Re-export types from competition-services
export type {
    Competition,
    CompetitionParticipant,
    CompetitionSnapshot,
    EquityHistory,
    Disqualification,
    DrawdownMetrics,
} from './competition-services';

import type {
    Competition,
    CompetitionParticipant,
    CompetitionSnapshot,
    EquityHistory,
    Disqualification,
} from './competition-services';

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

const getDomain = (): string => {
    return typeof window !== 'undefined' ? window.location.hostname : '';
};

// ============================================================================
// COMPETITIONS API
// ============================================================================

/**
 * Create a new competition
 */
export const createCompetition = async (
    competition: Omit<Competition, 'id' | 'created_at' | 'updated_at'>
): Promise<Competition | null> => {
    try {
        const payload = {
            ...competition,
            domain: competition.domain || getDomain(),
        };

        const response = await fetch(`${SUPABASE_URL}/rest/v1/competitions`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Competition API] Create error ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as Competition[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to create competition:', error);
        return null;
    }
};

/**
 * Get active competition for domain
 */
export const getActiveCompetition = async (): Promise<Competition | null> => {
    try {
        const domain = getDomain();
        const now = new Date().toISOString();

        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/competitions?domain=eq.${encodeURIComponent(domain)}&is_active=eq.true&start_time=lte.${now}&end_time=gte.${now}&select=*&order=created_at.desc&limit=1`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            return null;
        }

        const data = (await response.json()) as Competition[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to get active competition:', error);
        return null;
    }
};

/**
 * Get competition by ID
 */
export const getCompetition = async (competitionId: number): Promise<Competition | null> => {
    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/competitions?id=eq.${competitionId}&select=*`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            return null;
        }

        const data = (await response.json()) as Competition[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to get competition:', error);
        return null;
    }
};

// ============================================================================
// PARTICIPANTS API
// ============================================================================

/**
 * Join a competition (create participant record)
 */
export const joinCompetition = async (
    participant: Omit<CompetitionParticipant, 'id' | 'created_at' | 'updated_at' | 'score' | 'status'>
): Promise<CompetitionParticipant | null> => {
    try {
        const payload: Omit<CompetitionParticipant, 'id' | 'created_at' | 'updated_at'> = {
            ...participant,
            status: 'active',
            score: 0,
        };

        const response = await fetch(`${SUPABASE_URL}/rest/v1/competition_participants`, {
            method: 'POST',
            headers: {
                ...getHeaders(),
                Prefer: 'resolution=merge-duplicates',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Competition API] Join error ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as CompetitionParticipant[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to join competition:', error);
        return null;
    }
};

/**
 * Get participant by competition ID and loginid
 */
export const getParticipant = async (
    competitionId: number,
    loginid: string
): Promise<CompetitionParticipant | null> => {
    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/competition_participants?competition_id=eq.${competitionId}&loginid=eq.${encodeURIComponent(loginid)}&select=*`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            return null;
        }

        const data = (await response.json()) as CompetitionParticipant[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to get participant:', error);
        return null;
    }
};

/**
 * Get all participants for a competition
 */
export const getCompetitionParticipants = async (
    competitionId: number
): Promise<CompetitionParticipant[]> => {
    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/competition_participants?competition_id=eq.${competitionId}&select=*&order=score.desc`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            return [];
        }

        const data = (await response.json()) as CompetitionParticipant[];
        return Array.isArray(data) ? data : [];
    } catch (error) {
        console.error('[Competition API] Failed to get participants:', error);
        return [];
    }
};

// ============================================================================
// SNAPSHOTS API
// ============================================================================

/**
 * Create snapshot
 */
export const createSnapshot = async (
    snapshot: Omit<CompetitionSnapshot, 'id' | 'created_at'>
): Promise<CompetitionSnapshot | null> => {
    try {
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
            console.error(`[Competition API] Snapshot error ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as CompetitionSnapshot[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to create snapshot:', error);
        return null;
    }
};

/**
 * Get snapshot for participant
 */
export const getSnapshot = async (
    competitionId: number,
    loginid: string
): Promise<CompetitionSnapshot | null> => {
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
        console.error('[Competition API] Failed to get snapshot:', error);
        return null;
    }
};

// ============================================================================
// EQUITY HISTORY API
// ============================================================================

/**
 * Record equity history
 */
export const recordEquityHistory = async (
    history: Omit<EquityHistory, 'id' | 'created_at'>
): Promise<EquityHistory | null> => {
    try {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/equity_history`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(history),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Competition API] Equity history error ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as EquityHistory[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to record equity history:', error);
        return null;
    }
};

/**
 * Get equity history for participant
 */
export const getEquityHistory = async (
    participantId: number,
    limit: number = 100
): Promise<EquityHistory[]> => {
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
        console.error('[Competition API] Failed to get equity history:', error);
        return [];
    }
};

// ============================================================================
// DISQUALIFICATIONS API
// ============================================================================

/**
 * Create disqualification record
 */
export const createDisqualification = async (
    disqualification: Omit<Disqualification, 'id' | 'created_at'>
): Promise<Disqualification | null> => {
    try {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/disqualifications`, {
            method: 'POST',
            headers: getHeaders(),
            body: JSON.stringify(disqualification),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Competition API] Disqualification error ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as Disqualification[];
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch (error) {
        console.error('[Competition API] Failed to create disqualification:', error);
        return null;
    }
};

/**
 * Get disqualifications for participant
 */
export const getDisqualifications = async (
    participantId: number
): Promise<Disqualification[]> => {
    try {
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/disqualifications?participant_id=eq.${participantId}&select=*&order=detected_at.desc`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            return [];
        }

        const data = (await response.json()) as Disqualification[];
        return Array.isArray(data) ? data : [];
    } catch (error) {
        console.error('[Competition API] Failed to get disqualifications:', error);
        return [];
    }
};
