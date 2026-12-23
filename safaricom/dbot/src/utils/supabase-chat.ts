const SUPABASE_URL = 'https://iybznglhschrebycrbvt.supabase.co';
const SUPABASE_ANON_KEY =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml5YnpuZ2xoc2NocmVieWNyYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM2ODU4ODIsImV4cCI6MjA4OTI2MTg4Mn0.IOACOtSUvEK-xceg6K_uRz4osP0kKHIZBbTPUEFo4MU';

export type ChatMessage = {
    id?: number;
    username: string;
    message: string;
    domain: string;
    user_id?: string | null;
    reply_to_id?: number | null;
    reply_to_username?: string | null;
    reply_to_message?: string | null;
    created_at?: string;
};

const TABLE_NAME = 'chat_messages';
const REACTIONS_TABLE = 'chat_reactions';

export type ChatReaction = {
    id?: number;
    message_id: number;
    username: string;
    emoji: string;
    domain: string;
    created_at?: string;
};

const getHeaders = () => ({
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
});

/**
 * Send a chat message to Supabase
 */
export const sendChatMessage = async (
    username: string,
    message: string,
    user_id?: string,
    replyToId?: number,
    replyToUsername?: string,
    replyToMessage?: string
): Promise<{ success: boolean; error?: string; data?: ChatMessage }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const payload: Omit<ChatMessage, 'id' | 'created_at'> = {
            username: username.trim(),
            message: message.trim(),
            domain,
            user_id: user_id || null,
            reply_to_id: replyToId || null,
            reply_to_username: replyToUsername || null,
            reply_to_message: replyToMessage || null,
        };

        if (!payload.username || !payload.message) {
            return { success: false, error: 'Username and message are required' };
        }

        console.log('[Supabase Chat] 📤 Sending message:', payload);

        const response = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}`, {
            method: 'POST',
            headers: {
                ...getHeaders(),
                Prefer: 'return=representation',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Chat] ❌ Error sending message:`, errorText);
            return {
                success: false,
                error: `Failed to send message: ${errorText}`,
            };
        }

        const data: ChatMessage[] = await response.json();
        console.log('[Supabase Chat] ✅ Message sent successfully:', data[0]);
        return { success: true, data: data[0] };
    } catch (error) {
        console.error('[Supabase Chat] ❌ Error sending message:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};

/**
 * Fetch recent chat messages for the current domain
 */
export const fetchChatMessages = async (limit: number = 50): Promise<ChatMessage[]> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const url = `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(domain)}&order=created_at.desc&limit=${limit}`;

        console.log('[Supabase Chat] 📥 Fetching messages from:', url);

        const response = await fetch(url, {
            method: 'GET',
            headers: getHeaders(),
        });

        if (!response.ok) {
            if (response.status === 404 || response.status === 400) {
                console.warn('[Supabase Chat] ⚠️ Table may not exist yet. Please run CREATE_CHAT_MESSAGES_TABLE.sql in Supabase.');
                return [];
            }
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Chat] ❌ HTTP error ${response.status}:`, errorText);
            return [];
        }

        const data: ChatMessage[] = await response.json();
        // Reverse to show oldest first (like YouTube chat)
        return data.reverse();
    } catch (error) {
        console.error('[Supabase Chat] ❌ Error fetching messages:', error);
        return [];
    }
};

/**
 * Delete a chat message (for moderation)
 */
export const deleteChatMessage = async (messageId: number): Promise<{ success: boolean; error?: string }> => {
    try {
        const response = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}?id=eq.${messageId}`, {
            method: 'DELETE',
            headers: getHeaders(),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Chat] ❌ Error deleting message:`, errorText);
            return {
                success: false,
                error: `Failed to delete message: ${errorText}`,
            };
        }

        console.log('[Supabase Chat] ✅ Message deleted successfully');
        return { success: true };
    } catch (error) {
        console.error('[Supabase Chat] ❌ Error deleting message:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};

/**
 * Delete all chat messages for the current domain (admin cleanup)
 */
export const deleteAllChatMessages = async (): Promise<{ success: boolean; error?: string }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const response = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}?domain=eq.${encodeURIComponent(domain)}`, {
            method: 'DELETE',
            headers: getHeaders(),
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(`[Supabase Chat] ❌ Error deleting all messages:`, errorText);
            return {
                success: false,
                error: `Failed to delete all messages: ${errorText}`,
            };
        }

        console.log('[Supabase Chat] ✅ All messages deleted successfully');
        return { success: true };
    } catch (error) {
        console.error('[Supabase Chat] ❌ Error deleting all messages:', error);
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
        };
    }
};

