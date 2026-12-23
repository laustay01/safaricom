const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

/**
 * Separate Supabase project JUST for special CR IP tracking.
 * Competition tables continue using SUPABASE_URL / SUPABASE_ANON_KEY above.
 */
const IP_SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const IP_SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

export type SupabaseCompetitionParticipant = {
    id?: number;
    loginid: string;
    username?: string;
    initial_deposit: number;
    current_balance: number;
    target_amount: number;
    cr: number;
    progress: number;
    start_time: number;
    last_update: number;
    currency: string;
    domain?: string;
};

export type SupabaseCompetitionSettings = {
    id?: number;
    domain: string;
    min_stake: number;
    target_multiplier: number;
    is_active: boolean; // Whether competition is active (false = stopped)
    required_deposit?: number | null; // Required exact deposit amount to enter competition (null = disabled)
    required_growth_percentage?: number | null; // Required growth percentage to reach for reward (null = disabled)
    show_balances?: boolean | null; // Whether to show all balances publicly (true) or only own balance (false). null = true (default)
    updated_at?: string;
};

const TABLE_NAME = 'competition_participants';
const SETTINGS_TABLE = 'competition_settings';
const IP_TRACKING_TABLE = 'cr_ip_tracking';

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

// Headers for the dedicated IP-tracking Supabase project
const getIPHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: IP_SUPABASE_ANON_KEY,
    Authorization: `Bearer ${IP_SUPABASE_ANON_KEY}`,
});

export const upsertCompetitionParticipant = async (
    participant: SupabaseCompetitionParticipant
): Promise<{ success: boolean; error?: string }> => {
    try {
        const payload = {
            ...participant,
            domain: window.location.hostname || 'localhost',
        };

        console.log('[Supabase Competition] 📤 Sending participant data:', payload);

        // First, try to check if participant exists
        const existingParticipant = await fetchCompetitionParticipantByLoginId(participant.loginid);
        
        let response: Response;
        
        if (existingParticipant) {
            // Update existing participant using PATCH
            // CRITICAL: Allow initial_deposit to be updated (needed for competition restart)
            // Only preserve it if the new value is the same (normal sync) or if it's explicitly being reset
            console.log('[Supabase Competition] 🔄 Updating existing participant');
            const updatePayload = {
                ...payload,
                // Allow initial_deposit to be updated - this is needed for competition restart
                // If payload has a new initial_deposit, use it (restart scenario)
                // Otherwise, preserve the existing one (normal sync scenario)
                initial_deposit: payload.initial_deposit !== undefined ? payload.initial_deposit : existingParticipant.initial_deposit,
            };
            response = await fetch(
                `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(participant.loginid)}&domain=eq.${encodeURIComponent(payload.domain)}`,
                {
                    method: 'PATCH',
                    headers: {
                        ...getHeaders(),
                    },
                    body: JSON.stringify(updatePayload),
                }
            );
        } else {
            // Insert new participant
            console.log('[Supabase Competition] ➕ Inserting new participant');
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
            // Handle 409 (duplicate) as success - record already exists
            if (response.status === 409) {
                console.log('[Supabase Competition] ℹ️ Participant already exists (409), treating as success');
                return { success: true };
            }
            
            const errorText = await response.text().catch(() => 'Unknown error');
            let errorMessage = `Supabase error ${response.status}: ${errorText}`;
            
            // Provide user-friendly error messages
            if (response.status === 401 || response.status === 403) {
                errorMessage = 'Authentication failed. Please check Supabase API key.';
            } else if (response.status === 404) {
                errorMessage = 'Supabase endpoint not found. Please check the URL.';
            } else if (response.status >= 500) {
                errorMessage = 'Supabase server error. Please try again later.';
            }
            
            console.error(`[Supabase Competition] ❌ Error ${response.status}:`, errorText);
            console.error(`[Supabase Competition] URL: ${SUPABASE_URL}/rest/v1/${TABLE_NAME}`);
            console.error(`[Supabase Competition] Payload:`, JSON.stringify(payload, null, 2));
            return { success: false, error: errorMessage };
        }

        const data = await response.json().catch(() => null);
        console.log('[Supabase Competition] ✅ Participant saved successfully:', data);
        return { success: true };
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to upsert participant:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

export const fetchCompetitionParticipants = async (): Promise<SupabaseCompetitionParticipant[]> => {
    try {
        const domain = window.location.hostname || 'localhost';
        // Fetch participants matching domain OR with NULL domain (to catch all participants)
        const url = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?or=(domain.eq.${encodeURIComponent(domain)},domain.is.null)&select=*&order=current_balance.desc`;
        console.log('[Supabase Competition] 📥 Fetching participants from:', url);
        console.log('[Supabase Competition] 📥 Domain filter:', domain, '(including NULL domain)');
        
        const response = await fetch(url, {
            method: 'GET',
            headers: getHeaders(),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ Fetch error ${response.status}:`, errorText);
            console.error(`[Supabase Competition] ❌ Response URL:`, response.url);
            return [];
        }

        const data = (await response.json()) as SupabaseCompetitionParticipant[];
        console.log('[Supabase Competition] ✅ Fetched', data.length, 'participants from domain:', domain);
        if (data.length > 0) {
            console.log('[Supabase Competition] 📋 Participants:', data.map(p => ({ loginid: p.loginid, balance: p.current_balance })));
        }
        return Array.isArray(data) ? data : [];
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to fetch participants:', error);
        return [];
    }
};

