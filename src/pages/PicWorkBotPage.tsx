import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Bookmark,
  Check,
  CheckCircle2,
  Columns,
  Copy,
  Download,
  History,
  Image as ImageIcon,
  Layers,
  Palette,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Heart,
  Search,
  Shield,
  Users,
} from 'lucide-react';
import picWorkBanner from '../assets/images/picwork_studio_banner_1796667194643.jpg';
import { useAuth } from '../context/AuthContext';
import {
  deleteFirestorePicWorkProject,
  syncPicWorkProjectToFirestore,
} from '../lib/firestore-picwork';
import {
  recordPhotoSearchHistoryToFirestore,
  removePhotoFavoriteFromFirestore,
  syncGroupPhotoConfigToFirestore,
  syncPhotoFavoriteToFirestore,
  syncPhotoGallerySessionToFirestore,
} from '../lib/firestore-photo-studio';

type PicWorkSection =
  | 'photo_search_gallery'
  | 'ai_vision_tools'
  | 'group_photo_manager'
  | 'ai_photo_studio'
  | 'background_studio'
  | 'ai_enhance_studio'
  | 'logo_thumbnail_studio'
  | 'collage_studio'
  | 'filter_studio'
  | 'image_converter'
  | 'editing_history'
  | 'saved_projects'
  | 'usage_statistics';

type PicWorkTool =
  | 'ai_edit'
  | 'ai_tools'
  | 'remove_bg'
  | 'bg_blur'
  | 'bg_color'
  | 'upscale'
  | 'denoise'
  | 'sharpen'
  | 'restore'
  | 'colorize'
  | 'cartoon'
  | 'avatar'
  | 'logo'
  | 'thumbnail'
  | 'collage'
  | 'meme'
  | 'watermark'
  | 'compress'
  | 'rotate'
  | 'flip'
  | 'border'
  | 'frame'
  | 'shadow'
  | 'brightness'
  | 'contrast'
  | 'saturation'
  | 'palette'
  | 'img_info'
  | 'enhance'
  | 'filter'
  | 'crop_resize'
  | 'grayscale'
  | 'to_sticker'
  | 'text_overlay'
  | 'convert';

type FilterPreset =
  | 'royal_gold'
  | 'neon_purple'
  | 'cyber_blue'
  | 'noir'
  | 'vivid'
  | 'warm_sunset'
  | 'vintage'
  | 'cool_ice';

type OutputFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'tiff';

interface ToolCatalogItem {
  id: PicWorkTool;
  label: string;
  section: PicWorkSection;
  command: string;
  requiresAi: boolean;
  allowsTextOnly: boolean;
  supportsSecondaryImages: boolean;
  description: string;
}

interface StudioSectionDef {
  id: PicWorkSection;
  label: string;
  description: string;
}

interface PicWorkStatusResponse {
  ok: boolean;
  engine: string;
  aiAvailable: boolean;
  aiError: string | null;
  freeDailyLimit: number;
  maxFileBytes: number;
  recentOperationsCount: number;
}

interface PicWorkProcessResponse {
  ok: boolean;
  editId?: number | null;
  tool: PicWorkTool;
  section: PicWorkSection;
  imageDataUrl: string;
  mimeType: string;
  extension: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  outputBytes: number;
  summary: string;
  paletteColors: string[] | null;
  imageInfo: Record<string, unknown> | null;
  aiInsights: { caption: string; tags: string[]; appliedAdjustments: string } | null;
  usage?: { dailyUsed: number; dailyLimit: number; totalCount: number; remainingToday: number };
}

interface HistoryRow {
  id: number;
  tool: PicWorkTool;
  studioSection: string;
  source: string;
  originalWidth: number;
  originalHeight: number;
  outputFormat: string;
  outputWidth: number;
  outputHeight: number;
  outputBytes: number;
  summary: string;
  previewDataUrl: string | null;
  createdAt: string;
}

interface SavedProjectRow {
  id: number;
  title: string;
  studioSection: string;
  tool: PicWorkTool;
  settingsJson: Record<string, unknown>;
  thumbnailDataUrl: string | null;
  width: number;
  height: number;
  isPrivate: boolean;
  updatedAt: string;
}

interface UsageResponse {
  ok: boolean;
  dateKey: string;
  dailyUsed: number;
  dailyLimit: number;
  remainingToday: number;
  dailyBytesProcessed: number;
  allTimeEdits: number;
  allTimeOutputBytes: number;
  topTools: Array<{ tool: string; count: number }>;
}

interface StockPhotoItem {
  id: string;
  provider: 'pexels' | 'unsplash' | 'pixabay';
  title: string;
  photographer: string;
  photographerUrl: string | null;
  imageUrl: string;
  thumbUrl: string;
  sourcePageUrl: string;
  width: number;
  height: number;
  category: string;
}

interface PhotoFavoriteRow {
  id?: number;
  photoId: string;
  provider: string;
  title: string;
  photographer: string;
  imageUrl: string;
  thumbUrl: string;
  sourcePageUrl: string;
  category: string;
  width: number;
  height: number;
}

interface PhotoSearchHistoryRow {
  id: number;
  query: string;
  category: string;
  provider: string;
  resultCount: number;
  createdAt: string;
}

interface GroupPhotoRow {
  groupId: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  welcomePhotoConfigured: boolean;
  welcomePhotoCaption: string | null;
  logoConfigured: boolean;
  history: Array<{
    id: string;
    kind: string;
    fileId: string;
    caption: string;
    updatedBy: string;
    updatedAt: string;
  }>;
  updatedAt: string | null;
}

interface PhotoStudioStatusPayload {
  ok: boolean;
  providers: { pexels: boolean; unsplash: boolean; pixabay: boolean };
  geminiConfigured: boolean;
  categories: string[];
  totals: { favoritesCount: number; searchesCount: number; groupConfigsCount: number };
}

interface AiVisionResult {
  mode: 'describe' | 'caption' | 'ocr' | 'enhance_plan';
  headline: string;
  description: string;
  caption: string;
  extractedText: string;
  tags: string[];
  enhanceTips: string[];
  backgroundEditTip: string;
}

const STUDIO_SECTIONS: StudioSectionDef[] = [
  { id: 'photo_search_gallery', label: 'Photo Search & Gallery', description: 'Licensed stock search, Prev/Next gallery, favorites & history' },
  { id: 'ai_vision_tools', label: 'AI Vision Tools', description: 'Gemini Describe, Captions, OCR text extraction & Enhance plan' },
  { id: 'group_photo_manager', label: 'Group Photo Manager', description: 'Welcome banners, Telegram group logos & admin history' },
  { id: 'ai_photo_studio', label: 'AI Photo Studio', description: 'AI edits, text, memes, watermarks, crop & stickers' },
  { id: 'background_studio', label: 'Background Studio', description: 'BG removal, blur, color replacement & shadows' },
  { id: 'ai_enhance_studio', label: 'AI Enhance Studio', description: 'Upscale, denoise, sharpen, restore & colorize' },
  { id: 'logo_thumbnail_studio', label: 'Logo & Thumbnail Studio', description: 'Vector crests, 16:9 HD thumbnails & circular avatars' },
  { id: 'collage_studio', label: 'Collage Studio', description: 'Multi-photo grid collages & studio remixes' },
  { id: 'filter_studio', label: 'Filter Studio', description: 'Presets, grayscale, cartoon ink, tone sliders, rotate & frame' },
  { id: 'image_converter', label: 'Image Converter', description: 'PNG/JPEG/WebP/AVIF/TIFF convert, compress & EXIF inspector' },
  { id: 'editing_history', label: 'Editing History', description: 'Private persisted edit log with deletion controls' },
  { id: 'saved_projects', label: 'Saved Projects', description: 'Saved templates synced to SQL & Firebase Firestore' },
  { id: 'usage_statistics', label: 'Usage Statistics', description: 'Daily free quota meter & format analytics' },
];