/**
 * Subscribe to real-time chat messages using Supabase Realtime
 * Returns a cleanup function to unsubscribe
 */
export const subscribeToChatMessages = (
    onMessage: (message: ChatMessage) => void,
    onError?: (error: Error) => void
): (() => void) => {
    const domain = window.location.hostname || 'localhost';
    
    // Use Supabase Realtime WebSocket connection
    const wsUrl = SUPABASE_URL.replace('https://', 'wss://').replace('http://', 'ws://');
    const ws = new WebSocket(`${wsUrl}/realtime/v1/websocket?apikey=${SUPABASE_ANON_KEY}&vsn=1.0.0`);

    let heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    let isConnected = false;

    ws.onopen = () => {
        console.log('[Supabase Chat] 🔌 WebSocket connected');
        isConnected = true;

        // Send heartbeat every 30 seconds
        heartbeatInterval = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: Date.now() }));
            }
        }, 30000);

        // Join the channel for chat_messages table with proper Supabase Realtime format
        const joinPayload = {
            topic: `realtime:${TABLE_NAME}`,
            event: 'phx_join',
            payload: {
                config: {
                    broadcast: { self: false },
                    presence: { key: '' },
                },
            },
            ref: Date.now().toString(),
        };
        ws.send(JSON.stringify(joinPayload));
        
        // Also try alternative topic format
        setTimeout(() => {
            const altJoinPayload = {
                topic: `realtime:public:${TABLE_NAME}`,
                event: 'phx_join',
                payload: {
                    config: {
                        broadcast: { self: false },
                        presence: { key: '' },
                    },
                },
                ref: (Date.now() + 1).toString(),
            };
            ws.send(JSON.stringify(altJoinPayload));
        }, 500);
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            
            // Handle heartbeat responses
            if (data.event === 'heartbeat' || (data.event === 'phx_reply' && data.topic === 'phoenix')) {
                return;
            }

            // Handle channel join confirmation
            if (data.event === 'phx_reply' && data.payload?.status === 'ok') {
                console.log('[Supabase Chat] ✅ Joined channel successfully');
                return;
            }

            // Handle new messages - Supabase Realtime sends data in different formats
            if (data.event === 'INSERT' || data.event === 'postgres_changes') {
                const payload = data.payload || data;
                const newMessage: ChatMessage = payload.record || payload.new || payload;
                
                if (newMessage && newMessage.domain === domain) {
                    console.log('[Supabase Chat] 📨 New message received:', newMessage);
                    onMessage(newMessage);
                } else if (newMessage) {
                    console.log('[Supabase Chat] ⚠️ Message from different domain, ignoring:', newMessage.domain);
                }
            }
            
            // Also handle broadcast events
            if (data.event === 'broadcast' && data.payload) {
                const newMessage: ChatMessage = data.payload;
                if (newMessage && newMessage.domain === domain) {
                    console.log('[Supabase Chat] 📨 New message via broadcast:', newMessage);
                    onMessage(newMessage);
                }
            }
        } catch (error) {
            console.error('[Supabase Chat] ❌ Error parsing WebSocket message:', error);
            if (onError && error instanceof Error) {
                onError(error);
            }
        }
    };

    ws.onerror = (error) => {
        console.error('[Supabase Chat] ❌ WebSocket error:', error);
        if (onError) {
            onError(new Error('WebSocket connection error'));
        }
    };

    ws.onclose = () => {
        console.log('[Supabase Chat] 🔌 WebSocket disconnected');
        isConnected = false;
        if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
        }
    };

    // Return cleanup function
    return () => {
        if (heartbeatInterval) {
            clearInterval(heartbeatInterval);
        }
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
        }
    };
};

/**
 * Toggle an emoji reaction on a message (add if not present, remove if already reacted)
 */
