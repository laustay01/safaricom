import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    sendChatMessage,
    fetchChatMessages,
    subscribeToChatMessages,
    deleteChatMessage,
    deleteAllChatMessages,
    toggleReaction,
    fetchReactions,
    deleteAllReactions,
    fetchChatEnabled,
    setChatEnabled,
    ChatMessage,
    ChatReaction,
} from '@/utils/supabase-chat';
import { SPECIAL_CR_ACCOUNTS } from '@/utils/special-accounts-config';
import './live-chat.scss';

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

const AVATAR_COLORS = [
    '#e17055', '#00b894', '#0984e3', '#6c5ce7',
    '#fdcb6e', '#e84393', '#00cec9', '#a29bfe',
    '#55efc4', '#fd79a8',
];

const getAvatarColor = (name: string): string => {
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
        hash = (hash * 31 + name.charCodeAt(i)) & 0x7fffffff;
    }
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
};

const getInitials = (name: string): string => name.substring(0, 2).toUpperCase();

type ReactionsMap = Record<number, Array<{ emoji: string; username: string }>>;

type TLiveChatProps = {
    is_visible?: boolean;
};

const LiveChat: React.FC<TLiveChatProps> = ({ is_visible = true }) => {
    // UI state
    const [isOpen, setIsOpen] = useState(false);
    const [isLoadingChat, setIsLoadingChat] = useState(false);
    const [showWelcomeModal, setShowWelcomeModal] = useState(false);
    const [hasAcceptedTerms, setHasAcceptedTerms] = useState(false);
    const [isLeaving, setIsLeaving] = useState(false);

    // Chat state
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [newMessage, setNewMessage] = useState('');
    const [username, setUsername] = useState('');
    const [isUsernameSet, setIsUsernameSet] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
    const [replyNotifications, setReplyNotifications] = useState<Set<number>>(new Set());

    // Reactions
    const [reactions, setReactions] = useState<ReactionsMap>({});

    // Context menu
    const [contextMenuId, setContextMenuId] = useState<number | null>(null);

    // Admin
    const [isAdmin, setIsAdmin] = useState(false);

    // Chat enabled/disabled (admin-controlled via Supabase)
    const [isChatEnabled, setIsChatEnabled] = useState(true);
    const chatEnabledPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

    // Refs
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const messagesContainerRef = useRef<HTMLDivElement>(null);
    const unsubscribeRef = useRef<(() => void) | null>(null);
    const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const usernameRef = useRef<string>('');
    const inputRef = useRef<HTMLInputElement>(null);

    // Sync username ref
    useEffect(() => { usernameRef.current = username; }, [username]);

    // Mount
    useEffect(() => {
        const accepted = localStorage.getItem('live-chat-terms-accepted');
        if (accepted === 'true') setHasAcceptedTerms(true);

        const saved = localStorage.getItem('live-chat-username');
        if (saved) { setUsername(saved); usernameRef.current = saved; setIsUsernameSet(true); }

        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission();
        }
    }, []);

    // Admin detection – uses SPECIAL_CR_ACCOUNTS from this project's config
    useEffect(() => {
        const checkAdmin = () => {
            try {
                const activeLoginId = localStorage.getItem('active_loginid') || '';
                const showAsCR = localStorage.getItem('show_as_cr') || '';
                const specialIds = SPECIAL_CR_ACCOUNTS.map(a => a.loginid);
                const isSpecial =
                    specialIds.includes(activeLoginId) ||
                    specialIds.includes(showAsCR);
                setIsAdmin(isSpecial);
            } catch {}
        };
        checkAdmin();
        const t = setTimeout(checkAdmin, 500);
        const onStorage = (e: StorageEvent) => {
            if (e.key === 'active_loginid' || e.key === 'show_as_cr') checkAdmin();
        };
        window.addEventListener('storage', onStorage);
        const iv = setInterval(checkAdmin, 3000);
        return () => { clearTimeout(t); window.removeEventListener('storage', onStorage); clearInterval(iv); };
    }, []);

    // ── Chat enabled/disabled polling (admin remote toggle) ───────────────────
    useEffect(() => {
        const checkEnabled = async () => {
            const enabled = await fetchChatEnabled();
            setIsChatEnabled(prev => {
                if (!enabled && prev && !isAdmin) setIsOpen(false);
                return enabled;
            });
        };
        checkEnabled();
        const id = setInterval(checkEnabled, 10000);
        chatEnabledPollRef.current = id;
        return () => { clearInterval(id); chatEnabledPollRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAdmin]);

    // Load reactions
    const loadReactions = useCallback(async () => {
        try {
            const data: ChatReaction[] = await fetchReactions();
            const grouped: ReactionsMap = {};
            data.forEach(r => {
                if (!grouped[r.message_id]) grouped[r.message_id] = [];
                grouped[r.message_id].push({ emoji: r.emoji, username: r.username });
            });
            setReactions(grouped);
        } catch {}
    }, []);

    // Load messages
    const loadMessages = useCallback(async () => {
        try {
            const fetched = await fetchChatMessages(100);
            setMessages(prev => {
                const merged = [...prev];
                fetched.forEach(msg => {
                    const idx = merged.findIndex(m => m.id === msg.id);
                    if (idx === -1) merged.push(msg);
                    else merged[idx] = msg;
                });
                return merged.sort((a, b) =>
                    new Date(a.created_at || '').getTime() - new Date(b.created_at || '').getTime()
                );
            });
        } catch (err) {
            console.error('[Live Chat] Error loading messages:', err);
        }
    }, []);

    useEffect(() => {
        if (isOpen) {
            setIsLoading(true);
            Promise.all([loadMessages(), loadReactions()]).finally(() => setIsLoading(false));
        }
    }, [isOpen, loadMessages, loadReactions]);

    // Realtime subscription + polling
    useEffect(() => {
        if (!isOpen) return;

        const cleanup = subscribeToChatMessages(
            (newMsg: ChatMessage) => {
                const currentUsername = usernameRef.current;
                if (
                    newMsg.reply_to_id &&
                    newMsg.reply_to_username === currentUsername &&
                    newMsg.username !== currentUsername
                ) {
                    setReplyNotifications(prev => new Set([...prev, newMsg.reply_to_id!]));
                    if ('Notification' in window && Notification.permission === 'granted') {
                        new Notification(`Reply from ${newMsg.username}`, {
                            body: newMsg.message,
                            icon: '/favicon.ico',
                            tag: `reply-${newMsg.reply_to_id}`,
                        });
                    }
                }
                setMessages(prev => {
                    const isDupe = prev.some(m => {
                        if (m.id === newMsg.id) return true;
                        return (
                            m.username === newMsg.username &&
                            m.message === newMsg.message &&
                            Math.abs(new Date(m.created_at || '').getTime() - new Date(newMsg.created_at || '').getTime()) < 5000
                        );
                    });
                    if (isDupe) {
                        const hasTemp = prev.some(
                            m => typeof m.id === 'number' && m.id > 1_000_000_000_000 &&
                                m.username === newMsg.username && m.message === newMsg.message
                        );
                        if (hasTemp) {
                            return prev.map(m =>
                                typeof m.id === 'number' && m.id > 1_000_000_000_000 &&
                                m.username === newMsg.username && m.message === newMsg.message
                                    ? newMsg : m
                            );
                        }
                        return prev;
                    }
                    return [...prev, newMsg];
                });
                scrollToBottom();
            },
            err => console.error('[Live Chat] Subscription error:', err)
        );
        unsubscribeRef.current = cleanup;

        if (pollIntervalRef.current) { clearInterval(pollIntervalRef.current); pollIntervalRef.current = null; }
        const intervalId = setInterval(() => {
            loadMessages();
            loadReactions();
        }, 8000);
        pollIntervalRef.current = intervalId;

        return () => {
            if (cleanup) cleanup();
            clearInterval(intervalId);
            if (pollIntervalRef.current === intervalId) pollIntervalRef.current = null;
        };
    }, [isOpen, loadMessages, loadReactions]);

    // Auto-scroll
    const scrollToBottom = useCallback(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, []);
    useEffect(() => { scrollToBottom(); }, [messages, scrollToBottom]);

    // Close context menu on outside click
    useEffect(() => {
        if (contextMenuId !== null) {
            const handler = (e: MouseEvent) => {
                const t = e.target as HTMLElement;
                if (!t.closest('.context-menu-popup') && !t.closest('.msg-bubble')) {
                    setContextMenuId(null);
                }
            };
            document.addEventListener('mousedown', handler);
            return () => document.removeEventListener('mousedown', handler);
        }
    }, [contextMenuId]);

    // Cleanup
    useEffect(() => {
        return () => { if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current); };
    }, []);

    // ── Handlers ────────────────────────────────────────────────────────────
    const handleSetUsername = () => {
        const trimmed = username.trim();
        if (trimmed) { localStorage.setItem('live-chat-username', trimmed); setIsUsernameSet(true); }
    };

    const handleSendMessage = async () => {
        if (!newMessage.trim() || !isUsernameSet) return;
        const text = newMessage.trim();
        const activeLoginId = localStorage.getItem('active_loginid') || undefined;

        const tempMsg: ChatMessage = {
            id: Date.now(),
            username,
            message: text,
            domain: window.location.hostname || 'localhost',
            user_id: activeLoginId || null,
            reply_to_id: replyingTo?.id || null,
            reply_to_username: replyingTo?.username || null,
            reply_to_message: replyingTo?.message || null,
            created_at: new Date().toISOString(),
        };
        setMessages(prev => [...prev, tempMsg]);
        const savedReply = replyingTo;
        setNewMessage('');
        setReplyingTo(null);
        setError(null);
        scrollToBottom();

        try {
            const result = await sendChatMessage(
                username, text, activeLoginId,
                savedReply?.id, savedReply?.username, savedReply?.message
            );
            if (!result.success) {
                setMessages(prev => prev.filter(m => m.id !== tempMsg.id));
                setError(result.error || 'Failed to send message');
                setNewMessage(text);
                setReplyingTo(savedReply);
            } else if (result.data) {
                setMessages(prev => prev.map(m => m.id === tempMsg.id ? result.data! : m));
            }
        } catch {
            setMessages(prev => prev.filter(m => m.id !== tempMsg.id));
            setError('Failed to send message. Please try again.');
            setNewMessage(text);
            setReplyingTo(savedReply);
        }
    };

    const handleKeyPress = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSendMessage(); }
    };

    const handleLongPressStart = (messageId: number) => {
        longPressTimerRef.current = setTimeout(() => { setContextMenuId(messageId); }, 500);
    };

    const handleLongPressEnd = () => {
        if (longPressTimerRef.current) { clearTimeout(longPressTimerRef.current); longPressTimerRef.current = null; }
    };

    const handleDeleteMessage = async (messageId: number) => {
        setContextMenuId(null);
        setMessages(prev => prev.filter(m => m.id !== messageId));
        try {
            const result = await deleteChatMessage(messageId);
            if (!result.success) { loadMessages(); setError(result.error || 'Failed to delete'); }
        } catch { loadMessages(); }
    };

    const handleReplyTo = (msg: ChatMessage) => {
        setReplyingTo(msg);
        setContextMenuId(null);
        setTimeout(() => inputRef.current?.focus(), 100);
    };

    const handleCancelReply = () => setReplyingTo(null);

    const handleReact = async (messageId: number, emoji: string) => {
        if (!isUsernameSet || !username) return;
        setContextMenuId(null);
        setReactions(prev => {
            const list = [...(prev[messageId] || [])];
            const idx = list.findIndex(r => r.emoji === emoji && r.username === username);
            if (idx >= 0) list.splice(idx, 1);
            else list.push({ emoji, username });
            return { ...prev, [messageId]: list };
        });
        try {
            await toggleReaction(messageId, username, emoji);
            setTimeout(loadReactions, 2000);
        } catch { loadReactions(); }
    };

    const handleToggleChatEnabled = async () => {
        const newState = !isChatEnabled;
        if (!confirm(`Are you sure you want to ${newState ? 'enable' : 'disable'} the live chat for ALL users?`)) return;
        const result = await setChatEnabled(newState);
        if (result.success) {
            setIsChatEnabled(newState);
        } else {
            alert(`Failed to ${newState ? 'enable' : 'disable'} chat: ${result.error}`);
        }
    };

    const handleOpenChat = () => {
        if (!isChatEnabled && !isAdmin) return;
        if (!hasAcceptedTerms) setShowWelcomeModal(true);
        else openChat();
    };

    const openChat = async () => {
        setIsLoadingChat(true);
        setIsOpen(true);
        await new Promise(r => setTimeout(r, 500));
        setIsLoadingChat(false);
    };

    const handleAcceptTerms = () => {
        localStorage.setItem('live-chat-terms-accepted', 'true');
        setHasAcceptedTerms(true);
        setShowWelcomeModal(false);
        openChat();
    };

    const handleLeaveChat = () => {
        setIsLeaving(true);
        setMessages([]);
        setNewMessage('');
        setReplyingTo(null);
        setReplyNotifications(new Set());
        setReactions({});
        setTimeout(() => { setIsOpen(false); setIsLeaving(false); }, 300);
    };

    const handleCleanupChat = async () => {
        if (!confirm('Delete ALL messages and reactions? This cannot be undone.')) return;
        setIsLoading(true);
        try {
            await Promise.all([deleteAllChatMessages(), deleteAllReactions()]);
            setMessages([]);
            setReactions({});
            setReplyNotifications(new Set());
            setError(null);
        } catch { setError('Failed to clear chat'); }
        finally { setIsLoading(false); }
    };

    const formatTime = (dateString?: string) => {
        if (!dateString) return '';
        try {
            const date = new Date(dateString);
            const diffMins = Math.floor((Date.now() - date.getTime()) / 60000);
            if (diffMins < 1) return 'just now';
            if (diffMins < 60) return `${diffMins}m ago`;
            if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
            return date.toLocaleDateString();
        } catch { return ''; }
    };

    const contextMsg = contextMenuId !== null ? messages.find(m => m.id === contextMenuId) : null;

    useEffect(() => {
        if (!is_visible) {
            setIsOpen(false);
            setShowWelcomeModal(false);
        }
    }, [is_visible]);

    // ── Chat icon ─────────────────────────────────────────────────────────────
    const isIconDisabled = !isChatEnabled && !isAdmin;
    const chatIcon = (
        <div
            className={`live-chat-icon ${isIconDisabled ? 'live-chat-icon--disabled' : ''}`}
            onClick={() => { if (isIconDisabled) return; isOpen ? handleLeaveChat() : handleOpenChat(); }}
            role='button'
            tabIndex={isIconDisabled ? -1 : 0}
            onKeyDown={e => { if (isIconDisabled) return; if (e.key === 'Enter' || e.key === ' ') isOpen ? handleLeaveChat() : handleOpenChat(); }}
            title={isIconDisabled ? 'Live chat is currently offline' : isOpen ? 'Close chat' : 'Open live chat'}
        >
            {isLoadingChat && (
                <div className='chat-loading-spinner'><div className='spinner' /></div>
            )}
            {isIconDisabled ? (
                <svg width='22' height='22' viewBox='0 0 24 24' fill='none'>
                    <rect x='3' y='11' width='18' height='11' rx='2' fill='currentColor' opacity='0.5'/>
                    <path d='M7 11V7a5 5 0 0 1 10 0v4' stroke='currentColor' strokeWidth='2' strokeLinecap='round' fill='none' opacity='0.5'/>
                </svg>
            ) : (
                <svg width='24' height='24' viewBox='0 0 24 24' fill='none'>
                    <path d='M20 2H4C2.9 2 2 2.9 2 4V22L6 18H20C21.1 18 22 17.1 22 16V4C22 2.9 21.1 2 20 2ZM20 16H6L4 18V4H20V16Z' fill='currentColor' />
                </svg>
            )}
            {messages.length > 0 && !isOpen && !isIconDisabled && (
                <span className='live-chat-badge'>{messages.length > 99 ? '99+' : messages.length}</span>
            )}
        </div>
    );

    // ── Chat window ───────────────────────────────────────────────────────────
    const chatWindow = (
        <div className='live-chat-window'>
            {/* Header */}
            <div className='live-chat-header'>
                <div className='header-left'>
                    <div className='header-avatar'>
                        <svg width='18' height='18' viewBox='0 0 24 24' fill='white'>
                            <path d='M20 2H4C2.9 2 2 2.9 2 4V22L6 18H20C21.1 18 22 17.1 22 16V4C22 2.9 21.1 2 20 2Z' />
                        </svg>
                    </div>
                    <div>
                        <div className='header-title'>
                            Live Chat {!isChatEnabled && <span className='chat-offline-badge'>OFFLINE</span>}
                        </div>
                        <div className='header-subtitle'>
                            <span className={`online-dot ${!isChatEnabled ? 'online-dot--offline' : ''}`} />
                            {!isChatEnabled ? 'Chat is currently disabled' : messages.length > 0 ? `${messages.length} messages` : 'Be the first to chat!'}
                        </div>
                    </div>
                </div>
                <div className='header-actions'>
                    {isAdmin && (
                        <>
                            <button
                                className={`header-btn ${isChatEnabled ? 'header-btn--toggle-off' : 'header-btn--toggle-on'}`}
                                onClick={handleToggleChatEnabled}
                                title={isChatEnabled ? 'Disable chat for all users' : 'Enable chat for all users'}
                            >
                                {isChatEnabled ? '🔒 Disable' : '🔓 Enable'}
                            </button>
                            <button
                                className='header-btn header-btn--danger'
                                onClick={handleCleanupChat}
                                disabled={isLoading}
                                title='Clear all messages (Admin)'
                            >
                                🗑️ Clear
                            </button>
                        </>
                    )}
                    <button className='header-btn header-btn--leave' onClick={handleLeaveChat}>
                        Leave
                    </button>
                    <button className='header-btn header-btn--close' onClick={handleLeaveChat}>
                        ✕
                    </button>
                </div>
            </div>

            {/* Username setup */}
            {!isUsernameSet ? (
                <div className='username-setup'>
                    <div className='username-setup-icon'>👤</div>
                    <p className='username-setup-label'>Enter your display name</p>
                    <div className='username-input-row'>
                        <input
                            className='username-input'
                            type='text'
                            value={username}
                            onChange={e => setUsername(e.target.value)}
                            placeholder='Your name...'
                            maxLength={20}
                            onKeyPress={e => { if (e.key === 'Enter') handleSetUsername(); }}
                        />
                        <button
                            className='username-start-btn'
                            onClick={handleSetUsername}
                            disabled={!username.trim()}
                        >
                            Start →
                        </button>
                    </div>
                </div>
            ) : (
                <>
                    {/* Messages */}
                    <div className='live-chat-messages' ref={messagesContainerRef}>
                        {isLoading && messages.length === 0 ? (
                            <div className='chat-center-state'>
                                <div className='loading-dots'><span /><span /><span /></div>
                                <p>Loading messages…</p>
                            </div>
                        ) : messages.length === 0 ? (
                            <div className='chat-center-state'>
                                <div className='empty-icon'>💬</div>
                                <p className='empty-title'>No messages yet</p>
                                <p className='empty-sub'>Be the first to say hello!</p>
                            </div>
                        ) : (
                            messages.map((msg, idx) => {
                                const isOwn = msg.username === username;
                                const hasReplyNotif = isOwn && replyNotifications.has(msg.id!);
                                const msgReacts = reactions[msg.id!] || [];
                                const grouped: Record<string, { count: number; hasOwn: boolean; names: string[] }> = {};
                                msgReacts.forEach(r => {
                                    if (!grouped[r.emoji]) grouped[r.emoji] = { count: 0, hasOwn: false, names: [] };
                                    grouped[r.emoji].count++;
                                    grouped[r.emoji].names.push(r.username);
                                    if (r.username === username) grouped[r.emoji].hasOwn = true;
                                });
                                const prevMsg = idx > 0 ? messages[idx - 1] : null;
                                const showAvatar = !prevMsg || prevMsg.username !== msg.username;

                                return (
                                    <div key={msg.id} className={`msg-row ${isOwn ? 'msg-row--own' : 'msg-row--other'}`}>
                                        <div
                                            className='msg-avatar'
                                            style={{
                                                backgroundColor: showAvatar ? getAvatarColor(msg.username) : 'transparent',
                                                color: showAvatar ? 'white' : 'transparent',
                                            }}
                                        >
                                            {showAvatar ? getInitials(msg.username) : ''}
                                        </div>

                                        <div className='msg-content'>
                                            {!isOwn && showAvatar && (
                                                <span className='msg-sender' style={{ color: getAvatarColor(msg.username) }}>
                                                    {msg.username}
                                                </span>
                                            )}

                                            <div
                                                className={`msg-bubble ${isOwn ? 'msg-bubble--own' : 'msg-bubble--other'} ${contextMenuId === msg.id ? 'msg-bubble--active' : ''} ${hasReplyNotif ? 'msg-bubble--notification' : ''}`}
                                                onMouseDown={() => handleLongPressStart(msg.id!)}
                                                onMouseUp={handleLongPressEnd}
                                                onMouseLeave={handleLongPressEnd}
                                                onTouchStart={() => handleLongPressStart(msg.id!)}
                                                onTouchEnd={handleLongPressEnd}
                                                onContextMenu={e => { e.preventDefault(); setContextMenuId(msg.id!); }}
                                                onClick={() => {
                                                    if (hasReplyNotif) {
                                                        setReplyNotifications(prev => { const s = new Set(prev); s.delete(msg.id!); return s; });
                                                    }
                                                }}
                                            >
                                                {msg.reply_to_id && msg.reply_to_username && (
                                                    <div className='msg-reply-quote'>
                                                        <span className='msg-reply-author'>
                                                            {msg.reply_to_username === username ? 'You' : msg.reply_to_username}
                                                        </span>
                                                        <span className='msg-reply-text'>{msg.reply_to_message}</span>
                                                    </div>
                                                )}
                                                <span className='msg-text'>{msg.message}</span>
                                                <div className='msg-meta'>
                                                    {hasReplyNotif && <span className='msg-reply-notify'>🔔</span>}
                                                    <span className='msg-time'>{formatTime(msg.created_at)}</span>
                                                    {isOwn && <span className='msg-tick'>✓✓</span>}
                                                </div>
                                            </div>

                                            {Object.keys(grouped).length > 0 && (
                                                <div className={`msg-reactions ${isOwn ? 'msg-reactions--own' : ''}`}>
                                                    {Object.entries(grouped).map(([emoji, data]) => (
                                                        <button
                                                            key={emoji}
                                                            className={`reaction-pill ${data.hasOwn ? 'reaction-pill--own' : ''}`}
                                                            onClick={() => handleReact(msg.id!, emoji)}
                                                            title={data.names.join(', ')}
                                                        >
                                                            {emoji} <span>{data.count}</span>
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })
                        )}
                        {error && <div className='chat-error-bar'>⚠️ {error}</div>}
                        <div ref={messagesEndRef} />
                    </div>

                    {/* Context menu overlay */}
                    {contextMenuId !== null && contextMsg && (
                        <div className='context-menu-overlay' onClick={() => setContextMenuId(null)}>
                            <div className='context-menu-popup' onClick={e => e.stopPropagation()}>
                                <div className='emoji-picker-strip'>
                                    {QUICK_EMOJIS.map(emoji => {
                                        const hasOwn = (reactions[contextMenuId] || []).some(
                                            r => r.emoji === emoji && r.username === username
                                        );
                                        return (
                                            <button
                                                key={emoji}
                                                className={`emoji-btn ${hasOwn ? 'emoji-btn--active' : ''}`}
                                                onClick={() => handleReact(contextMenuId, emoji)}
                                            >
                                                {emoji}
                                            </button>
                                        );
                                    })}
                                </div>
                                <div className='context-msg-preview'>
                                    <span className='context-msg-author' style={{ color: getAvatarColor(contextMsg.username) }}>
                                        {contextMsg.username === username ? 'You' : contextMsg.username}
                                    </span>
                                    <span className='context-msg-text'>{contextMsg.message}</span>
                                </div>
                                <div className='context-actions'>
                                    <button className='ctx-action-btn ctx-action-btn--reply' onClick={() => handleReplyTo(contextMsg)}>
                                        ↪️ Reply
                                    </button>
                                    {(contextMsg.username === username || isAdmin) && (
                                        <button className='ctx-action-btn ctx-action-btn--delete' onClick={() => contextMsg.id && handleDeleteMessage(contextMsg.id)}>
                                            🗑️ {isAdmin && contextMsg.username !== username ? 'Delete (Admin)' : 'Delete'}
                                        </button>
                                    )}
                                    <button className='ctx-action-btn ctx-action-btn--cancel' onClick={() => setContextMenuId(null)}>
                                        Cancel
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Input area */}
                    <div className='chat-input-area'>
                        {replyingTo && (
                            <div className='reply-preview-bar'>
                                <div className='reply-preview-inner'>
                                    <span className='reply-preview-name'>Replying to <strong>{replyingTo.username}</strong></span>
                                    <span className='reply-preview-msg'>{replyingTo.message}</span>
                                </div>
                                <button className='reply-cancel-btn' onClick={handleCancelReply}>✕</button>
                            </div>
                        )}
                        <div className='chat-input-row'>
                            <input
                                ref={inputRef}
                                className='chat-text-input'
                                type='text'
                                value={newMessage}
                                onChange={e => setNewMessage(e.target.value)}
                                onKeyPress={handleKeyPress}
                                placeholder={replyingTo ? 'Type your reply…' : 'Type a message…'}
                                maxLength={500}
                            />
                            <button
                                className={`chat-send-btn ${newMessage.trim() ? 'chat-send-btn--active' : ''}`}
                                onClick={handleSendMessage}
                                disabled={!newMessage.trim()}
                            >
                                <svg width='20' height='20' viewBox='0 0 24 24' fill='currentColor'>
                                    <path d='M2.01 21L23 12 2.01 3 2 10l15 2-15 2z' />
                                </svg>
                            </button>
                        </div>
                        <div className='chat-input-footer'>
                            Chatting as <strong>{username}</strong>
                            {' · '}
                            <span className='tip-text'>Hold message to react or reply</span>
                        </div>
                    </div>
                </>
            )}
        </div>
    );

    // ── Welcome modal ────────────────────────────────────────────────────────
    const welcomeModal = showWelcomeModal && (
        <div className='welcome-modal-overlay' onClick={() => setShowWelcomeModal(false)}>
            <div className='welcome-modal' onClick={e => e.stopPropagation()}>
                <div className='welcome-icon'>💬</div>
                <h2 className='welcome-title'>Welcome to Live Chat</h2>
                <p className='welcome-desc'>
                    Connect with other users in real-time! Ask questions, share insights, and support each other.
                </p>
                <div className='welcome-rules'>
                    <p className='rules-title'>⚠️ Community Guidelines</p>
                    <p className='rules-text'>
                        Please maintain a respectful and friendly environment. Avoid using abusive, offensive, or
                        inappropriate language. Be kind and follow our community standards. Violations may result
                        in removal from the chat.
                    </p>
                </div>
                <div className='welcome-btns'>
                    <button className='welcome-proceed-btn' onClick={handleAcceptTerms}>
                        I Agree – Enter Chat 🚀
                    </button>
                    <button className='welcome-cancel-btn' onClick={() => setShowWelcomeModal(false)}>
                        Cancel
                    </button>
                </div>
            </div>
        </div>
    );

    return typeof document !== 'undefined'
        ? createPortal(
            <div className='live-chat-container'>
                {is_visible && chatIcon}
                {isOpen && !isLoadingChat && chatWindow}
                {welcomeModal}
            </div>,
            document.body
        )
        : null;
};

export default LiveChat;