const FALLBACK_TOOLS: ToolCatalogItem[] = [
  { id: 'ai_edit', label: 'AI Photo Editor', section: 'ai_photo_studio', command: '/editphoto', requiresAi: true, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Gemini Vision guided photo edit' },
  { id: 'ai_tools', label: 'AI Auto Studio', section: 'ai_photo_studio', command: '/aiimg', requiresAi: true, allowsTextOnly: false, supportsSecondaryImages: false, description: 'AI lighting grade & captioning' },
  { id: 'text_overlay', label: 'Text on Photo', section: 'ai_photo_studio', command: '/addtext', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Royal Gold badge typography' },
  { id: 'meme', label: 'Meme Maker', section: 'ai_photo_studio', command: '/memegen', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Top & bottom meme caption composer' },
  { id: 'watermark', label: 'Watermark Creator', section: 'ai_photo_studio', command: '/watermark', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Translucent corner & diagonal stamp' },
  { id: 'crop_resize', label: 'Crop & Resize', section: 'ai_photo_studio', command: '/crop', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Aspect ratio crop & WxH resize' },
  { id: 'to_sticker', label: 'Image to Sticker', section: 'ai_photo_studio', command: '/sticker', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: '512x512 Telegram WebP sticker' },
  { id: 'remove_bg', label: 'Background Removal', section: 'background_studio', command: '/removebg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Transparent PNG cutout' },
  { id: 'bg_blur', label: 'Background Blur', section: 'background_studio', command: '/bgblur', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Portrait bokeh background blur' },
  { id: 'bg_color', label: 'Background Color', section: 'background_studio', command: '/bgcolor', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Solid studio color backdrop' },
  { id: 'shadow', label: 'Shadow Effects', section: 'background_studio', command: '/shadow', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Floating Gaussian drop shadow' },
  { id: 'upscale', label: 'AI Upscaling', section: 'ai_enhance_studio', command: '/upscale', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Lanczos3 2x-4x super resolution' },
  { id: 'denoise', label: 'Image Denoising', section: 'ai_enhance_studio', command: '/denoise', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Median sensor grain reduction' },
  { id: 'sharpen', label: 'Image Sharpening', section: 'ai_enhance_studio', command: '/sharpen', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Unsharp micro-detail enhancement' },
  { id: 'restore', label: 'Old Photo Restoration', section: 'ai_enhance_studio', command: '/restore', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Scratch & tonal range recovery' },
  { id: 'colorize', label: 'Photo Colorization', section: 'ai_enhance_studio', command: '/colorize', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Rich color restoration for B&W' },
  { id: 'enhance', label: 'Auto Studio Enhance', section: 'ai_enhance_studio', command: '/enhance', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'One-tap dynamic exposure boost' },
  { id: 'logo', label: 'Logo Creator', section: 'logo_thumbnail_studio', command: '/logo', requiresAi: false, allowsTextOnly: true, supportsSecondaryImages: false, description: '1024x1024 luxury brand crest PNG' },
  { id: 'thumbnail', label: 'Thumbnail Creator', section: 'logo_thumbnail_studio', command: '/thumbnail', requiresAi: false, allowsTextOnly: true, supportsSecondaryImages: false, description: '1280x720 16:9 HD headline card' },
  { id: 'avatar', label: 'Avatar Creator', section: 'logo_thumbnail_studio', command: '/avatar', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: '512x512 framed circular avatar' },
  { id: 'collage', label: 'Collage Maker', section: 'collage_studio', command: '/collage', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: true, description: '2-4 photo grid or 2x2 studio remix' },
  { id: 'filter', label: 'Studio Filters', section: 'filter_studio', command: '/picfilter', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: '8 curated studio color grades' },
  { id: 'grayscale', label: 'Grayscale B&W', section: 'filter_studio', command: '/grayscale', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'True monochrome studio conversion' },
  { id: 'cartoon', label: 'Cartoon Effects', section: 'filter_studio', command: '/cartoon', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Cel-shaded posterization + ink edges' },
  { id: 'brightness', label: 'Brightness Adjust', section: 'filter_studio', command: '/brightness', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Precision luminance multiplier' },
  { id: 'contrast', label: 'Contrast Adjust', section: 'filter_studio', command: '/contrast', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Linear tonal slope boost' },
  { id: 'saturation', label: 'Saturation Adjust', section: 'filter_studio', command: '/saturation', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Chroma intensity multiplier' },
  { id: 'rotate', label: 'Image Rotation', section: 'filter_studio', command: '/rotate', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Rotate 90/180/270 or custom angle' },
  { id: 'flip', label: 'Image Flip', section: 'filter_studio', command: '/flipimg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Mirror horizontal or vertical' },
  { id: 'border', label: 'Image Borders', section: 'filter_studio', command: '/border', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Custom-hex uniform border frame' },
  { id: 'frame', label: 'Photo Frames', section: 'filter_studio', command: '/frame', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Gold, Neon Purple, Polaroid frames' },
  { id: 'palette', label: 'Color Palette Extract', section: 'filter_studio', command: '/palette', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Dominant 6-hex swatch card' },
  { id: 'convert', label: 'Image Converter', section: 'image_converter', command: '/convertimg', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'PNG, JPEG, WebP, AVIF & TIFF' },
  { id: 'compress', label: 'Image Compression', section: 'image_converter', command: '/compress', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Smart perceptual file compression' },
  { id: 'img_info', label: 'Image Info & EXIF', section: 'image_converter', command: '/imginfo', requiresAi: false, allowsTextOnly: false, supportsSecondaryImages: false, description: 'Dimensions, space, channels & EXIF' },
];

const FILTER_PRESETS: Array<{ id: FilterPreset; label: string; accent: string }> = [
  { id: 'royal_gold', label: 'Royal Gold', accent: '#f5c451' },
  { id: 'neon_purple', label: 'Neon Purple', accent: '#a855f7' },
  { id: 'cyber_blue', label: 'Cyber Blue', accent: '#38bdf8' },
  { id: 'vivid', label: 'Vivid Studio', accent: '#ec4899' },
  { id: 'noir', label: 'Obsidian Noir', accent: '#94a3b8' },
  { id: 'warm_sunset', label: 'Warm Sunset', accent: '#fb923c' },
  { id: 'vintage', label: 'Vintage Film', accent: '#d97706' },
  { id: 'cool_ice', label: 'Cool Ice', accent: '#7dd3fc' },
];

function formatKb(bytes: number): string {
  if (!bytes) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PicWorkBotPage() {
  const { user, getIdToken } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const secondaryInputRef = useRef<HTMLInputElement | null>(null);

  const [bannerFailed, setBannerFailed] = useState(false);
  const [activeSection, setActiveSection] = useState<PicWorkSection>('ai_photo_studio');
  const [catalog, setCatalog] = useState<ToolCatalogItem[]>(FALLBACK_TOOLS);
  const [status, setStatus] = useState<PicWorkStatusResponse | null>(null);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [projects, setProjects] = useState<SavedProjectRow[]>([]);

  const [selectedTool, setSelectedTool] = useState<PicWorkTool>('ai_edit');
  const [sourceImageUrl, setSourceImageUrl] = useState<string | null>(null);
  const [secondaryImages, setSecondaryImages] = useState<string[]>([]);
  const [sourceFileName, setSourceFileName] = useState<string>('');
  const [sourceBytes, setSourceBytes] = useState<number>(0);
  const [sourceDims, setSourceDims] = useState<{ w: number; h: number } | null>(null);

  // Tool parameters
  const [aiPrompt, setAiPrompt] = useState('Enhance with luxury Royal Gold highlights and crisp depth');
  const [tolerance, setTolerance] = useState(44);
  const [blurSigma, setBlurSigma] = useState(14);
  const [bgColor, setBgColor] = useState('#180C2E');
  const [scaleFactor, setScaleFactor] = useState(2);
  const [strength, setStrength] = useState(3);
  const [colorTone, setColorTone] = useState<'warm' | 'vivid' | 'natural'>('natural');
  const [avatarTheme, setAvatarTheme] = useState<'gold' | 'purple' | 'neon'>('gold');
  const [frameStyle, setFrameStyle] = useState<'royal_gold' | 'neon_purple' | 'polaroid' | 'obsidian'>('royal_gold');
  const [brandName, setBrandName] = useState('KRISH PRO');
  const [subtitle, setSubtitle] = useState('GROUP RANKING PRO');
  const [topText, setTopText] = useState('KRISH GROUP RANKING PRO');
  const [bottomText, setBottomText] = useState('NUMBER ONE ON TELEGRAM');
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.45);
  const [angle, setAngle] = useState(90);
  const [flipDirection, setFlipDirection] = useState<'horizontal' | 'vertical'>('horizontal');
  const [borderSize, setBorderSize] = useState(28);
  const [borderColor, setBorderColor] = useState('#F5C451');
  const [brightnessVal, setBrightnessVal] = useState(1.25);
  const [contrastVal, setContrastVal] = useState(1.3);
  const [saturationVal, setSaturationVal] = useState(1.45);
  const [filterPreset, setFilterPreset] = useState<FilterPreset>('royal_gold');
  const [aspectRatio, setAspectRatio] = useState<'original' | '1:1' | '16:9' | '4:3' | '9:16'>('1:1');
  const [customWidth, setCustomWidth] = useState('');
  const [customHeight, setCustomHeight] = useState('');
  const [roundedSticker, setRoundedSticker] = useState(true);
  const [overlayText, setOverlayText] = useState('KRISH GROUP RANKING PRO');
  const [textPosition, setTextPosition] = useState<'top' | 'center' | 'bottom'>('bottom');
  const [textColor, setTextColor] = useState('#F5C451');
  const [outputFormat, setOutputFormat] = useState<OutputFormat>('png');
  const [quality, setQuality] = useState(92);

  // Compare & workflow state
  const [compareMode, setCompareMode] = useState<'slider' | 'side_by_side'>('slider');
  const [sliderPos, setSliderPos] = useState(50);
  const [processing, setProcessing] = useState(false);
  const [processError, setProcessError] = useState<string | null>(null);
  const [result, setResult] = useState<PicWorkProcessResponse | null>(null);
  const [projectTitle, setProjectTitle] = useState('');
  const [savingProject, setSavingProject] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // KRISH PHOTO STUDIO PRO state (Real Search, Gallery, Favorites, History, AI Vision, Group Photos)
  const [psStatus, setPsStatus] = useState<PhotoStudioStatusPayload | null>(null);
  const [psQuery, setPsQuery] = useState('luxury gold skyline');
  const [psCategory, setPsCategory] = useState('all');
  const [psProvider, setPsProvider] = useState<'auto' | 'all' | 'pexels' | 'unsplash' | 'pixabay'>('auto');
  const [psPage, setPsPage] = useState(1);
  const [psTotalPages, setPsTotalPages] = useState(1);
  const [psResults, setPsResults] = useState<StockPhotoItem[]>([]);
  const [psActiveIdx, setPsActiveIdx] = useState<number | null>(null);
  const [psSearching, setPsSearching] = useState(false);
  const [psSearchError, setPsSearchError] = useState<string | null>(null);
  const [psFavorites, setPsFavorites] = useState<PhotoFavoriteRow[]>([]);
  const [psHistory, setPsHistory] = useState<PhotoSearchHistoryRow[]>([]);
  const [psGroupConfigs, setPsGroupConfigs] = useState<GroupPhotoRow[]>([]);
  const [psCaptionDrafts, setPsCaptionDrafts] = useState<Record<number, string>>({});
  const [psSavingGroupId, setPsSavingGroupId] = useState<number | null>(null);

  const [aiVisionMode, setAiVisionMode] = useState<'describe' | 'caption' | 'ocr' | 'enhance_plan'>('describe');
  const [aiVisionCustomPrompt, setAiVisionCustomPrompt] = useState('');
  const [aiVisionLoading, setAiVisionLoading] = useState(false);
  const [aiVisionError, setAiVisionError] = useState<string | null>(null);
  const [aiVisionResult, setAiVisionResult] = useState<AiVisionResult | null>(null);
  const [aiVisionPhotoUrl, setAiVisionPhotoUrl] = useState('');

  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const h: Record<string, string> = {};
    if (user) {
      const tok = await getIdToken().catch(() => null);
      if (tok) h.Authorization = `Bearer ${tok}`;
    }
    return h;
  }, [user, getIdToken]);

  const refreshMeta = useCallback(async () => {
    try {
      const headers = await authHeaders();
      const [sRes, tRes, uRes, psRes] = await Promise.all([
        fetch('/api/picwork/status'),
        fetch('/api/picwork/tools'),
        fetch('/api/picwork/usage', { headers }),
        fetch('/api/photo-studio/status', { headers }),
      ]);
      if (sRes.ok) setStatus(await sRes.json());
      if (tRes.ok) {
        const tj = await tRes.json();
        if (Array.isArray(tj.tools) && tj.tools.length > 0) setCatalog(tj.tools);
      }
      if (uRes.ok) setUsage(await uRes.json());
      if (psRes.ok) setPsStatus(await psRes.json());
    } catch {
      // ignore transient network check
    }
  }, [authHeaders]);

  const loadPhotoStudioUserData = useCallback(async () => {
    if (!user) return;
    try {
      const headers = await authHeaders();
      const [favRes, histRes, grpRes] = await Promise.all([
        fetch('/api/photo-studio/favorites', { headers }),
        fetch('/api/photo-studio/history', { headers }),
        fetch('/api/photo-studio/group-photos', { headers }),
      ]);
      if (favRes.ok) {
        const fb = await favRes.json();
        setPsFavorites(fb.items || []);
      }
      if (histRes.ok) {
        const hb = await histRes.json();
        setPsHistory(hb.items || []);
      }
      if (grpRes.ok) {
        const gb = await grpRes.json();
        const items = (gb.items || []) as GroupPhotoRow[];
        setPsGroupConfigs(items);
        const drafts: Record<number, string> = {};
        items.forEach((g) => {
          drafts[g.groupId] = g.welcomePhotoCaption || '';
        });
        setPsCaptionDrafts(drafts);
      }
    } catch {
      // ignore transient check
    }
  }, [user, authHeaders]);

  const loadHistory = useCallback(async () => {
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/picwork/history?limit=30', { headers });
      if (res.ok) {
        const b = await res.json();
        setHistory(b.history || []);
      }
    } catch {
      // ignore
    }
  }, [authHeaders]);

  const loadProjects = useCallback(async () => {
    try {
      const headers = await authHeaders();
      const res = await fetch('/api/picwork/projects', { headers });
      if (res.ok) {
        const b = await res.json();
        setProjects(b.projects || []);
      }
    } catch {
      // ignore
    }
  }, [authHeaders]);

  useEffect(() => {
    refreshMeta();
    loadHistory();
    loadProjects();
    loadPhotoStudioUserData();
  }, [refreshMeta, loadHistory, loadProjects, loadPhotoStudioUserData]);

  const sectionTools = catalog.filter((t) => t.section === activeSection);
  const isToolSection = sectionTools.length > 0;

  const handleSelectSection = (sec: PicWorkSection) => {
    setActiveSection(sec);
    setProcessError(null);
    const first = catalog.find((t) => t.section === sec);
    if (first) setSelectedTool(first.id);
    if (sec === 'editing_history') loadHistory();
    if (sec === 'saved_projects') loadProjects();
    if (sec === 'usage_statistics') refreshMeta();
    if (sec === 'photo_search_gallery' || sec === 'group_photo_manager') loadPhotoStudioUserData();
  };

  const handleFileSelected = useCallback((file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setProcessError('Unsupported file type. Upload JPG, JPEG, PNG, WebP, AVIF, or GIF.');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setProcessError('Maximum upload size is 12 MB.');
      return;
    }

    setProcessError(null);
    setResult(null);
    setSourceFileName(file.name);
    setSourceBytes(file.size);

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setSourceImageUrl(dataUrl);
      const img = new Image();
      img.onload = () => setSourceDims({ w: img.naturalWidth, h: img.naturalHeight });
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }, []);

  const handleSecondaryFiles = (files: FileList | null) => {
    if (!files) return;
    const list = Array.from(files).slice(0, 3);
    list.forEach((f) => {
      if (!f.type.startsWith('image/') || f.size > 12 * 1024 * 1024) return;
      const r = new FileReader();
      r.onload = () => {
        setSecondaryImages((prev) => [...prev, String(r.result || '')].slice(0, 3));
      };
      r.readAsDataURL(f);
    });
  };

  const activeToolDef = catalog.find((t) => t.id === selectedTool) || catalog[0];

  const handleProcessImage = async () => {
    if (!sourceImageUrl && !activeToolDef.allowsTextOnly) {
      setProcessError('Upload an image first to run this PIC WORK Studio tool.');
      return;
    }

    setProcessing(true);
    setProcessError(null);
    setNotice(null);

    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await authHeaders()),
      };

      const optionsPayload: Record<string, unknown> = {
        format: selectedTool === 'convert' ? (outputFormat === 'png' ? 'webp' : outputFormat) : outputFormat,
        quality: selectedTool === 'compress' ? Math.min(80, quality) : quality,
        prompt: aiPrompt.trim() || undefined,
        tolerance,
        blurSigma,
        bgColor,
        scaleFactor,
        strength,
        colorTone,
        avatarTheme,
        frameStyle,
        brandName,
        subtitle,
        topText,
        bottomText,
        watermarkOpacity,
        angle,
        flipDirection,
        borderSize,
        borderColor,
        brightness: brightnessVal,
        contrast: contrastVal,
        saturation: saturationVal,
        filter: filterPreset,
        aspectRatio,
        width: customWidth && Number(customWidth) >= 32 ? Number(customWidth) : undefined,
        height: customHeight && Number(customHeight) >= 32 ? Number(customHeight) : undefined,
        roundedSticker,
        text: selectedTool === 'thumbnail' ? overlayText || brandName : overlayText.trim(),
        textPosition,
        textColor,
      };

      const res = await fetch('/api/picwork/process', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64: sourceImageUrl,
          secondaryImagesBase64: selectedTool === 'collage' ? secondaryImages : undefined,
          tool: selectedTool,
          source: 'web',
          options: optionsPayload,
        }),
      });

      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error || `Processing failed (${res.status}).`);
      }

      setResult(body as PicWorkProcessResponse);
      refreshMeta();
      loadHistory();
    } catch (err) {
      setProcessError(err instanceof Error ? err.message : 'Image processing failed.');
    } finally {
      setProcessing(false);
    }
  };

  const handleSaveProject = async () => {
    if (!result) return;
    setSavingProject(true);
    setNotice(null);
    setProcessError(null);
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(await authHeaders()),
      };
      const title = projectTitle.trim() || `${activeToolDef.label} (${new Date().toLocaleDateString()})`;
      const res = await fetch('/api/picwork/projects', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title,
          tool: result.tool,
          studioSection: result.section,
          settingsJson: { format: result.extension, width: result.width, height: result.height },
          thumbnailDataUrl: result.imageDataUrl.length < 360_000 ? result.imageDataUrl : null,
          outputMimeType: result.mimeType,
          width: result.width,
          height: result.height,
          isPrivate: true,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Could not save project.');

      if (user && body.project?.id) {
        await syncPicWorkProjectToFirestore({
          projectId: body.project.id,
          title,
          studioSection: result.section,
          tool: result.tool,
          settingsJson: { format: result.extension },
          outputMimeType: result.mimeType,
          width: result.width,
          height: result.height,
          isPrivate: true,
        }).catch(() => {});
      }

      setProjectTitle('');
      setNotice(`Saved "${title}" to Saved Projects.`);
      loadProjects();
    } catch (err) {
      setProcessError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingProject(false);
    }
  };

  const handleDeleteHistory = async (id: number) => {
    const headers = await authHeaders();
    await fetch(`/api/picwork/history/${id}`, { method: 'DELETE', headers });
    setHistory((prev) => prev.filter((h) => h.id !== id));
  };

  const handleClearHistory = async () => {
    const headers = await authHeaders();
    await fetch('/api/picwork/history', { method: 'DELETE', headers });
    setHistory([]);
    setNotice('Editing history cleared.');
  };

  const handleDeleteProject = async (id: number) => {
    const headers = await authHeaders();
    await fetch(`/api/picwork/projects/${id}`, { method: 'DELETE', headers });
    if (user) deleteFirestorePicWorkProject(id).catch(() => {});
    setProjects((prev) => prev.filter((p) => p.id !== id));
  };

  const handleDownloadResult = () => {
    if (!result?.imageDataUrl) return;
    const link = document.createElement('a');
    link.href = result.imageDataUrl;
    const baseName = (sourceFileName || 'krish_picwork').replace(/\.[^.]+$/, '');
    link.download = `${baseName}_${result.tool}.${result.extension}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleStockSearch = async (targetPage = 1, overrideQuery?: string) => {
    const qText = (overrideQuery ?? psQuery).trim();
    if (!qText) {
      setPsSearchError('Enter a search term to query configured photo providers.');
      return;
    }
    setPsSearching(true);
    setPsSearchError(null);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
      const res = await fetch('/api/photo-studio/search', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: qText,
          category: psCategory,
          provider: psProvider,
          page: targetPage,
          perPage: 12,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setPsResults([]);
        setPsActiveIdx(null);
        setPsSearchError(body?.error || `Photo search unavailable (${res.status}).`);
        return;
      }
      const items = (body.photos || []) as StockPhotoItem[];
      setPsResults(items);
      setPsPage(body.page || targetPage);
      setPsTotalPages(body.totalPages || 1);
      setPsActiveIdx(items.length > 0 ? 0 : null);

      if (user) {
        recordPhotoSearchHistoryToFirestore({
          query: qText,
          category: body.category || psCategory,
          provider: body.provider || psProvider,
          resultCount: items.length,
        }).catch(() => {});
        syncPhotoGallerySessionToFirestore({
          query: qText,
          category: body.category || psCategory,
          provider: body.provider || psProvider,
          page: body.page || targetPage,
          currentIndex: 0,
          items,
        }).catch(() => {});
        loadPhotoStudioUserData();
      }
    } catch (err) {
      setPsSearchError(err instanceof Error ? err.message : 'Stock photo search failed.');
    } finally {
      setPsSearching(false);
    }
  };

  const handleToggleFavorite = async (photo: StockPhotoItem) => {
    if (!user) {
      setPsSearchError('Sign in to save personal favorite photos across devices.');
      return;
    }
    const exists = psFavorites.some((f) => f.photoId === photo.id);
    const headers = await authHeaders();
    if (exists) {
      await fetch(`/api/photo-studio/favorites/${encodeURIComponent(photo.id)}`, {
        method: 'DELETE',
        headers,
      });
      setPsFavorites((prev) => prev.filter((f) => f.photoId !== photo.id));
      removePhotoFavoriteFromFirestore(photo.id).catch(() => {});
    } else {
      const res = await fetch('/api/photo-studio/favorites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          photoId: photo.id,
          provider: photo.provider,
          title: photo.title,
          photographer: photo.photographer,
          imageUrl: photo.imageUrl,
          thumbUrl: photo.thumbUrl,
          sourcePageUrl: photo.sourcePageUrl,
          category: photo.category,
          width: photo.width,
          height: photo.height,
        }),
      });
      if (res.ok) {
        const b = await res.json();
        if (b.item) setPsFavorites((prev) => [b.item, ...prev.filter((x) => x.photoId !== photo.id)]);
        syncPhotoFavoriteToFirestore({
          photoId: photo.id,
          provider: photo.provider,
          title: photo.title,
          photographer: photo.photographer,
          imageUrl: photo.imageUrl,
          thumbUrl: photo.thumbUrl,
          sourcePageUrl: photo.sourcePageUrl,
          category: photo.category,
          width: photo.width,
          height: photo.height,
        }).catch(() => {});
        setNotice(`Saved "${photo.title.slice(0, 40)}" to Favorites.`);
      }
    }
  };

  const handleLoadStockPhotoIntoEditor = async (
    photo: StockPhotoItem,
    quickTool: 'grayscale' | 'filter' | 'enhance' | 'to_sticker' = 'enhance'
  ) => {
    setProcessing(true);
    setProcessError(null);
    setPsSearchError(null);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
      const res = await fetch('/api/photo-studio/proxy-process', {
        method: 'POST',
        headers,
        body: JSON.stringify({ photoUrl: photo.imageUrl, tool: quickTool }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || 'Could not load stock photo into editor.');
      setSourceImageUrl(body.imageBase64);
      setSourceFileName(`${photo.provider}_${photo.id.replace(/[:/]/g, '_')}.${body.extension || 'png'}`);
      setSourceDims({ w: body.width, h: body.height });
      setActiveSection('filter_studio');
      setSelectedTool(quickTool);
      setNotice(`Loaded ${photo.provider.toUpperCase()} photo into Studio Editor.`);
    } catch (err) {
      setPsSearchError(err instanceof Error ? err.message : 'Unable to process remote stock photo.');
    } finally {
      setProcessing(false);
    }
  };

  const handleRunAiVision = async (overrideUrl?: string) => {
    const targetUrl = (overrideUrl || aiVisionPhotoUrl).trim();
    if (!sourceImageUrl && !targetUrl) {
      setAiVisionError('Upload a photo or provide an allowlisted HTTPS stock photo URL.');
      return;
    }
    setAiVisionLoading(true);
    setAiVisionError(null);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
      const res = await fetch('/api/photo-studio/ai-analyze', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64: !targetUrl && sourceImageUrl ? sourceImageUrl : undefined,
          photoUrl: targetUrl || undefined,
          mode: aiVisionMode,
          prompt: aiVisionCustomPrompt.trim() || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error || `AI analysis failed (${res.status}).`);
      setAiVisionResult(body as AiVisionResult);
    } catch (err) {
      setAiVisionError(err instanceof Error ? err.message : 'AI Vision analysis failed.');
    } finally {
      setAiVisionLoading(false);
    }
  };

  const handleSaveGroupPhotoSettings = async (g: GroupPhotoRow, clearWelcomePhoto = false) => {
    setPsSavingGroupId(g.groupId);
    setNotice(null);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
      const caption = clearWelcomePhoto ? null : (psCaptionDrafts[g.groupId] ?? '');
      const res = await fetch('/api/photo-studio/group-photos', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          groupId: g.groupId,
          welcomePhotoCaption: caption,
          clearWelcomePhoto,
        }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error || 'Could not update group photo configuration.');
      }
      syncGroupPhotoConfigToFirestore({
        telegramChatId: g.telegramChatId,
        welcomePhotoFileId: clearWelcomePhoto ? '' : g.welcomePhotoConfigured ? 'configured' : '',
        welcomePhotoCaption: caption || '',
        logoFileId: g.logoConfigured ? 'configured' : '',
        history: g.history,
        isPublic: true,
      }).catch(() => {});
      setNotice(clearWelcomePhoto ? `Cleared welcome photo for ${g.title}.` : `Updated welcome photo caption for ${g.title}.`);
      loadPhotoStudioUserData();
    } catch (err) {
      setProcessError(err instanceof Error ? err.message : 'Update failed.');
    } finally {
      setPsSavingGroupId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl border border-amber-400/25 bg-[#090910] min-h-[200px] flex items-end">
        {!bannerFailed ? (
          <img
            src={picWorkBanner}
            alt="KRISH PHOTO STUDIO PRO & PIC WORK BOT"
            referrerPolicy="no-referrer"
            onError={() => setBannerFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-50"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-purple-950/70 via-[#090910] to-amber-950/50" />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#060609] via-[#060609]/80 to-[#060609]/30"
        />
        <div className="relative z-10 w-full p-5 sm:p-8 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-1.5">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
              KRISH PHOTO STUDIO PRO · BLACK &amp; GOLD LUXURY EDITION
            </p>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
              Photo Search, AI Vision, Editor &amp; Group Studio
            </h1>
            <p className="text-sm text-zinc-300">
              Real stock photo search &amp; gallery, Gemini AI descriptions/captions/OCR, 27-tool Sharp studio editor, Sticker Studio &amp; Telegram Group Welcome Photo management.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {usage && (
              <div className="rounded-2xl border border-white/15 bg-black/60 backdrop-blur px-4 py-2 text-xs">
                <p className="text-zinc-400">Free Daily Quota</p>
                <p className="font-mono font-bold text-amber-300 tabular-nums">
                  {usage.dailyUsed} / {usage.dailyLimit} used
                </p>
              </div>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-400 text-[#07070c] font-bold text-sm shadow-lg shadow-amber-500/20 hover:brightness-105 transition"
            >
              <Upload className="w-4 h-4" />
              Upload Photo
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleFileSelected(e.target.files?.[0])}
            />
          </div>
        </div>
      </section>

      {/* 13 App Studio Sections Navigation */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        {STUDIO_SECTIONS.map((sec) => {
          const active = activeSection === sec.id;
          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => handleSelectSection(sec.id)}
              className={`rounded-2xl p-3 border text-left transition ${
                active
                  ? 'border-amber-400/75 bg-gradient-to-br from-purple-500/25 via-amber-500/15 to-transparent text-white shadow-lg shadow-purple-500/10'
                  : 'border-white/10 bg-[#0b0b13]/80 text-zinc-400 hover:border-purple-400/40 hover:text-zinc-200'
              }`}
            >
              <p className="text-xs font-bold truncate">{sec.label}</p>
              <p className="text-[10px] text-zinc-400 line-clamp-1 mt-0.5">{sec.description}</p>
            </button>
          );
        })}
      </div>

      {status && !status.aiAvailable && (
        <div className="rounded-2xl border border-amber-400/35 bg-amber-950/25 px-4 py-2.5 flex items-center gap-3 text-xs text-amber-200">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{status.aiError}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-950/25 px-4 py-2.5 flex items-center gap-2.5 text-xs text-emerald-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* SECTION VIEW: KRISH PHOTO STUDIO PRO — Real Photo Search & Gallery */}
      {activeSection === 'photo_search_gallery' && (
        <div className="space-y-6">
          <div className="glass-panel rounded-3xl border border-amber-400/25 p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                  <Search className="w-5 h-5 text-amber-300" />
                  Licensed Stock Photo Search &amp; Gallery
                </h2>
                <p className="text-xs text-zinc-400">
                  Real Pexels, Unsplash &amp; Pixabay API search with duplicate URL filtering, favorites, search history &amp; one-tap Studio editing. Bot commands: <code className="text-amber-300">/photosearch</code> · <code className="text-amber-300">/gallery</code> · <code className="text-amber-300">/favorites</code>
                </p>
              </div>
              {psStatus && (
                <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                  <span className={`px-2.5 py-1 rounded-lg border ${psStatus.providers.pexels ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300' : 'border-white/10 bg-black/40 text-zinc-400'}`}>
                    {psStatus.providers.pexels ? 'Pexels Ready' : 'Pexels Key Unset'}
                  </span>
                  <span className={`px-2.5 py-1 rounded-lg border ${psStatus.providers.unsplash ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300' : 'border-white/10 bg-black/40 text-zinc-400'}`}>
                    {psStatus.providers.unsplash ? 'Unsplash Ready' : 'Unsplash Key Unset'}
                  </span>
                  <span className={`px-2.5 py-1 rounded-lg border ${psStatus.providers.pixabay ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300' : 'border-white/10 bg-black/40 text-zinc-400'}`}>
                    {psStatus.providers.pixabay ? 'Pixabay Ready' : 'Pixabay Key Unset'}
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                type="text"
                value={psQuery}
                onChange={(e) => setPsQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleStockSearch(1);
                }}
                placeholder="Search photos (e.g. cyber neon skyline, royal gold architecture)..."
                className="glass-input md:col-span-6 rounded-xl px-3.5 py-2.5 text-sm"
              />
              <select
                value={psCategory}
                onChange={(e) => setPsCategory(e.target.value)}
                className="glass-input md:col-span-2 rounded-xl px-3 py-2.5 text-xs"
              >
                {(psStatus?.categories || ['all', 'nature', 'cyberpunk', 'luxury', 'abstract', 'business', 'technology', 'portrait', 'minimal']).map((c) => (
                  <option key={c} value={c}>{c.toUpperCase()}</option>
                ))}
              </select>
              <select
                value={psProvider}
                onChange={(e) => setPsProvider(e.target.value as typeof psProvider)}
                className="glass-input md:col-span-2 rounded-xl px-3 py-2.5 text-xs"
              >
                <option value="auto">Auto Provider</option>
                <option value="all">All Providers</option>
                <option value="pexels">Pexels Only</option>
                <option value="unsplash">Unsplash Only</option>
                <option value="pixabay">Pixabay Only</option>
              </select>
              <button
                type="button"
                disabled={psSearching}
                onClick={() => handleStockSearch(1)}
                className="md:col-span-2 min-h-[42px] rounded-xl bg-gradient-to-r from-amber-400 to-yellow-400 text-[#07070c] font-bold text-xs inline-flex items-center justify-center gap-1.5 hover:brightness-105 disabled:opacity-50"
              >
                {psSearching ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                Search
              </button>
            </div>

            {psSearchError && (
              <div className="rounded-2xl border border-amber-400/40 bg-amber-950/30 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-200">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-amber-100">{psSearchError}</p>
                  <p className="text-amber-300/80 mt-0.5">
                    Configure <code className="font-mono">PEXELS_API_KEY</code>, <code className="font-mono">UNSPLASH_ACCESS_KEY</code>, or <code className="font-mono">PIXABAY_API_KEY</code> on the server to enable live stock photo delivery. Local Studio Editor, AI Vision, and Group Photo tools remain fully active.
                  </p>
                </div>
              </div>
            )}

            {/* Gallery Active Lightbox (Prev / Next / Favorite / AI Describe / Send to Editor) */}
            {psActiveIdx !== null && psResults[psActiveIdx] && (
              <div className="rounded-2xl border border-amber-400/35 bg-[#07070d] p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                <div className="lg:col-span-7 relative aspect-video rounded-xl overflow-hidden bg-black flex items-center justify-center">
                  <img
                    src={psResults[psActiveIdx].imageUrl}
                    alt={psResults[psActiveIdx].title}
                    referrerPolicy="no-referrer"
                    className="max-h-full max-w-full object-contain"
                  />
                  <button
                    type="button"
                    disabled={psActiveIdx <= 0}
                    onClick={() => setPsActiveIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-xl bg-black/75 border border-white/15 text-white flex items-center justify-center disabled:opacity-30"
                    title="Previous Photo"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    disabled={psActiveIdx >= psResults.length - 1}
                    onClick={() => setPsActiveIdx((i) => (i !== null && i < psResults.length - 1 ? i + 1 : i))}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-xl bg-black/75 border border-white/15 text-white flex items-center justify-center disabled:opacity-30"
                    title="Next Photo"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
                <div className="lg:col-span-5 space-y-3">
                  <p className="text-[11px] font-mono uppercase tracking-wider text-amber-300">
                    Gallery Item {psActiveIdx + 1} / {psResults.length} · {psResults[psActiveIdx].provider}
                  </p>
                  <h3 className="font-display text-lg font-bold text-white leading-snug">
                    {psResults[psActiveIdx].title}
                  </h3>
                  <p className="text-xs text-zinc-400">
                    Photographer: <span className="text-zinc-200 font-semibold">{psResults[psActiveIdx].photographer}</span>
                    {psResults[psActiveIdx].width > 0 ? ` · ${psResults[psActiveIdx].width}×${psResults[psActiveIdx].height}` : ''}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleToggleFavorite(psResults[psActiveIdx])}
                      className="min-h-[38px] px-3.5 rounded-xl border border-amber-400/40 bg-amber-500/15 text-amber-200 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Heart className={`w-3.5 h-3.5 ${psFavorites.some((f) => f.photoId === psResults[psActiveIdx].id) ? 'fill-amber-400 text-amber-400' : ''}`} />
                      {psFavorites.some((f) => f.photoId === psResults[psActiveIdx].id) ? 'Favorited' : 'Favorite'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleLoadStockPhotoIntoEditor(psResults[psActiveIdx], 'grayscale')}
                      className="min-h-[38px] px-3.5 rounded-xl bg-purple-600/80 hover:bg-purple-600 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      Edit in Studio
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAiVisionPhotoUrl(psResults[psActiveIdx].imageUrl);
                        setActiveSection('ai_vision_tools');
                        handleRunAiVision(psResults[psActiveIdx].imageUrl);
                      }}
                      className="min-h-[38px] px-3.5 rounded-xl border border-purple-400/40 bg-purple-500/15 text-purple-200 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      AI Describe
                    </button>
                    <a
                      href={psResults[psActiveIdx].sourcePageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[38px] px-3 rounded-xl border border-white/15 bg-white/5 text-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Source
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* Results Grid */}
            {psResults.length > 0 && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {psResults.map((photo, idx) => (
                    <div
                      key={photo.id}
                      className={`group rounded-2xl border overflow-hidden bg-[#0b0b13] transition ${
                        psActiveIdx === idx ? 'border-amber-400 ring-1 ring-amber-400/50' : 'border-white/10 hover:border-purple-400/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setPsActiveIdx(idx)}
                        className="w-full aspect-[4/3] overflow-hidden bg-black block"
                      >
                        <img
                          src={photo.thumbUrl}
                          alt={photo.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                        />
                      </button>
                      <div className="p-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">{photo.title}</p>
                          <p className="text-[10px] text-zinc-400 truncate">{photo.photographer} · {photo.provider}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleToggleFavorite(photo)}
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-amber-300 shrink-0"
                          title="Save Favorite"
                        >
                          <Heart className={`w-3.5 h-3.5 ${psFavorites.some((f) => f.photoId === photo.id) ? 'fill-amber-400 text-amber-400' : ''}`} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-white/10 text-xs">
                  <button
                    type="button"
                    disabled={psPage <= 1 || psSearching}
                    onClick={() => handleStockSearch(psPage - 1)}
                    className="min-h-[36px] px-3.5 rounded-xl border border-white/15 bg-white/5 text-white font-semibold disabled:opacity-40"
                  >
                    Previous Page
                  </button>
                  <span className="font-mono text-amber-300">Page {psPage} / {psTotalPages}</span>
                  <button
                    type="button"
                    disabled={psPage >= psTotalPages || psSearching}
                    onClick={() => handleStockSearch(psPage + 1)}
                    className="min-h-[36px] px-3.5 rounded-xl border border-white/15 bg-white/5 text-white font-semibold disabled:opacity-40"
                  >
                    Next Page
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Saved Favorites & Search History Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="glass-panel rounded-3xl p-5 space-y-3">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <Heart className="w-4 h-4 text-amber-300" />
                Saved Favorites ({psFavorites.length})
              </h3>
              {!user ? (
                <p className="text-xs text-zinc-400">Sign in to view and sync your personal favorite photos.</p>
              ) : psFavorites.length === 0 ? (
                <p className="text-xs text-zinc-400">No favorite photos saved yet.</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[280px] overflow-y-auto pr-1">
                  {psFavorites.map((fav) => (
                    <div key={fav.photoId} className="rounded-xl border border-white/10 bg-[#0b0b13] p-2 space-y-1.5">
                      <img src={fav.thumbUrl} alt={fav.title} referrerPolicy="no-referrer" className="w-full h-20 object-cover rounded-lg" />
                      <p className="text-[11px] font-semibold text-white truncate">{fav.title}</p>
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="text-amber-300 uppercase">{fav.provider}</span>
                        <a href={fav.sourcePageUrl} target="_blank" rel="noopener noreferrer" className="text-purple-300 hover:underline">Open</a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="glass-panel rounded-3xl p-5 space-y-3">
              <h3 className="font-display text-base font-bold text-white flex items-center gap-2">
                <History className="w-4 h-4 text-purple-300" />
                Recent Search History ({psHistory.length})
              </h3>
              {!user ? (
                <p className="text-xs text-zinc-400">Sign in to inspect your personal photo search history.</p>
              ) : psHistory.length === 0 ? (
                <p className="text-xs text-zinc-400">No search history recorded yet.</p>
              ) : (
                <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
                  {psHistory.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        setPsQuery(h.query);
                        setPsCategory(h.category);
                        handleStockSearch(1, h.query);
                      }}
                      className="w-full text-left rounded-xl border border-white/10 bg-[#0b0b13] hover:border-amber-400/40 px-3 py-2 flex items-center justify-between gap-2 text-xs transition"
                    >
                      <span className="font-semibold text-white truncate">{h.query}</span>
                      <span className="font-mono text-[11px] text-amber-300 shrink-0">{h.category} · {h.resultCount}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION VIEW: AI Vision Tools (Describe / Caption / OCR / Enhance Plan) */}
      {activeSection === 'ai_vision_tools' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 glass-panel rounded-3xl border border-amber-400/25 p-5 space-y-4">
            <div>
              <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                <Eye className="w-5 h-5 text-amber-300" />
                Gemini AI Vision Tools
              </h2>
              <p className="text-xs text-zinc-400">
                Inspect uploaded or stock photos with <code className="text-amber-300">/aidescribe</code>, <code className="text-amber-300">/aicaption</code>, and <code className="text-amber-300">/ocr</code>.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'describe', label: 'AI Describe' },
                  { id: 'caption', label: 'Captions & Tags' },
                  { id: 'ocr', label: 'Extract Text (OCR)' },
                  { id: 'enhance_plan', label: 'Enhance & BG Plan' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setAiVisionMode(m.id)}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition ${
                    aiVisionMode === m.id
                      ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                      : 'border-white/10 bg-[#0b0b12] text-zinc-300 hover:border-purple-400/40'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <input
              type="url"
              value={aiVisionPhotoUrl}
              onChange={(e) => setAiVisionPhotoUrl(e.target.value)}
              placeholder="Optional allowlisted HTTPS photo URL (or use uploaded photo)..."
              className="glass-input w-full rounded-xl px-3 py-2.5 text-xs"
            />
            <textarea
              rows={2}
              value={aiVisionCustomPrompt}
              onChange={(e) => setAiVisionCustomPrompt(e.target.value)}
              placeholder="Optional custom focus (e.g. translate extracted text to English or highlight luxury colors)..."
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            />

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[42px] px-4 rounded-xl border border-white/15 bg-white/5 text-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                {sourceImageUrl ? 'Change Upload' : 'Upload Image'}
              </button>
              <button
                type="button"
                disabled={aiVisionLoading || (!sourceImageUrl && !aiVisionPhotoUrl.trim())}
                onClick={() => handleRunAiVision()}
                className="flex-1 min-h-[42px] px-4 rounded-xl bg-gradient-to-r from-purple-600 via-fuchsia-600 to-amber-500 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-45"
              >
                {aiVisionLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {aiVisionLoading ? 'Analyzing...' : 'Run AI Vision'}
              </button>
            </div>

            {aiVisionError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-200">
                {aiVisionError}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 glass-panel rounded-3xl p-5 space-y-4">
            <h3 className="font-display text-lg font-bold text-white">AI Analysis Output</h3>
            {!aiVisionResult ? (
              <p className="text-sm text-zinc-400 py-12 text-center">
                Upload an image or paste a licensed stock URL and click Run AI Vision.
              </p>
            ) : (
              <div className="space-y-4 text-sm">
                <div className="rounded-2xl border border-amber-400/30 bg-[#0b0b13] p-4 space-y-1.5">
                  <p className="text-xs font-mono uppercase text-amber-300">{aiVisionResult.headline}</p>
                  <p className="text-zinc-200 leading-relaxed">{aiVisionResult.description}</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-[#0b0b13] p-4 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold uppercase text-purple-300">Telegram Caption</p>
                    <button
                      type="button"
                      onClick={() => handleCopyCommand(aiVisionResult.caption)}
                      className="text-xs text-amber-300 inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </button>
                  </div>
                  <p className="text-xs text-zinc-300">{aiVisionResult.caption}</p>
                </div>
                {aiVisionResult.extractedText && (
                  <div className="rounded-2xl border border-white/10 bg-[#0b0b13] p-4 space-y-1.5">
                    <p className="text-xs font-bold uppercase text-emerald-300">Extracted Text (OCR)</p>
                    <pre className="whitespace-pre-wrap font-mono text-xs text-zinc-200">{aiVisionResult.extractedText}</pre>
                  </div>
                )}
                {aiVisionResult.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {aiVisionResult.tags.map((tag) => (
                      <span key={tag} className="px-2.5 py-1 rounded-lg border border-purple-400/30 bg-purple-500/10 text-[11px] font-mono text-purple-200">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
                {aiVisionResult.backgroundEditTip && (
                  <p className="text-xs text-amber-200/90">
                    <span className="font-bold text-amber-300">Background Studio Recommendation:</span> {aiVisionResult.backgroundEditTip}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION VIEW: Group Photo Manager */}
      {activeSection === 'group_photo_manager' && (
        <div className="glass-panel rounded-3xl border border-amber-400/25 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-amber-300" />
                Telegram Group Photo Manager
              </h2>
              <p className="text-xs text-zinc-400">
                Manage welcome photo captions and review logo/banner update logs. Upload new Telegram banners via <code className="text-amber-300">/setwelcomephoto</code> or <code className="text-amber-300">/setgrouplogo</code> inside your Telegram group.
              </p>
            </div>
            <span className="text-xs font-mono text-amber-300 inline-flex items-center gap-1">
              <Shield className="w-3.5 h-3.5" /> Admin Permission Checked
            </span>
          </div>

          {!user ? (
            <p className="text-sm text-zinc-400 py-8 text-center">Sign in as a verified group owner or administrator to manage group photos.</p>
          ) : psGroupConfigs.length === 0 ? (
            <p className="text-sm text-zinc-400 py-8 text-center">No active owned groups found yet. Connect a Telegram group first.</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {psGroupConfigs.map((g) => (
                <div key={g.groupId} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-white">{g.title}</p>
                      <p className="text-[11px] font-mono text-zinc-400">
                        {g.username ? `@${g.username} · ` : ''}{g.telegramChatId}
                      </p>
                    </div>
                    <div className="flex gap-1.5 text-[10px] font-mono">
                      <span className={`px-2 py-0.5 rounded-md ${g.welcomePhotoConfigured ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30' : 'bg-white/5 text-zinc-400'}`}>
                        Welcome: {g.welcomePhotoConfigured ? 'Active' : 'Text Only'}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md ${g.logoConfigured ? 'bg-amber-950/50 text-amber-300 border border-amber-500/30' : 'bg-white/5 text-zinc-400'}`}>
                        Logo: {g.logoConfigured ? 'Synced' : 'Default'}
                      </span>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={psCaptionDrafts[g.groupId] ?? ''}
                    onChange={(e) => setPsCaptionDrafts((prev) => ({ ...prev, [g.groupId]: e.target.value }))}
                    placeholder="Welcome photo caption template (supports {user} and {group})..."
                    className="glass-input w-full rounded-xl px-3 py-2 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={psSavingGroupId === g.groupId}
                      onClick={() => handleSaveGroupPhotoSettings(g, false)}
                      className="min-h-[36px] px-3.5 rounded-xl bg-amber-400 text-[#07070c] text-xs font-bold hover:bg-amber-300 disabled:opacity-50"
                    >
                      Save Caption
                    </button>
                    {g.welcomePhotoConfigured && (
                      <button
                        type="button"
                        disabled={psSavingGroupId === g.groupId}
                        onClick={() => handleSaveGroupPhotoSettings(g, true)}
                        className="min-h-[36px] px-3.5 rounded-xl border border-rose-500/40 bg-rose-950/30 text-rose-200 text-xs font-semibold"
                      >
                        Clear Welcome Photo
                      </button>
                    )}
                  </div>
                  {g.history.length > 0 && (
                    <div className="pt-2 border-t border-white/10 space-y-1 text-[11px] text-zinc-400">
                      <p className="font-semibold text-zinc-300">Recent Changes ({g.history.length}):</p>
                      {g.history.slice(0, 3).map((item) => (
                        <p key={item.id} className="truncate font-mono">
                          • {item.kind} by {item.updatedBy} ({new Date(item.updatedAt).toLocaleDateString()})
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION VIEW: Editing History */}
      {activeSection === 'editing_history' && (
        <div className="glass-panel rounded-3xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                <History className="w-5 h-5 text-amber-300" />
                Editing History ({history.length})
              </h2>
              <p className="text-xs text-zinc-400">Private per-user edit history with individual or full wipe controls.</p>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={handleClearHistory}
                className="min-h-[40px] px-4 rounded-xl border border-rose-500/40 bg-rose-950/30 text-xs font-bold text-rose-200 hover:bg-rose-900/40 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All History
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="text-sm text-zinc-400 py-10 text-center">No edits recorded yet. Process an image in any studio tab.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {history.map((item) => (
                <div key={item.id} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-4 flex gap-3 items-start">
                  {item.previewDataUrl ? (
                    <img src={item.previewDataUrl} alt={item.tool} className="w-16 h-16 rounded-xl object-cover bg-black shrink-0" />
                  ) : (
                    <div className="w-16 h-16 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                      <ImageIcon className="w-6 h-6 text-zinc-500" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-amber-300 uppercase">{item.tool}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteHistory(item.id)}
                        className="text-zinc-500 hover:text-rose-400"
                        title="Delete edit"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-zinc-300 line-clamp-2">{item.summary}</p>
                    <p className="text-[11px] font-mono text-zinc-500 tabular-nums">
                      {item.outputWidth}×{item.outputHeight} · {formatKb(item.outputBytes)} · {item.source}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION VIEW: Saved Projects */}
      {activeSection === 'saved_projects' && (
        <div className="glass-panel rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-xl font-bold text-white flex items-center gap-2">
                <Bookmark className="w-5 h-5 text-purple-300" />
                Saved Studio Projects ({projects.length})
              </h2>
              <p className="text-xs text-zinc-400">Persisted to PostgreSQL and mirrored privately to Firebase Firestore when signed in.</p>
            </div>
          </div>
          {projects.length === 0 ? (
            <p className="text-sm text-zinc-400 py-10 text-center">No saved projects yet. Process a photo and click &ldquo;Save Project&rdquo;.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {projects.map((p) => (
                <div key={p.id} className="rounded-2xl border border-white/10 bg-[#0b0b13] p-4 space-y-3">
                  {p.thumbnailDataUrl && (
                    <img src={p.thumbnailDataUrl} alt={p.title} className="w-full h-36 rounded-xl object-cover bg-black" />
                  )}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-sm text-white">{p.title}</p>
                      <p className="text-xs font-mono text-purple-300">{p.tool} · {p.width}×{p.height}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteProject(p.id)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION VIEW: Usage Statistics */}
      {activeSection === 'usage_statistics' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="glass-panel rounded-3xl p-6 space-y-2">
            <p className="text-xs uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
              <BarChart3 className="w-4 h-4 text-amber-300" /> Daily Free Quota ({usage?.dateKey || 'UTC'})
            </p>
            <p className="text-3xl font-extrabold text-amber-300 tabular-nums">
              {usage?.dailyUsed ?? 0} / {usage?.dailyLimit ?? 50}
            </p>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-amber-400 to-purple-500"
                style={{ width: `${Math.min(100, ((usage?.dailyUsed ?? 0) / Math.max(1, usage?.dailyLimit ?? 50)) * 100)}%` }}
              />
            </div>
          </div>

          <div className="glass-panel rounded-3xl p-6 space-y-2">
            <p className="text-xs uppercase tracking-wider text-zinc-400">All-Time Processed</p>
            <p className="text-3xl font-extrabold text-white tabular-nums">{usage?.allTimeEdits ?? 0} edits</p>
            <p className="text-xs text-zinc-400 tabular-nums">Output volume: {formatKb(usage?.allTimeOutputBytes ?? 0)}</p>
          </div>

          <div className="glass-panel rounded-3xl p-6 space-y-2">
            <p className="text-xs uppercase tracking-wider text-zinc-400">Top Used Studio Tools</p>
            {!usage?.topTools.length ? (
              <p className="text-xs text-zinc-500">No usage recorded yet.</p>
            ) : (
              <div className="space-y-1">
                {usage.topTools.slice(0, 5).map((t) => (
                  <div key={t.tool} className="flex items-center justify-between text-xs">
                    <span className="font-mono text-purple-300">{t.tool}</span>
                    <span className="font-bold text-white tabular-nums">{t.count}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TOOL WORKSPACE VIEW (All 7 Processing Studio Sections) */}
      {isToolSection && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Left: Tools & Parameter Controls */}
          <div className="xl:col-span-5 space-y-5">
            <div className="glass-panel rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-bold text-white">1. Studio Tools</h2>
                <button
                  type="button"
                  onClick={() => handleCopyCommand(activeToolDef.command)}
                  className="text-xs font-mono text-purple-300 inline-flex items-center gap-1 hover:text-amber-300"
                >
                  {activeToolDef.command}
                  {copiedCmd === activeToolDef.command ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {sectionTools.map((tool) => {
                  const active = selectedTool === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => {
                        setSelectedTool(tool.id);
                        setProcessError(null);
                      }}
                      className={`text-left rounded-2xl p-3 border transition ${
                        active
                          ? 'bg-gradient-to-br from-purple-500/25 via-amber-500/10 to-transparent border-amber-400/75 text-white'
                          : 'bg-[#0b0b12]/80 border-white/10 hover:border-purple-400/45 text-zinc-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold truncate">{tool.label}</p>
                        <span className="text-[10px] font-mono text-purple-300">{tool.command}</span>
                      </div>
                      <p className="text-[11px] text-zinc-400 line-clamp-1 mt-0.5">{tool.description}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Dynamic Parameters Card */}
            <div className="glass-panel rounded-3xl p-5 space-y-4">
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-amber-300" />
                2. Configure {activeToolDef.label}
              </h2>

              {(selectedTool === 'ai_edit' || selectedTool === 'ai_tools') && (
                <textarea
                  rows={3}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Describe AI lighting, color grade, or caption instruction..."
                  className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm"
                />
              )}

              {(selectedTool === 'remove_bg' || selectedTool === 'bg_blur' || selectedTool === 'bg_color') && (
                <label className="block text-xs text-zinc-300">
                  Edge Tolerance ({tolerance})
                  <input type="range" min={12} max={120} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} className="mt-1.5 w-full accent-amber-400" />
                </label>
              )}

              {selectedTool === 'bg_blur' && (
                <label className="block text-xs text-zinc-300">
                  Blur Sigma ({blurSigma}px)
                  <input type="range" min={4} max={35} value={blurSigma} onChange={(e) => setBlurSigma(Number(e.target.value))} className="mt-1.5 w-full accent-purple-400" />
                </label>
              )}

              {selectedTool === 'bg_color' && (
                <div className="flex items-center gap-3">
                  <input type="color" value={bgColor} onChange={(e) => setBgColor(e.target.value)} className="h-10 w-14 rounded-lg bg-transparent border border-white/15" />
                  <input type="text" value={bgColor} onChange={(e) => setBgColor(e.target.value)} className="glass-input flex-1 rounded-xl px-3 py-2 text-sm font-mono" />
                </div>
              )}

              {selectedTool === 'upscale' && (
                <div className="grid grid-cols-3 gap-2">
                  {[2, 3, 4].map((s) => (
                    <button key={s} type="button" onClick={() => setScaleFactor(s)} className={`py-2 rounded-xl border text-xs font-bold ${scaleFactor === s ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      {s}x Upscale
                    </button>
                  ))}
                </div>
              )}

              {(selectedTool === 'denoise' || selectedTool === 'sharpen') && (
                <label className="block text-xs text-zinc-300">
                  Intensity ({strength})
                  <input type="range" min={1} max={5} value={strength} onChange={(e) => setStrength(Number(e.target.value))} className="mt-1.5 w-full accent-amber-400" />
                </label>
              )}

              {selectedTool === 'colorize' && (
                <div className="grid grid-cols-3 gap-2">
                  {(['natural', 'warm', 'vivid'] as const).map((t) => (
                    <button key={t} type="button" onClick={() => setColorTone(t)} className={`py-2 rounded-xl border text-xs font-bold capitalize ${colorTone === t ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      {t}
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'avatar' && (
                <div className="grid grid-cols-3 gap-2">
                  {(['gold', 'purple', 'neon'] as const).map((t) => (
                    <button key={t} type="button" onClick={() => setAvatarTheme(t)} className={`py-2 rounded-xl border text-xs font-bold capitalize ${avatarTheme === t ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      {t} Ring
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'logo' && (
                <div className="space-y-2.5">
                  <input type="text" maxLength={32} value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder="Brand Name (works with or without photo)" className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm" />
                  <input type="text" maxLength={42} value={subtitle} onChange={(e) => setSubtitle(e.target.value)} placeholder="Tagline / Subtitle" className="glass-input w-full rounded-xl px-3.5 py-2 text-xs" />
                </div>
              )}

              {selectedTool === 'thumbnail' && (
                <div className="space-y-2.5">
                  <input type="text" maxLength={64} value={overlayText} onChange={(e) => setOverlayText(e.target.value)} placeholder="16:9 Thumbnail Headline" className="glass-input w-full rounded-xl px-3.5 py-2.5 text-sm" />
                  <input type="text" maxLength={50} value={subtitle} onChange={(e) => setSubtitle(e.target.value)} placeholder="Top Badge Label" className="glass-input w-full rounded-xl px-3.5 py-2 text-xs" />
                </div>
              )}

              {selectedTool === 'collage' && (
                <div className="space-y-2.5">
                  <p className="text-xs text-zinc-300">Add up to 3 extra photos for multi-photo grid (or leave empty for 2×2 studio lookbook remix):</p>
                  <button
                    type="button"
                    onClick={() => secondaryInputRef.current?.click()}
                    className="min-h-[40px] px-4 rounded-xl border border-purple-400/40 bg-purple-500/15 text-xs font-bold text-purple-200 inline-flex items-center gap-2"
                  >
                    <Layers className="w-4 h-4" />
                    Add Extra Collage Photos ({secondaryImages.length}/3)
                  </button>
                  <input ref={secondaryInputRef} type="file" multiple accept="image/*" className="hidden" onChange={(e) => handleSecondaryFiles(e.target.files)} />
                  {secondaryImages.length > 0 && (
                    <div className="flex gap-2">
                      {secondaryImages.map((src, i) => (
                        <img key={i} src={src} alt={`Tile ${i + 2}`} className="w-12 h-12 rounded-lg object-cover border border-white/15" />
                      ))}
                      <button type="button" onClick={() => setSecondaryImages([])} className="text-xs text-rose-300 hover:underline">Clear</button>
                    </div>
                  )}
                </div>
              )}

              {selectedTool === 'meme' && (
                <div className="space-y-2.5">
                  <input type="text" value={topText} onChange={(e) => setTopText(e.target.value)} placeholder="Top Meme Text" className="glass-input w-full rounded-xl px-3.5 py-2 text-sm" />
                  <input type="text" value={bottomText} onChange={(e) => setBottomText(e.target.value)} placeholder="Bottom Meme Text" className="glass-input w-full rounded-xl px-3.5 py-2 text-sm" />
                </div>
              )}

              {(selectedTool === 'text_overlay' || selectedTool === 'watermark') && (
                <div className="space-y-2.5">
                  <input type="text" value={overlayText} onChange={(e) => setOverlayText(e.target.value)} placeholder="Overlay / Watermark Text" className="glass-input w-full rounded-xl px-3.5 py-2 text-sm" />
                  {selectedTool === 'watermark' ? (
                    <label className="block text-xs text-zinc-300">
                      Watermark Opacity ({Math.round(watermarkOpacity * 100)}%)
                      <input type="range" min={0.15} max={0.9} step={0.05} value={watermarkOpacity} onChange={(e) => setWatermarkOpacity(Number(e.target.value))} className="mt-1 w-full accent-amber-400" />
                    </label>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <select value={textPosition} onChange={(e) => setTextPosition(e.target.value as 'top' | 'center' | 'bottom')} className="glass-input rounded-xl px-3 py-2 text-xs">
                        <option value="top">Top</option>
                        <option value="center">Center</option>
                        <option value="bottom">Bottom</option>
                      </select>
                      <input type="color" value={textColor} onChange={(e) => setTextColor(e.target.value)} className="h-10 w-full rounded-xl bg-transparent border border-white/15" />
                    </div>
                  )}
                </div>
              )}

              {selectedTool === 'filter' && (
                <div className="grid grid-cols-2 gap-2">
                  {FILTER_PRESETS.map((p) => (
                    <button key={p.id} type="button" onClick={() => setFilterPreset(p.id)} className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${filterPreset === p.id ? 'border-amber-400 bg-amber-400/15 text-white' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      <span className="w-3 h-3 rounded-full" style={{ backgroundColor: p.accent }} />
                      {p.label}
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'frame' && (
                <div className="grid grid-cols-2 gap-2">
                  {(['royal_gold', 'neon_purple', 'polaroid', 'obsidian'] as const).map((f) => (
                    <button key={f} type="button" onClick={() => setFrameStyle(f)} className={`py-2 px-3 rounded-xl border text-xs font-bold capitalize ${frameStyle === f ? 'border-amber-400 bg-amber-400/15 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      {f.replace('_', ' ')}
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'border' && (
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-zinc-300">
                    Border Size ({borderSize}px)
                    <input type="range" min={8} max={120} value={borderSize} onChange={(e) => setBorderSize(Number(e.target.value))} className="mt-1.5 w-full accent-amber-400" />
                  </label>
                  <label className="text-xs text-zinc-300">
                    Border Color
                    <input type="color" value={borderColor} onChange={(e) => setBorderColor(e.target.value)} className="mt-1 block h-9 w-full rounded-lg border border-white/15 bg-transparent" />
                  </label>
                </div>
              )}

              {selectedTool === 'rotate' && (
                <div className="grid grid-cols-4 gap-2">
                  {[90, 180, 270, 45].map((deg) => (
                    <button key={deg} type="button" onClick={() => setAngle(deg)} className={`py-2 rounded-xl border text-xs font-bold ${angle === deg ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      {deg}°
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'flip' && (
                <div className="grid grid-cols-2 gap-2">
                  {(['horizontal', 'vertical'] as const).map((d) => (
                    <button key={d} type="button" onClick={() => setFlipDirection(d)} className={`py-2 rounded-xl border text-xs font-bold capitalize ${flipDirection === d ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                      Flip {d}
                    </button>
                  ))}
                </div>
              )}

              {selectedTool === 'brightness' && (
                <label className="block text-xs text-zinc-300">
                  Brightness ({brightnessVal.toFixed(2)}x)
                  <input type="range" min={0.4} max={2.0} step={0.05} value={brightnessVal} onChange={(e) => setBrightnessVal(Number(e.target.value))} className="mt-1.5 w-full accent-amber-400" />
                </label>
              )}

              {selectedTool === 'contrast' && (
                <label className="block text-xs text-zinc-300">
                  Contrast ({contrastVal.toFixed(2)}x)
                  <input type="range" min={0.5} max={2.0} step={0.05} value={contrastVal} onChange={(e) => setContrastVal(Number(e.target.value))} className="mt-1.5 w-full accent-purple-400" />
                </label>
              )}

              {selectedTool === 'saturation' && (
                <label className="block text-xs text-zinc-300">
                  Saturation ({saturationVal.toFixed(2)}x)
                  <input type="range" min={0.0} max={2.5} step={0.05} value={saturationVal} onChange={(e) => setSaturationVal(Number(e.target.value))} className="mt-1.5 w-full accent-amber-400" />
                </label>
              )}

              {selectedTool === 'crop_resize' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-5 gap-1.5">
                    {(['original', '1:1', '16:9', '4:3', '9:16'] as const).map((r) => (
                      <button key={r} type="button" onClick={() => setAspectRatio(r)} className={`py-1.5 rounded-xl border text-xs font-semibold ${aspectRatio === r ? 'border-amber-400 bg-amber-400/20 text-amber-200' : 'border-white/10 bg-[#0b0b12] text-zinc-300'}`}>
                        {r === 'original' ? 'Orig' : r}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="number" placeholder="Width px" value={customWidth} onChange={(e) => setCustomWidth(e.target.value)} className="glass-input rounded-xl px-3 py-2 text-xs tabular-nums" />
                    <input type="number" placeholder="Height px" value={customHeight} onChange={(e) => setCustomHeight(e.target.value)} className="glass-input rounded-xl px-3 py-2 text-xs tabular-nums" />
                  </div>
                </div>
              )}

              {selectedTool === 'to_sticker' && (
                <label className="flex items-center justify-between rounded-2xl border border-white/10 bg-[#0b0b12] p-3 text-xs text-white cursor-pointer">
                  <span>Rounded Corner 512×512 WebP Mask</span>
                  <input type="checkbox" checked={roundedSticker} onChange={(e) => setRoundedSticker(e.target.checked)} className="h-4 w-4 accent-amber-400" />
                </label>
              )}

              {selectedTool !== 'remove_bg' && selectedTool !== 'to_sticker' && selectedTool !== 'palette' && selectedTool !== 'img_info' && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/10">
                  <select value={outputFormat} onChange={(e) => setOutputFormat(e.target.value as OutputFormat)} className="glass-input rounded-xl px-3 py-2 text-xs">
                    <option value="png">PNG (Lossless)</option>
                    <option value="webp">WebP (Modern)</option>
                    <option value="jpeg">JPEG (Compact)</option>
                    <option value="avif">AVIF (Ultra)</option>
                    <option value="tiff">TIFF (Print)</option>
                  </select>
                  <label className="text-xs text-zinc-300">
                    Quality ({quality}%)
                    <input type="range" min={20} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} className="mt-1.5 w-full accent-purple-400" />
                  </label>
                </div>
              )}

              {processError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/35 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-200">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{processError}</span>
                </div>
              )}

              <button
                type="button"
                disabled={processing || (!sourceImageUrl && !activeToolDef.allowsTextOnly)}
                onClick={handleProcessImage}
                className="w-full min-h-[48px] rounded-2xl bg-gradient-to-r from-purple-600 via-fuchsia-600 to-amber-500 text-white font-bold text-sm shadow-lg shadow-purple-500/25 hover:brightness-110 disabled:opacity-45 transition flex items-center justify-center gap-2"
              >
                {processing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    Run {activeToolDef.label}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Right: Preview + Interactive Before/After Comparison + Save */}
          <div className="xl:col-span-7 space-y-5">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleFileSelected(e.dataTransfer.files?.[0]);
              }}
              className={`glass-panel rounded-3xl p-5 space-y-4 transition ${isDragging ? 'border-amber-400 ring-2 ring-amber-400/40' : ''}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">3. Before &amp; After Studio Canvas</h2>
                  <p className="text-xs text-zinc-400">
                    {sourceFileName
                      ? `${sourceFileName} · ${formatKb(sourceBytes)}${sourceDims ? ` · ${sourceDims.w}×${sourceDims.h}` : ''}`
                      : activeToolDef.allowsTextOnly
                      ? 'Optional photo upload — Logo & Thumbnail Creators work directly from text too'
                      : 'Upload or drop JPG, PNG, WebP, or AVIF up to 12 MB'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {sourceImageUrl && result && (
                    <button
                      type="button"
                      onClick={() => setCompareMode((m) => (m === 'slider' ? 'side_by_side' : 'slider'))}
                      className="min-h-[38px] px-3 rounded-xl border border-purple-400/40 bg-purple-500/15 text-xs font-bold text-purple-200 inline-flex items-center gap-1.5"
                    >
                      <Columns className="w-3.5 h-3.5" />
                      {compareMode === 'slider' ? 'Side-by-Side' : 'Split Slider'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Choose Photo
                  </button>
                  {result && (
                    <button
                      type="button"
                      onClick={handleDownloadResult}
                      className="min-h-[38px] px-3.5 rounded-xl bg-amber-400 text-[#07070c] hover:bg-amber-300 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download {result.extension.toUpperCase()}
                    </button>
                  )}
                </div>
              </div>

              {!sourceImageUrl && !result ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full min-h-[320px] rounded-2xl border-2 border-dashed border-purple-400/35 hover:border-amber-400/60 bg-[#08080f]/80 flex flex-col items-center justify-center gap-3 p-6 text-center transition"
                >
                  <div className="w-14 h-14 rounded-2xl bg-purple-500/15 border border-purple-400/30 flex items-center justify-center text-amber-300">
                    <ImageIcon className="w-7 h-7" />
                  </div>
                  <p className="text-base font-bold text-white">Click or Drop an Image to Begin</p>
                  <p className="text-xs text-zinc-400">Originals are preserved · Supports JPG, JPEG, PNG, WebP, AVIF up to 12 MB</p>
                </button>
              ) : sourceImageUrl && result && compareMode === 'slider' ? (
                <div className="space-y-3">
                  <div className="relative mx-auto w-full max-w-[560px] aspect-square rounded-2xl overflow-hidden border border-amber-400/30 bg-[#07070d]">
                    {/* Processed After base */}
                    <img src={result.imageDataUrl} alt="Processed After" className="absolute inset-0 h-full w-full object-contain" />
                    {/* Clipped Original Before overlay */}
                    <div
                      className="absolute inset-0 overflow-hidden"
                      style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
                    >
                      <img src={sourceImageUrl} alt="Original Before" className="h-full w-full object-contain bg-[#07070d]" />
                    </div>
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_12px_rgba(245,196,81,0.9)]"
                      style={{ left: `${sliderPos}%` }}
                    />
                    <span className="absolute top-3 left-3 rounded-lg bg-black/75 px-2.5 py-1 text-[10px] font-bold text-zinc-200">BEFORE</span>
                    <span className="absolute top-3 right-3 rounded-lg bg-amber-400 px-2.5 py-1 text-[10px] font-bold text-black">AFTER ({result.extension.toUpperCase()})</span>
                  </div>
                  <div className="flex items-center gap-3 max-w-[560px] mx-auto text-xs text-zinc-300">
                    <span>Before</span>
                    <input type="range" min={5} max={95} value={sliderPos} onChange={(e) => setSliderPos(Number(e.target.value))} className="flex-1 accent-amber-400" />
                    <span className="text-amber-300 font-bold">After</span>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {sourceImageUrl && (
                    <div className="rounded-2xl border border-white/10 bg-[#07070d] p-3 space-y-2">
                      <div className="flex justify-between text-xs text-zinc-400">
                        <span className="font-semibold text-zinc-200">Original</span>
                        <span className="font-mono tabular-nums">{formatKb(sourceBytes)}</span>
                      </div>
                      <div className="aspect-square rounded-xl overflow-hidden bg-black/50 flex items-center justify-center">
                        <img src={sourceImageUrl} alt="Original" className="max-h-full max-w-full object-contain" />
                      </div>
                    </div>
                  )}
                  <div className={`rounded-2xl border border-amber-400/25 bg-[#07070d] p-3 space-y-2 ${!sourceImageUrl ? 'md:col-span-2' : ''}`}>
                    <div className="flex justify-between text-xs text-zinc-400">
                      <span className="font-semibold text-amber-300">Processed Output</span>
                      <span className="font-mono tabular-nums">{result ? `${result.width}×${result.height} · ${formatKb(result.outputBytes)}` : 'Pending'}</span>
                    </div>
                    <div className="aspect-square rounded-xl overflow-hidden bg-[#090910] flex items-center justify-center">
                      {result ? (
                        <img src={result.imageDataUrl} alt="Processed Result" className="max-h-full max-w-full object-contain" />
                      ) : (
                        <p className="text-xs text-zinc-500">Click Run {activeToolDef.label} to preview output.</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {result && (
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>{result.summary}</span>
                  </div>

                  {result.paletteColors && result.paletteColors.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {result.paletteColors.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => handleCopyCommand(hex)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-black/40 px-2.5 py-1 text-xs font-mono text-white"
                        >
                          <span className="w-3.5 h-3.5 rounded" style={{ backgroundColor: hex }} />
                          {hex}
                        </button>
                      ))}
                    </div>
                  )}

                  {result.imageInfo && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1 text-xs font-mono text-zinc-300">
                      {Object.entries(result.imageInfo).map(([k, v]) => (
                        <div key={k} className="rounded-lg bg-black/35 px-2.5 py-1.5">
                          <span className="text-zinc-500">{k}: </span>
                          <span className="text-amber-300">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {result.aiInsights && (
                    <div className="text-xs text-zinc-300 pt-1 border-t border-white/10">
                      <p><span className="text-zinc-400">AI Caption:</span> {result.aiInsights.caption}</p>
                      <p className="font-mono text-amber-300 mt-0.5">{result.aiInsights.appliedAdjustments}</p>
                    </div>
                  )}

                  {/* Save to Saved Projects */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                    <input
                      type="text"
                      value={projectTitle}
                      onChange={(e) => setProjectTitle(e.target.value)}
                      placeholder="Project name (optional)..."
                      className="glass-input flex-1 min-w-[180px] rounded-xl px-3 py-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={savingProject}
                      onClick={handleSaveProject}
                      className="min-h-[38px] px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingProject ? 'Saving...' : 'Save Project'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
