import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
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
  BarChart3,
} from 'lucide-react';
import picWorkBanner from '../assets/images/picwork_studio_banner_1796667194643.jpg';
import { useAuth } from '../context/AuthContext';
import {
  deleteFirestorePicWorkProject,
  syncPicWorkProjectToFirestore,
} from '../lib/firestore-picwork';

type PicWorkSection =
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

const STUDIO_SECTIONS: StudioSectionDef[] = [
  { id: 'ai_photo_studio', label: 'AI Photo Studio', description: 'AI edits, text, memes, watermarks, crop & stickers' },
  { id: 'background_studio', label: 'Background Studio', description: 'BG removal, blur, color replacement & shadows' },
  { id: 'ai_enhance_studio', label: 'AI Enhance Studio', description: 'Upscale, denoise, sharpen, restore & colorize' },
  { id: 'logo_thumbnail_studio', label: 'Logo & Thumbnail Studio', description: 'Vector crests, 16:9 HD thumbnails & circular avatars' },
  { id: 'collage_studio', label: 'Collage Studio', description: 'Multi-photo grid collages & studio remixes' },
  { id: 'filter_studio', label: 'Filter Studio', description: 'Presets, cartoon ink, tone sliders, rotate, flip, border & frame' },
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
      const [sRes, tRes, uRes] = await Promise.all([
        fetch('/api/picwork/status'),
        fetch('/api/picwork/tools'),
        fetch('/api/picwork/usage', { headers }),
      ]);
      if (sRes.ok) setStatus(await sRes.json());
      if (tRes.ok) {
        const tj = await tRes.json();
        if (Array.isArray(tj.tools) && tj.tools.length > 0) setCatalog(tj.tools);
      }
      if (uRes.ok) setUsage(await uRes.json());
    } catch {
      // ignore transient network check
    }
  }, [authHeaders]);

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
  }, [refreshMeta, loadHistory, loadProjects]);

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

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl border border-amber-400/25 bg-[#090910] min-h-[200px] flex items-end">
        {!bannerFailed ? (
          <img
            src={picWorkBanner}
            alt="PIC WORK BOT Advanced AI Photo Studio"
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
              PIC WORK BOT · 26-Tool Advanced AI Photo Studio
            </p>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white">
              AI Photo, Background &amp; Brand Studio
            </h1>
            <p className="text-sm text-zinc-300">
              10 dedicated studio workspaces with before/after split comparison, background removal/blur/color, restoration, cartoon ink, logos, thumbnails, collages &amp; EXIF inspection.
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

      {/* 10 App Studio Sections Navigation */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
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
