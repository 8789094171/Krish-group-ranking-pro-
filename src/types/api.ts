export interface IntegrationStatus {
  status: 'CONNECTED' | 'PARTIAL' | 'NOT_CONNECTED';
  telegramTokenConfigured: boolean;
  webhookSecretConfigured: boolean;
  botConnected: boolean;
  webhookConnected: boolean;
  expectedWebhookUrl: string | null;
  bot: {
    id: number;
    username: string | null;
    firstName: string;
    canJoinGroups: boolean;
    canReadAllGroupMessages: boolean;
  } | null;
  webhook: {
    url: string;
    pendingUpdateCount: number;
    lastErrorMessage: string | null;
    lastErrorDate: string | null;
    matchesExpectedUrl: boolean;
    allowedUpdates: string[];
  } | null;
  poller?: {
    started: boolean;
    pausedForWebhook: boolean;
    isPollingNow: boolean;
    lastPollAt: string | null;
    lastAcknowledgedOffset: number | null;
    lastSkipReason: string | null;
    lastError: string | null;
    consecutiveConflictCount: number;
    consecutiveNetworkErrorCount: number;
    deadLetteredCount: number;
  };
  totalImplementedCommands?: number;
  commandMenus?: {
    defaultCount: number;
    allPrivateChatsCount: number;
    allGroupChatsCount: number;
    allChatAdministratorsCount: number;
    hasLeaderboardInDefault: boolean;
    hasLeaderboardInGroups: boolean;
    publicAdminCommandLeaks: number;
  };
  deployment?: {
    nodeEnv: string;
    isCloudRun: boolean;
    kService: string | null;
    kRevision: string | null;
    isPreviewEnvironment: boolean;
    publicWebhookEligible: boolean;
    expectedWebhookUrl: string | null;
    uptimeSeconds: number;
    memoryMb: number;
    duplicateUpdatesBlocked: number;
    lastWebhookCheckAt: string | null;
    lastWebhookRecoveryAt: string | null;
    lastWebhookRecoveryError: string | null;
    alwaysOnVerified: boolean;
  };
  reason: string;
  checkedAt: string;
}

export interface MaintenanceModeState {
  enabled: boolean;
  message: string;
  updatedAt: string | null;
}

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  telegramHandle: string | null;
  telegramUserId?: string | null;
  role: 'admin' | 'moderator' | 'member';
  createdAt: string;
  updatedAt: string;
}

export interface UserPermissionsRecord {
  userUid: string;
  canBroadcastGroups: boolean;
  canBroadcastChannels: boolean;
  canConnectDestinations: boolean;
  dailyBroadcastLimit: number;
  maxRecipientsPerJob: number;
  maxDestinations: number;
  updatedAt?: string;
}

