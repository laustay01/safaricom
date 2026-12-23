const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

export type StreamSettings = {
    id?: number;
    domain: string;
    youtube_url?: string | null;
    tiktok_url?: string | null;
    updated_at?: string;
};

const TABLE_NAME = 'stream_settings';

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

/** Check if a youtube_url actually contains a valid embeddable video ID */
const isValidYoutubeUrl = (url: string | null | undefined): boolean => {
    if (!url) return false;
    return (
        /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/live\/)([^&\n?#]+)/.test(url) ||
        /youtube\.com\/.*[?&]v=([^&\n?#]+)/.test(url)
    );
};

/** Check if a tiktok_url is a usable TikTok URL */
const isValidTiktokUrl = (url: string | null | undefined): boolean => {
    if (!url) return false;
    return url.includes('tiktok.com');
};

/** Check if a stream settings record has at least one working stream URL */
const hasWorkingStream = (record: StreamSettings): boolean => {
    return isValidYoutubeUrl(record.youtube_url) || isValidTiktokUrl(record.tiktok_url);
};

/**
 * Fetch stream settings — first tries current domain, then falls back to
 * the most recently updated record that has a real working stream URL.
 */
export const fetchStreamSettings = async (): Promise<StreamSettings | null> => {
    try {
        const domain = window.location.hostname || 'localhost';

        console.log('[Supabase Stream] 📥 Fetching stream settings for domain:', domain);

        // Step 1: try domain-specific record
        const domainUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(domain)}&select=*&limit=1`;
        const domainResponse = await fetch(domainUrl, {
            method: 'GET',
            headers: getHeaders(),
        });

        if (!domainResponse.ok) {
            if (domainResponse.status === 404 || domainResponse.status === 400) {
                console.warn('[Supabase Stream] ⚠️ Table may not exist yet. Please run CREATE_STREAM_SETTINGS_TABLE.sql in Supabase.');
                return null;
            }
            const errorText = await domainResponse.text().catch(() => 'Unknown error');
            console.error(`[Supabase Stream] ❌ HTTP error ${domainResponse.status}:`, errorText);
            return null;
        }

        const domainData: StreamSettings[] = await domainResponse.json();

        // Only use domain-specific record if it has a WORKING stream URL
        if (domainData && domainData.length > 0 && hasWorkingStream(domainData[0])) {
            console.log('[Supabase Stream] ✅ Domain-specific stream found:', domainData[0]);
            return domainData[0];
        }

        // Step 2: fallback — get all records and find the most recently updated one with a working URL
        console.log('[Supabase Stream] ℹ️ No valid stream for domain:', domain, '— searching all records...');
        const allUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?select=*&order=updated_at.desc&limit=20`;
        const allResponse = await fetch(allUrl, {
            method: 'GET',
            headers: getHeaders(),
        });

        if (!allResponse.ok) {
            console.error('[Supabase Stream] ❌ Fallback fetch failed');
            return null;
        }

        const allData: StreamSettings[] = await allResponse.json();

        // Return the first record that has a real working stream URL
        const activeStream = allData.find(s => hasWorkingStream(s));
        if (activeStream) {
            console.log('[Supabase Stream] ✅ Fallback — using stream from domain:', activeStream.domain, 'url:', activeStream.youtube_url || activeStream.tiktok_url);
            return activeStream;
        }

        console.log('[Supabase Stream] ℹ️ No active streams found anywhere in Supabase.');
        return null;
    } catch (error) {
        console.error('[Supabase Stream] ❌ Error fetching stream settings:', error);
        return null;
    }
};

/**
 * Update or insert stream settings for the current domain
 */
export const updateStreamSettings = async (settings: {
    youtube_url?: string | null;
    tiktok_url?: string | null;
}): Promise<{ success: boolean; error?: string }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const payload: Omit<StreamSettings, 'id'> = {
            domain,
            ...settings,
            updated_at: new Date().toISOString(),
        };

        console.log('[Supabase Stream] 📤 Saving stream settings:', payload);

        // Check if a record already exists for THIS specific domain
        const checkUrl = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(domain)}&select=id&limit=1`;
        const checkResponse = await fetch(checkUrl, {
            method: 'GET',
            headers: getHeaders(),
        });

        let existsForDomain = false;
        if (checkResponse.ok) {
            const checkData = await checkResponse.json().catch(() => []);
            existsForDomain = Array.isArray(checkData) && checkData.length > 0;
        }

        let response: Response;

        if (existsForDomain) {
            // Update existing domain-specific record
            console.log('[Supabase Stream] 🔄 Updating existing record for domain:', domain);
            response = await fetch(
                `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(domain)}`,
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
            // Insert new record for this domain
            console.log('[Supabase Stream] ➕ Inserting new record for domain:', domain);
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
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Stream] ❌ Error saving stream settings:`, errorText);

            let errorMessage = `Failed to save stream settings: ${errorText}`;
            if (response.status === 401 || response.status === 403) {
                errorMessage = 'Authentication failed. Please check Supabase API key.';
            } else if (response.status === 404) {
                errorMessage = 'Supabase endpoint not found. Please check the URL.';
            } else if (response.status >= 500) {
                errorMessage = 'Supabase server error. Please try again later.';
            } else if (response.status === 409) {
                errorMessage = 'A record with this domain already exists. Please try again.';
            }

            return { success: false, error: errorMessage };
        }

        const data = await response.json().catch(() => null);
        console.log('[Supabase Stream] ✅ Stream settings saved successfully:', data);
        return { success: true };
    } catch (error) {
        console.error('[Supabase Stream] ❌ Error updating stream settings:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};