export const fetchCompetitionParticipantByLoginId = async (
    loginid: string
): Promise<SupabaseCompetitionParticipant | null> => {
    try {
        // Check by loginid regardless of domain to ensure we find the record if it exists
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginid)}&select=*`,
            {
                method: 'GET',
                headers: getHeaders(),
            }
        );

        if (!response.ok) {
            console.error(`[Supabase Competition] ❌ Fetch participant error ${response.status}`);
            return null;
        }

        const data = (await response.json()) as SupabaseCompetitionParticipant[];
        if (Array.isArray(data) && data.length > 0) {
            return data[0];
        }
        return null;
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to fetch participant:', error);
        return null;
    }
};

export const deleteCompetitionParticipant = async (
    loginid: string
): Promise<{ success: boolean; error?: string }> => {
    try {
        console.log('[Supabase Competition] 🗑️ Deleting participant:', loginid, 'using SQL function...');

        // First, try using the SQL function (most reliable - bypasses RLS)
        const functionUrl = `${SUPABASE_URL}/rest/v1/rpc/delete_competition_participant`;
        
        const functionResponse = await fetch(functionUrl, {
            method: 'POST',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
            body: JSON.stringify({ p_loginid: loginid }),
        });

        if (functionResponse.ok) {
            try {
                const result = await functionResponse.json();
                const deletedCount = Array.isArray(result) && result.length > 0 ? Number(result[0]?.deleted_count || 0) : 0;
                console.log(`[Supabase Competition] ✅ SQL function executed. Reported deleted: ${deletedCount} record(s) for ${loginid}`);
                
                // VERIFY deletion actually worked
                await new Promise(resolve => setTimeout(resolve, 500)); // Wait for Supabase to process
                const verifyUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginid)}&select=loginid&limit=1`;
                const verifyResponse = await fetch(verifyUrl, {
                    method: 'GET',
                    headers: getHeaders(),
                });
                
                if (verifyResponse.ok) {
                    const remainingRecords = await verifyResponse.json();
                    const remainingCount = Array.isArray(remainingRecords) ? remainingRecords.length : 0;
                    
                    if (remainingCount > 0) {
                        console.error(`[Supabase Competition] ❌ VERIFICATION FAILED: Record for ${loginid} still exists after SQL function deletion!`);
                        // Fallback to REST API
                    } else {
                        console.log(`[Supabase Competition] ✅ VERIFICATION PASSED: Record for ${loginid} permanently deleted`);
                        return { success: true };
                    }
                }
            } catch (error) {
                console.error('[Supabase Competition] ❌ Error with SQL function:', error);
                // Fallback to REST API
            }
        } else {
            const errorText = await functionResponse.text().catch(() => 'Unknown error');
            console.warn(`[Supabase Competition] ⚠️ SQL function not available (${functionResponse.status}), using REST API fallback...`, errorText);
        }

        // Fallback: REST API deletion (if SQL function doesn't exist)
        console.log('[Supabase Competition] 🔄 Using REST API fallback for deletion...');
        const url = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginid)}`;
        
        const response = await fetch(url, {
            method: 'DELETE',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ REST API delete error ${response.status}:`, errorText);
            return { 
                success: false, 
                error: `Failed to delete record. Please run DELETE_PARTICIPANT_FUNCTION.sql in Supabase SQL Editor first. Error: ${response.status}` 
            };
        }

        // Verify REST API deletion
        await new Promise(resolve => setTimeout(resolve, 500));
        const verifyUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginid)}&select=loginid&limit=1`;
        const verifyResponse = await fetch(verifyUrl, {
            method: 'GET',
            headers: getHeaders(),
        });
        
        if (verifyResponse.ok) {
            const remainingRecords = await verifyResponse.json();
            const remainingCount = Array.isArray(remainingRecords) ? remainingRecords.length : 0;
            
            if (remainingCount > 0) {
                console.error(`[Supabase Competition] ❌ VERIFICATION FAILED: Record for ${loginid} still exists after REST API deletion!`);
                return { 
                    success: false, 
                    error: `Failed to permanently delete record. Record still exists. Please run DELETE_PARTICIPANT_FUNCTION.sql in Supabase SQL Editor.` 
                };
            } else {
                console.log(`[Supabase Competition] ✅ VERIFICATION PASSED: Record for ${loginid} permanently deleted (REST API)`);
            }
        }

        return { success: true };
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to delete participant:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

/**
 * Delete ALL participants regardless of domain
 * Uses SQL function for reliable deletion that bypasses RLS
 * Used when restarting competition to ensure a completely fresh start
 */
export const deleteAllCompetitionParticipants = async (
    domain?: string
): Promise<{ success: boolean; error?: string; deletedCount?: number }> => {
    try {
        console.log('[Supabase Competition] 🗑️ Deleting ALL participants using SQL function...');

        // First, try using the SQL function (most reliable)
        const functionUrl = `${SUPABASE_URL}/rest/v1/rpc/delete_all_competition_participants`;
        
        const functionResponse = await fetch(functionUrl, {
            method: 'POST',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
            body: JSON.stringify({}),
        });

        if (functionResponse.ok) {
            try {
                const result = await functionResponse.json();
                const deletedCount = Array.isArray(result) && result.length > 0 ? Number(result[0]?.deleted_count || 0) : 0;
                console.log(`[Supabase Competition] ✅ SQL function executed. Reported deleted: ${deletedCount} record(s)`);
                
                // VERIFY deletion actually worked by checking Supabase
                await new Promise(resolve => setTimeout(resolve, 500)); // Small delay for Supabase to process
                const verifyUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?select=loginid&limit=10`;
                const verifyResponse = await fetch(verifyUrl, {
                    method: 'GET',
                    headers: getHeaders(),
                });
                
                if (verifyResponse.ok) {
                    const remainingRecords = await verifyResponse.json();
                    const remainingCount = Array.isArray(remainingRecords) ? remainingRecords.length : 0;
                    
                    if (remainingCount > 0) {
                        const remainingLoginIds = remainingRecords.map((r: any) => r.loginid).join(', ');
                        console.error(`[Supabase Competition] ❌ VERIFICATION FAILED: ${remainingCount} record(s) still exist in Supabase after deletion!`);
                        console.error('[Supabase Competition] ❌ Remaining loginids:', remainingLoginIds);
                        // Try fallback deletion before giving up
                        console.log('[Supabase Competition] 🔄 Attempting fallback deletion for remaining records...');
                    } else {
                        console.log('[Supabase Competition] ✅ VERIFICATION PASSED: All records deleted successfully');
                        return { success: true, deletedCount };
                    }
                }
            } catch (error) {
                console.error('[Supabase Competition] ❌ Error verifying deletion:', error);
                // Continue to fallback
            }
        } else {
            const errorText = await functionResponse.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ SQL function failed: ${functionResponse.status}`, errorText);
        }

        // Fallback: If SQL function doesn't exist, try REST API with filters
        console.log('[Supabase Competition] ⚠️ SQL function not available, using REST API fallback...');
        const currentDomain = domain || window.location.hostname || 'localhost';
        
        // Delete by domain
        const domainUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(currentDomain)}`;
        const domainResponse = await fetch(domainUrl, {
            method: 'DELETE',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
        });
        
        // Delete NULL domain participants
        const nullUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=is.null`;
        const nullResponse = await fetch(nullUrl, {
            method: 'DELETE',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
        });
        
        // Also try deleting by other common domains
        const otherDomains = ['localhost', 'www.smarttradex.site', 'smarttradex.site', 'kenyanprince.netlify.app'];
        let totalDeleted = 0;
        
        // Count deleted from domain-specific deletion
        try {
            const domainRecords = domainResponse.ok ? await domainResponse.json().catch(() => []) : [];
            const nullRecords = nullResponse.ok ? await nullResponse.json().catch(() => []) : [];
            totalDeleted = (Array.isArray(domainRecords) ? domainRecords.length : 0) + 
                          (Array.isArray(nullRecords) ? nullRecords.length : 0);
        } catch {
            // If we can't count, that's okay
        }
        
        // Try deleting from other domains too
        for (const otherDomain of otherDomains) {
            if (otherDomain !== currentDomain) {
                try {
                    const otherDomainUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(otherDomain)}`;
                    const otherResponse = await fetch(otherDomainUrl, {
                        method: 'DELETE',
                        headers: {
                            ...getHeaders(),
                            Prefer: 'return=representation',
                        },
                    });
                    if (otherResponse.ok) {
                        const otherRecords = await otherResponse.json().catch(() => []);
                        totalDeleted += Array.isArray(otherRecords) ? otherRecords.length : 0;
                    }
                } catch {
                    // Continue with other domains
                }
            }
        }
        
        // Also try to delete by loginid for the records we saw in the image
        const knownLoginIds = ['CR7473022', 'VRTC11117414'];
        for (const loginId of knownLoginIds) {
            try {
                const loginIdUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?loginid=eq.${encodeURIComponent(loginId)}`;
                const loginIdResponse = await fetch(loginIdUrl, {
                    method: 'DELETE',
                    headers: {
                        ...getHeaders(),
                        Prefer: 'return=representation',
                    },
                });
                if (loginIdResponse.ok) {
                    const loginIdRecords = await loginIdResponse.json().catch(() => []);
                    totalDeleted += Array.isArray(loginIdRecords) ? loginIdRecords.length : 0;
                }
            } catch {
                // Continue
            }
        }
        
        console.log(`[Supabase Competition] ✅ REST API fallback completed. Reported deleted: ${totalDeleted}`);
        
        // VERIFY deletion actually worked by checking Supabase
        await new Promise(resolve => setTimeout(resolve, 500)); // Small delay for Supabase to process
        const verifyUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?select=loginid&limit=10`;
        const verifyResponse = await fetch(verifyUrl, {
            method: 'GET',
            headers: getHeaders(),
        });
        
        if (verifyResponse.ok) {
            const remainingRecords = await verifyResponse.json();
            const remainingCount = Array.isArray(remainingRecords) ? remainingRecords.length : 0;
            
            if (remainingCount > 0) {
                const remainingLoginIds = remainingRecords.map((r: any) => r.loginid).join(', ');
                console.error(`[Supabase Competition] ❌ VERIFICATION FAILED: ${remainingCount} record(s) still exist after REST API deletion!`);
                console.error('[Supabase Competition] ❌ Remaining loginids:', remainingLoginIds);
                
                // Return error - records still exist
                return { 
                    success: false, 
                    error: `Deletion failed: ${remainingCount} record(s) still exist. Remaining loginids: ${remainingLoginIds}. Please run DELETE_ALL_PARTICIPANTS_FUNCTION.sql in Supabase SQL Editor to delete all records manually.`,
                    deletedCount: totalDeleted
                };
            } else {
                console.log('[Supabase Competition] ✅ VERIFICATION PASSED: All records deleted successfully (REST API fallback)');
                return { success: true, deletedCount: totalDeleted };
            }
        } else {
            // If verification request failed, still return success if we deleted some records
            if (totalDeleted > 0) {
                console.log(`[Supabase Competition] ⚠️ Could not verify deletion, but ${totalDeleted} record(s) were reported deleted`);
                return { success: true, deletedCount: totalDeleted };
            } else {
                return { 
                    success: false, 
                    error: 'Failed to delete participants. SQL function not available and REST API deletion failed. Please run DELETE_ALL_PARTICIPANTS_FUNCTION.sql in Supabase SQL Editor first.'
                };
            }
        }
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to delete all participants:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

export const fetchCompetitionSettings = async (): Promise<SupabaseCompetitionSettings | null> => {
    try {
        const domain = window.location.hostname || 'localhost';
        
        let url = `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}&select=*`;
        let response = await fetch(url, { method: 'GET', headers: getHeaders() });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            let errorJson = null;
            try { errorJson = JSON.parse(errorText); } catch { /* Not JSON, ignore */ }
            
            // Check if it's a schema error (PGRST204 or 42703 - column doesn't exist)
            const isSchemaError = errorJson?.code === 'PGRST204' || 
                                 errorJson?.code === '42703' ||
                                 (errorJson?.message && errorJson.message.includes('does not exist'));
            
            if (isSchemaError) {
                console.warn(`[Supabase Competition] ⚠️ Schema error detected (${errorJson?.code}): ${errorJson?.message}. Retrying fetch with minimal columns.`);
                // Try fetching without the problematic columns (required_growth_percentage, show_balances)
                url = `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}&select=id,domain,min_stake,target_multiplier,is_active,required_deposit,updated_at`;
                response = await fetch(url, { method: 'GET', headers: getHeaders() });
            } else {
                console.error(`[Supabase Competition] ❌ Fetch settings error ${response.status}:`, errorText);
                return null;
            }
        }

        if (!response.ok) { // Check response again after potential retry
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ Fetch settings error (after retry) ${response.status}:`, errorText);
            return null;
        }

        const data = (await response.json()) as SupabaseCompetitionSettings[];
        if (Array.isArray(data) && data.length > 0) {
            const settings = data[0];
            // Handle missing columns gracefully by setting defaults if they don't exist in the fetched object
            if (!('required_growth_percentage' in settings)) {
                settings.required_growth_percentage = null;
            }
            if (!('show_balances' in settings)) {
                settings.show_balances = true; // Default to true if column doesn't exist
            }
            console.log('[Supabase Competition] ✅ Fetched settings:', settings);
            return settings;
        }
        console.log('[Supabase Competition] ℹ️ No settings found for domain:', domain);
        return null;
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to fetch settings:', error);
        return null;
    }
};

export const upsertCompetitionSettings = async (
    settings: Omit<SupabaseCompetitionSettings, 'id' | 'updated_at'>
): Promise<{ success: boolean; error?: string }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const payload = {
            ...settings,
            domain,
            updated_at: new Date().toISOString(),
        };

        console.log('[Supabase Competition] 📤 Saving settings:', payload);

        // First, check if settings exist for this domain
        const existingSettings = await fetchCompetitionSettings();
        
        let response: Response;
        
        if (existingSettings) {
            // Update existing settings using PATCH
            console.log('[Supabase Competition] 🔄 Updating existing settings');
            response = await fetch(
                `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}`,
                {
                    method: 'PATCH',
                    headers: {
                        ...getHeaders(),
                    },
                    body: JSON.stringify(payload),
                }
            );
        } else {
            // Insert new settings
            console.log('[Supabase Competition] ➕ Inserting new settings');
            response = await fetch(`${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}`, {
                method: 'POST',
                headers: {
                    ...getHeaders(),
                    Prefer: 'return=representation',
                },
                body: JSON.stringify(payload),
            });
        }

        // If we get a schema cache error, retry without the problematic columns
        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            let errorJson = null;
            try {
                errorJson = JSON.parse(errorText);
            } catch {
                // Not JSON
            }

            // Check if it's a schema cache error (PGRST204) for new columns
            if (errorJson?.code === 'PGRST204' && response.status === 400) {
                console.warn('[Supabase Competition] ⚠️ Schema cache error on upsert, retrying with minimal columns');
                
                // Create payload with only core columns (exclude new columns that may not be cached)
                const minimalPayload = {
                    domain,
                    min_stake: settings.min_stake,
                    target_multiplier: settings.target_multiplier,
                    is_active: settings.is_active,
                    required_deposit: settings.required_deposit,
                    updated_at: new Date().toISOString(),
                };

                // Retry with minimal payload
                if (existingSettings) {
                    response = await fetch(
                        `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}`,
                        {
                            method: 'PATCH',
                            headers: {
                                ...getHeaders(),
                            },
                            body: JSON.stringify(minimalPayload),
                        }
                    );
                } else {
                    response = await fetch(`${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}`, {
                        method: 'POST',
                        headers: {
                            ...getHeaders(),
                            Prefer: 'return=representation',
                        },
                        body: JSON.stringify(minimalPayload),
                    });
                }
            }
        }

        if (!response.ok) {
            // Handle 409 (duplicate) as success - record already exists
            if (response.status === 409) {
                console.log('[Supabase Competition] ℹ️ Settings already exist (409), treating as success');
                return { success: true };
            }
            
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ Settings upsert error ${response.status}:`, errorText);
            console.error(`[Supabase Competition] URL: ${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}`);
            console.error(`[Supabase Competition] Payload:`, JSON.stringify(payload, null, 2));
            return { success: false, error: `Schema cache not refreshed yet. Please wait 30 seconds and try again.` };
        }

        const data = await response.json().catch(() => null);
        console.log('[Supabase Competition] ✅ Settings saved successfully:', data);
        return { success: true };
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to upsert settings:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

