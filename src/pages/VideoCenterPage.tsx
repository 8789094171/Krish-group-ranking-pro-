import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Film,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

interface VideoItem {
  id: number;
  title: string;
  description: string;
  category: string;
  sourceType: 'upload' | 'url' | string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number;
  visibility: string;
  playCount: number;
  streamUrl: string;
  thumbnailUrl: string | null;
  canManage: boolean;
  createdAt: string;
}

interface VideoQueueEntry {
  id: number;
  groupId: number;
  groupTitle: string;
  telegramChatId: string;
  videoId: number | null;
  title: string;
  sourceType: string;
  sourceRef: string;
  durationSeconds: number;
  position: number;
  requestedByName: string | null;
  status: string;
  createdAt: string;
}

interface ManagedGroupOption {
  id: number;
  title: string;
  telegramChatId: string;
}

interface VideoCenterPageProps {
  onNavigateAuth: () => void;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return 'External Stream';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const str = typeof reader.result === 'string' ? reader.result : '';
      const idx = str.indexOf(',');
      resolve(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.onerror = () => reject(new Error('Failed to read selected video file.'));
    reader.readAsDataURL(file);
  });
}

function probeVideoDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const vid = document.createElement('video');
    vid.preload = 'metadata';
    const done = (dur: number) => {
      vid.src = '';
      URL.revokeObjectURL(url);
      resolve(dur);
    };
    vid.onloadedmetadata = () => {
      done(Number.isFinite(vid.duration) ? Math.round(vid.duration) : 0);
    };
    vid.onerror = () => done(0);
    vid.src = url;
  });
}

