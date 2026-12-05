import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Clock,
  Disc3,
  Edit3,
  FolderPlus,
  HardDrive,
  Headphones,
  ListMusic,
  Lock,
  LogIn,
  Music,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  Search,
  Send,
  Server,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';

const HERO_SOUNDSTAGE_IMG = '/src/assets/images/music_hero_soundstage_1795777687981.jpg';
const DEFAULT_TRACK_COVER = '/src/assets/images/music_cover_crimson_vinyl_1795777686782.jpg';
const DEFAULT_PLAYLIST_COVER = '/src/assets/images/music_cover_studio_acoustics_1795777690405.jpg';

interface MusicTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  category: string;
  sourceType: 'upload' | 'url' | string;
  storageBackend: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number;
  visibility: 'public' | 'private' | string;
  copyrightConfirmed: boolean;
  ownerUid: string | null;
  playCount: number;
  streamUrl: string;
  coverUrl: string | null;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
}

interface MusicPlaylist {
  id: number;
  name: string;
  description: string | null;
  isPublic: boolean;
  ownerUid: string;
  canManage: boolean;
  createdAt: string;
  updatedAt: string;
  tracks: MusicTrack[];
}

interface VoiceWorkerErrorEntry {
  timestamp: string;
  event: string;
  chatId: string | null;
  message: string;
}

interface VoiceWorkerHealth {
  configured: boolean;
  reachable: boolean;
  ready: boolean;
  assistantAuthorized: boolean;
  assistantUsername: string | null;
  ffmpegAvailable: boolean;
  workerStatus: 'connected' | 'pending_authorization' | 'unreachable' | 'not_configured' | 'error';
  engine: string;
  workerUrlConfigured: boolean;
  workerSecretConfigured: boolean;
  mtprotoCredentialsConfigured: boolean;
  activeChats: number;
  uptimeSeconds: number;
  reason: string;
  recentErrors: VoiceWorkerErrorEntry[];
  deploymentStates: {
    musicBackend: 'Implemented' | 'Deployed' | 'Connected' | 'Pending';
    voiceWorkerCode: 'Implemented' | 'Deployed' | 'Connected' | 'Pending';
    voiceWorkerService: 'Implemented' | 'Deployed' | 'Connected' | 'Pending';
    assistantAuthorization: 'Implemented' | 'Deployed' | 'Connected' | 'Pending';
    liveVoiceStreaming: 'Implemented' | 'Deployed' | 'Connected' | 'Pending';
  };
  checkedAt: string;
}

interface TelegramBotStatus {
  connected: boolean;
  status: string;
  username: string | null;
  firstName: string | null;
  webhookConnected: boolean;
  pollerActive: boolean;
  reason: string;
  checkedAt: string;
}

interface VoiceSessionSummary {
  id: number;
  groupId: number;
  groupTitle?: string;
  telegramChatId: string;
  status: string;
  currentTrackId: number | null;
  currentTitle: string | null;
  currentArtist: string | null;
  currentDurationSeconds: number;
  volume: number;
  isMuted: boolean;
  isShuffled: boolean;
  loopMode: string;
  startedByName: string | null;
  lastError: string | null;
  updatedAt: string;
}

interface MusicQueueItem {
  id: number;
  position: number;
  title: string;
  artist: string;
  durationSeconds: number;
  requestedByName: string | null;
  status: string;
}

interface MusicGroupSettings {
  id: number;
  groupId: number;
  musicEnabled: boolean;
  adminsOnlyControl: boolean;
  allowExternalUrls: boolean;
  defaultVolume: number;
  maxVolume: number;
  maxQueueSize: number;
  autoLeaveMinutes: number;
}

interface AuthorizedVoiceGroup {
  groupId: number;
  title: string;
  username: string | null;
  telegramChatId: string;
  memberCount?: number;
  settings: MusicGroupSettings;
  session: VoiceSessionSummary | null;
  queue: MusicQueueItem[];
}

interface ConnectedGroupSummary {
  groupId: number;
  title: string;
  username: string | null;
  memberCount: number;
  category: string;
}

interface PlaybackHistoryItem {
  id: number;
  trackId: number | null;
  trackTitle: string;
  trackArtist: string;
  sessionSource: string;
  groupId: number | null;
  userUid: string | null;
  durationSeconds: number;
  playedAt: string;
}

interface MusicLogItem {
  id: number;
  level: string;
  event: string;
  message: string;
  groupId: number | null;
  trackId: number | null;
  createdAt: string;
}

interface MusicDashboardPayload {
  stats: {
    totalTracks: number;
    totalPlaylists: number;
    totalPlays: number;
    activeVoiceSessions: number;
    connectedGroupsCount: number;
    storageUsedBytes: number;
  };
  telegramBot?: TelegramBotStatus;
  workerHealth: VoiceWorkerHealth;
  maintenance: {
    enabled: boolean;
    message: string;
    updatedAt: string | null;
  };
  voiceSessions: VoiceSessionSummary[];
  recentHistory: PlaybackHistoryItem[];
}

interface MusicPageProps {
  onNavigateAuth: () => void;
}

type MusicTab = 'dashboard' | 'voice' | 'playlists' | 'upload' | 'history';
type RepeatMode = 'off' | 'all' | 'one';

function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const secs = Math.floor(totalSeconds);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function formatRelativeTime(isoString: string): string {
  try {
    const dt = new Date(isoString);
    return dt.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return isoString;
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function probeBrowserAudioDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const probe = new Audio();
    const cleanup = () => {
      probe.src = '';
      URL.revokeObjectURL(objectUrl);
    };
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      const dur = Number.isFinite(probe.duration) ? Math.round(probe.duration) : 0;
      cleanup();
      resolve(dur);
    };
    probe.onerror = () => {
      cleanup();
      resolve(0);
    };
    probe.src = objectUrl;
  });
}

function getWorkerStatusDisplay(health?: VoiceWorkerHealth): {
  label: string;
  tone: 'emerald' | 'amber' | 'red' | 'neutral';
} {
  if (!health) return { label: 'Checking…', tone: 'neutral' };
  if (health.ready && health.assistantAuthorized) {
    return { label: 'Connected', tone: 'emerald' };
  }
  if (health.workerStatus === 'pending_authorization') {
    return { label: 'Pending Auth', tone: 'amber' };
  }
  if (health.workerStatus === 'unreachable') {
    return { label: 'Unreachable', tone: 'red' };
  }
  if (health.workerStatus === 'not_configured') {
    return { label: 'Pending Setup', tone: 'amber' };
  }
  return { label: 'Error', tone: 'red' };
}

function getStageTextColor(stage: 'Implemented' | 'Deployed' | 'Connected' | 'Pending'): string {
  if (stage === 'Connected') return 'text-emerald-400';
  if (stage === 'Deployed') return 'text-sky-400';
  if (stage === 'Implemented') return 'text-white';
  return 'text-amber-400';
}