export interface NotificationRecord {
  id: number;
  userUid: string;
  type: string;
  title: string;
  message: string;
  linkPath: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface AchievementRecord {
  id: number;
  groupId: number;
  groupTitle?: string;
  badgeKey: string;
  title: string;
  description: string;
  tier: string;
  unlockedAt: string;
}

export interface LeaderboardEntry {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: string;
  countryCode?: string | null;
  category?: string;
  memberCount: number;
  botStatus: string;
  isVerified: boolean;
  rank: number;
  previousRank: number | null;
  rankDelta?: number;
  totalScore: number;
  xp?: number;
  level?: number;
  trophyTier?: string;
  activityPoints?: number;
  participationPoints?: number;
  growthPoints?: number;
  messageCount?: number;
  activeParticipants?: number;
  totalVerifiedEvents?: number;
  totalVerifiedJoins?: number;
  totalVerifiedLeaves?: number;
  verifiedJoins?: number;
  verifiedLeaves?: number;
  netGrowth?: number;
  lastSyncedAt: string | null;
  lastEventAt: string | null;
}

export interface DashboardPayload {
  integration: IntegrationStatus;
  maintenanceMode?: MaintenanceModeState;
  periods: {
    scoreDate: string;
    scoreWeek: string;
    scoreMonth: string;
  };
  kpis: {
    registeredGroups: number;
    registeredChannels?: number;
    totalMembers: number;
    totalGroupMembers?: number;
    totalChannelSubscribers?: number;
    todayMessages: number;
    todayActiveParticipants: number;
    todayNetGrowth: number;
    todaySpamBlocked: number;
    totalVerifiedEventsAllTime: number;
    totalBroadcastsSent?: number;
    totalBroadcastJobs?: number;
    latestSnapshotAt: string | null;
  };
  top3: LeaderboardEntry[];
  top10: LeaderboardEntry[];
  risingGroups?: LeaderboardEntry[];
  mostActiveGroups?: LeaderboardEntry[];
  activeRuleCount: number;
}

export interface LeaderboardResponse {
  period: 'all_time' | 'daily' | 'weekly' | 'monthly';
  periodKey: string;
  tier: 'all' | 'top3' | 'top10' | 'top20' | 'top50' | 'top100';
  sort?: 'score' | 'growth' | 'activity' | 'rising';
  country?: string | null;
  availableCountries?: string[];
  totalCount: number;
  entries: LeaderboardEntry[];
}

export interface GroupDetailResponse {
  group: {
    id: number;
    telegramChatId: string;
    title: string;
    username: string | null;
    chatType: string;
    description: string | null;
    countryCode?: string | null;
    category?: string;
    memberCount: number;
    baselineMemberCount: number;
    botStatus: string;
    canPinMessages?: boolean;
    canDeleteMessages?: boolean;
    canRestrictMembers?: boolean;
    xp?: number;
    level?: number;
    isVerified: boolean;
    isActive: boolean;
    registeredByUid?: string | null;
    allTimeScore: number;
    allTimeRank: number | null;
    previousAllTimeRank: number | null;
    totalVerifiedEvents: number;
    totalVerifiedJoins: number;
    totalVerifiedLeaves: number;
    lastSyncedAt: string | null;
    lastEventAt: string | null;
    createdAt: string;
  };
  currentRanks: {
    allTime: number | null;
    daily: number | null;
    weekly: number | null;
    monthly: number | null;
  };
  periodScores: {
    daily: {
      totalScore: number;
      activityPoints: number;
      participationPoints: number;
      growthPoints: number;
      messageCount: number;
      activeParticipants: number;
      verifiedJoins: number;
      verifiedLeaves: number;
      rejectedSpamCount: number;
    } | null;
    weekly: {
      totalScore: number;
      messageCount: number;
      activeParticipants: number;
      verifiedJoins: number;
      verifiedLeaves: number;
    } | null;
    monthly: {
      totalScore: number;
      messageCount: number;
      activeParticipants: number;
      verifiedJoins: number;
      verifiedLeaves: number;
    } | null;
  };
  dailyHistory: Array<{
    date: string;
    totalScore: number;
    activityPoints: number;
    participationPoints: number;
    growthPoints: number;
    messages: number;
    participants: number;
    joins: number;
    leaves: number;
    rank: number | null;
  }>;
  rankHistory: Array<{
    id: number;
    periodType: string;
    periodKey: string;
    rank: number;
    totalScore: number;
    memberCount: number;
    capturedAt: string;
  }>;
  recentEvents: Array<{
    id: number;
    eventType: string;
    contentLength: number;
    pointsAwarded: number;
    isAccepted: boolean;
    rejectionReason: string | null;
    eventTimestamp: string;
  }>;
}

export interface GroupSettingsRecord {
  id: number;
  groupId: number;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  goodbyeEnabled: boolean;
  goodbyeMessage: string;
  antiSpamEnabled: boolean;
  antiFloodEnabled: boolean;
  floodMaxMessages: number;
  floodWindowSeconds: number;
  deleteFloodMessages: boolean;
  rulesText: string;
  moderationLogEnabled: boolean;
  updatedAt: string;
}

export interface GroupHealthReport {
  score: number;
  status: 'healthy' | 'attention' | 'warning' | 'critical';
  checks: Array<{
    key: string;
    label: string;
    status?: 'pass' | 'warn' | 'fail';
    passed: boolean;
    detail: string;
  }>;
  metrics?: {
    spamRejectionRatePct: number;
    eventsLast7Days: number;
    hoursSinceLastSync: number | null;
  };
}

export interface GroupManagementResponse {
  canManage: boolean;
  xpInfo: {
    xp: number;
    level: number;
    nextLevelXp: number;
    levelProgressPct: number;
  };
  trophyTier: string | null;
  countryCode: string | null;
  category: string;
  permissions: {
    canPinMessages: boolean;
    canDeleteMessages: boolean;
    canRestrictMembers: boolean;
  };
  settings: GroupSettingsRecord;
  health: GroupHealthReport;
  achievements: AchievementRecord[];
  adminLogs: AuditLogRecord[];
}

export interface GroupCompareItem {
  id: number;
  title: string;
  username: string | null;
  telegramChatId: string;
  countryCode: string | null;
  category: string;
  memberCount: number;
  allTimeRank: number | null;
  previousAllTimeRank: number | null;
  allTimeScore: number;
  xp: number;
  level: number;
  trophyTier: string;
  badgeCount: number;
  totalVerifiedEvents: number;
  totalVerifiedJoins: number;
  totalVerifiedLeaves: number;
  netGrowth: number;
  botStatus: string;
}

export interface GroupReportRecord {
  id: number;
  groupId: number;
  groupTitle: string;
  groupUsername: string | null;
  reporterUid: string | null;
  reporterEmail: string | null;
  reason: string;
  details: string;
  status: 'open' | 'investigating' | 'resolved' | 'dismissed';
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AnalyticsResponse {
  timeframe: 'daily' | 'weekly' | 'monthly';
  series: Array<{
    periodKey: string;
    totalScore: number;
    messages: number;
    activeParticipants: number;
    verifiedJoins: number;
    verifiedLeaves: number;
    spamBlocked: number;
  }>;
  integrity: {
    acceptedEvents: number;
    rejectedEvents: number;
    rejectionBreakdown: Array<{ reason: string; count: number }>;
  };
}

export interface AnalyticsSummaryResponse {
  filters: { from: string | null; to: string | null };
  kpis: {
    totalVerifiedGroups: number;
    totalVerifiedChannels: number;
    connectedBotsCount?: number;
    botBroadcastDeliveries?: number;
    verifiedMembers: number;
    verifiedGroupMembers: number;
    verifiedChannelSubscribers: number;
    registeredUsers: number;
    broadcastSent: number;
    broadcastFailed: number;
    broadcastJobsTotal: number;
  };
  broadcastStats: BroadcastStatsPayload;
  dailySeries: Array<{
    date: string;
    totalScore: number;
    messages: number;
    activeParticipants: number;
    joins: number;
    leaves: number;
    netGrowth: number;
    spamBlocked: number;
  }>;
  groupPerformance: Array<{
    id: number;
    title: string;
    username: string | null;
    countryCode: string | null;
    rank: number | null;
    previousRank: number | null;
    rankDelta: number;
    memberCount: number;
    allTimeScore: number;
    xp: number;
    level: number;
    totalVerifiedEvents: number;
    netGrowth: number;
    botStatus: string;
  }>;
}

export interface SnapshotReportRow {
  id: number;
  groupId: number;
  groupTitle: string;
  groupUsername: string | null;
  telegramChatId: string;
  periodType: string;
  periodKey: string;
  rank: number;
  previousRank: number | null;
  totalScore: number;
  memberCount: number;
  activeParticipants: number;
  capturedAt: string;
}

export interface ScoreRuleRecord {
  id: number;
  ruleKey: string;
  label: string;
  description: string;
  value: number;
  unit: string;
  isActive: boolean;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorUid: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  status: string;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface RegisteredGroupDestination {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: string;
  countryCode?: string | null;
  category?: string;
  memberCount: number;
  botStatus: string;
  isVerified: boolean;
  isActive: boolean;
  registeredByUid?: string | null;
  allTimeRank?: number | null;
  allTimeScore?: number;
  xp?: number;
  level?: number;
  trophyTier?: string;
  lastSyncedAt: string | null;
}

export interface RegisteredChannelDestination {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  description: string | null;
  countryCode?: string | null;
  category?: string;
  memberCount: number;
  botStatus: string;
  canPostMessages: boolean;
  canPinMessages: boolean;
  isAuthorized: boolean;
  isActive: boolean;
  registeredByUid?: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface ChannelDetailResponse {
  channel: RegisteredChannelDestination;
  canManage: boolean;
  deliveries: Array<{
    id: number;
    jobId: number;
    jobTitle: string;
    messageType: string;
    dryRun: boolean;
    status: string;
    telegramMessageId: number | null;
    pinned: boolean;
    errorMessage: string | null;
    sentAt: string | null;
    createdAt: string;
  }>;
  stats: {
    totalDeliveries: number;
    sentCount: number;
    failedCount: number;
  };
}

export interface DetectedDestination {
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: 'group' | 'supergroup' | 'channel';
  botStatus: string;
  canPostMessages: boolean;
  canPinMessages: boolean;
  detectedAt: string;
}

export interface BroadcastInlineButton {
  text: string;
  url: string;
}

export interface BroadcastJobRecord {
  id: number;
  title: string;
  targetType: 'group' | 'channel' | 'user';
  selectionMode: 'all' | 'selected';
  messageType: 'text' | 'photo' | 'video' | 'document';
  textContent: string;
  mediaSource: 'file_id' | 'upload' | 'url' | null;
  mediaRef: string | null;
  mediaFilename: string | null;
  mediaMimeType: string | null;
  inlineButtons: BroadcastInlineButton[][] | null;
  pinMessage: boolean;
  dryRun: boolean;
  status:
    | 'draft'
    | 'awaiting_confirmation'
    | 'scheduled'
    | 'running'
    | 'paused'
    | 'completed'
    | 'stopped'
    | 'cancelled'
    | 'failed';
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  scheduledFor: string | null;
  startedAt: string | null;
  completedAt: string | null;
  source: 'dashboard' | 'telegram';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BroadcastRecipientRecord {
  id: number;
  jobId: number;
  destinationType: 'group' | 'channel' | 'user';
  destinationId: number;
  telegramChatId: string;
  destinationTitle: string;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'skipped' | 'dry_run_ok';
  telegramMessageId: number | null;
  pinned: boolean;
  pinError: string | null;
  errorCode: number | null;
  errorMessage: string | null;
  retryCount: number;
  sentAt: string | null;
}

export interface BroadcastLogRecord {
  id: number;
  jobId: number;
  recipientId: number | null;
  telegramChatId: string | null;
  level: 'info' | 'warn' | 'error';
  event: string;
  message: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface BroadcastStatsPayload {
  registeredGroups: number;
  registeredChannels: number;
  overall: {
    totalJobs: number;
    liveJobs: number;
    dryRunJobs: number;
    runningJobs: number;
    pausedJobs: number;
    scheduledJobs: number;
    completedJobs: number;
    sentDeliveries: number;
    failedDeliveries: number;
    dryRunValidated: number;
  };
  groups: {
    totalJobs: number;
    sentDeliveries: number;
    failedDeliveries: number;
    skippedDeliveries: number;
    dryRunValidated: number;
  };
  channels: {
    totalJobs: number;
    sentDeliveries: number;
    failedDeliveries: number;
    skippedDeliveries: number;
    dryRunValidated: number;
  };
}

export interface BroadcastOverviewResponse {
  scope?: 'platform_admin' | 'user_owned';
  permissions?: UserPermissionsRecord;
  usedToday?: number;
  stats: BroadcastStatsPayload;
  groups: RegisteredGroupDestination[];
  channels: RegisteredChannelDestination[];
  usersCount?: number;
  jobs: BroadcastJobRecord[];
}

export interface BotCommandInfo {
  command: string;
  category: string;
  description: string;
  usage: string;
  access: string;
  showInUserMenu: boolean;
  showInGroupMenu: boolean;
  showInGroupAdminMenu: boolean;
  showInAdminMenu: boolean;
}

export interface TagTaskDashboardRecord {
  id: number;
  groupId: number;
  groupTitle: string | null;
  telegramChatId: string;
  botId: number | null;
  tagType: string;
  status: string;
  source: string;
  startedByTelegramId: string;
  startedByName: string;
  reasonMessage: string;
  totalTargets: number;
  taggedCount: number;
  skippedCount: number;
  failedCount: number;
  cursorIndex: number;
  batchSize: number;
  batchDelayMs: number;
  lastError: string | null;
  startedAt: string;
  pausedAt: string | null;
  completedAt: string | null;
}

export interface TagTasksResponse {
  activeCount: number;
  tasks: TagTaskDashboardRecord[];
  groups: Array<{
    id: number;
    title: string;
    username: string | null;
    telegramChatId: string;
    memberCount: number;
  }>;
}

export interface CloneEnabledModulesConfig {
  ranking: boolean;
  groupManagement: boolean;
  broadcast: boolean;
  music: boolean;
  rewards: boolean;
  analytics: boolean;
}

export interface CloneActivationStep {
  step: string;
  label: string;
  status: 'passed' | 'failed' | 'pending';
  detail: string;
}

export interface CloneActivationResult {
  ok: boolean;
  active?: boolean;
  mode?: 'polling' | 'webhook';
  runtimeMode?: 'polling' | 'webhook' | 'stopped';
  runtimeStatus?: string;
  steps: CloneActivationStep[];
  error?: string;
}

export interface CloneDiagnosticCheck {
  key: string;
  name: string;
  status: 'passed' | 'warning' | 'failed';
  detail: string;
}

export interface CloneDiagnosticsResult {
  ok: boolean;
  botId: number;
  username: string | null;
  passedCount: number;
  failedCount: number;
  warningCount: number;
  totalChecks: number;
  allPassed: boolean;
  checks: CloneDiagnosticCheck[];
  checkedAt: string;
}

export interface CloneLogRecord {
  id: number;
  level: string;
  event: string;
  message: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface ConnectedBotRecord {
  id: number;
  telegramBotId: string;
  username: string | null;
  firstName: string;
  displayName: string;
  tokenFingerprint: string;
  isPrimary: boolean;
  isActive: boolean;
  isSelectedActive: boolean;
  healthStatus: string;
  runtimeMode: string;
  runtimeStatus: string;
  pollerRunning: boolean;
  featureVersion: string;
  canJoinGroups: boolean;
  canReadAllGroupMessages: boolean;
  webhookUrl: string | null;
  ownerUid: string | null;
  ownerTelegramId: string | null;
  totalBroadcasts: number;
  totalDeliveries: number;
  totalUpdatesProcessed: number;
  totalCommandsProcessed: number;
  groupsCount: number;
  channelsCount: number;
  usersCount: number;
  commandsSyncedAt: string | null;
  featuresSyncedAt: string | null;
  lastPollAt: string | null;
  startVerifiedAt: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectedBotDetailResponse {
  bot: ConnectedBotRecord;
  liveRuntime?: {
    pollerRunning: boolean;
    isPollingNow: boolean;
    conflictCount: number;
    networkErrorCount: number;
    lastPollAt: string | null;
    lastError: string | null;
  };
  settings: {
    welcomeMessage: string;
    broadcastFooter: string;
    autoSyncCommands: boolean;
    rateLimitPerSec: number;
    allowGroupBroadcast: boolean;
    allowChannelBroadcast: boolean;
    maintenanceEnabled: boolean;
    maintenanceMessage: string;
    enabledModules: CloneEnabledModulesConfig;
    cloneAdminTelegramIds: string[];
    updatedAt: string;
  };
  groups: Array<{
    linkId: number;
    groupId: number;
    telegramChatId: string;
    title: string;
    username: string | null;
    memberCount: number;
    allTimeScore: number;
    allTimeRank: number | null;
    botStatus: string;
    canPinMessages: boolean;
    canDeleteMessages: boolean;
    isAuthorized: boolean;
    lastSyncedAt: string | null;
  }>;
  channels: Array<{
    linkId: number;
    channelId: number;
    telegramChatId: string;
    title: string;
    username: string | null;
    memberCount: number;
    botStatus: string;
    canPostMessages: boolean;
    canPinMessages: boolean;
    isAuthorized: boolean;
    lastSyncedAt: string | null;
  }>;
  logs?: CloneLogRecord[];
}

export interface PlatformReleaseRecord {
  id: number;
  version: string;
  title: string;
  summary: string;
  releaseType: 'major' | 'minor' | 'patch' | 'maintenance';
  changelogItems: string[];
  isPublished: boolean;
  isMaintenanceNotice: boolean;
  publishedAt: string;
  createdAt: string;
}

export interface FeatureRequestRecord {
  id: number;
  requestType: 'feature' | 'bug' | 'improvement';
  title: string;
  description: string;
  status:
    | 'submitted'
    | 'under_review'
    | 'planned'
    | 'in_development'
    | 'testing'
    | 'released'
    | 'rejected';
  priority: 'low' | 'normal' | 'high';
  votesCount: number;
  submitterEmail: string | null;
  submitterTelegramUsername: string | null;
  adminNotes: string | null;
  targetVersion: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdatesOverviewResponse {
  releases: PlatformReleaseRecord[];
  requests: FeatureRequestRecord[];
  maintenanceMode: MaintenanceModeState;
}

export interface UserDashboardResponse {
  profile: UserProfile;
  summary: {
    myGroupsCount: number;
    myChannelsCount: number;
    connectedBotsCount?: number;
    totalPoints: number;
    totalXp: number;
    bestRank: number | null;
    trophyTier: string;
    totalMembers: number;
    totalBroadcasts: number;
    achievementsCount: number;
  };
  permissions: UserPermissionsRecord;
  usedToday: number;
  groups: Array<RegisteredGroupDestination & { allTimeScore: number; trophyTier: string }>;
  channels: RegisteredChannelDestination[];
  connectedBots?: ConnectedBotRecord[];
  achievements: AchievementRecord[];
  recentBroadcasts: BroadcastJobRecord[];
  notifications: {
    notifications?: NotificationRecord[];
    items?: NotificationRecord[];
    unreadCount: number;
  };
}

export interface AdminOverviewResponse {
  counts: {
    users: number;
    groups: number;
    channels: number;
    connectedBots?: number;
    openReports: number;
    broadcastJobs: number;
    broadcastSent: number;
    broadcastFailed: number;
  };
  systemHealth: {
    databaseOk: boolean;
    dbLatencyMs: number;
    uptimeSeconds: number;
    memoryMb: number;
    nodeVersion: string;
  };
  maintenanceMode: MaintenanceModeState;
  integration: IntegrationStatus;
}

export interface AdminUserWithPermissions extends UserProfile {
  permissions: UserPermissionsRecord;
}

export interface SystemOverviewResponse {
  ok: boolean;
  generatedAt: string;
  platformVersion: string;
  mainBot: {
    connected: boolean;
    status: 'CONNECTED' | 'PARTIAL' | 'NOT_CONNECTED';
    username: string | null;
    firstName: string | null;
    webhookConnected: boolean;
    pollerRunning: boolean;
    pollerProcessedUpdates: number;
    totalCommands: number;
    reason: string;
  };
  clones: {
    total: number;
    active: number;
    stopped: number;
    error: number;
    items: Array<{
      id: number;
      displayName: string;
      username: string | null;
      isActive: boolean;
      healthStatus: string;
      runtimeMode: string;
      runtimeStatus: string;
      totalCommandsProcessed: number;
      lastError: string | null;
    }>;
  };
  totals: {
    totalGroups: number;
    activeGroups: number;
    totalChannels: number;
    totalWebUsers: number;
    totalTelegramUsers: number;
    trackedGroupMembers: number;
    totalClones: number;
    activeTagTasks: number;
    totalVerifiedEvents: number;
    totalPoints: number;
  };
  tagTasks: {
    activeCount: number;
    items: Array<{
      id: number;
      groupId: number;
      groupTitle: string | null;
      telegramChatId: string;
      botId: number | null;
      tagType: string;
      status: string;
      startedByTelegramId: string;
      startedByName: string;
      reasonMessage: string;
      totalTargets: number;
      taggedCount: number;
      skippedCount: number;
      lastError: string | null;
      startedAt: string;
      completedAt: string | null;
    }>;
  };
  broadcast: {
    totalJobs: number;
    runningJobs: number;
    totalSent: number;
    totalFailed: number;
    recentJobs: Array<{
      id: number;
      title: string;
      targetType: string;
      status: string;
      totalRecipients: number;
      sentCount: number;
      failedCount: number;
      lastError: string | null;
      createdAt: string;
    }>;
  };
  ranking: {
    topGroups: Array<{
      id: number;
      title: string;
      username: string | null;
      memberCount: number;
      allTimeRank: number | null;
      allTimeScore: number;
      totalVerifiedEvents: number;
      level: number;
    }>;
  };
  recentLogs: Array<{
    id: string;
    source: 'system' | 'clone' | 'tag';
    level: 'info' | 'warn' | 'error';
    event: string;
    message: string;
    createdAt: string;
  }>;
  errorLogs: Array<{
    id: string;
    source: 'system' | 'clone' | 'tag';
    level: 'info' | 'warn' | 'error';
    event: string;
    message: string;
    createdAt: string;
  }>;
}

export interface LiveStatisticsSummary {
  registeredGroups: number;
  activeGroups: number;
  registeredUsers: number;
  activeUsers: number;
  totalMessages: number;
  messagesToday: number;
  messagesThisWeek: number;
  todayActiveGroups: number;
  todayActiveUsers: number;
  totalGroupMembers?: number;
  totalCommands?: number;
}

export interface LiveGroupEntry {
  id: number;
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: string;
  countryCode: string | null;
  category: string;
  memberCount: number;
  botStatus: string;
  isVerified?: boolean;
  rank: number;
  allTimeRank?: number;
  previousRank: number | null;
  rankDelta: number;
  activityScore: number;
  allTimeScore?: number;
  messagesToday: number;
  messagesThisWeek: number;
  messagesThisMonth?: number;
  totalMessages: number;
  netGrowth?: number;
  xp: number;
  level: number;
  trophyTier: string;
  lastSyncedAt?: string | null;
  lastEventAt: string | null;
}

export interface LiveUserEntry {
  rank: number;
  telegramUserId: string;
  displayName: string;
  username: string | null;
  messages: number;
  xp: number;
  level: number;
  rankingScore: number;
  gamesWon: number;
  gamesPlayed: number;
  streakDays: number;
  groupCount: number;
  primaryGroupId: number | null;
  primaryGroupTitle: string | null;
  lastActiveAt: string | null;
}

export interface LiveOverviewPayload {
  ok: boolean;
  generatedAt: string;
  periods: {
    scoreDate: string;
    scoreWeek: string;
    scoreMonth: string;
  };
  statistics: LiveStatisticsSummary;
  topGroups: LiveGroupEntry[];
  activeTelegramGroups: LiveGroupEntry[];
  topUsers: LiveUserEntry[];
  todayActivity: {
    scoreDate: string;
    messagesToday: number;
    activeGroupsToday: number;
    activeUsersToday: number;
    topGroupsToday: Array<{
      id: number;
      telegramChatId: string;
      title: string;
      username: string | null;
      memberCount: number;
      messagesToday: number;
      activeParticipantsToday: number;
      scoreToday: number;
      joinsToday: number;
      dailyRank: number | null;
      allTimeRank: number | null;
    }>;
    topUsersToday: LiveUserEntry[];
    hourlyBreakdown: Array<{
      hour: string;
      messages: number;
      uniqueActors: number;
    }>;
    recentEvents: Array<{
      id: number;
      groupId: number;
      groupTitle: string;
      groupUsername: string | null;
      eventType: string;
      pointsAwarded: number;
      eventTimestamp: string;
    }>;
  };
  dataRecaps: Array<{
    id: string;
    label: string;
    headline: string;
    metric: string;
    detail: string;
    targetType: 'group' | 'user' | null;
    targetId: string | null;
  }>;
  cachedAiRecap: LiveAiRecapPayload | null;
  proSummary: {
    memberPaidMode: boolean;
    monthlyStars: number;
    monthlyDays: number;
    yearlyStars: number;
    yearlyDays: number;
    totalCommands: number;
  };
}

export interface LiveGroupsResponse {
  ok: boolean;
  period: 'all_time' | 'daily' | 'weekly' | 'monthly';
  periodKey: string;
  sort: 'score' | 'today' | 'week' | 'members' | 'growth';
  country: string | null;
  availableCountries: string[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  entries: LiveGroupEntry[];
}

export interface LiveUsersResponse {
  ok: boolean;
  period: 'all_time' | 'today' | 'weekly';
  sort: 'score' | 'messages' | 'xp' | 'level';
  groupId: number | null;
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  availableGroups: Array<{ id: number; title: string }>;
  entries: LiveUserEntry[];
}

export interface LiveUserDetailPayload {
  ok: boolean;
  profile: {
    telegramUserId: string;
    displayName: string;
    username: string | null;
    globalRank: number;
    totalRankedUsers: number;
    percentileLabel: string;
    rankingScore: number;
    xp: number;
    level: number;
    nextLevelXp: number;
    levelProgressPct: number;
    trophyTier: string;
    repPoints: number;
    karmaPoints: number;
    streakDays: number;
    bestStreak: number;
    lastActiveAt: string | null;
  };
  activity: {
    todayMessages: number;
    weeklyMessages: number;
    monthlyMessages: number;
    totalMessages: number;
    gamesPlayed: number;
    gamesWon: number;
    gamePoints: number;
    statsRankingPoints: number;
  };
  groups: Array<{
    groupId: number;
    groupTitle: string;
    groupUsername: string | null;
    memberCount: number;
    groupRank: number | null;
    messagesInGroup: number;
    rankingPointsInGroup: number;
    gamesWonInGroup: number;
    lastSeenAt: string | null;
  }>;
  achievements: Array<{
    title: string;
    description: string;
    tier: string;
  }>;
  gifts: Array<{
    key: string;
    name: string;
    emoji: string;
    quantity: number;
    source: string;
    awardedAt: string;
  }>;
}

export interface LiveGroupExtrasPayload {
  ok: boolean;
  groupId: number;
  topMembers: Array<{
    rankInGroup: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    messages: number;
    rankingPoints: number;
    gamesWon: number;
    xp: number;
    level: number;
    lastSeenAt: string | null;
  }>;
  enabledFeatures: Array<{
    key: string;
    label: string;
    enabled: boolean;
  }>;
  weeklyDailySeries: Array<{
    date: string;
    messages: number;
    participants: number;
    totalScore: number;
  }>;
  studio?: {
    todayMessages: number;
    weeklyMessages: number;
    dailyGoal: {
      target: number;
      current: number;
      progressPct: number;
      achieved: boolean;
    };
    weeklyGoal: {
      target: number;
      current: number;
      progressPct: number;
      achieved: boolean;
    };
    comparisonVsLeader: {
      leaderId: number;
      leaderTitle: string;
      leaderUsername: string | null;
      leaderRank: number;
      leaderScore: number;
      leaderMembers: number;
      scoreGap: number;
      memberGap: number;
    } | null;
    channelEcosystem: {
      totalChannels: number;
      activeChannels: number;
      totalSubscribers: number;
    };
    recentActivity: Array<{
      id: number;
      eventType: string;
      pointsAwarded: number;
      isAccepted: boolean;
      eventTimestamp: string;
    }>;
  };
}

export interface LiveSearchResponse {
  ok: boolean;
  query: string;
  type: 'all' | 'groups' | 'users';
  page: number;
  pageSize: number;
  groups: {
    totalCount: number;
    totalPages: number;
    items: Array<{
      id: number;
      telegramChatId: string;
      title: string;
      username: string | null;
      memberCount: number;
      rank: number;
      activityScore: number;
      messagesToday: number;
      messagesThisWeek: number;
      level: number;
    }>;
  };
  users: {
    totalCount: number;
    totalPages: number;
    items: Array<{
      rank: number;
      telegramUserId: string;
      displayName: string;
      username: string | null;
      messages: number;
      xp: number;
      level: number;
      rankingScore: number;
      primaryGroupId: number | null;
      primaryGroupTitle: string | null;
    }>;
  };
}

export interface LiveGlobalStatsPayload {
  ok: boolean;
  periods: {
    scoreDate: string;
    scoreWeek: string;
    scoreMonth: string;
  };
  totals: {
    registeredGroups: number;
    activeGroups: number;
    registeredUsers: number;
    activeUsers: number;
    totalMessages: number;
    messagesToday: number;
    messagesThisWeek: number;
    messagesThisMonth: number;
    totalGroupMembers: number;
    spamBlockedToday: number;
    registeredChannels: number;
    broadcastJobs: number;
    acceptedEvents: number;
    rejectedEvents: number;
    totalCommands: number;
  };
  dailyHistory: Array<{
    date: string;
    messages: number;
    activeParticipants: number;
    joins: number;
    leaves: number;
    totalScore: number;
  }>;
  regionBreakdown: Array<{
    region: string;
    groupsCount: number;
    membersCount: number;
    scoreSum: number;
  }>;
}

export interface LiveAiRecapPayload {
  ok: boolean;
  generatedAt: string;
  model: string | null;
  source: 'generated' | 'fallback_db';
  narrative: string;
  snapshot: {
    scoreDate: string;
    scoreWeek: string;
    activeGroups: number;
    messagesToday: number;
    messagesThisWeek: number;
    totalMessages: number;
  };
  topGroups: Array<{
    id: number;
    rank: number;
    title: string;
    username: string | null;
    memberCount: number;
    activityScore: number;
    messagesToday: number;
    messagesThisWeek: number;
  }>;
  topUsers: Array<{
    rank: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    messages: number;
    xp: number;
    level: number;
    rankingScore: number;
    primaryGroupTitle: string | null;
  }>;
}

export interface DailyDropReportPayload {
  ok: boolean;
  date: string;
  availableDates: string[];
  summary: {
    totalMessages: number;
    activeGroups: number;
    activeMembers: number;
    achievementsUnlocked: number;
    yesterdayMessages: number;
    deltaVsYesterdayPct: number | null;
  };
  biggestMovers: Array<{
    groupId: number;
    title: string;
    username: string | null;
    currentRank: number | null;
    previousRank: number | null;
    rankDelta: number;
    messagesOnDate: number;
    messagesYesterday: number;
    messageDelta: number;
  }>;
  mostActiveGroups: Array<{
    rank: number;
    groupId: number;
    title: string;
    username: string | null;
    messages: number;
    activeParticipants: number;
    score: number;
  }>;
  mostActiveMembers: Array<{
    rank: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    messages: number;
    groupTitle: string | null;
  }>;
  newAchievements: Array<{
    id: number;
    title: string;
    description: string;
    badgeTier: string;
    groupTitle: string | null;
    unlockedAt: string;
  }>;
  snapshots: Array<{
    snapshotDate: string;
    scopeKey: string;
    totalMessages: number;
    activeMembers: number;
    topMemberName: string | null;
    topMemberCount: number;
  }>;
}

export interface VerifiedAiInsightsPayload {
  ok: boolean;
  generatedAt: string;
  language: 'en' | 'hi';
  source: 'gemini' | 'verified_db_analytics';
  model: string | null;
  quota: {
    allowed: boolean;
    reason: string | null;
    usedToday: number;
    dailyLimit: number;
  };
  networkPerformance: {
    scoreDate: string;
    scoreWeek: string;
    activeGroups: number;
    messagesToday: number;
    messagesYesterday: number;
    messagesThisWeek: number;
    dailyVsYesterdayPct: number | null;
    dailyVsWeeklySharePct: number;
  };
  selectedGroup: {
    id: number;
    title: string;
    username: string | null;
    rank: number | null;
    previousRank: number | null;
    rankDelta: number;
    memberCount: number;
    score: number;
    messagesToday: number;
    messagesThisWeek: number;
    totalMessages: number;
    topMembers: Array<{ telegramUserId: string; name: string; username: string | null; messages: number }>;
  } | null;
  userVsGlobalOne: {
    user: {
      telegramUserId: string;
      displayName: string;
      username: string | null;
      globalRank: number;
      xp: number;
      level: number;
      coins: number;
      streakDays: number;
      totalMessages: number;
    };
    globalNumberOne: {
      telegramUserId: string;
      displayName: string;
      username: string | null;
      globalRank: number;
      xp: number;
      level: number;
      streakDays: number;
      totalMessages: number;
    } | null;
    xpGapToNumberOne: number;
    messagesGapToNumberOne: number;
    levelGapToNumberOne: number;
  } | null;
  gainingGroups: Array<{
    id: number;
    title: string;
    username: string | null;
    messagesToday: number;
    messagesYesterday: number;
    deltaMessages: number;
    rankDelta: number;
    currentRank: number | null;
  }>;
  losingGroups: Array<{
    id: number;
    title: string;
    username: string | null;
    messagesToday: number;
    messagesYesterday: number;
    deltaMessages: number;
    rankDelta: number;
    currentRank: number | null;
  }>;
  mostActiveUsers: Array<{
    rank: number;
    telegramUserId: string;
    displayName: string;
    username: string | null;
    xp: number;
    level: number;
    totalMessages: number;
    streakDays: number;
  }>;
  narrative: string;
  insights: string[];
}

export interface EcosystemControlsPayload {
  features: {
    globalLeaderboards: boolean;
    aiInsights: boolean;
    krishArena: boolean;
    groupStudio: boolean;
    dailyDrop: boolean;
    wrapped2026: boolean;
    bilingualSupport: boolean;
    onboardingGuide: boolean;
  };
  rewards: {
    xpPerCoinMultiplier: number;
    streakFreezeCoinCost: number;
    gameBaseXp: number;
    dailyMissionCoins: number;
    dailyMissionXp: number;
    weeklyChestCoins: number;
    weeklyChestXp: number;
  };
  ai: {
    enabled: boolean;
    dailyLimit: number;
    userDailyLimit: number;
  };
  missions: Array<{
    key: string;
    label: string;
    desc: string;
    target: number;
    rewardXp: number;
    rewardCoins: number;
    enabled: boolean;
  }>;
  updatedAt: string;
  updatedByUid: string | null;
}

export interface SeasonRecord {
  id: number;
  seasonNumber: number;
  title: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  hallOfFameJson?: Array<{ rank: number; groupTitle: string; telegramChatId: string; score: number }>;
  hallOfFame?: Array<{ rank: number; groupTitle: string; telegramChatId: string; score: number }>;
}