// Add this new function to check for winners via Supabase function
export const checkCompetitionWinner = async (domain?: string): Promise<{ 
    winner_found: boolean; 
    winner_username?: string; 
    winner_growth?: number; 
    competition_stopped?: boolean;
    error?: string;
}> => {
    try {
        const checkDomain = domain || window.location.hostname || 'localhost';
        console.log('[Supabase Competition] 🔍 Checking for winners via SQL function, domain:', checkDomain);
        
        const response = await fetch(
            `${SUPABASE_URL}/rest/v1/rpc/check_and_stop_competition`,
            {
                method: 'POST',
                headers: {
                    ...getHeaders(),
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ p_domain: checkDomain }),
            }
        );

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Competition] ❌ Check winner error ${response.status}:`, errorText);
            return { winner_found: false, error: errorText };
        }

        const data = await response.json();
        console.log('[Supabase Competition] 📥 SQL function response:', data);
        
        if (Array.isArray(data) && data.length > 0) {
            const result = data[0];
            console.log('[Supabase Competition] 🎯 Winner check result:', result);
            return {
                winner_found: result.winner_found || false,
                winner_username: result.winner_username,
                winner_growth: result.winner_growth ? Number(result.winner_growth) : undefined,
                competition_stopped: result.competition_stopped || false,
            };
        }
        
        return { winner_found: false };
    } catch (error) {
        console.error('[Supabase Competition] ❌ Failed to check winner:', error);
        return { winner_found: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
};

// IP Tracking functions (for special CR account)
const getUserIPAddress = async (): Promise<string | null> => {
    try {
        // Try primary service first
        const response = await fetch('https://api.ipify.org?format=json');
        const data = await response.json();
        return data.ip || null;
    } catch (error) {
        console.warn('[IP Tracking] Primary IP service failed, trying fallback...');
        try {
            // Fallback to alternative service
            const fallbackResponse = await fetch('https://api64.ipify.org?format=json');
            const fallbackData = await fallbackResponse.json();
            return fallbackData.ip || null;
        } catch (fallbackError) {
            console.error('[IP Tracking] Failed to get IP address from all services:', error);
            return null;
        }
    }
};

const storeCRIPAddress = async (loginid: string, ip_address: string, user_agent?: string, domain?: string): Promise<void> => {
    try {
        const payload = {
            loginid,
            ip_address,
            user_agent: user_agent || (typeof navigator !== 'undefined' ? navigator.userAgent : null),
            domain: domain || (typeof window !== 'undefined' ? window.location.hostname : 'localhost'),
            login_time: new Date().toISOString(),
        };

        console.log('[IP Tracking] 📤 Sending IP tracking data (special CR project):', payload);

        const response = await fetch(`${IP_SUPABASE_URL}/rest/v1/${IP_TRACKING_TABLE}`, {
            method: 'POST',
            headers: {
                ...getIPHeaders(),
                Prefer: 'return=representation',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[IP Tracking] ❌ Store IP error ${response.status}:`, errorText);
            console.error('[IP Tracking] ❌ Full response:', response);
            throw new Error(`Failed to store IP: ${response.status} - ${errorText}`);
        } else {
            const result = await response.json().catch(() => null);
            console.log('[IP Tracking] ✅ IP address stored successfully for', loginid, result);
        }
    } catch (error) {
        console.error('[IP Tracking] ❌ Failed to store IP address:', error);
        throw error; // Re-throw to allow caller to handle
    }
};

