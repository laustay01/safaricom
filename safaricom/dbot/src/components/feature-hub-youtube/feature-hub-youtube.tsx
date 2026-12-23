import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import './feature-hub-youtube.scss';

type TFeatureHubYouTubeProps = {
    is_visible?: boolean;
};

type TYouTubeVideo = {
    id?: string;
    contentDetails?: { videoId?: string };
    snippet: {
        title: string;
        publishedAt: string;
        resourceId?: { videoId?: string };
        thumbnails?: {
            medium?: { url: string };
            default?: { url: string };
        };
    };
};

const CHANNEL_ID = 'UC5vnaLZBcaENYMBe2rwA7zQ';
const UPLOADS_PLAYLIST_ID = 'UU5vnaLZBcaENYMBe2rwA7zQ';

const getApiKey = () => {
    const envKey = process.env.YOUTUBE_API_KEY;
    if (envKey && envKey !== 'undefined' && envKey !== 'null') {
        return envKey;
    }

    // Optional local override for quick testing
    if (typeof window !== 'undefined') {
        const fromStorage = localStorage.getItem('youtube_api_key');
        if (fromStorage) return fromStorage;
    }
    return 'YOUR_API_KEY';
};

const FeatureHubYouTube: React.FC<TFeatureHubYouTubeProps> = ({ is_visible = true }) => {
    const [is_open, setIsOpen] = useState(false);
    const [is_loading, setIsLoading] = useState(false);
    const [error, setError] = useState('');
    const [videos, setVideos] = useState<TYouTubeVideo[]>([]);
    const [selectedVideoId, setSelectedVideoId] = useState('');

    useEffect(() => {
        if (!is_visible) {
            setIsOpen(false);
        }
    }, [is_visible]);

    const apiUrl = useMemo(() => {
        const key = getApiKey();
        return `https://www.googleapis.com/youtube/v3/playlistItems?key=${encodeURIComponent(
            key
        )}&playlistId=${UPLOADS_PLAYLIST_ID}&part=snippet,contentDetails&maxResults=50`;
    }, []);

    const loadVideos = async () => {
        setIsLoading(true);
        setError('');
        try {
            if (apiUrl.includes('YOUR_API_KEY')) {
                setError('YouTube API key is missing. Set YOUTUBE_API_KEY in environment config.');
                setVideos([]);
                return;
            }

            const response = await fetch(apiUrl);
            const data = await response.json().catch(() => ({}));

            if (!response.ok) {
                const message = data?.error?.message || `Failed to fetch videos (${response.status})`;
                setError(message);
                setVideos([]);
                return;
            }

            const fetched = Array.isArray(data?.items) ? (data.items as TYouTubeVideo[]) : [];
            const onlyVideos = fetched.filter(v => v?.contentDetails?.videoId || v?.snippet?.resourceId?.videoId);
            setVideos(onlyVideos);
            const firstVideoId = onlyVideos[0]?.contentDetails?.videoId || onlyVideos[0]?.snippet?.resourceId?.videoId || '';
            setSelectedVideoId(firstVideoId);
        } catch {
            setError('Failed to fetch videos. Check internet/API key.');
            setVideos([]);
        } finally {
            setIsLoading(false);
        }
    };

    const openPopup = async () => {
        setIsOpen(true);
        if (!videos.length) {
            await loadVideos();
        }
    };

    const popup = is_open
        ? createPortal(
              <div className='feature-hub-youtube__overlay' onClick={() => setIsOpen(false)}>
                  <div className='feature-hub-youtube__popup' onClick={e => e.stopPropagation()}>
                      <div className='feature-hub-youtube__header'>
                          <h3>Channel Videos</h3>
                          <button type='button' onClick={() => setIsOpen(false)}>
                              ✕
                          </button>
                      </div>

                      <div className='feature-hub-youtube__body'>
                          <div className='feature-hub-youtube__player'>
                              {selectedVideoId ? (
                                  <iframe
                                      src={`https://www.youtube.com/embed/${selectedVideoId}`}
                                      title='Selected YouTube video'
                                      allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                                      allowFullScreen
                                  />
                              ) : (
                                  <div className='feature-hub-youtube__empty'>No video selected</div>
                              )}
                          </div>

                          <div className='feature-hub-youtube__list'>
                              {is_loading && <div className='feature-hub-youtube__empty'>Loading videos...</div>}
                              {!is_loading && error && <div className='feature-hub-youtube__error'>{error}</div>}
                              {!is_loading &&
                                  !error &&
                                  videos.map(video => {
                                      const id = video.contentDetails?.videoId || video.snippet?.resourceId?.videoId || '';
                                      const thumb = video.snippet.thumbnails?.medium?.url || video.snippet.thumbnails?.default?.url || '';
                                      return (
                                          <button
                                              key={id}
                                              type='button'
                                              className={`feature-hub-youtube__item ${
                                                  selectedVideoId === id ? 'feature-hub-youtube__item--active' : ''
                                              }`}
                                              onClick={() => setSelectedVideoId(id)}
                                          >
                                              {thumb ? <img src={thumb} alt={video.snippet.title} /> : <div />}
                                              <span>{video.snippet.title}</span>
                                          </button>
                                      );
                                  })}
                          </div>
                      </div>
                  </div>
              </div>,
              document.body
          )
        : null;

    return (
        <>
            {is_visible && (
                <button
                    type='button'
                    className='feature-hub-youtube__icon'
                    onClick={openPopup}
                    aria-label='YouTube Videos'
                    title='YouTube Videos'
                >
                    <svg width='24' height='24' viewBox='0 0 24 24' fill='none' xmlns='http://www.w3.org/2000/svg'>
                        <path
                            d='M23.5 6.2C23.2 5.1 22.3 4.2 21.2 3.9C19.2 3.3 12 3.3 12 3.3C12 3.3 4.8 3.3 2.8 3.9C1.7 4.2 0.8 5.1 0.5 6.2C0 8.2 0 12 0 12C0 12 0 15.8 0.5 17.8C0.8 18.9 1.7 19.8 2.8 20.1C4.8 20.7 12 20.7 12 20.7C12 20.7 19.2 20.7 21.2 20.1C22.3 19.8 23.2 18.9 23.5 17.8C24 15.8 24 12 24 12C24 12 24 8.2 23.5 6.2Z'
                            fill='#FF0000'
                        />
                        <path d='M9.6 15.3L15.8 12L9.6 8.7V15.3Z' fill='white' />
                    </svg>
                </button>
            )}
            {popup}
        </>
    );
};

export default FeatureHubYouTube;