export const MusicPage: React.FC<MusicPageProps> = ({ onNavigateAuth }) => {
  const { user, profile, getIdToken } = useAuth();
  const isAdmin = profile?.role === 'admin';

  // Navigation & feedback
  const [activeTab, setActiveTab] = useState<MusicTab>('dashboard');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Real server data
  const [dashboard, setDashboard] = useState<MusicDashboardPayload | null>(null);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [categories, setCategories] = useState<string[]>(['General']);
  const [playlists, setPlaylists] = useState<MusicPlaylist[]>([]);
  const [authorizedGroups, setAuthorizedGroups] = useState<AuthorizedVoiceGroup[]>([]);
  const [connectedGroupsSummary, setConnectedGroupsSummary] = useState<ConnectedGroupSummary[]>([]);
  const [adminLogs, setAdminLogs] = useState<MusicLogItem[]>([]);

  // Library filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [libraryScope, setLibraryScope] = useState<'all' | 'mine'>('all');

  // HTML5 Browser Music Player state (separate from Telegram Voice Chat)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playQueue, setPlayQueue] = useState<MusicTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [shuffleOn, setShuffleOn] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [showPlayerQueue, setShowPlayerQueue] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const lastRecordedTrackIdRef = useRef<number | null>(null);

  // Track editing modal state
  const [editingTrack, setEditingTrack] = useState<MusicTrack | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editAlbum, setEditAlbum] = useState('');
  const [editCategory, setEditCategory] = useState('General');
  const [editVisibility, setEditVisibility] = useState<'public' | 'private'>('public');
  const [savingEdit, setSavingEdit] = useState(false);

  // Upload form state
  const [uploadMode, setUploadMode] = useState<'upload' | 'url'>('upload');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadArtist, setUploadArtist] = useState('');
  const [uploadAlbum, setUploadAlbum] = useState('Single');
  const [uploadCategory, setUploadCategory] = useState('General');
  const [uploadVisibility, setUploadVisibility] = useState<'public' | 'private'>('public');
  const [uploadExternalUrl, setUploadExternalUrl] = useState('');
  const [uploadAudioFile, setUploadAudioFile] = useState<File | null>(null);
  const [uploadCoverFile, setUploadCoverFile] = useState<File | null>(null);
  const [uploadCopyrightOk, setUploadCopyrightOk] = useState(false);
  const [uploading, setUploading] = useState(false);

  // Playlist state
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [newPlaylistDesc, setNewPlaylistDesc] = useState('');
  const [newPlaylistPublic, setNewPlaylistPublic] = useState(true);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [playlistTargetByTrack, setPlaylistTargetByTrack] = useState<Record<number, string>>({});

  // Telegram Voice Chat state
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [voiceTrackIdToPlay, setVoiceTrackIdToPlay] = useState<string>('');
  const [voiceActionBusy, setVoiceActionBusy] = useState(false);
  const [voiceVolumeDraft, setVoiceVolumeDraft] = useState(100);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<{
    musicEnabled: boolean;
    adminsOnlyControl: boolean;
    allowExternalUrls: boolean;
    defaultVolume: number;
    maxVolume: number;
    maxQueueSize: number;
    autoLeaveMinutes: number;
  } | null>(null);

  // Admin maintenance state
  const [maintMessage, setMaintMessage] = useState('');
  const [maintBusy, setMaintBusy] = useState(false);

  const currentTrack =
    currentIndex >= 0 && currentIndex < playQueue.length ? playQueue[currentIndex] : null;

  const selectedVoiceGroup = useMemo(
    () => authorizedGroups.find((g) => g.groupId === selectedGroupId) || authorizedGroups[0] || null,
    [authorizedGroups, selectedGroupId]
  );

  const activeVoiceSessionPreview = useMemo(() => {
    const sessions = dashboard?.voiceSessions || [];
    return sessions.find((s) => s.status === 'playing' || s.status === 'paused') || null;
  }, [dashboard?.voiceSessions]);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
  }, []);

  const loadAll = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const token = user ? await getIdToken() : null;
        const params = new URLSearchParams();
        if (searchQuery.trim()) params.set('search', searchQuery.trim());
        if (selectedCategory !== 'All') params.set('category', selectedCategory);
        if (libraryScope === 'mine' && user) params.set('scope', 'mine');

        const [dashRes, tracksRes, plRes, voiceRes] = await Promise.all([
          apiRequest<MusicDashboardPayload>('/api/music/dashboard', { token }),
          apiRequest<{ tracks: MusicTrack[]; categories: string[] }>(
            `/api/music/tracks?${params.toString()}`,
            { token }
          ),
          apiRequest<{ playlists: MusicPlaylist[] }>('/api/music/playlists', { token }),
          apiRequest<{
            workerHealth: VoiceWorkerHealth;
            sessions: VoiceSessionSummary[];
            authorizedGroups: AuthorizedVoiceGroup[];
            connectedGroupsSummary?: ConnectedGroupSummary[];
          }>('/api/music/voice/status', { token }),
        ]);

        setDashboard(dashRes);
        setTracks(tracksRes.tracks);
        setCategories(tracksRes.categories);
        setPlaylists(plRes.playlists);
        setAuthorizedGroups(voiceRes.authorizedGroups || []);
        setConnectedGroupsSummary(voiceRes.connectedGroupsSummary || []);
        setMaintMessage(dashRes.maintenance?.message || '');

        if (voiceRes.authorizedGroups.length > 0) {
          setSelectedGroupId((prev) =>
            prev && voiceRes.authorizedGroups.some((g) => g.groupId === prev)
              ? prev
              : voiceRes.authorizedGroups[0].groupId
          );
        }

        if (tracksRes.tracks.length > 0) {
          setVoiceTrackIdToPlay((prev) => prev || String(tracksRes.tracks[0].id));
        }

        if (isAdmin && token) {
          try {
            const logsRes = await apiRequest<{ logs: MusicLogItem[] }>('/api/music/admin/logs', {
              token,
            });
            setAdminLogs(logsRes.logs || []);
          } catch {
            // Keep UI clean if logs unavailable
          }
        }
      } catch (err) {
        showNotice('error', err instanceof Error ? err.message : 'Unable to load Music Studio.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [user, getIdToken, searchQuery, selectedCategory, libraryScope, isAdmin, showNotice]
  );

  useEffect(() => {
    loadAll(false);
  }, [loadAll]);

  // Sync group settings draft when selected group changes
  useEffect(() => {
    if (selectedVoiceGroup) {
      setSettingsDraft({
        musicEnabled: selectedVoiceGroup.settings.musicEnabled,
        adminsOnlyControl: selectedVoiceGroup.settings.adminsOnlyControl,
        allowExternalUrls: selectedVoiceGroup.settings.allowExternalUrls,
        defaultVolume: selectedVoiceGroup.settings.defaultVolume,
        maxVolume: selectedVoiceGroup.settings.maxVolume,
        maxQueueSize: selectedVoiceGroup.settings.maxQueueSize,
        autoLeaveMinutes: selectedVoiceGroup.settings.autoLeaveMinutes,
      });
      setVoiceVolumeDraft(
        selectedVoiceGroup.session?.volume ?? selectedVoiceGroup.settings.defaultVolume ?? 100
      );
    } else {
      setSettingsDraft(null);
    }
  }, [selectedVoiceGroup]);

  // Record real website playback event
  const recordWebPlayEvent = useCallback(
    async (trackId: number) => {
      try {
        const token = user ? await getIdToken() : null;
        await apiRequest(`/api/music/tracks/${trackId}/play-event`, {
          method: 'POST',
          token,
        });
      } catch {
        // Non-blocking playback metric
      }
    },
    [user, getIdToken]
  );

  const startPlayingTrack = useCallback(
    (track: MusicTrack, list?: MusicTrack[]) => {
      setAudioError(null);
      const sourceList = list && list.length > 0 ? list : tracks.length > 0 ? tracks : [track];
      const idx = sourceList.findIndex((item) => item.id === track.id);
      setPlayQueue(sourceList);
      setCurrentIndex(idx >= 0 ? idx : 0);
      lastRecordedTrackIdRef.current = null;
      setIsPlaying(true);
    },
    [tracks]
  );

  const appendToWebQueue = useCallback(
    (track: MusicTrack) => {
      setPlayQueue((prev) => {
        if (prev.length === 0) {
          setCurrentIndex(0);
          return [track];
        }
        if (prev.some((t) => t.id === track.id)) return prev;
        return [...prev, track];
      });
      showNotice('success', `Queued "${track.title}" in the website player.`);
    },
    [showNotice]
  );

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) {
      if (tracks.length > 0) {
        startPlayingTrack(tracks[0], tracks);
      } else {
        showNotice('error', 'Upload an audio track or register an authorized audio URL to play.');
      }
      return;
    }
    if (audio.paused) {
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          setAudioError('Browser blocked playback or the audio stream could not be decoded.');
          setIsPlaying(false);
        });
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [currentTrack, tracks, startPlayingTrack, showNotice]);

  const handleStopPlayer = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setCurrentTime(0);
    setIsPlaying(false);
  }, []);

  const handleNextTrack = useCallback(() => {
    if (playQueue.length === 0) return;
    setAudioError(null);
    if (repeatMode === 'one' && audioRef.current) {
      audioRef.current.currentTime = 0;
      audioRef.current.play().catch(() => {});
      return;
    }
    if (shuffleOn && playQueue.length > 1) {
      let nextIdx = currentIndex;
      while (nextIdx === currentIndex) {
        nextIdx = Math.floor(Math.random() * playQueue.length);
      }
      setCurrentIndex(nextIdx);
      lastRecordedTrackIdRef.current = null;
      setIsPlaying(true);
      return;
    }
    if (currentIndex + 1 < playQueue.length) {
      setCurrentIndex(currentIndex + 1);
      lastRecordedTrackIdRef.current = null;
      setIsPlaying(true);
    } else if (repeatMode === 'all') {
      setCurrentIndex(0);
      lastRecordedTrackIdRef.current = null;
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
    }
  }, [playQueue.length, repeatMode, shuffleOn, currentIndex]);

  const handlePrevTrack = useCallback(() => {
    if (playQueue.length === 0) return;
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    setAudioError(null);
    if (currentIndex > 0) {
      setCurrentIndex(currentIndex - 1);
    } else {
      setCurrentIndex(playQueue.length - 1);
    }
    lastRecordedTrackIdRef.current = null;
    setIsPlaying(true);
  }, [playQueue.length, currentIndex]);

  const cycleRepeatMode = useCallback(() => {
    setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  }, []);

  // Sync HTML5 audio element
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    audio.src = currentTrack.streamUrl;
    audio.volume = isMuted ? 0 : volume;
    setCurrentTime(0);
    setDuration(currentTrack.durationSeconds || 0);

    if (isPlaying) {
      audio
        .play()
        .then(() => {
          if (lastRecordedTrackIdRef.current !== currentTrack.id) {
            lastRecordedTrackIdRef.current = currentTrack.id;
            recordWebPlayEvent(currentTrack.id);
          }
        })
        .catch(() => {
          setAudioError('Unable to stream this audio source in the browser.');
          setIsPlaying(false);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.id, currentTrack?.streamUrl]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = isMuted ? 0 : volume;
    }
  }, [volume, isMuted]);

  // Media Session API for Android/mobile lock-screen controls
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !currentTrack) {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || 'Krish Music Studio',
        artwork: [
          {
            src: currentTrack.coverUrl || DEFAULT_TRACK_COVER,
            sizes: '512x512',
            type: 'image/jpeg',
          },
        ],
      });
      navigator.mediaSession.setActionHandler('play', () => {
        audioRef.current?.play().catch(() => {});
        setIsPlaying(true);
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        audioRef.current?.pause();
        setIsPlaying(false);
      });
      navigator.mediaSession.setActionHandler('stop', handleStopPlayer);
      navigator.mediaSession.setActionHandler('previoustrack', handlePrevTrack);
      navigator.mediaSession.setActionHandler('nexttrack', handleNextTrack);
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (audioRef.current && typeof details.seekTime === 'number') {
          audioRef.current.currentTime = details.seekTime;
          setCurrentTime(details.seekTime);
        }
      });
    } catch {
      // Ignore in unsupported browsers
    }
  }, [currentTrack, handleNextTrack, handlePrevTrack, handleStopPlayer]);

  // Upload track handler
  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!uploadTitle.trim()) {
      showNotice('error', 'Please enter a track title.');
      return;
    }
    if (!uploadCopyrightOk) {
      showNotice('error', 'Confirm copyright ownership or authorization before uploading.');
      return;
    }

    setUploading(true);
    setNotice(null);
    try {
      let audioBase64: string | undefined;
      let audioMimeType: string | undefined;
      let durationSeconds = 0;

      if (uploadMode === 'upload') {
        if (!uploadAudioFile) {
          showNotice('error', 'Select an audio file (MP3, WAV, OGG, M4A, AAC, FLAC, or WebM).');
          setUploading(false);
          return;
        }
        if (uploadAudioFile.size > 25 * 1024 * 1024) {
          showNotice('error', 'Audio file exceeds the 25 MB limit.');
          setUploading(false);
          return;
        }
        [audioBase64, durationSeconds] = await Promise.all([
          readFileAsBase64(uploadAudioFile),
          probeBrowserAudioDuration(uploadAudioFile),
        ]);
        audioMimeType = uploadAudioFile.type || 'audio/mpeg';
      } else if (!uploadExternalUrl.trim().startsWith('https://')) {
        showNotice('error', 'Authorized audio URL must start with https://');
        setUploading(false);
        return;
      }

      let coverBase64: string | undefined;
      let coverMimeType: string | undefined;
      if (uploadCoverFile) {
        if (uploadCoverFile.size > 5 * 1024 * 1024) {
          showNotice('error', 'Album cover exceeds the 5 MB limit.');
          setUploading(false);
          return;
        }
        coverBase64 = await readFileAsBase64(uploadCoverFile);
        coverMimeType = uploadCoverFile.type || 'image/jpeg';
      }

      const token = await getIdToken();
      await apiRequest('/api/music/tracks/upload', {
        method: 'POST',
        token,
        body: {
          title: uploadTitle.trim(),
          artist: uploadArtist.trim() || 'Unknown Artist',
          album: uploadAlbum.trim() || 'Single',
          category: uploadCategory.trim() || 'General',
          visibility: uploadVisibility,
          copyrightConfirmed: true,
          sourceType: uploadMode,
          externalUrl: uploadMode === 'url' ? uploadExternalUrl.trim() : undefined,
          audioBase64,
          audioMimeType,
          durationSeconds,
          coverBase64,
          coverMimeType,
        },
      });

      setUploadTitle('');
      setUploadArtist('');
      setUploadAlbum('Single');
      setUploadExternalUrl('');
      setUploadAudioFile(null);
      setUploadCoverFile(null);
      setUploadCopyrightOk(false);
      showNotice('success', 'Track uploaded and added to the Music Studio library.');
      setActiveTab('dashboard');
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  // Track edit & delete
  const openTrackEditor = (track: MusicTrack) => {
    setEditingTrack(track);
    setEditTitle(track.title);
    setEditArtist(track.artist);
    setEditAlbum(track.album);
    setEditCategory(track.category);
    setEditVisibility(track.visibility === 'private' ? 'private' : 'public');
  };

  const handleSaveTrackEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTrack || !user) return;
    setSavingEdit(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/tracks/${editingTrack.id}`, {
        method: 'PATCH',
        token,
        body: {
          title: editTitle.trim(),
          artist: editArtist.trim(),
          album: editAlbum.trim(),
          category: editCategory.trim(),
          visibility: editVisibility,
        },
      });
      setEditingTrack(null);
      showNotice('success', 'Track metadata updated.');
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to update track.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteTrack = async (track: MusicTrack) => {
    if (!user) return;
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/tracks/${track.id}`, {
        method: 'DELETE',
        token,
      });
      if (currentTrack?.id === track.id) {
        audioRef.current?.pause();
        setIsPlaying(false);
        setCurrentIndex(-1);
      }
      showNotice('success', `Deleted "${track.title}".`);
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to delete track.');
    }
  };

  // Playlist actions
  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!newPlaylistName.trim()) return;
    setCreatingPlaylist(true);
    try {
      const token = await getIdToken();
      await apiRequest('/api/music/playlists', {
        method: 'POST',
        token,
        body: {
          name: newPlaylistName.trim(),
          description: newPlaylistDesc.trim(),
          isPublic: newPlaylistPublic,
        },
      });
      setNewPlaylistName('');
      setNewPlaylistDesc('');
      showNotice('success', 'Playlist created.');
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to create playlist.');
    } finally {
      setCreatingPlaylist(false);
    }
  };

  const handleAddTrackToPlaylist = async (trackId: number, playlistIdStr: string) => {
    const playlistId = Number(playlistIdStr);
    if (!user || !playlistId) return;
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/playlists/${playlistId}/tracks`, {
        method: 'POST',
        token,
        body: { trackId },
      });
      showNotice('success', 'Track added to playlist.');
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to add track to playlist.');
    }
  };

  const handleRemoveTrackFromPlaylist = async (playlistId: number, trackId: number) => {
    if (!user) return;
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/playlists/${playlistId}/tracks/${trackId}`, {
        method: 'DELETE',
        token,
      });
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to remove track.');
    }
  };

  const handleDeletePlaylist = async (playlistId: number) => {
    if (!user) return;
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/playlists/${playlistId}`, {
        method: 'DELETE',
        token,
      });
      showNotice('success', 'Playlist deleted.');
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to delete playlist.');
    }
  };

  // Telegram Voice Chat remote actions
  const runVoiceAction = async (
    action: string,
    extra?: { trackId?: number; value?: number | string }
  ) => {
    if (!user) {
      onNavigateAuth();
      return;
    }
    if (!selectedVoiceGroup) {
      showNotice('error', 'Connect a Telegram group first to control voice chat playback.');
      return;
    }
    setVoiceActionBusy(true);
    setNotice(null);
    try {
      const token = await getIdToken();
      const res = await apiRequest<{ ok?: boolean; message?: string; error?: string }>(
        `/api/music/voice/${selectedVoiceGroup.groupId}/control`,
        {
          method: 'POST',
          token,
          body: { action, ...extra },
        }
      );
      if (res.ok === false) {
        showNotice('error', res.error || res.message || 'Voice worker returned an error.');
      } else {
        showNotice(
          'success',
          res.message || `Sent "${action}" command to ${selectedVoiceGroup.title}.`
        );
      }
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Voice control request failed.');
    } finally {
      setVoiceActionBusy(false);
    }
  };

  const handleSaveGroupSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selectedVoiceGroup || !settingsDraft) return;
    setSavingSettings(true);
    try {
      const token = await getIdToken();
      await apiRequest(`/api/music/voice/${selectedVoiceGroup.groupId}/settings`, {
        method: 'PATCH',
        token,
        body: settingsDraft,
      });
      showNotice('success', `Saved music settings for ${selectedVoiceGroup.title}.`);
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to save group settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleMaintenance = async (enabled: boolean) => {
    if (!isAdmin || !user) return;
    setMaintBusy(true);
    try {
      const token = await getIdToken();
      await apiRequest('/api/music/admin/maintenance', {
        method: 'POST',
        token,
        body: { enabled, message: maintMessage },
      });
      showNotice(
        'success',
        enabled ? 'Music maintenance mode enabled.' : 'Music maintenance mode disabled.'
      );
      await loadAll(true);
    } catch (err) {
      showNotice('error', err instanceof Error ? err.message : 'Unable to update maintenance mode.');
    } finally {
      setMaintBusy(false);
    }
  };

  const workerHealth = dashboard?.workerHealth;
  const telegramBot = dashboard?.telegramBot;
  const workerBadge = getWorkerStatusDisplay(workerHealth);
  const progressPercent =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div className="min-w-0 space-y-6 text-white">
      {/* Hidden Real HTML5 Audio Engine */}
      <audio
        ref={audioRef}
        preload="metadata"
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDuration(e.currentTarget.duration);
          }
        }}
        onEnded={handleNextTrack}
        onError={() => {
          if (currentTrack) {
            setAudioError(
              'Unable to load or decode this audio source. Verify the file or external URL.'
            );
            setIsPlaying(false);
          }
        }}
      />

      {/* Maintenance Notice (Real backend state only) */}
      {dashboard?.maintenance?.enabled && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3.5 text-sm text-amber-200 backdrop-blur-md">
          <Wrench className="mt-0.5 h-4.5 w-4.5 shrink-0 text-amber-400" />
          <div className="min-w-0">
            <p className="font-semibold text-white">Music Studio Maintenance Active</p>
            <p className="mt-0.5 text-xs text-amber-200/90">
              {dashboard.maintenance.message ||
                'Telegram voice chat playback is temporarily paused by an administrator.'}
            </p>
          </div>
        </div>
      )}

      {/* Action Feedback Banner */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm backdrop-blur-md ${
            notice.type === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/40 bg-red-600/15 text-red-200'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {notice.type === 'success' ? (
              <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="h-4.5 w-4.5 shrink-0 text-red-400" />
            )}
            <p className="truncate font-medium sm:whitespace-normal">{notice.text}</p>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg text-neutral-300 hover:bg-white/10 hover:text-white"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* 1. LUXURY STUDIO HERO + REAL HTML5 MUSIC PLAYER                   */}
      {/* ================================================================= */}
      <section className="relative overflow-hidden rounded-3xl border border-white/10 bg-[#101015] shadow-2xl">
        {/* Atmospheric Soundstage Backdrop */}
        <img
          src={HERO_SOUNDSTAGE_IMG}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25 mix-blend-luminosity"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#060609]/92 via-[#0d0a1a]/88 to-purple-950/55" />

        <div className="relative z-10 p-4 sm:p-6 lg:p-7">
          {/* Top Studio Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-purple-500/20 pb-4">
            <div className="min-w-0">
              <p className="text-[11px] font-bold tracking-[0.18em] text-amber-400 uppercase">
                KRISH GROUP RANKING PRO · AUDIO ENGINE
              </p>
              <h1 className="ultra-gradient-text font-display mt-1 text-xl font-extrabold tracking-tight sm:text-2xl lg:text-3xl">
                Music Studio
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => loadAll(true)}
                disabled={refreshing}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-purple-500/30 bg-white/[0.06] px-3.5 text-xs font-semibold text-white transition-colors hover:border-sky-400/50 hover:bg-white/[0.12] active:scale-[0.98] disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin text-sky-400' : 'text-amber-300'}`} />
                <span>Refresh Status</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('voice')}
                className="glass-btn-neon-purple inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 text-xs font-semibold active:scale-[0.98]"
              >
                <Radio className="h-4 w-4" />
                <span>Telegram Voice Chat</span>
              </button>
            </div>
          </div>

          {/* Premium Music Player Stage */}
          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:items-center">
            {/* Artwork + Track Metadata */}
            <div className="flex min-w-0 items-center gap-4">
              <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-amber-400/35 bg-gradient-to-br from-purple-900/60 to-neutral-950 shadow-xl sm:h-24 sm:w-24">
                <img
                  src={currentTrack?.coverUrl || DEFAULT_TRACK_COVER}
                  alt={currentTrack ? currentTrack.title : 'Music Studio artwork'}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                {isPlaying && (
                  <div className="absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-amber-400 via-purple-400 to-sky-400" />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold tracking-wider text-sky-300 uppercase">
                  Website Audio Player · {isPlaying ? 'Playing' : currentTrack ? 'Paused' : 'Standby'}
                </p>
                <h2 className="mt-1 truncate font-display text-lg font-bold text-white sm:text-xl">
                  {currentTrack ? currentTrack.title : 'Select a track to play'}
                </h2>
                <p className="mt-0.5 truncate text-sm text-zinc-300">
                  {currentTrack
                    ? `${currentTrack.artist} · ${currentTrack.album || 'Single'}`
                    : tracks.length > 0
                    ? `${tracks.length} authorized ${tracks.length === 1 ? 'track' : 'tracks'} ready in library`
                    : 'Upload an audio file or add an authorized HTTPS stream URL'}
                </p>
                {audioError && (
                  <p className="mt-1.5 text-xs font-medium text-rose-400">{audioError}</p>
                )}
              </div>
            </div>

            {/* Playback Progress + Controls */}
            <div className="min-w-0 space-y-3.5">
              {/* Seek Bar */}
              <div className="space-y-1.5">
                <div className="relative flex items-center">
                  <input
                    type="range"
                    min={0}
                    max={duration > 0 ? duration : 100}
                    step={0.5}
                    value={Math.min(currentTime, duration > 0 ? duration : 100)}
                    disabled={!currentTrack}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (audioRef.current) audioRef.current.currentTime = val;
                      setCurrentTime(val);
                    }}
                    aria-label="Seek audio position"
                    className="h-2 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
                    style={{
                      background: `linear-gradient(to right, #f5c451 ${progressPercent}%, #a855f7 ${Math.min(100, progressPercent + 8)}%, rgba(255,255,255,0.14) ${Math.min(100, progressPercent + 8)}%)`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400 tabular-nums">
                  <span>{formatTime(currentTime)}</span>
                  <span>{formatTime(duration)}</span>
                </div>
              </div>

              {/* Transport Controls Row (44px+ Android Touch Targets) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => setShuffleOn((v) => !v)}
                    aria-label="Toggle shuffle"
                    title={shuffleOn ? 'Shuffle On' : 'Shuffle Off'}
                    className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition-colors ${
                      shuffleOn
                        ? 'border-purple-400/70 bg-purple-600/25 text-purple-300'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Shuffle className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={handlePrevTrack}
                    disabled={playQueue.length === 0}
                    aria-label="Previous track"
                    title="Previous"
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white transition-colors hover:bg-white/10 disabled:opacity-35"
                  >
                    <SkipBack className="h-4.5 w-4.5" />
                  </button>

                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    title={isPlaying ? 'Pause' : 'Play'}
                    className="glass-btn-primary flex h-12 w-12 items-center justify-center rounded-2xl active:scale-95"
                  >
                    {isPlaying ? (
                      <Pause className="h-5 w-5 fill-current" />
                    ) : (
                      <Play className="ml-0.5 h-5 w-5 fill-current" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleNextTrack}
                    disabled={playQueue.length === 0}
                    aria-label="Skip to next track"
                    title="Skip"
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white transition-colors hover:bg-white/10 disabled:opacity-35"
                  >
                    <SkipForward className="h-4.5 w-4.5" />
                  </button>

                  <button
                    type="button"
                    onClick={handleStopPlayer}
                    disabled={!currentTrack}
                    aria-label="Stop playback"
                    title="Stop"
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:border-amber-400/50 hover:text-amber-300 disabled:opacity-35"
                  >
                    <Square className="h-4 w-4" />
                  </button>

                  <button
                    type="button"
                    onClick={cycleRepeatMode}
                    aria-label={`Loop mode: ${repeatMode}`}
                    title={`Loop: ${repeatMode}`}
                    className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition-colors ${
                      repeatMode !== 'off'
                        ? 'border-red-500/60 bg-red-600/20 text-red-400'
                        : 'border-white/10 bg-white/[0.04] text-neutral-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {repeatMode === 'one' ? (
                      <Repeat1 className="h-4 w-4" />
                    ) : (
                      <Repeat className="h-4 w-4" />
                    )}
                  </button>
                </div>

                {/* Volume + Queue Toggle */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    aria-label={isMuted ? 'Unmute' : 'Mute'}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-neutral-300 hover:bg-white/10 hover:text-white"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="h-4 w-4 text-red-400" />
                    ) : (
                      <Volume2 className="h-4 w-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => {
                      setVolume(Number(e.target.value));
                      setIsMuted(false);
                    }}
                    aria-label="Player volume"
                    className="hidden h-1.5 w-20 cursor-pointer accent-red-600 sm:block"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPlayerQueue((v) => !v)}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                      showPlayerQueue
                        ? 'border-red-500 bg-red-600 text-white'
                        : 'border-white/10 bg-white/[0.04] text-neutral-200 hover:bg-white/10'
                    }`}
                  >
                    <ListMusic className="h-4 w-4" />
                    <span className="tabular-nums">{playQueue.length}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Expandable Website Player Queue Drawer */}
          {showPlayerQueue && (
            <div className="mt-5 border-t border-white/10 pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold tracking-wider text-neutral-300 uppercase">
                  Website Player Queue · {playQueue.length} tracks
                </p>
                {playQueue.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      handleStopPlayer();
                      setPlayQueue([]);
                      setCurrentIndex(-1);
                    }}
                    className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold text-red-400 hover:bg-red-600/15"
                  >
                    Clear Queue
                  </button>
                )}
              </div>
              {playQueue.length === 0 ? (
                <p className="mt-2 text-xs text-neutral-400">
                  No tracks queued yet. Tap play on any track from the library below.
                </p>
              ) : (
                <div className="mt-2.5 max-h-52 divide-y divide-white/10 overflow-y-auto rounded-xl border border-white/10 bg-black/40">
                  {playQueue.map((item, idx) => {
                    const active = idx === currentIndex;
                    return (
                      <button
                        key={`${item.id}-${idx}`}
                        type="button"
                        onClick={() => {
                          setCurrentIndex(idx);
                          setIsPlaying(true);
                        }}
                        className={`flex min-h-[44px] w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-xs transition-colors ${
                          active ? 'bg-red-600/20 text-white' : 'text-neutral-300 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="w-5 shrink-0 font-mono text-[11px] text-neutral-500 tabular-nums">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-white">{item.title}</p>
                            <p className="truncate text-[11px] text-neutral-400">{item.artist}</p>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-neutral-400 tabular-nums">
                          {active && isPlaying ? 'NOW' : formatTime(item.durationSeconds)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ================================================================= */}
      {/* 2. SEGMENTED STUDIO NAVIGATION TABS                               */}
      {/* ================================================================= */}
      <nav
        aria-label="Music Studio views"
        className="grid grid-cols-2 gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-1.5 backdrop-blur-md sm:flex sm:flex-wrap"
      >
        {(
          [
            { key: 'dashboard', label: 'Dashboard & Library', icon: Disc3 },
            { key: 'voice', label: 'Telegram Voice Chat', icon: Radio },
            { key: 'playlists', label: 'Playlists', icon: ListMusic },
            { key: 'upload', label: 'Upload Audio', icon: Upload },
            { key: 'history', label: isAdmin ? 'History & Admin' : 'History', icon: Clock },
          ] as Array<{
            key: MusicTab;
            label: string;
            icon: React.ComponentType<{ className?: string }>;
          }>
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap transition-colors sm:flex-none ${
                active
                  ? 'bg-red-600 text-white shadow-md shadow-red-900/30'
                  : 'text-neutral-300 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* ================================================================= */}
      {/* TAB 1: MUSIC STUDIO DASHBOARD + AUTHORIZED LIBRARY                */}
      {/* ================================================================= */}
      {activeTab === 'dashboard' && (
        <div className="space-y-6">
          {/* 8-Signal Real Backend Studio Dashboard */}
          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-4">
              <div>
                <h2 className="font-display text-base font-bold text-white sm:text-lg">
                  Live Studio Dashboard
                </h2>
                <p className="text-xs text-neutral-400">
                  Real-time telemetry from PostgreSQL, Telegram Bot API, and Voice Worker health checks.
                </p>
              </div>
              {workerHealth?.checkedAt && (
                <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                  Synced {formatRelativeTime(workerHealth.checkedAt)}
                </span>
              )}
            </div>

            {/* 6 Core Infrastructure Metrics */}
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {/* 1. Telegram Bot Status */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Telegram Bot Status
                  </span>
                  <Bot
                    className={`h-4 w-4 ${
                      telegramBot?.connected ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  />
                </div>
                <p
                  className={`mt-2 text-lg font-bold ${
                    telegramBot?.connected ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {loading
                    ? 'Checking…'
                    : telegramBot?.connected
                    ? 'Connected'
                    : 'Not Connected'}
                </p>
                <p className="mt-1 truncate text-xs text-neutral-400">
                  {telegramBot?.username
                    ? `@${telegramBot.username} · ${
                        telegramBot.webhookConnected
                          ? 'Webhook Active'
                          : telegramBot.pollerActive
                          ? 'Long Polling Active'
                          : 'Standby'
                      }`
                    : telegramBot?.reason || 'Waiting for Telegram bot token'}
                </p>
              </div>

              {/* 2. Voice Worker Status */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Voice Worker Status
                  </span>
                  <Server
                    className={`h-4 w-4 ${
                      workerBadge.tone === 'emerald'
                        ? 'text-emerald-400'
                        : workerBadge.tone === 'amber'
                        ? 'text-amber-400'
                        : 'text-red-400'
                    }`}
                  />
                </div>
                <p
                  className={`mt-2 text-lg font-bold ${
                    workerBadge.tone === 'emerald'
                      ? 'text-emerald-400'
                      : workerBadge.tone === 'amber'
                      ? 'text-amber-400'
                      : 'text-red-400'
                  }`}
                >
                  {workerBadge.label}
                </p>
                <p className="mt-1 truncate text-xs text-neutral-400">
                  {workerHealth?.deploymentStates.voiceWorkerService
                    ? `Service: ${workerHealth.deploymentStates.voiceWorkerService} · ${
                        workerHealth.engine || 'PyTgCalls v2'
                      }`
                    : 'PyTgCalls v2 persistent worker'}
                </p>
              </div>

              {/* 3. Assistant Authorization Status */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Assistant Authorization
                  </span>
                  <ShieldCheck
                    className={`h-4 w-4 ${
                      workerHealth?.assistantAuthorized ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  />
                </div>
                <p
                  className={`mt-2 text-lg font-bold ${
                    workerHealth?.assistantAuthorized ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {loading
                    ? 'Checking…'
                    : workerHealth?.assistantAuthorized
                    ? 'Authorized'
                    : 'Pending'}
                </p>
                <p className="mt-1 truncate text-xs text-neutral-400">
                  {workerHealth?.assistantAuthorized && workerHealth.assistantUsername
                    ? `@${workerHealth.assistantUsername} ready for Voice Chats`
                    : 'Requires MTProto assistant session in Secret Manager'}
                </p>
              </div>

              {/* 4. Active Voice Chats */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Active Voice Chats
                  </span>
                  <Radio className="h-4 w-4 text-red-500" />
                </div>
                <p className="mt-2 font-mono text-2xl font-extrabold text-white tabular-nums">
                  {dashboard?.stats.activeVoiceSessions ?? 0}
                </p>
                <p className="mt-1 text-xs text-neutral-400">
                  Live group voice chat sessions streaming now
                </p>
              </div>

              {/* 5. Connected Telegram Groups */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Connected Telegram Groups
                  </span>
                  <Users className="h-4 w-4 text-red-500" />
                </div>
                <p className="mt-2 font-mono text-2xl font-extrabold text-white tabular-nums">
                  {dashboard?.stats.connectedGroupsCount ?? 0}
                </p>
                <p className="mt-1 text-xs text-neutral-400">
                  Active groups linked in PostgreSQL database
                </p>
              </div>

              {/* 6. Music Storage */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                    Music Storage
                  </span>
                  <HardDrive className="h-4 w-4 text-red-500" />
                </div>
                <p className="mt-2 font-mono text-2xl font-extrabold text-white tabular-nums">
                  {formatBytes(dashboard?.stats.storageUsedBytes ?? 0)}
                </p>
                <p className="mt-1 font-mono text-xs text-neutral-400 tabular-nums">
                  {dashboard?.stats.totalTracks ?? 0} tracks · {dashboard?.stats.totalPlaylists ?? 0}{' '}
                  playlists · {dashboard?.stats.totalPlays ?? 0} plays
                </p>
              </div>
            </div>

            {/* 7 & 8. Current Playback + Recent Playback History Split */}
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              {/* 7. Current Playback */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <h3 className="text-xs font-bold tracking-wider text-neutral-200 uppercase">
                    Current Playback
                  </h3>
                  <Headphones className="h-4 w-4 text-red-500" />
                </div>

                <div className="mt-3 divide-y divide-white/10 text-xs">
                  <div className="flex items-center justify-between gap-3 pb-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-neutral-400 uppercase">
                        Website Player
                      </p>
                      <p className="mt-0.5 truncate font-semibold text-white">
                        {currentTrack ? currentTrack.title : 'Idle'}
                      </p>
                      <p className="truncate text-neutral-400">
                        {currentTrack
                          ? `${currentTrack.artist} · ${formatTime(currentTime)} / ${formatTime(
                              duration
                            )}`
                          : 'No track loaded in browser'}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-semibold ${
                        isPlaying ? 'text-emerald-400' : 'text-neutral-400'
                      }`}
                    >
                      {isPlaying ? 'Playing' : currentTrack ? 'Paused' : 'Standby'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-neutral-400 uppercase">
                        Telegram Voice Chat
                      </p>
                      <p className="mt-0.5 truncate font-semibold text-white">
                        {activeVoiceSessionPreview?.currentTitle || 'No active group stream'}
                      </p>
                      <p className="truncate text-neutral-400">
                        {activeVoiceSessionPreview
                          ? `${activeVoiceSessionPreview.groupTitle || 'Telegram Group'} · Vol ${
                              activeVoiceSessionPreview.volume
                            }%`
                          : 'Use Telegram Voice Chat tab or /play in your group'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('voice')}
                      className="min-h-[36px] shrink-0 rounded-lg border border-red-500/40 bg-red-600/15 px-3 text-xs font-semibold text-red-300 hover:bg-red-600/25"
                    >
                      Manage
                    </button>
                  </div>
                </div>
              </div>

              {/* 8. Recent Playback History */}
              <div className="rounded-2xl border border-white/10 bg-black/40 p-4">
                <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <h3 className="text-xs font-bold tracking-wider text-neutral-200 uppercase">
                    Recent Playback History
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab('history')}
                    className="text-xs font-semibold text-red-400 hover:text-red-300"
                  >
                    View All
                  </button>
                </div>

                {!dashboard?.recentHistory || dashboard.recentHistory.length === 0 ? (
                  <p className="mt-4 text-xs text-neutral-400">
                    No playback events recorded yet. Play a track on the website or via Telegram{' '}
                    <span className="font-mono text-white">/play</span>.
                  </p>
                ) : (
                  <div className="mt-2 divide-y divide-white/10">
                    {dashboard.recentHistory.slice(0, 4).map((entry) => (
                      <div
                        key={entry.id}
                        className="flex items-center justify-between gap-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-white">{entry.trackTitle}</p>
                          <p className="truncate text-[11px] text-neutral-400">
                            {entry.trackArtist} ·{' '}
                            {entry.sessionSource === 'telegram_vc' ? 'Telegram VC' : 'Website'}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-[11px] text-neutral-500 tabular-nums">
                          {formatRelativeTime(entry.playedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Authorized Music Library */}
          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
            <div className="flex flex-col gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-white sm:text-lg">
                  Authorized Music Library
                </h2>
                <p className="text-xs text-neutral-400">
                  Stream directly in your browser or enqueue to a connected Telegram group voice chat.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('upload')}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-500"
              >
                <Plus className="h-4 w-4" />
                <span>Upload / Add Track</span>
              </button>
            </div>

            {/* Search & Filter Toolbar */}
            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-neutral-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search title, artist, album, or category…"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 pr-3 pl-10 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedCategory}
                  onChange={(e) => setSelectedCategory(e.target.value)}
                  aria-label="Filter by category"
                  className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-[#121218] px-3 text-xs font-semibold text-white focus:border-red-500 focus:outline-none sm:flex-none"
                >
                  <option value="All">All Categories</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>

                {user && (
                  <div className="flex rounded-xl border border-white/15 bg-black/50 p-1">
                    <button
                      type="button"
                      onClick={() => setLibraryScope('all')}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        libraryScope === 'all'
                          ? 'bg-red-600 text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => setLibraryScope('mine')}
                      className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold ${
                        libraryScope === 'mine'
                          ? 'bg-red-600 text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      My Uploads
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Track List */}
            <div className="mt-4">
              {loading ? (
                <div className="space-y-2.5">
                  {[1, 2, 3].map((n) => (
                    <div
                      key={n}
                      className="h-18 animate-pulse rounded-2xl border border-white/10 bg-white/[0.04]"
                    />
                  ))}
                </div>
              ) : tracks.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/15 bg-black/30 px-6 py-12 text-center">
                  <Music className="mx-auto h-9 w-9 text-red-500/80" />
                  <p className="mt-3 font-display text-base font-bold text-white">
                    No matching tracks in library
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs text-neutral-400">
                    Upload your own copyright-cleared audio files or register authorized HTTPS audio
                    URLs to play in the browser and Telegram group voice chats.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('upload')}
                    className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500"
                  >
                    <Upload className="h-4 w-4" />
                    <span>Upload First Track</span>
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
                  {tracks.map((track) => {
                    const isCurrent = currentTrack?.id === track.id;
                    return (
                      <div
                        key={track.id}
                        className={`flex flex-col gap-3 p-3.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                          isCurrent ? 'bg-red-600/12' : 'hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              isCurrent ? handleTogglePlay() : startPlayingTrack(track, tracks)
                            }
                            aria-label={isCurrent && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                            className="group relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-neutral-900"
                          >
                            <img
                              src={track.coverUrl || DEFAULT_TRACK_COVER}
                              alt={track.title}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                            <div
                              className={`absolute inset-0 flex items-center justify-center bg-black/55 transition-opacity ${
                                isCurrent ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                              }`}
                            >
                              {isCurrent && isPlaying ? (
                                <Pause className="h-4.5 w-4.5 fill-white text-white" />
                              ) : (
                                <Play className="ml-0.5 h-4.5 w-4.5 fill-white text-white" />
                              )}
                            </div>
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <p className="truncate text-sm font-bold text-white">{track.title}</p>
                              {track.visibility === 'private' && (
                                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                              )}
                            </div>
                            <p className="truncate text-xs text-neutral-400">
                              {track.artist} · {track.category} ·{' '}
                              <span className="font-mono tabular-nums">
                                {formatTime(track.durationSeconds)}
                              </span>{' '}
                              ·{' '}
                              <span className="font-mono tabular-nums">{track.playCount} plays</span>
                            </p>
                          </div>
                        </div>

                        {/* Track Actions */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              isCurrent ? handleTogglePlay() : startPlayingTrack(track, tracks)
                            }
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-600 px-3 text-xs font-semibold text-white hover:bg-red-500"
                          >
                            {isCurrent && isPlaying ? (
                              <>
                                <Pause className="h-3.5 w-3.5" />
                                <span>Pause</span>
                              </>
                            ) : (
                              <>
                                <Play className="h-3.5 w-3.5" />
                                <span>Play</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => appendToWebQueue(track)}
                            title="Add to browser queue"
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 text-xs font-semibold text-neutral-200 hover:bg-white/10"
                          >
                            <ListMusic className="h-3.5 w-3.5" />
                            <span>Queue</span>
                          </button>

                          {authorizedGroups.length > 0 && (
                            <button
                              type="button"
                              disabled={voiceActionBusy}
                              onClick={() => {
                                setVoiceTrackIdToPlay(String(track.id));
                                runVoiceAction('play', { trackId: track.id });
                              }}
                              title="Send to active Telegram Group Voice Chat"
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-600/15 px-2.5 text-xs font-semibold text-red-300 hover:bg-red-600/25 disabled:opacity-50"
                            >
                              <Send className="h-3.5 w-3.5" />
                              <span>To VC</span>
                            </button>
                          )}

                          {user && playlists.some((p) => p.canManage) && (
                            <select
                              value={playlistTargetByTrack[track.id] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPlaylistTargetByTrack((prev) => ({ ...prev, [track.id]: '' }));
                                if (val) handleAddTrackToPlaylist(track.id, val);
                              }}
                              aria-label={`Add ${track.title} to playlist`}
                              className="min-h-[40px] rounded-xl border border-white/10 bg-[#121218] px-2.5 text-xs text-neutral-200 focus:border-red-500 focus:outline-none"
                            >
                              <option value="">+ Playlist</option>
                              {playlists
                                .filter((p) => p.canManage)
                                .map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                            </select>
                          )}

                          {track.canManage && (
                            <>
                              <button
                                type="button"
                                onClick={() => openTrackEditor(track)}
                                aria-label={`Edit ${track.title}`}
                                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-neutral-300 hover:bg-white/10 hover:text-white"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteTrack(track)}
                                aria-label={`Delete ${track.title}`}
                                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-neutral-300 hover:border-red-500/40 hover:text-red-400"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: TELEGRAM VOICE CHAT CONTROL CENTER                         */}
      {/* ================================================================= */}
      {activeTab === 'voice' && (
        <div className="space-y-6">
          {/* Worker Connection Indicator + Honest Deployment Pipeline */}
          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Server
                    className={`h-4.5 w-4.5 ${
                      workerHealth?.ready ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  />
                  <h2 className="font-display text-base font-bold text-white sm:text-lg">
                    Telegram Voice Worker Connection
                  </h2>
                </div>
                <p className="mt-1 text-xs text-neutral-400">
                  {workerHealth?.reason ||
                    'Checking real connection status to the persistent PyTgCalls voice worker.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadAll(true)}
                disabled={refreshing}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-xs font-semibold text-white hover:bg-white/[0.12] disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin text-red-400' : ''}`} />
                <span>Refresh Status</span>
              </button>
            </div>

            {/* Real 5-Stage Infrastructure Matrix */}
            {workerHealth && (
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                {(
                  [
                    ['Music Backend', workerHealth.deploymentStates.musicBackend],
                    ['Voice Worker Code', workerHealth.deploymentStates.voiceWorkerCode],
                    ['Worker Service', workerHealth.deploymentStates.voiceWorkerService],
                    ['Assistant Auth', workerHealth.deploymentStates.assistantAuthorization],
                    ['Live VC Audio', workerHealth.deploymentStates.liveVoiceStreaming],
                  ] as Array<
                    [string, 'Implemented' | 'Deployed' | 'Connected' | 'Pending']
                  >
                ).map(([label, state]) => (
                  <div
                    key={label}
                    className="rounded-2xl border border-white/10 bg-black/45 px-3.5 py-3"
                  >
                    <p className="text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                      {label}
                    </p>
                    <p className={`mt-1 text-sm font-bold ${getStageTextColor(state)}`}>{state}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Real Worker Recent Errors (Only shown when real errors exist) */}
            {workerHealth?.recentErrors && workerHealth.recentErrors.length > 0 && (
              <div className="mt-4 rounded-2xl border border-red-500/30 bg-red-950/25 p-3.5">
                <p className="text-xs font-bold text-red-300">Recent Voice Worker Errors</p>
                <div className="mt-2 space-y-1.5 text-xs text-red-200/90">
                  {workerHealth.recentErrors.slice(0, 5).map((err, idx) => (
                    <p key={idx} className="font-mono text-[11px]">
                      [{formatRelativeTime(err.timestamp)}] {err.event}: {err.message}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Main Voice Chat Split: Connected Groups List + Active Group Control Deck */}
          <div className="grid gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
            {/* Connected Groups Sidebar */}
            <aside className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="font-display text-sm font-bold text-white">Connected Groups</h3>
                <span className="font-mono text-xs text-neutral-400 tabular-nums">
                  {authorizedGroups.length > 0
                    ? authorizedGroups.length
                    : connectedGroupsSummary.length}
                </span>
              </div>

              {authorizedGroups.length > 0 ? (
                <div className="mt-3 space-y-2">
                  {authorizedGroups.map((g) => {
                    const isSelected = selectedVoiceGroup?.groupId === g.groupId;
                    const status = g.session?.status || 'idle';
                    return (
                      <button
                        key={g.groupId}
                        type="button"
                        onClick={() => setSelectedGroupId(g.groupId)}
                        className={`flex min-h-[60px] w-full flex-col items-start rounded-2xl border p-3.5 text-left transition-colors ${
                          isSelected
                            ? 'border-red-500 bg-red-600/20 text-white'
                            : 'border-white/10 bg-black/40 text-neutral-200 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <p className="truncate text-sm font-bold text-white">{g.title}</p>
                          <span
                            className={`shrink-0 text-[11px] font-semibold uppercase ${
                              status === 'playing'
                                ? 'text-emerald-400'
                                : status === 'paused'
                                ? 'text-amber-400'
                                : 'text-neutral-400'
                            }`}
                          >
                            {status}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-xs text-neutral-400">
                          {g.session?.currentTitle
                            ? `Now: ${g.session.currentTitle}`
                            : `${g.queue.length} queued · ${g.username ? `@${g.username}` : `ID ${g.telegramChatId}`}`}
                        </p>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  {!user && (
                    <div className="rounded-2xl border border-red-500/30 bg-red-600/10 p-3.5 text-xs text-neutral-200">
                      <p className="font-semibold text-white">Sign in to control group voice chats</p>
                      <p className="mt-1 text-neutral-400">
                        Only verified group owners or platform admins can send voice commands.
                      </p>
                      <button
                        type="button"
                        onClick={onNavigateAuth}
                        className="mt-3 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-red-600 px-3.5 text-xs font-semibold text-white hover:bg-red-500"
                      >
                        <LogIn className="h-3.5 w-3.5" />
                        <span>Sign In</span>
                      </button>
                    </div>
                  )}

                  {connectedGroupsSummary.length > 0 ? (
                    <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
                      {connectedGroupsSummary.map((grp) => (
                        <div key={grp.groupId} className="px-3.5 py-3">
                          <p className="truncate text-xs font-bold text-white">{grp.title}</p>
                          <p className="mt-0.5 truncate text-[11px] text-neutral-400">
                            {grp.username ? `@${grp.username}` : grp.category} ·{' '}
                            <span className="font-mono tabular-nums">{grp.memberCount}</span> members
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-neutral-400">
                      No Telegram groups connected yet. Connect a group using the top button.
                    </p>
                  )}
                </div>
              )}
            </aside>

            {/* Right Control Deck for Selected Authorized Group */}
            <div className="min-w-0 space-y-5">
              {!selectedVoiceGroup ? (
                <div className="rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center backdrop-blur-md">
                  <Radio className="mx-auto h-10 w-10 text-red-500" />
                  <h3 className="mt-3 font-display text-lg font-bold text-white">
                    {user ? 'No Owned Telegram Groups Found' : 'Sign In to Control Voice Chats'}
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-md text-xs text-neutral-400">
                    {user
                      ? 'Connect a Telegram group where you are an administrator to unlock real-time Voice Chat playback, queue controls, and per-group settings.'
                      : 'Sign in with your account to manage connected Telegram group voice chat sessions, queues, and audio settings.'}
                  </p>
                  {!user && (
                    <button
                      type="button"
                      onClick={onNavigateAuth}
                      className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500"
                    >
                      <LogIn className="h-4 w-4" />
                      <span>Sign In</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* Join Status + Now Playing Card */}
                  <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold tracking-wider text-red-400 uppercase">
                          Active Group Voice Session
                        </p>
                        <h3 className="mt-0.5 truncate font-display text-lg font-bold text-white">
                          {selectedVoiceGroup.title}
                        </h3>
                        <p className="mt-0.5 font-mono text-xs text-neutral-400">
                          Chat ID: {selectedVoiceGroup.telegramChatId}
                          {selectedVoiceGroup.username ? ` · @${selectedVoiceGroup.username}` : ''}
                        </p>
                      </div>

                      <div className="text-right">
                        <p className="text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
                          Join Voice Chat Status
                        </p>
                        <p
                          className={`mt-1 text-sm font-bold ${
                            selectedVoiceGroup.session?.status === 'playing'
                              ? 'text-emerald-400'
                              : selectedVoiceGroup.session?.status === 'paused'
                              ? 'text-amber-400'
                              : workerHealth?.ready
                              ? 'text-neutral-200'
                              : 'text-amber-400'
                          }`}
                        >
                          {selectedVoiceGroup.session?.status === 'playing'
                            ? 'Joined · Streaming Audio'
                            : selectedVoiceGroup.session?.status === 'paused'
                            ? 'Joined · Paused'
                            : workerHealth?.ready
                            ? 'Ready to Join'
                            : 'Worker Pending Deployment'}
                        </p>
                      </div>
                    </div>

                    {/* Current Playing Song */}
                    <div className="mt-4 rounded-2xl border border-white/10 bg-black/50 p-4">
                      <p className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">
                        Current Playing Song
                      </p>
                      <p className="mt-1 text-base font-bold text-white">
                        {selectedVoiceGroup.session?.currentTitle || 'Nothing playing right now'}
                      </p>
                      <p className="mt-0.5 text-xs text-neutral-400">
                        {selectedVoiceGroup.session?.currentArtist
                          ? `${selectedVoiceGroup.session.currentArtist} · Vol ${selectedVoiceGroup.session.volume}% · Loop ${selectedVoiceGroup.session.loopMode}`
                          : 'Select a track below and press Play in Voice Chat, or send /play in Telegram.'}
                      </p>
                      {selectedVoiceGroup.session?.lastError && (
                        <p className="mt-2 text-xs font-medium text-red-400">
                          Last error: {selectedVoiceGroup.session.lastError}
                        </p>
                      )}
                    </div>

                    {/* Enqueue / Play Track Selector */}
                    <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                      <select
                        value={voiceTrackIdToPlay}
                        onChange={(e) => setVoiceTrackIdToPlay(e.target.value)}
                        aria-label="Select track for Telegram Voice Chat"
                        className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-[#121218] px-3 text-xs font-medium text-white focus:border-red-500 focus:outline-none"
                      >
                        {tracks.length === 0 ? (
                          <option value="">No tracks available — upload one first</option>
                        ) : (
                          tracks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.title} — {t.artist}
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={voiceActionBusy || !voiceTrackIdToPlay}
                        onClick={() =>
                          runVoiceAction('play', { trackId: Number(voiceTrackIdToPlay) })
                        }
                        className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        <Play className="h-4 w-4" />
                        <span>Play / Queue in VC</span>
                      </button>
                    </div>

                    {/* Remote Playback Controls (All Real Backend Endpoints) */}
                    <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('pause')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50"
                      >
                        <Pause className="h-4 w-4" />
                        <span>Pause</span>
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('resume')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50"
                      >
                        <Play className="h-4 w-4" />
                        <span>Resume</span>
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('skip')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-3 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-50"
                      >
                        <SkipForward className="h-4 w-4" />
                        <span>Skip</span>
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('stop')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-600/15 px-3 text-xs font-semibold text-red-300 hover:bg-red-600/25 disabled:opacity-50"
                      >
                        <Square className="h-4 w-4" />
                        <span>Stop / Leave</span>
                      </button>

                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('replay')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>Replay</span>
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() =>
                          runVoiceAction(selectedVoiceGroup.session?.isMuted ? 'unmute' : 'mute')
                        }
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        {selectedVoiceGroup.session?.isMuted ? (
                          <>
                            <Volume2 className="h-4 w-4" />
                            <span>Unmute</span>
                          </>
                        ) : (
                          <>
                            <VolumeX className="h-4 w-4" />
                            <span>Mute</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('shuffle')}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        <Shuffle className="h-4 w-4" />
                        <span>Shuffle</span>
                      </button>
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => {
                          const currentLoop = selectedVoiceGroup.session?.loopMode || 'off';
                          const nextLoop =
                            currentLoop === 'off'
                              ? 'track'
                              : currentLoop === 'track'
                              ? 'queue'
                              : 'off';
                          runVoiceAction('loop', { value: nextLoop });
                        }}
                        className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 text-xs font-semibold text-neutral-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        <Repeat className="h-4 w-4" />
                        <span>Loop: {selectedVoiceGroup.session?.loopMode || 'off'}</span>
                      </button>
                    </div>

                    {/* Voice Volume Slider */}
                    <div className="mt-4 flex flex-col gap-2 rounded-2xl border border-white/10 bg-black/40 p-3.5 sm:flex-row sm:items-center">
                      <span className="shrink-0 text-xs font-semibold text-neutral-300">
                        VC Volume:{' '}
                        <span className="font-mono text-white tabular-nums">
                          {voiceVolumeDraft}%
                        </span>
                      </span>
                      <input
                        type="range"
                        min={1}
                        max={200}
                        value={voiceVolumeDraft}
                        onChange={(e) => setVoiceVolumeDraft(Number(e.target.value))}
                        aria-label="Voice chat volume"
                        className="h-2 flex-1 cursor-pointer accent-red-600"
                      />
                      <button
                        type="button"
                        disabled={voiceActionBusy}
                        onClick={() => runVoiceAction('volume', { value: voiceVolumeDraft })}
                        className="min-h-[40px] shrink-0 rounded-xl bg-white/10 px-4 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50"
                      >
                        Apply Volume
                      </button>
                    </div>
                  </section>

                  {/* Queue Management */}
                  <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
                    <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                      <div>
                        <h3 className="font-display text-sm font-bold text-white">
                          Group Voice Queue ({selectedVoiceGroup.queue.length})
                        </h3>
                        <p className="text-xs text-neutral-400">
                          Tracks queued for {selectedVoiceGroup.title} via web or Telegram commands.
                        </p>
                      </div>
                      {selectedVoiceGroup.queue.length > 0 && (
                        <button
                          type="button"
                          disabled={voiceActionBusy}
                          onClick={() => runVoiceAction('clearqueue')}
                          className="min-h-[40px] rounded-xl border border-red-500/40 bg-red-600/15 px-3 text-xs font-semibold text-red-300 hover:bg-red-600/25 disabled:opacity-50"
                        >
                          Clear Queue
                        </button>
                      )}
                    </div>

                    {selectedVoiceGroup.queue.length === 0 ? (
                      <p className="mt-4 text-xs text-neutral-400">
                        Queue is empty. Add a track above or send <span className="font-mono text-white">/play</span> in the group.
                      </p>
                    ) : (
                      <div className="mt-3 divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
                        {selectedVoiceGroup.queue.map((q) => (
                          <div
                            key={q.id}
                            className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="w-6 shrink-0 font-mono text-neutral-500 tabular-nums">
                                #{q.position}
                              </span>
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-white">{q.title}</p>
                                <p className="truncate text-[11px] text-neutral-400">
                                  {q.artist}
                                  {q.requestedByName ? ` · Requested by ${q.requestedByName}` : ''}
                                </p>
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-neutral-400 tabular-nums">
                              {formatTime(q.durationSeconds)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Per-Group Music Settings */}
                  {settingsDraft && (
                    <form
                      onSubmit={handleSaveGroupSettings}
                      className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6"
                    >
                      <div className="flex items-center gap-2 border-b border-white/10 pb-3">
                        <Settings2 className="h-4.5 w-4.5 text-red-500" />
                        <h3 className="font-display text-sm font-bold text-white">
                          Group Voice Chat Settings
                        </h3>
                      </div>

                      <div className="mt-4 grid gap-3 sm:grid-cols-3">
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-black/40 px-3.5 text-xs font-medium text-neutral-200">
                          <input
                            type="checkbox"
                            checked={settingsDraft.musicEnabled}
                            onChange={(e) =>
                              setSettingsDraft({ ...settingsDraft, musicEnabled: e.target.checked })
                            }
                            className="h-4 w-4 accent-red-600"
                          />
                          <span>Music Enabled</span>
                        </label>
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-black/40 px-3.5 text-xs font-medium text-neutral-200">
                          <input
                            type="checkbox"
                            checked={settingsDraft.adminsOnlyControl}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                adminsOnlyControl: e.target.checked,
                              })
                            }
                            className="h-4 w-4 accent-red-600"
                          />
                          <span>Admins Only Control</span>
                        </label>
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-black/40 px-3.5 text-xs font-medium text-neutral-200">
                          <input
                            type="checkbox"
                            checked={settingsDraft.allowExternalUrls}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                allowExternalUrls: e.target.checked,
                              })
                            }
                            className="h-4 w-4 accent-red-600"
                          />
                          <span>Allow HTTPS URLs</span>
                        </label>
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <label className="space-y-1 text-xs text-neutral-300">
                          <span>Default Vol (%)</span>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            value={settingsDraft.defaultVolume}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                defaultVolume: Number(e.target.value),
                              })
                            }
                            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 font-mono text-white focus:border-red-500 focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-neutral-300">
                          <span>Max Vol (%)</span>
                          <input
                            type="number"
                            min={10}
                            max={200}
                            value={settingsDraft.maxVolume}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                maxVolume: Number(e.target.value),
                              })
                            }
                            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 font-mono text-white focus:border-red-500 focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-neutral-300">
                          <span>Max Queue</span>
                          <input
                            type="number"
                            min={1}
                            max={200}
                            value={settingsDraft.maxQueueSize}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                maxQueueSize: Number(e.target.value),
                              })
                            }
                            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 font-mono text-white focus:border-red-500 focus:outline-none"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-neutral-300">
                          <span>Auto Leave (m)</span>
                          <input
                            type="number"
                            min={1}
                            max={60}
                            value={settingsDraft.autoLeaveMinutes}
                            onChange={(e) =>
                              setSettingsDraft({
                                ...settingsDraft,
                                autoLeaveMinutes: Number(e.target.value),
                              })
                            }
                            className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 font-mono text-white focus:border-red-500 focus:outline-none"
                          />
                        </label>
                      </div>

                      <div className="mt-4 flex justify-end">
                        <button
                          type="submit"
                          disabled={savingSettings}
                          className="min-h-[44px] rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                        >
                          {savingSettings ? 'Saving…' : 'Save Group Music Settings'}
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: PLAYLISTS                                                  */}
      {/* ================================================================= */}
      {activeTab === 'playlists' && (
        <div className="grid gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
          {/* Create Playlist Form */}
          <form
            onSubmit={handleCreatePlaylist}
            className="h-fit rounded-3xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur-md"
          >
            <div className="flex items-center gap-2 border-b border-white/10 pb-3">
              <FolderPlus className="h-4.5 w-4.5 text-red-500" />
              <h2 className="font-display text-base font-bold text-white">New Playlist</h2>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-300">
                  Playlist Name
                </label>
                <input
                  type="text"
                  required
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  placeholder="Late Night Beats"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-neutral-300">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={newPlaylistDesc}
                  onChange={(e) => setNewPlaylistDesc(e.target.value)}
                  placeholder="Optional mood or group session notes…"
                  className="w-full rounded-xl border border-white/15 bg-black/50 p-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                />
              </div>

              <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs font-medium text-neutral-300">
                <input
                  type="checkbox"
                  checked={newPlaylistPublic}
                  onChange={(e) => setNewPlaylistPublic(e.target.checked)}
                  className="h-4 w-4 accent-red-600"
                />
                <span>Public playlist (visible to all users)</span>
              </label>

              <button
                type="submit"
                disabled={creatingPlaylist}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                <span>{creatingPlaylist ? 'Creating…' : user ? 'Create Playlist' : 'Sign In to Create'}</span>
              </button>
            </div>
          </form>

          {/* Playlist Grid */}
          <div className="space-y-4">
            {playlists.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-white/15 bg-white/[0.02] p-10 text-center">
                <ListMusic className="mx-auto h-9 w-9 text-red-500" />
                <p className="mt-3 font-display text-base font-bold text-white">No playlists yet</p>
                <p className="mt-1 text-xs text-neutral-400">
                  Create a playlist on the left, then add tracks from the Music Library.
                </p>
              </div>
            ) : (
              playlists.map((pl) => (
                <section
                  key={pl.id}
                  className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <img
                        src={DEFAULT_PLAYLIST_COVER}
                        alt={pl.name}
                        referrerPolicy="no-referrer"
                        className="h-14 w-14 shrink-0 rounded-xl border border-white/15 object-cover"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate font-display text-base font-bold text-white">
                            {pl.name}
                          </h3>
                          {!pl.isPublic && <Lock className="h-3.5 w-3.5 text-amber-400" />}
                        </div>
                        <p className="truncate text-xs text-neutral-400">
                          {pl.description || 'Custom playlist'} · {pl.tracks.length}{' '}
                          {pl.tracks.length === 1 ? 'track' : 'tracks'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={pl.tracks.length === 0}
                        onClick={() => startPlayingTrack(pl.tracks[0], pl.tracks)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-red-600 px-3.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Play All</span>
                      </button>
                      {pl.canManage && (
                        <button
                          type="button"
                          onClick={() => handleDeletePlaylist(pl.id)}
                          aria-label={`Delete playlist ${pl.name}`}
                          className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-neutral-300 hover:border-red-500/40 hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {pl.tracks.length > 0 && (
                    <div className="mt-3 divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
                      {pl.tracks.map((t, idx) => (
                        <div
                          key={t.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => startPlayingTrack(t, pl.tracks)}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          >
                            <span className="w-5 shrink-0 font-mono text-neutral-500 tabular-nums">
                              {idx + 1}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-white">{t.title}</p>
                              <p className="truncate text-[11px] text-neutral-400">{t.artist}</p>
                            </div>
                          </button>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                              {formatTime(t.durationSeconds)}
                            </span>
                            {pl.canManage && (
                              <button
                                type="button"
                                onClick={() => handleRemoveTrackFromPlaylist(pl.id, t.id)}
                                aria-label={`Remove ${t.title}`}
                                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-neutral-400 hover:bg-red-600/20 hover:text-red-400"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: UPLOAD AUDIO / AUTHORIZED URL                              */}
      {/* ================================================================= */}
      {activeTab === 'upload' && (
        <form
          onSubmit={handleUploadSubmit}
          className="mx-auto max-w-2xl rounded-3xl border border-white/10 bg-white/[0.03] p-5 backdrop-blur-md sm:p-7"
        >
          <div className="border-b border-white/10 pb-4">
            <h2 className="font-display text-lg font-bold text-white">
              Add Authorized Audio Track
            </h2>
            <p className="mt-1 text-xs text-neutral-400">
              Upload copyright-cleared audio files (up to 25 MB) or register authorized direct HTTPS
              audio streams.
            </p>
          </div>

          {!user ? (
            <div className="mt-6 rounded-2xl border border-red-500/35 bg-red-600/10 p-5 text-center">
              <p className="text-sm font-semibold text-white">Sign in required to upload tracks</p>
              <button
                type="button"
                onClick={onNavigateAuth}
                className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500"
              >
                <LogIn className="h-4 w-4" />
                <span>Sign In</span>
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {/* Source Switcher */}
              <div className="grid grid-cols-2 gap-2 rounded-2xl border border-white/10 bg-black/50 p-1.5">
                <button
                  type="button"
                  onClick={() => setUploadMode('upload')}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                    uploadMode === 'upload'
                      ? 'bg-red-600 text-white'
                      : 'text-neutral-300 hover:text-white'
                  }`}
                >
                  Upload Audio File
                </button>
                <button
                  type="button"
                  onClick={() => setUploadMode('url')}
                  className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                    uploadMode === 'url'
                      ? 'bg-red-600 text-white'
                      : 'text-neutral-300 hover:text-white'
                  }`}
                >
                  Authorized HTTPS URL
                </button>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Track Title *
                  </label>
                  <input
                    type="text"
                    required
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    placeholder="Midnight Skyline"
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Artist *
                  </label>
                  <input
                    type="text"
                    required
                    value={uploadArtist}
                    onChange={(e) => setUploadArtist(e.target.value)}
                    placeholder="Artist or Producer"
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">Album</label>
                  <input
                    type="text"
                    value={uploadAlbum}
                    onChange={(e) => setUploadAlbum(e.target.value)}
                    placeholder="Single"
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Category
                  </label>
                  <select
                    value={uploadCategory}
                    onChange={(e) => setUploadCategory(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#121218] px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                  >
                    {categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {uploadMode === 'upload' ? (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Audio File (MP3, WAV, OGG, M4A, AAC, FLAC, WebM · Max 25 MB) *
                  </label>
                  <input
                    type="file"
                    accept="audio/*"
                    onChange={(e) => setUploadAudioFile(e.target.files?.[0] || null)}
                    className="block w-full rounded-xl border border-white/15 bg-black/50 p-2.5 text-xs text-neutral-300 file:mr-3 file:rounded-lg file:border-0 file:bg-red-600 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-red-500"
                  />
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Direct Authorized HTTPS Audio URL *
                  </label>
                  <input
                    type="url"
                    required
                    value={uploadExternalUrl}
                    onChange={(e) => setUploadExternalUrl(e.target.value)}
                    placeholder="https://cdn.example.com/audio/track.mp3"
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                  />
                </div>
              )}

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Album Artwork (Optional · Max 5 MB)
                  </label>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => setUploadCoverFile(e.target.files?.[0] || null)}
                    className="block w-full rounded-xl border border-white/15 bg-black/50 p-2 text-xs text-neutral-300 file:mr-3 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-neutral-300">
                    Visibility
                  </label>
                  <select
                    value={uploadVisibility}
                    onChange={(e) =>
                      setUploadVisibility(e.target.value === 'private' ? 'private' : 'public')
                    }
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#121218] px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                  >
                    <option value="public">Public (Library + Voice Chats)</option>
                    <option value="private">Private (Only Me & Admins)</option>
                  </select>
                </div>
              </div>

              <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-2xl border border-white/10 bg-black/40 p-3.5 text-xs text-neutral-300">
                <input
                  type="checkbox"
                  checked={uploadCopyrightOk}
                  onChange={(e) => setUploadCopyrightOk(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-red-600"
                />
                <span>
                  I confirm that I own the rights or have explicit authorization to upload and
                  stream this audio file or URL.
                </span>
              </label>

              <button
                type="submit"
                disabled={uploading}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-semibold text-white shadow-lg shadow-red-900/30 hover:bg-red-500 disabled:opacity-50"
              >
                <Upload className="h-4 w-4" />
                <span>{uploading ? 'Uploading Track…' : 'Publish to Music Studio'}</span>
              </button>
            </div>
          )}
        </form>
      )}

      {/* ================================================================= */}
      {/* TAB 5: PLAYBACK HISTORY & ADMIN CONTROLS                          */}
      {/* ================================================================= */}
      {activeTab === 'history' && (
        <div className="space-y-6">
          <section className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 backdrop-blur-md sm:p-6">
            <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
              <div>
                <h2 className="font-display text-base font-bold text-white sm:text-lg">
                  Playback History
                </h2>
                <p className="text-xs text-neutral-400">
                  Real playback records logged from Website Player and Telegram Voice Chats.
                </p>
              </div>
              <span className="font-mono text-xs text-neutral-400 tabular-nums">
                {dashboard?.recentHistory.length ?? 0} recent
              </span>
            </div>

            {!dashboard?.recentHistory || dashboard.recentHistory.length === 0 ? (
              <p className="mt-5 text-xs text-neutral-400">No playback history recorded yet.</p>
            ) : (
              <div className="mt-4 divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/40">
                {dashboard.recentHistory.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-white">{item.trackTitle}</p>
                      <p className="truncate text-neutral-400">
                        {item.trackArtist} ·{' '}
                        <span className="text-red-400">
                          {item.sessionSource === 'telegram_vc'
                            ? 'Telegram Voice Chat'
                            : 'Website Player'}
                        </span>
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] text-neutral-400 tabular-nums">
                      <p>{formatTime(item.durationSeconds)}</p>
                      <p className="text-neutral-500">{formatRelativeTime(item.playedAt)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Admin-only Maintenance & Music Logs */}
          {isAdmin && (
            <section className="rounded-3xl border border-red-500/30 bg-red-950/15 p-4 backdrop-blur-md sm:p-6">
              <div className="flex items-center gap-2 border-b border-white/10 pb-3.5">
                <ShieldAlert className="h-4.5 w-4.5 text-red-500" />
                <h2 className="font-display text-base font-bold text-white">
                  Admin Music Maintenance & Audit Logs
                </h2>
              </div>

              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
                <input
                  type="text"
                  value={maintMessage}
                  onChange={(e) => setMaintMessage(e.target.value)}
                  placeholder="Optional maintenance notice shown to users…"
                  className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-black/50 px-3 text-xs text-white placeholder:text-neutral-500 focus:border-red-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={maintBusy}
                  onClick={() => handleToggleMaintenance(!dashboard?.maintenance?.enabled)}
                  className="min-h-[44px] shrink-0 rounded-xl bg-red-600 px-4 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                >
                  {dashboard?.maintenance?.enabled
                    ? 'Disable Maintenance Mode'
                    : 'Enable Maintenance Mode'}
                </button>
              </div>

              <div className="mt-5">
                <p className="text-xs font-bold tracking-wider text-neutral-300 uppercase">
                  Recent Music System Logs ({adminLogs.length})
                </p>
                {adminLogs.length === 0 ? (
                  <p className="mt-2 text-xs text-neutral-400">No system logs recorded yet.</p>
                ) : (
                  <div className="mt-2 max-h-72 divide-y divide-white/10 overflow-y-auto rounded-2xl border border-white/10 bg-black/50">
                    {adminLogs.map((log) => (
                      <div key={log.id} className="px-3.5 py-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-[11px] font-bold uppercase ${
                              log.level === 'error'
                                ? 'text-red-400'
                                : log.level === 'warn'
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                            }`}
                          >
                            {log.level} · {log.event}
                          </span>
                          <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
                            {formatRelativeTime(log.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1 text-neutral-300">{log.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TRACK METADATA EDIT MODAL                                         */}
      {/* ================================================================= */}
      {editingTrack && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSaveTrackEdit}
            className="w-full max-w-md rounded-3xl border border-white/15 bg-[#121217] p-5 text-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-display text-base font-bold">Edit Track Metadata</h3>
              <button
                type="button"
                onClick={() => setEditingTrack(null)}
                className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg text-neutral-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-neutral-300">Title</label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-neutral-300">Artist</label>
                <input
                  type="text"
                  required
                  value={editArtist}
                  onChange={(e) => setEditArtist(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-neutral-300">Album</label>
                  <input
                    type="text"
                    value={editAlbum}
                    onChange={(e) => setEditAlbum(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-neutral-300">Visibility</label>
                  <select
                    value={editVisibility}
                    onChange={(e) =>
                      setEditVisibility(e.target.value === 'private' ? 'private' : 'public')
                    }
                    className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#121218] px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                  >
                    <option value="public">Public</option>
                    <option value="private">Private</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-neutral-300">Category</label>
                <input
                  type="text"
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-black/50 px-3 text-sm text-white focus:border-red-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingTrack(null)}
                className="min-h-[44px] rounded-xl border border-white/15 px-4 text-xs font-semibold text-neutral-300 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="min-h-[44px] rounded-xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
              >
                {savingEdit ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
