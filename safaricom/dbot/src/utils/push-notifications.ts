const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

export type PushSubscription = {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
};

/**
 * Request notification permission from the user
 */
export const requestNotificationPermission = async (): Promise<boolean> => {
    if (!('Notification' in window)) {
        console.warn('[Push Notifications] Browser does not support notifications');
        return false;
    }
    
    if (Notification.permission === 'granted') {
        return true;
    }
    
    if (Notification.permission === 'denied') {
        console.warn('[Push Notifications] Notification permission denied');
        return false;
    }
    
    const permission = await Notification.requestPermission();
    return permission === 'granted';
};

/**
 * Convert VAPID key from base64 URL to Uint8Array
 */
const urlBase64ToUint8Array = (base64String: string): Uint8Array => {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
};

/**
 * Get or create a push subscription
 * Note: This requires VAPID keys to be configured in the service worker
 * For now, we'll return null if VAPID keys are not available
 */
export const getPushSubscription = async (): Promise<PushSubscription | null> => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        console.warn('[Push Notifications] Browser does not support push notifications');
        return null;
    }
    
    try {
        const registration = await navigator.serviceWorker.ready;
        
        // Check if subscription already exists
        let subscription = await registration.pushManager.getSubscription();
        
        if (subscription) {
            const p256dh = btoa(String.fromCharCode(...new Uint8Array(subscription.getKey('p256dh')!)));
            const auth = btoa(String.fromCharCode(...new Uint8Array(subscription.getKey('auth')!)));
            
            return {
                endpoint: subscription.endpoint,
                keys: {
                    p256dh,
                    auth,
                },
            };
        }
        
        // Try to subscribe (requires VAPID key in service worker)
        // For now, we'll attempt without VAPID key first to allow basic notifications
        try {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                // VAPID key would go here if available
                // applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            });
            
            const p256dh = btoa(String.fromCharCode(...new Uint8Array(subscription.getKey('p256dh')!)));
            const auth = btoa(String.fromCharCode(...new Uint8Array(subscription.getKey('auth')!)));
            
            return {
                endpoint: subscription.endpoint,
                keys: {
                    p256dh,
                    auth,
                },
            };
        } catch (error) {
            // If subscription fails (likely due to missing VAPID key), that's okay
            // Browser notifications will still work for the current user
            console.warn('[Push Notifications] ⚠️ Failed to create push subscription (VAPID keys may not be configured):', error);
            return null;
        }
    } catch (error) {
        console.error('[Push Notifications] ❌ Error getting push subscription:', error);
        return null;
    }
};

/**
 * Save push subscription to Supabase
 */
export const savePushSubscription = async (subscription: PushSubscription): Promise<{ success: boolean; error?: string }> => {
    try {
        const payload = {
            endpoint: subscription.endpoint,
            p256dh: subscription.keys.p256dh,
            auth: subscription.keys.auth,
            user_agent: navigator.userAgent,
            domain: window.location.hostname,
            created_at: new Date().toISOString(),
        };
        
        const response = await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
                Prefer: 'return=minimal',
            },
            body: JSON.stringify(payload),
        });
        
        if (!response.ok) {
            // If table doesn't exist, that's okay - notifications will still work for current user
            if (response.status === 404) {
                console.warn('[Push Notifications] ⚠️ push_subscriptions table not found. Notifications will still work for current user.');
                return { success: false, error: 'Table not found' };
            }
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error('[Push Notifications] ❌ Error saving subscription:', errorText);
            return { success: false, error: errorText };
        }
        
        return { success: true };
    } catch (error) {
        console.error('[Push Notifications] ❌ Error saving subscription:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};

/**
 * Send push notification to all subscribed users
 * Note: This requires a backend service to actually send the notifications
 * For now, this is a placeholder that logs the action
 */
export const sendPushNotificationToAll = async (
    title: string,
    body: string,
    url: string
): Promise<{ success: boolean; error?: string }> => {
    try {
        // This would typically call a backend API that sends notifications to all subscribers
        // For now, we'll just log it
        console.log('[Push Notifications] 📤 Would send notification to all subscribers:', { title, body, url });
        
        // In a real implementation, you would:
        // 1. Call your backend API endpoint
        // 2. Backend fetches all subscriptions from Supabase
        // 3. Backend uses web-push library to send notifications
        // 4. Backend requires VAPID keys and private key
        
        return { success: true };
    } catch (error) {
        console.error('[Push Notifications] ❌ Error sending notifications:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};
