import React, { useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from '@deriv-com/translations';
import { Text } from '@deriv-com/ui';
import { fetchStreamSettings } from '@/utils/supabase-stream';
import './youtube-overlay.scss';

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

const YouTubeOverlay: React.FC = () => {
    const { localize } = useTranslations();
    const [youtubeUrl, setYoutubeUrl] = useState<string>('');
    const [isOverlayActive, setIsOverlayActive] = useState(false);
    const [overlayPosition, setOverlayPosition] = useState({ x: window.innerWidth - 420, y: 20 });
    const [overlaySize, setOverlaySize] = useState({ width: 400, height: 225 });
    const [isMinimized, setIsMinimized] = useState(false);
    const [isDragging, setIsDragging] = useState(false);
    const [isResizing, setIsResizing] = useState(false);
    const [isPinching, setIsPinching] = useState(false);
    const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
    const [resizeStart, setResizeStart] = useState({ x: 0, y: 0, width: 0, height: 0 });
    const [pinchStart, setPinchStart] = useState({ distance: 0, width: 0, height: 0 });
    const overlayRef = useRef<HTMLDivElement>(null);
    const dragHandleRef = useRef<HTMLDivElement>(null);
    const resizeHandleRef = useRef<HTMLDivElement>(null);
    
    // Load overlay state from localStorage
    useEffect(() => {
        try {
            const stored = localStorage.getItem('youtube-overlay-state');
            if (stored) {
                const parsed = JSON.parse(stored);
                if (parsed.isActive) {
                    setIsOverlayActive(true);
                    setOverlayPosition(parsed.position || { x: window.innerWidth - 420, y: 20 });
                    setOverlaySize(parsed.size || { width: 400, height: 225 });
                    setIsMinimized(parsed.isMinimized || false);
                }
            }
        } catch (e) {
            console.warn('[YouTube Overlay] Failed to load state:', e);
        }
    }, []);
    
    // Load YouTube URL from stream settings
    useEffect(() => {
        const loadSettings = async () => {
            try {
                const settings = await fetchStreamSettings();
                if (settings?.youtube_url) {
                    setYoutubeUrl(settings.youtube_url);
                }
            } catch (e) {
                console.warn('[YouTube Overlay] Failed to load settings:', e);
            }
        };
        loadSettings();
        
        // Listen for storage events to sync across tabs
        const handleStorageChange = (e: StorageEvent) => {
            if (e.key === 'youtube-overlay-state' && e.newValue) {
                try {
                    const parsed = JSON.parse(e.newValue);
                    if (parsed.isActive) {
                        setIsOverlayActive(true);
                        setOverlayPosition(parsed.position || overlayPosition);
                        setOverlaySize(parsed.size || overlaySize);
                        setIsMinimized(parsed.isMinimized || false);
                    } else {
                        setIsOverlayActive(false);
                    }
                } catch (err) {
                    console.warn('[YouTube Overlay] Failed to parse storage event:', err);
                }
            }
        };
        
        window.addEventListener('storage', handleStorageChange);
        return () => window.removeEventListener('storage', handleStorageChange);
    }, []);
    
    // Listen for custom events to show/hide overlay
    useEffect(() => {
        const handleOverlayToggle = (e: CustomEvent) => {
            setIsOverlayActive(e.detail.isActive);
        };
        
        window.addEventListener('youtube-overlay-toggle', handleOverlayToggle as EventListener);
        return () => window.removeEventListener('youtube-overlay-toggle', handleOverlayToggle as EventListener);
    }, []);
    
    // Save overlay state to localStorage
    useEffect(() => {
        try {
            localStorage.setItem('youtube-overlay-state', JSON.stringify({
                isActive: isOverlayActive,
                position: overlayPosition,
                size: overlaySize,
                isMinimized: isMinimized,
            }));
        } catch (e) {
            console.warn('[YouTube Overlay] Failed to save state:', e);
        }
    }, [isOverlayActive, overlayPosition, overlaySize, isMinimized]);
    
    // Drag handlers
    const handleDragStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
        if (!overlayRef.current || !dragHandleRef.current) return;
        const target = e.target as Node;
        if (!dragHandleRef.current.contains(target)) return;
        
        e.preventDefault();
        e.stopPropagation();
        
        setIsDragging(true);
        const rect = overlayRef.current.getBoundingClientRect();
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        
        setDragOffset({
            x: clientX - rect.left,
            y: clientY - rect.top
        });
    }, []);
    
    const handleDragMove = useCallback((e: MouseEvent | TouchEvent) => {
        if (!isDragging) return;
        e.preventDefault();
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        
        const newX = clientX - dragOffset.x;
        const newY = clientY - dragOffset.y;
        const maxX = window.innerWidth - overlaySize.width;
        const maxY = window.innerHeight - (isMinimized ? 40 : overlaySize.height);
        
        setOverlayPosition({
            x: Math.max(0, Math.min(newX, maxX)),
            y: Math.max(0, Math.min(newY, maxY))
        });
    }, [isDragging, dragOffset, overlaySize, isMinimized]);
    
    const handleDragEnd = useCallback(() => {
        setIsDragging(false);
    }, []);
    
    // Resize handlers
    const handleResizeStart = useCallback((e: React.MouseEvent | React.TouchEvent) => {
        if (!overlayRef.current || !resizeHandleRef.current) return;
        const target = e.target as Node;
        if (!resizeHandleRef.current.contains(target)) return;
        
        e.preventDefault();
        e.stopPropagation();
        
        setIsResizing(true);
        const rect = overlayRef.current.getBoundingClientRect();
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        
        setResizeStart({
            x: clientX,
            y: clientY,
            width: rect.width,
            height: rect.height
        });
    }, []);
    
    const handleResizeMove = useCallback((e: MouseEvent | TouchEvent) => {
        if (!isResizing) return;
        e.preventDefault();
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        
        const deltaX = clientX - resizeStart.x;
        const deltaY = clientY - resizeStart.y;
        const minWidth = 200;
        const minHeight = 112;
        const maxWidth = window.innerWidth - overlayPosition.x;
        const maxHeight = window.innerHeight - overlayPosition.y;
        
        const newWidth = Math.max(minWidth, Math.min(resizeStart.width + deltaX, maxWidth));
        const newHeight = Math.max(minHeight, Math.min(resizeStart.height + deltaY, maxHeight));
        const aspectRatio = 16 / 9;
        const widthBasedHeight = newWidth / aspectRatio;
        const heightBasedWidth = newHeight * aspectRatio;
        
        if (widthBasedHeight <= newHeight) {
            setOverlaySize({ width: newWidth, height: widthBasedHeight });
        } else {
            setOverlaySize({ width: heightBasedWidth, height: newHeight });
        }
    }, [isResizing, resizeStart, overlayPosition]);
    
    const handleResizeEnd = useCallback(() => {
        setIsResizing(false);
    }, []);
    
    // Pinch-to-zoom handlers
    const getTouchDistance = (touch1: Touch, touch2: Touch): number => {
        const dx = touch2.clientX - touch1.clientX;
        const dy = touch2.clientY - touch1.clientY;
        return Math.sqrt(dx * dx + dy * dy);
    };
    
    const handlePinchStart = useCallback((e: React.TouchEvent) => {
        if (!overlayRef.current || e.touches.length !== 2) return;
        e.preventDefault();
        e.stopPropagation();
        
        setIsPinching(true);
        const distance = getTouchDistance(e.touches[0], e.touches[1]);
        setPinchStart({
            distance,
            width: overlaySize.width,
            height: overlaySize.height
        });
    }, [overlaySize]);
    
    const handlePinchMove = useCallback((e: TouchEvent) => {
        if (!isPinching || e.touches.length !== 2) return;
        e.preventDefault();
        
        const currentDistance = getTouchDistance(e.touches[0], e.touches[1]);
        const scale = currentDistance / pinchStart.distance;
        
        const minWidth = 200;
        const minHeight = 112;
        const maxWidth = window.innerWidth - overlayPosition.x;
        const maxHeight = window.innerHeight - overlayPosition.y;
        
        const newWidth = Math.max(minWidth, Math.min(pinchStart.width * scale, maxWidth));
        const newHeight = Math.max(minHeight, Math.min(pinchStart.height * scale, maxHeight));
        const aspectRatio = 16 / 9;
        const widthBasedHeight = newWidth / aspectRatio;
        const heightBasedWidth = newHeight * aspectRatio;
        
        if (widthBasedHeight <= newHeight) {
            setOverlaySize({ width: newWidth, height: widthBasedHeight });
        } else {
            setOverlaySize({ width: heightBasedWidth, height: newHeight });
        }
    }, [isPinching, pinchStart, overlayPosition]);
    
    const handlePinchEnd = useCallback(() => {
        setIsPinching(false);
    }, []);
    
    // Event listeners
    useEffect(() => {
        if (isDragging || isResizing || isPinching) {
            const handleMove = (e: MouseEvent | TouchEvent) => {
                if (isDragging) {
                    handleDragMove(e);
                } else if (isResizing) {
                    handleResizeMove(e);
                } else if (isPinching && 'touches' in e && e.touches.length === 2) {
                    handlePinchMove(e);
                }
            };
            
            const handleEnd = () => {
                if (isDragging) handleDragEnd();
                else if (isResizing) handleResizeEnd();
                else if (isPinching) handlePinchEnd();
            };
            
            document.addEventListener('mousemove', handleMove);
            document.addEventListener('touchmove', handleMove, { passive: false });
            document.addEventListener('mouseup', handleEnd);
            document.addEventListener('touchend', handleEnd);
            document.addEventListener('touchcancel', handleEnd);
            
            return () => {
                document.removeEventListener('mousemove', handleMove);
                document.removeEventListener('touchmove', handleMove);
                document.removeEventListener('mouseup', handleEnd);
                document.removeEventListener('touchend', handleEnd);
                document.removeEventListener('touchcancel', handleEnd);
            };
        }
    }, [isDragging, isResizing, isPinching, handleDragMove, handleResizeMove, handlePinchMove, handleDragEnd, handleResizeEnd, handlePinchEnd]);
    
    // Window resize handler
    useEffect(() => {
        const handleResize = () => {
            if (isOverlayActive && overlayRef.current) {
                const maxX = window.innerWidth - overlaySize.width;
                const maxY = window.innerHeight - (isMinimized ? 40 : overlaySize.height);
                setOverlayPosition(prev => ({
                    x: Math.max(0, Math.min(prev.x, maxX)),
                    y: Math.max(0, Math.min(prev.y, maxY))
                }));
            }
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [isOverlayActive, overlaySize, isMinimized]);
    
    if (!isOverlayActive || !youtubeUrl) return null;
    
    const videoId = getYouTubeVideoId(youtubeUrl);
    if (!videoId) return null;
    
    const overlayContent = (
        <div
            ref={overlayRef}
            className={`youtube-overlay ${isMinimized ? 'minimized' : ''} ${isDragging ? 'dragging' : ''} ${isResizing ? 'resizing' : ''} ${isPinching ? 'pinching' : ''}`}
            style={{
                position: 'fixed',
                left: `${overlayPosition.x}px`,
                top: `${overlayPosition.y}px`,
                width: `${overlaySize.width}px`,
                height: isMinimized ? '40px' : `${overlaySize.height}px`,
                zIndex: 99999,
                pointerEvents: 'auto',
                userSelect: 'none',
                touchAction: 'none'
            }}
        >
            <div
                ref={dragHandleRef}
                className='youtube-overlay-header'
                onMouseDown={handleDragStart}
                onTouchStart={handleDragStart}
            >
                <Text size='sm' weight='bold' className='overlay-title'>
                    {localize('YouTube Live Stream')}
                </Text>
                <div className='overlay-controls'>
                    <button
                        className='overlay-control-btn'
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsMinimized(!isMinimized);
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onTouchStart={(e) => e.stopPropagation()}
                        title={isMinimized ? localize('Maximize') : localize('Minimize')}
                    >
                        {isMinimized ? '⬆️' : '⬇️'}
                    </button>
                    <button
                        className='overlay-control-btn'
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsOverlayActive(false);
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onTouchStart={(e) => e.stopPropagation()}
                        title={localize('Close')}
                    >
                        ✕
                    </button>
                </div>
            </div>
            {!isMinimized && (
                <>
                    <div 
                        className='youtube-overlay-content'
                        onTouchStart={handlePinchStart}
                    >
                        <iframe
                            src={`https://www.youtube.com/embed/${videoId}?autoplay=1&mute=0`}
                            title='YouTube Live Stream Overlay'
                            allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                            allowFullScreen
                            className='overlay-iframe'
                        />
                    </div>
                    <div
                        ref={resizeHandleRef}
                        className='youtube-overlay-resize-handle'
                        onMouseDown={handleResizeStart}
                        onTouchStart={(e) => {
                            if (e.touches.length === 1) {
                                handleResizeStart(e);
                            }
                        }}
                        title={localize('Resize')}
                    >
                        <div className='resize-handle-icon'>↘</div>
                    </div>
                </>
            )}
        </div>
    );
    
    return typeof document !== 'undefined' ? createPortal(overlayContent, document.body) : null;
};

export default YouTubeOverlay;