export const toggleReaction = async (
    messageId: number,
    username: string,
    emoji: string
): Promise<{ success: boolean; action: 'added' | 'removed'; error?: string }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const checkUrl = `${SUPABASE_URL}/rest/v1/${REACTIONS_TABLE}?message_id=eq.${messageId}&username=eq.${encodeURIComponent(username)}&emoji=eq.${encodeURIComponent(emoji)}&domain=eq.${encodeURIComponent(domain)}&select=id`;

        const checkResponse = await fetch(checkUrl, { headers: getHeaders() });
        if (checkResponse.ok) {
            const existing = await checkResponse.json();
            if (existing && existing.length > 0) {
                // Remove the reaction
                const deleteUrl = `${SUPABASE_URL}/rest/v1/${REACTIONS_TABLE}?message_id=eq.${messageId}&username=eq.${encodeURIComponent(username)}&emoji=eq.${encodeURIComponent(emoji)}&domain=eq.${encodeURIComponent(domain)}`;
                const deleteResponse = await fetch(deleteUrl, { method: 'DELETE', headers: getHeaders() });
                return { success: deleteResponse.ok, action: 'removed' };
            }
        }

        // Add the reaction
        const insertResponse = await fetch(`${SUPABASE_URL}/rest/v1/${REACTIONS_TABLE}`, {
            method: 'POST',
            headers: { ...getHeaders(), Prefer: 'return=minimal' },
            body: JSON.stringify({ message_id: messageId, username, emoji, domain }),
        });
        return { success: insertResponse.ok, action: 'added' };
    } catch (error) {
        return { success: false, action: 'added', error: error instanceof Error ? error.message : 'Unknown' };
    }
};

/**
 * Fetch all reactions for the current domain
 */
export const fetchReactions = async (): Promise<ChatReaction[]> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const url = `${SUPABASE_URL}/rest/v1/${REACTIONS_TABLE}?domain=eq.${encodeURIComponent(domain)}&select=*`;
        const response = await fetch(url, { headers: getHeaders() });
        if (!response.ok) return [];
        return await response.json();
    } catch {
        return [];
    }
};

/**
 * Delete all reactions for the current domain (used during admin cleanup)
 */
export const deleteAllReactions = async (): Promise<void> => {
    try {
        const domain = window.location.hostname || 'localhost';
        await fetch(`${SUPABASE_URL}/rest/v1/${REACTIONS_TABLE}?domain=eq.${encodeURIComponent(domain)}`, {
            method: 'DELETE',
            headers: getHeaders(),
        });
    } catch {
        // Silently ignore - table may not exist yet
    }
};

// ── Chat Settings (admin on/off toggle) ─────────────────────────────────────

const SETTINGS_TABLE = 'chat_settings';

/**
 * Fetch whether live chat is enabled for the current domain.
 * Returns true by default if no row exists yet.
 */
export const fetchChatEnabled = async (): Promise<boolean> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const url = `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}&select=is_enabled&limit=1`;
        const response = await fetch(url, { headers: getHeaders() });
        if (!response.ok) return true;
        const data = await response.json();
        if (!data || data.length === 0) return true;
        return data[0].is_enabled === true;
    } catch {
        return true;
    }
};

/**
 * Set whether live chat is enabled for the current domain (admin only).
 * Tries PATCH first (update existing row), falls back to POST (insert new row).
 */
export const setChatEnabled = async (enabled: boolean): Promise<{ success: boolean; error?: string }> => {
    try {
        const domain = window.location.hostname || 'localhost';
        const body = JSON.stringify({ is_enabled: enabled, updated_at: new Date().toISOString() });

        // 1️⃣ Try updating existing row
        const patchRes = await fetch(
            `${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}?domain=eq.${encodeURIComponent(domain)}`,
            {
                method: 'PATCH',
                headers: { ...getHeaders(), Prefer: 'return=representation' },
                body,
            }
        );

        if (patchRes.ok) {
            const updated = await patchRes.json().catch(() => []);
            if (Array.isArray(updated) && updated.length > 0) {
                console.log(`[Supabase Chat] ✅ Chat ${enabled ? 'enabled' : 'disabled'} (updated) for domain: ${domain}`);
                return { success: true };
            }
        }

        // 2️⃣ No existing row – insert a new one
        const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/${SETTINGS_TABLE}`, {
            method: 'POST',
            headers: { ...getHeaders(), Prefer: 'return=minimal' },
            body: JSON.stringify({ domain, is_enabled: enabled, updated_at: new Date().toISOString() }),
        });

        if (!insertRes.ok) {
            const text = await insertRes.text().catch(() => 'unknown');
            return { success: false, error: text };
        }

        console.log(`[Supabase Chat] ✅ Chat ${enabled ? 'enabled' : 'disabled'} (inserted) for domain: ${domain}`);
        return { success: true };
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown' };
    }
};