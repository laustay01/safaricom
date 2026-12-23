import React, { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import { useTranslations } from '@deriv-com/translations';
import { Text, Button } from '@deriv-com/ui';
import { isSpecialCRAccount } from '@/utils/special-accounts-config';
import { fetchStreamSettings, updateStreamSettings } from '@/utils/supabase-stream';
import { requestNotificationPermission, getPushSubscription, savePushSubscription, sendPushNotificationToAll } from '@/utils/push-notifications';
import './live-stream.scss';

const LiveStream = observer(() => {
    const { localize } = useTranslations();
    const store = useStore();
    const { client } = store ?? {};
    
    const [youtubeUrl, setYoutubeUrl] = useState('');
    const [tiktokUrl, setTiktokUrl] = useState('');
    const [activePlatform, setActivePlatform] = useState<'youtube' | 'tiktok' | null>(null);
    const [userSelectedPlatform, setUserSelectedPlatform] = useState<'youtube' | 'tiktok' | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | null>(null);
    const [isSubscribing, setIsSubscribing] = useState(false);
    
    // Overlay button state - just for UI feedback
    const [isOverlayActive, setIsOverlayActive] = useState(() => {
        try {
            const stored = localStorage.getItem('youtube-overlay-state');
            if (stored) {
                const parsed = JSON.parse(stored);
                return parsed.isActive || false;
            }
        } catch (e) {
            // Ignore
        }
        return false;
    });
    
    // Sync overlay state from localStorage
    useEffect(() => {
        const handleStorageChange = () => {
            try {
                const stored = localStorage.getItem('youtube-overlay-state');
                if (stored) {
                    const parsed = JSON.parse(stored);
                    setIsOverlayActive(parsed.isActive || false);
                }
            } catch (e) {
                // Ignore
            }
        };
        
        window.addEventListener('storage', handleStorageChange);
        // Also check periodically for same-tab updates
        const interval = setInterval(handleStorageChange, 500);
        return () => {
            window.removeEventListener('storage', handleStorageChange);
            clearInterval(interval);
        };
    }, []);
    
    const currentLoginId = client?.loginid || '';
    const isSpecialCR = currentLoginId ? isSpecialCRAccount(currentLoginId) : false;
    
    // Safety check - if store is not available, show loading
    if (!store) {
        return (
            <div className='live-stream-container'>
                <div className='live-stream-loading'>
                    <Text size='lg'>{localize('Loading...')}</Text>
                </div>
            </div>
        );
    }
    
    // Load stream settings on mount
    useEffect(() => {
        loadStreamSettings();
        checkNotificationPermission();
    }, []);
    
    const checkNotificationPermission = () => {
        if ('Notification' in window) {
            setNotificationPermission(Notification.permission);
        }
    };
    
    const handleSubscribeToNotifications = async () => {
        try {
            setIsSubscribing(true);
            
            // Request permission
            const hasPermission = await requestNotificationPermission();
            if (!hasPermission) {
                alert(localize('Notification permission denied. Please enable notifications in your browser settings.'));
                setNotificationPermission('denied');
                return;
            }
            
            setNotificationPermission('granted');
            
            // Try to get push subscription (optional - for cross-device notifications)
            // Even if this fails, we can still show notifications to the current user
            const subscription = await getPushSubscription();
            
            if (subscription) {
                // Save subscription to Supabase for cross-device notifications
                const result = await savePushSubscription(subscription);
                if (result.success) {
                    alert(localize('Successfully subscribed! You will be notified when we go live, even when the site is closed.'));
                } else {
                    console.warn('[Live Stream] ⚠️ Failed to save subscription, but notifications will still work:', result.error);
                    alert(localize('Notifications enabled! You will be notified when we go live. (Note: Cross-device notifications require additional setup)'));
                }
            } else {
                // Subscription failed, but notifications will still work for current user
                console.log('[Live Stream] ℹ️ Push subscription not available, but browser notifications will still work');
                alert(localize('Notifications enabled! You will be notified when we go live on this device.'));
            }
        } catch (error) {
            console.error('[Live Stream] ❌ Error subscribing to notifications:', error);
            // Even if subscription fails, permission is granted, so notifications will work
            if (Notification.permission === 'granted') {
                alert(localize('Notifications enabled! You will be notified when we go live on this device.'));
            } else {
            alert(localize('An error occurred while subscribing to notifications'));
            }
        } finally {
            setIsSubscribing(false);
        }
    };
    
    const loadStreamSettings = async () => {
        try {
            setIsLoading(true);
            setLoadError(null);
            const settings = await fetchStreamSettings();
            if (settings) {
                setYoutubeUrl(settings.youtube_url || '');
                setTiktokUrl(settings.tiktok_url || '');
                // For normal users, default to YouTube if available, otherwise TikTok
                if (settings.youtube_url) {
                    setActivePlatform('youtube');
                    if (!isSpecialCR) {
                        setUserSelectedPlatform('youtube');
                    }
                } else if (settings.tiktok_url) {
                    setActivePlatform('tiktok');
                    if (!isSpecialCR) {
                        setUserSelectedPlatform('tiktok');
                    }
                } else {
                    setActivePlatform(null);
                    setUserSelectedPlatform(null);
                }
            } else {
                // No settings found - initialize with empty values
                setYoutubeUrl('');
                setTiktokUrl('');
                setActivePlatform(null);
                setUserSelectedPlatform(null);
            }
        } catch (error) {
            console.error('[Live Stream] ❌ Error loading settings:', error);
            // Initialize with empty values on error
            setYoutubeUrl('');
            setTiktokUrl('');
            setActivePlatform(null);
            setUserSelectedPlatform(null);
            setLoadError('Failed to load stream settings. Please ensure the database table exists.');
        } finally {
            setIsLoading(false);
        }
    };
    
    const handleSaveSettings = async () => {
        if (!isSpecialCR) return;
        
        try {
            setIsSaving(true);
            setSaveMessage(null);
            
            const result = await updateStreamSettings({
                youtube_url: youtubeUrl.trim() || null,
                tiktok_url: tiktokUrl.trim() || null,
            });
            
            if (result.success) {
                setSaveMessage({ type: 'success', text: localize('Stream settings saved successfully!') });
                // Update active platform
                if (youtubeUrl.trim()) {
                    setActivePlatform('youtube');
                } else if (tiktokUrl.trim()) {
                    setActivePlatform('tiktok');
                } else {
                    setActivePlatform(null);
                }
                
                // Send push notification to all subscribers if a stream URL was saved
                if (youtubeUrl.trim() || tiktokUrl.trim()) {
                    const platform = youtubeUrl.trim() ? 'YouTube' : 'TikTok';
                    console.log('[Live Stream] 📤 Sending push notification for', platform, 'live stream');
                    
                    // Helper function to show browser notification
                    const showBrowserNotification = (title: string, body: string, url: string) => {
                        try {
                            const notification = new Notification(title, {
                                body,
                                icon: '/deriv-logo.svg',
                                badge: '/deriv-logo.svg',
                                tag: 'live-stream-notification',
                                requireInteraction: false,
                            });
                            
                            notification.onclick = () => {
                                window.focus();
                                window.location.href = url;
                                notification.close();
                            };
                            
                            // Auto-close after 10 seconds
                            setTimeout(() => notification.close(), 10000);
                            
                            console.log('[Live Stream] ✅ Browser notification shown');
                        } catch (error) {
                            console.error('[Live Stream] ❌ Error showing browser notification:', error);
                        }
                    };
                    
                    // Show notification immediately to current user (admin)
                    if ('Notification' in window && Notification.permission === 'granted') {
                        const notificationBody = `Join us now on ${platform} Live! Click to watch.`;
                        const notificationUrl = `${window.location.origin}/#live_stream`;
                        
                        // Try service worker first, fallback to browser Notification API
                        if ('serviceWorker' in navigator) {
                            navigator.serviceWorker.ready.then(registration => {
                                const notificationOptions: NotificationOptions & { actions?: Array<{ action: string; title: string }> } = {
                                    body: notificationBody,
                                    icon: '/deriv-logo.svg',
                                    badge: '/deriv-logo.svg',
                                    tag: 'live-stream-notification',
                                    requireInteraction: false,
                                    data: {
                                        url: notificationUrl
                                    },
                                    actions: [
                                        { action: 'open', title: 'Watch Live' },
                                        { action: 'close', title: 'Close' }
                                    ]
                                };
                                return registration.showNotification('🔴 We Are Live!', notificationOptions);
                            }).then(() => {
                                console.log('[Live Stream] ✅ Notification shown via service worker');
                            }).catch(error => {
                                console.warn('[Live Stream] ⚠️ Service worker notification failed, using browser API:', error);
                                // Fallback to browser Notification API
                                showBrowserNotification('🔴 We Are Live!', notificationBody, notificationUrl);
                            });
                        } else {
                            // No service worker, use browser Notification API directly
                            showBrowserNotification('🔴 We Are Live!', notificationBody, notificationUrl);
                        }
                    } else {
                        console.warn('[Live Stream] ⚠️ Notification permission not granted:', Notification.permission);
                    }
                    
                    // Send to all other subscribers
                    sendPushNotificationToAll(
                        '🔴 We Are Live!',
                        `Join us now on ${platform} Live! Click to watch.`,
                        `${window.location.origin}/#live_stream`
                    ).then(result => {
                        if (result.success) {
                            console.log('[Live Stream] ✅ Push notifications sent to all subscribers');
                        } else {
                            console.warn('[Live Stream] ⚠️ Push notification sending result:', result.error);
                        }
                    }).catch(error => {
                        console.error('[Live Stream] ❌ Error sending push notification:', error);
                        // Don't show error to user - notification sending is optional
                    });
                }
                
                // Clear message after 3 seconds
                setTimeout(() => setSaveMessage(null), 3000);
            } else {
                setSaveMessage({ type: 'error', text: result.error || localize('Failed to save stream settings') });
            }
        } catch (error) {
            console.error('[Live Stream] ❌ Error saving settings:', error);
            setSaveMessage({ type: 'error', text: localize('An error occurred while saving') });
        } finally {
            setIsSaving(false);
        }
    };
    
    // Extract YouTube video ID from URL
    const getYouTubeVideoId = (url: string): string | null => {
        if (!url) return null;
        
        const patterns = [
            /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/live\/)([^&\n?#]+)/,
            /youtube\.com\/.*[?&]v=([^&\n?#]+)/,
        ];
        
        for (const pattern of patterns) {
            const match = url.match(pattern);
            if (match && match[1]) {
                return match[1];
            }
        }
        
        return null;
    };
    
    // Extract YouTube channel ID or handle from URL
    const getYouTubeChannelInfo = (url: string): { channelId?: string; channelHandle?: string; subscribeUrl?: string } | null => {
        if (!url) return null;
        
        // Try to extract channel ID from various formats
        // Format 1: youtube.com/channel/CHANNEL_ID
        const channelIdMatch = url.match(/youtube\.com\/channel\/([a-zA-Z0-9_-]+)/);
        if (channelIdMatch) {
            const channelId = channelIdMatch[1];
            return {
                channelId,
                subscribeUrl: `https://www.youtube.com/channel/${channelId}?sub_confirmation=1`
            };
        }
        
        // Format 2: youtube.com/@username or youtube.com/c/username
        const handleMatch = url.match(/youtube\.com\/(?:@|c\/)([a-zA-Z0-9_-]+)/);
        if (handleMatch) {
            const handle = handleMatch[1];
            return {
                channelHandle: handle,
                subscribeUrl: `https://www.youtube.com/@${handle}?sub_confirmation=1`
            };
        }
        
        // Format 3: youtube.com/user/username
        const userMatch = url.match(/youtube\.com\/user\/([a-zA-Z0-9_-]+)/);
        if (userMatch) {
            const username = userMatch[1];
            return {
                channelHandle: username,
                subscribeUrl: `https://www.youtube.com/user/${username}?sub_confirmation=1`
            };
        }
        
        // If we have a video URL, we can try to get channel info from the video
        // But for now, we'll use a generic subscribe link that redirects to the video's channel
        const videoId = getYouTubeVideoId(url);
        if (videoId) {
            // Use the video URL - clicking subscribe will take them to the channel
            return {
                subscribeUrl: `https://www.youtube.com/watch?v=${videoId}&sub_confirmation=1`
            };
        }
        
        return null;
    };
    
    // Render YouTube embed
    const renderYouTubeEmbed = () => {
        const videoId = getYouTubeVideoId(youtubeUrl);
        if (!videoId) {
            return (
                <div className='live-stream-placeholder'>
                    <Text size='lg' weight='bold'>{localize('No YouTube stream available')}</Text>
                    <Text size='sm' className='placeholder-text'>{localize('Please wait for the stream to start')}</Text>
                </div>
            );
        }
        
        const channelInfo = getYouTubeChannelInfo(youtubeUrl);
        
        return (
            <div className='live-stream-embed' style={{ position: 'relative' }}>
                <iframe
                    src={`https://www.youtube.com/embed/${videoId}?autoplay=1&mute=0`}
                    title='YouTube Live Stream'
                    allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                    allowFullScreen
                    className='stream-iframe'
                />
                <div className='youtube-controls-container'>
                    {channelInfo?.subscribeUrl && (
                        <div className='youtube-subscribe-button-container'>
                            <Button
                                onClick={() => window.open(channelInfo.subscribeUrl, '_blank')}
                                className='youtube-subscribe-button'
                                size='md'
                                style={{
                                    background: '#FF0000',
                                    color: '#fff',
                                    border: 'none',
                                    borderRadius: '4px',
                                    padding: '0.5rem 1rem',
                                    fontWeight: '600',
                                    fontSize: '0.875rem',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '0.5rem',
                                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
                                    transition: 'all 0.2s'
                                }}
                            >
                                <span style={{ fontSize: '1.2rem' }}>🔴</span>
                                {localize('Subscribe')}
                            </Button>
                        </div>
                    )}
                    <div className='youtube-overlay-button-container'>
                        <Button
                            onClick={() => {
                                const newState = !isOverlayActive;
                                setIsOverlayActive(newState);
                                // Dispatch event to global overlay component
                                window.dispatchEvent(new CustomEvent('youtube-overlay-toggle', {
                                    detail: { isActive: newState }
                                }));
                            }}
                            className='youtube-overlay-button'
                            size='md'
                            style={{
                                background: isOverlayActive ? '#4caf50' : 'rgba(0, 0, 0, 0.7)',
                                color: '#fff',
                                border: 'none',
                                borderRadius: '4px',
                                padding: '0.5rem 1rem',
                                fontWeight: '600',
                                fontSize: '0.875rem',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.5rem',
                                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
                                transition: 'all 0.2s'
                            }}
                        >
                            <span style={{ fontSize: '1.2rem' }}>{isOverlayActive ? '📌' : '🔲'}</span>
                            {isOverlayActive ? localize('Overlay Active') : localize('Enable Overlay')}
                        </Button>
                    </div>
                </div>
            </div>
        );
    };
    
    // Extract TikTok username from URL for embed
    const getTikTokEmbedData = (url: string): { username?: string; videoId?: string; isLive?: boolean } | null => {
        if (!url) return null;
        
        // Handle TikTok live stream URLs
        // Format: https://www.tiktok.com/@username/live
        const liveMatch = url.match(/tiktok\.com\/@([^/]+)\/live/);
        if (liveMatch) {
            return { username: liveMatch[1], isLive: true };
        }
        
        // Handle regular TikTok video URLs
        const videoMatch = url.match(/tiktok\.com\/@([^/]+)\/video\/(\d+)/);
        if (videoMatch) {
            return { username: videoMatch[1], videoId: videoMatch[2], isLive: false };
        }
        
        return null;
    };
    
    // Render TikTok embed - TikTok doesn't support direct iframe embedding for live streams
    // So we'll create an embedded experience using TikTok's embed API
    const renderTikTokEmbed = () => {
        if (!tiktokUrl) {
            return (
                <div className='live-stream-placeholder'>
                    <Text size='lg' weight='bold'>{localize('No TikTok stream available')}</Text>
                    <Text size='sm' className='placeholder-text'>{localize('Please wait for the stream to start')}</Text>
                </div>
            );
        }
        
        const embedData = getTikTokEmbedData(tiktokUrl);
        
        if (!embedData) {
            // If we can't parse the URL, try to embed it directly
            return (
                <div className='live-stream-embed'>
                    <iframe
                        src={tiktokUrl}
                        title='TikTok Live Stream'
                        allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                        allowFullScreen
                        className='stream-iframe'
                        style={{ width: '100%', height: '100%', border: 'none' }}
                        sandbox='allow-scripts allow-same-origin allow-popups allow-forms'
                    />
                </div>
            );
        }
        
        // For live streams, TikTok blocks iframe embedding, so we create an embedded viewer
        if (embedData.isLive) {
            return (
                <div className='live-stream-embed' style={{ position: 'relative', background: '#000' }}>
                    <div style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        bottom: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '2rem',
                        zIndex: 1
                    }}>
                        <Text size='xl' weight='bold' style={{ color: '#fff', marginBottom: '1rem', textAlign: 'center' }}>
                            🔴 {localize('TikTok Live Stream')}
                        </Text>
                        <Text size='md' style={{ color: 'rgba(255, 255, 255, 0.8)', marginBottom: '2rem', textAlign: 'center' }}>
                            {localize('TikTok live streams are best viewed in the TikTok app')}
                        </Text>
                        <Button
                            onClick={() => window.open(tiktokUrl, '_blank')}
                            size='lg'
                            style={{
                                background: 'linear-gradient(135deg, #FF0080 0%, #00F2EA 100%)',
                                color: '#fff',
                                padding: '1rem 2rem',
                                fontSize: '1.1rem',
                                fontWeight: '600',
                                border: 'none',
                                borderRadius: '8px',
                                cursor: 'pointer'
                            }}
                        >
                            {localize('Open TikTok Live Stream')}
                        </Button>
                    </div>
                    {/* Try to embed anyway - some browsers might allow it */}
                    <iframe
                        src={tiktokUrl}
                        title='TikTok Live Stream'
                        allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                        allowFullScreen
                        className='stream-iframe'
                        style={{ width: '100%', height: '100%', border: 'none', opacity: 0.3 }}
                        sandbox='allow-scripts allow-same-origin allow-popups allow-forms'
                    />
                </div>
            );
        }
        
        // For regular videos, use TikTok embed
        if (embedData.videoId) {
            return (
                <div className='live-stream-embed'>
                    <iframe
                        src={`https://www.tiktok.com/embed/v2/${embedData.videoId}`}
                        title='TikTok Video'
                        allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                        allowFullScreen
                        className='stream-iframe'
                        style={{ width: '100%', height: '100%', border: 'none' }}
                    />
                </div>
            );
        }
        
        return (
            <div className='live-stream-placeholder'>
                <Text size='lg' weight='bold'>{localize('Invalid TikTok URL')}</Text>
                <Text size='sm' className='placeholder-text'>{localize('Please check the TikTok URL format')}</Text>
            </div>
        );
    };
    
    if (isLoading) {
        return (
            <div className='live-stream-container'>
                <div className='live-stream-loading'>
                    <Text size='lg'>{localize('Loading stream settings...')}</Text>
                </div>
            </div>
        );
    }
    
    return (
        <div className='live-stream-container'>
            <div className='live-stream-header'>
                <Text size='xl' weight='bold' className='live-stream-title'>
                    {localize('TikTok YouTube Live')}
                </Text>
            </div>
            
            {loadError && (
                <div className='live-stream-error' style={{ 
                    padding: '1rem', 
                    background: 'rgba(244, 67, 54, 0.1)', 
                    border: '1px solid rgba(244, 67, 54, 0.3)', 
                    borderRadius: '8px',
                    marginBottom: '1rem',
                    color: '#f44336'
                }}>
                    <Text size='sm'>{loadError}</Text>
                    <Text size='xs' style={{ marginTop: '0.5rem', opacity: 0.8 }}>
                        {localize('Note: Please run CREATE_STREAM_SETTINGS_TABLE.sql in your Supabase SQL Editor to create the required table.')}
                    </Text>
                </div>
            )}
            
            {/* Notification subscription prompt for normal users */}
            {!isSpecialCR && notificationPermission !== 'granted' && 'Notification' in window && (
                <div className='live-stream-notification-prompt' style={{
                    padding: '1rem',
                    background: 'rgba(76, 175, 80, 0.1)',
                    border: '1px solid rgba(76, 175, 80, 0.3)',
                    borderRadius: '8px',
                    marginBottom: '1rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '1rem',
                    flexWrap: 'wrap'
                }}>
                    <div style={{ flex: 1 }}>
                        <Text size='sm' weight='bold' style={{ color: 'var(--text-general)', marginBottom: '0.25rem' }}>
                            {localize('🔔 Get Notified When We Go Live!')}
                        </Text>
                        <Text size='xs' style={{ color: 'var(--text-less-prominent)' }}>
                            {localize('Enable push notifications to be notified when we start streaming')}
                        </Text>
                    </div>
                    <Button
                        onClick={handleSubscribeToNotifications}
                        disabled={isSubscribing || notificationPermission === 'denied'}
                        size='sm'
                        style={{
                            background: notificationPermission === 'denied' ? 'var(--text-less-prominent)' : 'var(--brand-red-coral)',
                            color: 'var(--text-colored-background)',
                            whiteSpace: 'nowrap'
                        }}
                    >
                        {isSubscribing 
                            ? localize('Subscribing...') 
                            : notificationPermission === 'denied'
                            ? localize('Permission Denied')
                            : localize('Enable Notifications')
                        }
                    </Button>
                </div>
            )}
            
            {isSpecialCR && (
                <div className='live-stream-admin-panel'>
                    <Text size='lg' weight='bold' className='admin-panel-title'>
                        {localize('Stream Settings (Admin Only)')}
                    </Text>
                    
                    <div className='admin-form'>
                        <div className='form-group'>
                            <Text size='sm' className='form-label'>{localize('YouTube Live URL')}</Text>
                            <input
                                type='text'
                                value={youtubeUrl}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setYoutubeUrl(e.target.value)}
                                placeholder={localize('Enter YouTube live stream URL (e.g., https://youtube.com/watch?v=...)')}
                                className='stream-input'
                            />
                        </div>
                        
                        <div className='form-group'>
                            <Text size='sm' className='form-label'>{localize('TikTok Live URL')}</Text>
                            <input
                                type='text'
                                value={tiktokUrl}
                                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTiktokUrl(e.target.value)}
                                placeholder={localize('Enter TikTok live stream URL')}
                                className='stream-input'
                            />
                        </div>
                        
                        <Button
                            onClick={handleSaveSettings}
                            disabled={isSaving}
                            className='save-settings-button'
                            size='lg'
                        >
                            {isSaving ? localize('Saving...') : localize('Save Stream Settings')}
                        </Button>
                        
                        {saveMessage && (
                            <div className={`save-message ${saveMessage.type}`}>
                                <Text size='sm'>{saveMessage.text}</Text>
                            </div>
                        )}
                    </div>
                </div>
            )}
            
            {/* Platform selection for normal users */}
            {!isSpecialCR && (youtubeUrl || tiktokUrl) && (
                <div className='live-stream-platform-selector'>
                    <Text size='sm' style={{ marginBottom: '0.5rem', color: 'var(--text-general)' }}>
                        {localize('Select Platform:')}
                    </Text>
                    <div className='platform-buttons'>
                        {youtubeUrl && (
                            <Button
                                onClick={() => setUserSelectedPlatform('youtube')}
                                className={`platform-button ${userSelectedPlatform === 'youtube' ? 'active' : ''}`}
                                size='md'
                            >
                                {localize('YouTube Live')}
                            </Button>
                        )}
                        {tiktokUrl && (
                            <Button
                                onClick={() => setUserSelectedPlatform('tiktok')}
                                className={`platform-button ${userSelectedPlatform === 'tiktok' ? 'active' : ''}`}
                                size='md'
                            >
                                {localize('TikTok Live')}
                            </Button>
                        )}
                    </div>
                </div>
            )}
            
            <div className='live-stream-content'>
                {/* For normal users, use userSelectedPlatform; for admins, use activePlatform */}
                {(isSpecialCR ? activePlatform : userSelectedPlatform) === 'youtube' && renderYouTubeEmbed()}
                {(isSpecialCR ? activePlatform : userSelectedPlatform) === 'tiktok' && renderTikTokEmbed()}
                {!(isSpecialCR ? activePlatform : userSelectedPlatform) && (
                    <div className='live-stream-placeholder'>
                        <Text size='lg' weight='bold'>{localize('No active stream')}</Text>
                        <Text size='sm' className='placeholder-text'>
                            {localize('Stream will appear here when a live stream is started')}
                        </Text>
                    </div>
                )}
            </div>
            
            {/* Overlay is now handled by global YouTubeOverlay component in main.tsx */}
        </div>
    );
});

export default LiveStream;