/**
 * Track IP address when special CR account logs in or on page refresh
 * Automatically captures IP, user agent, domain, and timestamp
 * @param loginid - The login ID to track
 * @param forceTrack - If true, will track even if already tracked in this session (for page refreshes)
 */
export const trackSpecialCRLogin = async (loginid: string, forceTrack: boolean = false): Promise<void> => {
    if (!loginid) {
        console.warn('[IP Tracking] ⚠️ No loginid provided');
        return;
    }

    console.log('[IP Tracking] 🔍 Checking if', loginid, 'is a special CR account...');

    // Check if this is a special CR account
    const { isSpecialCRAccount } = await import('./special-accounts-config');
    
    if (!isSpecialCRAccount(loginid)) {
        console.log('[IP Tracking] ℹ️', loginid, 'is not a special CR account, skipping IP tracking');
        return; // Not a special CR account, don't track
    }

    console.log('[IP Tracking] ✅', loginid, 'is a special CR account, proceeding with IP tracking');

    // For page refreshes, we want to track every time, so skip session check if forceTrack is true
    if (!forceTrack) {
        // Check if we've already tracked this login in this session (only for initial login)
        const sessionKey = `cr_ip_tracked_${loginid}`;
        if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionKey)) {
            console.log('[IP Tracking] ℹ️ IP already tracked for this session:', loginid);
            return;
        }
    }

    try {
        console.log('[IP Tracking] 🌐 Retrieving IP address for', loginid, forceTrack ? '(page refresh)' : '(login)', '...');
        const ip_address = await getUserIPAddress();
        
        if (ip_address) {
            console.log('[IP Tracking] ✅ IP address retrieved:', ip_address);
            const user_agent = typeof navigator !== 'undefined' ? navigator.userAgent : undefined;
            const domain = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
            
            console.log('[IP Tracking] 📝 Storing IP data:', {
                loginid,
                ip_address,
                domain,
                user_agent: user_agent?.substring(0, 50) + '...',
                trigger: forceTrack ? 'page_refresh' : 'login'
            });
            
            await storeCRIPAddress(loginid, ip_address, user_agent, domain);
            
            // Only mark as tracked in session storage for initial login (not for refreshes)
            if (!forceTrack && typeof sessionStorage !== 'undefined') {
                const sessionKey = `cr_ip_tracked_${loginid}`;
                sessionStorage.setItem(sessionKey, 'true');
                console.log('[IP Tracking] ✅ IP tracking completed and marked in session storage');
            } else {
                console.log('[IP Tracking] ✅ IP tracking completed (page refresh - will track again on next refresh)');
            }
        } else {
            console.warn('[IP Tracking] ⚠️ Could not track IP for', loginid, '- IP retrieval failed');
        }
    } catch (error) {
        console.error('[IP Tracking] ❌ Failed to track CR login:', error);
        // Don't throw - we don't want to break the login flow
    }
};