export const VideoCenterPage: React.FC<VideoCenterPageProps> = ({ onNavigateAuth }) => {
  const { user, getIdToken } = useAuth();
  const [tab, setTab] = useState<'library' | 'queue' | 'upload'>('library');
  const [videos, setVideos] = useState<VideoItem[]>([]);
  const [queue, setQueue] = useState<VideoQueueEntry[]>([]);
  const [groups, setGroups] = useState<ManagedGroupOption[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Real HTML5 Video Player state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [activeVideo, setActiveVideo] = useState<VideoItem | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const recordedPlayIdRef = useRef<number | null>(null);

  // Upload form
  const [uploadMode, setUploadMode] = useState<'upload' | 'url'>('upload');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('General');
  const [externalUrl, setExternalUrl] = useState('');
  const [videoFile, setVideoFile] = useState<File | null>(null);

  const loadVideos = useCallback(async () => {
    setLoading(true);
    try {
      const token = user ? await getIdToken() : null;
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<{
        videos: VideoItem[];
        queue: VideoQueueEntry[];
        groups: ManagedGroupOption[];
      }>(`/api/videos?${params.toString()}`, { token });
      setVideos(res.videos || []);
      setQueue(res.queue || []);
      setGroups(res.groups || []);
      if (res.groups?.length && !selectedGroupId) {
        setSelectedGroupId(res.groups[0].id);
      }
      if (!activeVideo && res.videos?.length) {
        setActiveVideo(res.videos[0]);
      }
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Video Center.',
      });
    } finally {
      setLoading(false);
    }
  }, [user, getIdToken, search, selectedGroupId, activeVideo]);

  useEffect(() => {
    loadVideos();
  }, [loadVideos]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : volume;
      videoRef.current.playbackRate = playbackRate;
    }
  }, [volume, isMuted, playbackRate]);

  const selectAndPlayVideo = async (item: VideoItem) => {
    setVideoError(null);
    setActiveVideo(item);
    setCurrentTime(0);
    setDuration(item.durationSeconds || 0);
    recordedPlayIdRef.current = null;
    setTab('library');
    setTimeout(async () => {
      const el = videoRef.current;
      if (!el) return;
      try {
        await el.play();
        setIsPlaying(true);
        if (recordedPlayIdRef.current !== item.id) {
          recordedPlayIdRef.current = item.id;
          const token = user ? await getIdToken() : null;
          apiRequest(`/api/videos/${item.id}/play-event`, { method: 'POST', token }).catch(
            () => {}
          );
        }
      } catch {
        setIsPlaying(false);
        setVideoError('Click play on the video player or verify the video stream codec.');
      }
    }, 60);
  };

  const togglePlayPause = async () => {
    const el = videoRef.current;
    if (!el || !activeVideo) return;
    if (el.paused) {
      try {
        await el.play();
        setIsPlaying(true);
        setVideoError(null);
      } catch {
        setIsPlaying(false);
        setVideoError('Unable to decode or play this video source.');
      }
    } else {
      el.pause();
      setIsPlaying(false);
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageRef.current) {
        await stageRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!title.trim()) {
      setNotice({ type: 'error', text: 'Enter a video title.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      let videoBase64: string | undefined;
      let mimeType: string | undefined;
      let durationSeconds = 0;

      if (uploadMode === 'upload') {
        if (!videoFile) {
          setNotice({ type: 'error', text: 'Select an MP4 or WebM video file.' });
          setBusy(false);
          return;
        }
        if (videoFile.size > 30 * 1024 * 1024) {
          setNotice({ type: 'error', text: 'Video file exceeds the 30 MB direct upload limit.' });
          setBusy(false);
          return;
        }
        [videoBase64, durationSeconds] = await Promise.all([
          readFileAsBase64(videoFile),
          probeVideoDuration(videoFile),
        ]);
        mimeType = videoFile.type || 'video/mp4';
      } else if (!externalUrl.trim().startsWith('https://')) {
        setNotice({ type: 'error', text: 'Stream URL must start with https://' });
        setBusy(false);
        return;
      }

      const token = await getIdToken();
      const res = await apiRequest<{ video: VideoItem }>('/api/videos/upload', {
        method: 'POST',
        token,
        body: {
          title: title.trim(),
          description: description.trim(),
          category: category.trim() || 'General',
          sourceType: uploadMode,
          externalUrl: uploadMode === 'url' ? externalUrl.trim() : undefined,
          videoBase64,
          mimeType,
          durationSeconds,
        },
      });
      setTitle('');
      setDescription('');
      setExternalUrl('');
      setVideoFile(null);
      setNotice({ type: 'success', text: `Added "${res.video.title}" to Video Center.` });
      setActiveVideo(res.video);
      setTab('library');
      await loadVideos();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Video upload failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleQueueToGroup = async (item: VideoItem) => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!selectedGroupId) {
      setNotice({ type: 'error', text: 'Select a Telegram group first.' });
      return;
    }
    setBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/videos/queue/${selectedGroupId}`, {
        method: 'POST',
        token,
        body: { videoId: item.id },
      });
      setNotice({ type: 'success', text: `Queued "${item.title}" for group playback.` });
      await loadVideos();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to queue video.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteVideo = async (item: VideoItem) => {
    if (!user) return;
    setBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/videos/${item.id}`, { method: 'DELETE', token });
      if (activeVideo?.id === item.id) {
        setActiveVideo(null);
        setIsPlaying(false);
      }
      setNotice({ type: 'success', text: `Deleted "${item.title}".` });
      await loadVideos();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to delete video.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStopGroupQueue = async (groupId: number) => {
    if (!user) return;
    setBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/videos/queue/${groupId}/stop`, { method: 'POST', token });
      setNotice({ type: 'success', text: 'Cleared active group video queue.' });
      await loadVideos();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to stop queue.',
      });
    } finally {
      setBusy(false);
    }
  };

  const progressPct = useMemo(
    () => (duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0),
    [currentTime, duration]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-bold tracking-[0.2em] text-sky-400 uppercase">
              KRISH GROUP RANKING PRO · VIDEO ENGINE
            </p>
            <h1 className="ultra-gradient-text mt-1 font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Video Center &amp; Telegram Video Queue
            </h1>
            <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-zinc-400">
              Interactive HTML5 video player with real seek, volume, speed &amp; fullscreen controls plus Telegram bot commands <code className="text-sky-300">/vplay</code>, <code className="text-sky-300">/vsearch</code>, <code className="text-sky-300">/vinfo</code>, <code className="text-sky-300">/vqueue</code>, <code className="text-sky-300">/vstop</code>.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={loadVideos}
              disabled={loading}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-sky-400' : 'text-amber-300'}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              className="glass-btn-neon-blue inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Video
            </button>
          </div>
        </div>
      </section>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs ${
            notice.type === 'success'
              ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              : 'border-rose-400/35 bg-rose-500/15 text-rose-200'
          }`}
        >
          {notice.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Real Interactive HTML5 Video Player Stage */}
      <section ref={stageRef} className="glass-panel overflow-hidden rounded-3xl p-4 sm:p-6">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.9fr)]">
          <div className="space-y-3">
            <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-sky-400/25 bg-black">
              {activeVideo ? (
                <video
                  ref={videoRef}
                  src={activeVideo.streamUrl}
                  playsInline
                  preload="metadata"
                  onPlay={() => {
                    setIsPlaying(true);
                    setVideoError(null);
                  }}
                  onPause={() => setIsPlaying(false)}
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                  onLoadedMetadata={(e) => {
                    if (Number.isFinite(e.currentTarget.duration)) {
                      setDuration(e.currentTarget.duration);
                    }
                  }}
                  onError={() => {
                    setIsPlaying(false);
                    setVideoError('Video failed to load or uses an unsupported codec in this browser.');
                  }}
                  onClick={togglePlayPause}
                  className="h-full w-full cursor-pointer object-contain"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center p-6 text-center text-zinc-500">
                  <Film className="h-10 w-10 text-sky-400/50" />
                  <p className="mt-2 text-xs font-semibold text-zinc-300">
                    No video selected yet
                  </p>
                  <p className="mt-1 text-[11px]">
                    Upload an MP4/WebM video or register an authorized HTTPS video stream URL.
                  </p>
                </div>
              )}
            </div>

            {videoError && (
              <p className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {videoError}
              </p>
            )}

            {/* Custom Progress & Transport Controls */}
            <div className="space-y-2 rounded-2xl border border-white/10 bg-black/50 p-3.5">
              <input
                type="range"
                min={0}
                max={duration > 0 ? duration : 100}
                step={0.25}
                value={Math.min(currentTime, duration > 0 ? duration : 100)}
                disabled={!activeVideo}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (videoRef.current) videoRef.current.currentTime = val;
                  setCurrentTime(val);
                }}
                aria-label="Seek video position"
                className="h-2 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-sky-400 disabled:opacity-40"
                style={{
                  background: `linear-gradient(to right, #38bdf8 ${progressPct}%, #a855f7 ${Math.min(100, progressPct + 6)}%, rgba(255,255,255,0.14) ${Math.min(100, progressPct + 6)}%)`,
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    disabled={!activeVideo}
                    className="glass-btn-neon-blue flex h-10 w-10 items-center justify-center rounded-xl disabled:opacity-40"
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-200 hover:bg-white/10"
                    aria-label={isMuted ? 'Unmute' : 'Mute'}
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="h-4 w-4 text-rose-400" />
                    ) : (
                      <Volume2 className="h-4 w-4 text-sky-400" />
                    )}
                  </button>

                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => {
                      setVolume(Number(e.target.value));
                      setIsMuted(false);
                    }}
                    aria-label="Video volume"
                    className="hidden h-1.5 w-20 cursor-pointer accent-sky-400 sm:block"
                  />

                  <span className="font-mono text-[11px] text-zinc-300 tabular-nums">
                    {formatDuration(currentTime)} / {formatDuration(duration)}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={playbackRate}
                    onChange={(e) => setPlaybackRate(Number(e.target.value))}
                    aria-label="Playback speed"
                    className="glass-input rounded-lg px-2 py-1 font-mono text-[11px]"
                  >
                    {[0.75, 1, 1.25, 1.5, 2].map((r) => (
                      <option key={r} value={r}>
                        {r}x
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    disabled={!activeVideo}
                    className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-zinc-200 hover:border-sky-400/50 hover:text-sky-300 disabled:opacity-40"
                    aria-label="Toggle fullscreen"
                  >
                    {isFullscreen ? (
                      <Minimize2 className="h-4 w-4" />
                    ) : (
                      <Maximize2 className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Video Metadata & Telegram Queue Action */}
          <div className="flex flex-col justify-between space-y-4 rounded-2xl border border-purple-500/20 bg-black/40 p-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-sky-300 uppercase">
                  {activeVideo?.category || 'Standby'}
                </span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {activeVideo ? `${activeVideo.playCount} plays` : '0 plays'}
                </span>
              </div>

              <h2 className="font-display text-lg font-bold text-white">
                {activeVideo ? activeVideo.title : 'Select a video from the library'}
              </h2>
              <p className="text-xs leading-relaxed text-zinc-400">
                {activeVideo?.description ||
                  'Authorized community video streams, announcements, and uploaded MP4/WebM clips.'}
              </p>

              {activeVideo && (
                <div className="grid grid-cols-2 gap-2 pt-2 font-mono text-[11px]">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-zinc-500">FORMAT</p>
                    <p className="mt-0.5 truncate text-white">{activeVideo.mimeType}</p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-zinc-500">SIZE</p>
                    <p className="mt-0.5 text-white">{formatSize(activeVideo.fileSizeBytes)}</p>
                  </div>
                </div>
              )}
            </div>

            {activeVideo && groups.length > 0 && (
              <div className="space-y-2 border-t border-white/10 pt-4">
                <label className="block font-mono text-[10px] font-semibold text-zinc-400 uppercase">
                  Queue to Telegram Group (/vplay)
                </label>
                <div className="flex gap-2">
                  <select
                    value={selectedGroupId ?? ''}
                    onChange={(e) => setSelectedGroupId(Number(e.target.value))}
                    className="glass-input min-w-0 flex-1 rounded-xl px-3 py-2 text-xs"
                  >
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleQueueToGroup(activeVideo)}
                    className="glass-btn-primary shrink-0 rounded-xl px-3.5 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    Queue
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-1.5">
        {(
          [
            { id: 'library', label: `Video Library (${videos.length})`, icon: Film },
            { id: 'queue', label: `Group Video Queue (${queue.length})`, icon: Radio },
            { id: 'upload', label: 'Upload / Add Stream URL', icon: Upload },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all ${
                active
                  ? 'glass-btn-neon-blue'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'library' && (
        <section className="glass-panel rounded-3xl p-6 space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search videos by title or category..."
              className="glass-input w-full rounded-xl py-2.5 pr-4 pl-10 text-xs"
            />
          </div>

          {videos.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/15 p-10 text-center text-xs text-zinc-400">
              No videos in library yet. Click &ldquo;Add Video&rdquo; to upload an MP4/WebM file or add an HTTPS stream URL.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {videos.map((v) => {
                const isSelected = activeVideo?.id === v.id;
                return (
                  <div
                    key={v.id}
                    className={`glass-card-3d flex flex-col justify-between rounded-2xl p-4 ${
                      isSelected ? 'border-sky-400/60 shadow-[0_0_24px_-6px_rgba(56,189,248,0.45)]' : ''
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="rounded-md border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 uppercase">
                          {v.category}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-400">
                          {formatDuration(v.durationSeconds)}
                        </span>
                      </div>
                      <h3 className="mt-2.5 truncate font-display text-sm font-bold text-white">
                        {v.title}
                      </h3>
                      <p className="mt-1 line-clamp-2 text-xs text-zinc-400">
                        {v.description || formatSize(v.fileSizeBytes)}
                      </p>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/10 pt-3">
                      <button
                        type="button"
                        onClick={() => selectAndPlayVideo(v)}
                        className="glass-btn-neon-blue inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Watch
                      </button>
                      <div className="flex items-center gap-1.5">
                        {groups.length > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleQueueToGroup(v)}
                            className="glass-btn-secondary rounded-xl px-2.5 py-1.5 text-[11px] font-semibold"
                          >
                            Queue
                          </button>
                        )}
                        {v.canManage && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleDeleteVideo(v)}
                            aria-label="Delete video"
                            className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === 'queue' && (
        <section className="glass-panel rounded-3xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-white">
                Telegram Group Video Queues
              </h2>
              <p className="text-xs text-zinc-400">
                Tracks items queued via <code className="text-sky-300">/vplay</code> in Telegram groups or the dashboard.
              </p>
            </div>
            {selectedGroupId && queue.some((q) => q.groupId === selectedGroupId) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStopGroupQueue(selectedGroupId)}
                className="rounded-xl border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/25"
              >
                Clear Selected Group Queue
              </button>
            )}
          </div>

          {queue.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-xs text-zinc-400">
              No active group video queue entries. Use <code className="text-sky-300">/vplay &lt;title or https url&gt;</code> in Telegram or queue a video above.
            </p>
          ) : (
            <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
              {queue.map((q) => (
                <div key={q.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-white">
                      #{q.position} · {q.title}
                    </p>
                    <p className="truncate text-[11px] text-zinc-400">
                      Group: {q.groupTitle} · Requested by {q.requestedByName || 'Member'} · Status:{' '}
                      <span className="text-amber-300">{q.status}</span>
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-sky-300">
                    {formatDuration(q.durationSeconds)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'upload' && (
        <section className="glass-panel rounded-3xl p-6">
          <h2 className="font-display text-lg font-bold text-white">Add Authorized Video</h2>
          <p className="mt-1 text-xs text-zinc-400">
            Upload an MP4/WebM file (up to 30 MB) or attach an authorized direct HTTPS video URL.
          </p>

          <form onSubmit={handleUploadSubmit} className="mt-5 space-y-4">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setUploadMode('upload')}
                className={`rounded-xl px-4 py-2 text-xs font-semibold ${
                  uploadMode === 'upload' ? 'glass-btn-neon-blue' : 'glass-btn-secondary'
                }`}
              >
                Upload MP4 / WebM
              </button>
              <button
                type="button"
                onClick={() => setUploadMode('url')}
                className={`rounded-xl px-4 py-2 text-xs font-semibold ${
                  uploadMode === 'url' ? 'glass-btn-neon-blue' : 'glass-btn-secondary'
                }`}
              >
                External HTTPS URL
              </button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300">Title</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Community Highlights 2026"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300">Category</label>
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Highlights, Tutorial, Event..."
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-zinc-300">Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                placeholder="Optional video notes..."
                className="glass-input w-full rounded-xl px-3.5 py-2 text-xs"
              />
            </div>

            {uploadMode === 'upload' ? (
              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300">
                  Video File (MP4 / WebM / MOV, max 30 MB)
                </label>
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime"
                  onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                  className="glass-input w-full rounded-xl p-2.5 text-xs"
                />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-semibold text-zinc-300">
                  Direct HTTPS Video URL
                </label>
                <input
                  type="url"
                  value={externalUrl}
                  onChange={(e) => setExternalUrl(e.target.value)}
                  placeholder="https://cdn.example.com/video.mp4"
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-xs"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="glass-btn-primary inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              {busy ? 'Uploading & Saving…' : 'Save to Video Center'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
};
