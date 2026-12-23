/**
 * Special CR IP Tracking (separate Supabase project)
 *
 * ONLY IP addresses for special CR accounts are stored here.
 * All other competition and trader data remain in the original Supabase project.
 */

const SUPABASE_IP_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_IP_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

const IP_TRACKING_TABLE = 'cr_ip_tracking';

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_IP_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_IP_ANON_KEY}`,
});

// Reuse robust IP detection similar to config.ts
const getUserIPAddress = async (): Promise<string | null> => {
    try {
        const services = [
            'https://api.ipify.org?format=json',
            'https://api64.ipify.org?format=json',
            'https://ipapi.co/json/',
        ];

        for (const service of services) {
            try {
                const response = await fetch(service, {
                    method: 'GET',
                    headers: {
                        Accept: 'application/json',
                    },
                });

                if (response.ok) {
                    const data = await response.json();
                    const ip = data.ip || data.query || data.IPv4;
                    if (ip) {
                        return String(ip).trim();
                    }
                }
            } catch {
                // Try next service
                continue;
            }
        }

        return null;
    } catch {
        return null;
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

        console.log('[IP Tracking] 📤 Sending IP tracking data to dedicated project:', payload);

        const response = await fetch(`${SUPABASE_IP_URL}/rest/v1/${IP_TRACKING_TABLE}`, {
            method: 'POST',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[IP Tracking] ❌ Store IP error ${response.status}:`, errorText);
        } else {
            const result = await response.json().catch(() => null);
            console.log('[IP Tracking] ✅ IP address stored successfully in dedicated project for', loginid, result);
        }
    } catch (error) {
        console.error('[IP Tracking] ❌ Failed to store IP address in dedicated project:', error);
    }
};

/**
 * Track IP address when special CR account logs in or on page refresh
 * Uses the dedicated Supabase project for IP storage only.
 */
export const trackSpecialCRLogin = async (loginid: string, forceTrack: boolean = false): Promise<void> => {
    if (!loginid) {
        console.warn('[IP Tracking] ⚠️ No loginid provided');
        return;
    }

    console.log('[IP Tracking] 🔍 Checking if', loginid, 'is a special CR account (IP project)...');

    const { isSpecialCRAccount } = await import('./special-accounts-config');

    if (!isSpecialCRAccount(loginid)) {
        console.log('[IP Tracking] ℹ️', loginid, 'is not a special CR account, skipping IP tracking');
        return;
    }

    console.log('[IP Tracking] ✅', loginid, 'is a special CR account, proceeding with IP tracking (IP project)');

    if (!forceTrack) {
        const sessionKey = `cr_ip_tracked_${loginid}`;
        if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionKey)) {
            console.log('[IP Tracking] ℹ️ IP already tracked for this session (IP project):', loginid);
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

            console.log('[IP Tracking] 📝 Storing IP data (IP project):', {
                loginid,
                ip_address,
                domain,
                user_agent: user_agent?.substring(0, 50) + '...',
                trigger: forceTrack ? 'page_refresh' : 'login',
            });

            await storeCRIPAddress(loginid, ip_address, user_agent, domain);

            if (!forceTrack && typeof sessionStorage !== 'undefined') {
                const sessionKey = `cr_ip_tracked_${loginid}`;
                sessionStorage.setItem(sessionKey, 'true');
                console.log('[IP Tracking] ✅ IP tracking completed and marked in session storage (IP project)');

            } else {
                console.log('[IP Tracking] ✅ IP tracking completed (page refresh - will track again on next refresh, IP project)');
            }
        } else {
            console.warn('[IP Tracking] ⚠️ Could not track IP for', loginid, '- IP retrieval failed');
        }
    } catch (error) {
        console.error('[IP Tracking] ❌ Failed to track CR login (IP project):', error);
    }
};

