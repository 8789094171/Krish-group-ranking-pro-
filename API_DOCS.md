# KRISH GROUP RANKING PRO — Complete API & Bot Command Documentation

This document details all production HTTP endpoints, Message Control Center APIs, PIC WORK BOT parameters, authentication headers, and Telegram Bot commands.

---

## 1. Authentication & Security Headers

- **Firebase ID Token (User & Admin routes)**:
  ```
  Authorization: Bearer <FIREBASE_ID_TOKEN>
  ```
- **Telegram Webhook Verification**:
  ```
  X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>
  ```
- **Role & Permission Enforcement**:
  - `member`: Read dashboards, manage own connected groups/channels/clones, use Message Control Center for own/verified-admin groups, run PIC WORK BOT.
  - `moderator`: Group & report moderation permissions.
  - `admin` / `super_admin`: Full Admin Panel, Broadcast overrides, PIC WORK BOT telemetry logs, Backup export, Webhook management, Scoring rules, Maintenance mode.

---

## 2. Core Platform & Ranking Endpoints

### Health & Integration
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server liveness, uptime, memory & PostgreSQL ping |
| `GET` | `/api/ready` | Public | Startup readiness probe against PostgreSQL (`schema_migrations` verified) |
| `GET` | `/api/integration/status` | Public | Live Telegram bot info, webhook state & poller health |
| `GET` | `/api/dashboard` | Optional | Live KPI totals, Top 3 podium, Top 10, rising & most active groups |
| `GET` | `/api/bot/commands` | Public | Live deduplicated command registry & categorized blueprint metadata |

### Ranking & Leaderboard Engine
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/leaderboard` | Public | Paginated rankings (`period=all_time|daily|weekly|monthly`, `tier`, `country`, `search`) |
| `GET` | `/api/groups` | Optional | List verified groups & search |
| `POST` | `/api/groups/connect` | User | Verify bot membership via Telegram `getChat` & register group |
| `GET` | `/api/groups/:id` | Optional | Group details, activity breakdown, daily/weekly/monthly scores |
| `POST` | `/api/admin/rankings/recalculate` | Admin | Recalculate rankings from verified `activity_events` |
| `POST` | `/api/admin/snapshots/capture` | Admin | Capture ranking snapshot for audit history |

---

## 3. Message Control Center & Auto-Moderation APIs

All Message Control Center endpoints enforce `requireAuth`, verify group ownership or live Telegram administrator status, and comply strictly with Telegram Bot API rules (bots can edit only their own retained messages; group deletions require `canDeleteMessages`; history/search cover only messages observed and retained while the bot is active).

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/messages/groups` | Owner/Admin | List authorized groups with live policy state, auto-delete rules & retained counts |
| `GET` | `/api/messages/history` | Owner/Admin | Paginated retained message history (`groupId`, `limit`, `offset`, `includeDeleted`) |
| `GET` | `/api/messages/search` | Owner/Admin | Search retained group messages (`groupId`, `q`) |
| `GET` | `/api/messages/analytics` | Owner/Admin | Message volume, bot messages, edited count, links detected, top senders & pending auto-deletes |
| `POST` | `/api/messages/send` | Owner/Admin | Send HTML-escaped message as bot to group & retain message ID |
| `POST` | `/api/messages/edit` | Owner/Admin | Edit a retained **bot-sent** message via Telegram `editMessageText` (rejects non-bot messages) |
| `POST` | `/api/messages/delete` | Owner/Admin | Delete a message by Telegram message ID (`canDeleteMessages` required) & mark retained row deleted |
| `PUT` | `/api/messages/policy/:groupId` | Owner/Admin | Update anti-spam, anti-link, anti-flood, service/edited/link/bio cleanups, admin shield, slowmode, lock & auto-delete rules |
| `GET` | `/api/messages/keywords` | Owner/Admin | List `keyword`, `autoresp`, and `badword` rules for a group |
| `POST` | `/api/messages/keywords` | Owner/Admin | Create/update keyword, auto-reply, or word-filter rule and invalidate cache |
| `DELETE` | `/api/messages/keywords/:id` | Owner/Admin | Remove keyword/auto-reply/badword rule and log moderation audit entry |
| `GET` | `/api/messages/mod-logs` | Owner/Admin | Fetch persistent `moderation_logs` entries for the group |

---

## 4. PIC WORK BOT Endpoints

### `GET /api/picwork/status`
Returns real availability of the native Sharp C++ pipeline and Gemini Vision AI (`GEMINI_API_KEY`).

### `POST /api/picwork/process`
Processes an uploaded photo (up to 14 MB decoded) across 9 real tools: `ai_edit`, `remove_bg`, `enhance`, `filter`, `crop_resize`, `to_sticker`, `text_overlay`, `ai_tools`, `convert`.
- Returns `503 Service Unavailable` with diagnostic message if `tool` is `ai_edit` or `ai_tools` and `GEMINI_API_KEY` is unavailable.

### `GET /api/picwork/logs` (Admin Only)
Returns live session image operations (`recent`) and PostgreSQL persisted audit telemetry (`persistedLogs`).

---

## 5. Broadcast, Media, Notifications, Stickers & Multi-Bot Clones

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/notifications` | User | Fetch user notifications & unread badge count |
| `POST` | `/api/notifications/:id/read` | User | Mark individual notification as read |
| `POST` | `/api/notifications/read-all` | User | Mark all unread notifications as read |
| `POST` | `/api/broadcast/send` | User/Admin | Send group or channel broadcast with FloodWait queue |
| `POST` | `/api/music/tracks/upload` | User | Upload audio track for Music Center & VC |
| `POST` | `/api/videos/upload` | User | Upload MP4 stream for Video Center |
| `POST` | `/api/stickers/kang-upload` | User | Convert & upload sticker to Telegram sticker set |
| `GET` | `/api/bots` | User | List user-owned Telegram Clone Bots |
| `POST` | `/api/bots/connect` | User | Verify & encrypt (`AES-256-GCM`) new clone bot token |

---

## 6. Admin Panel & Backups

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/admin/overview` | Admin | Counts, PostgreSQL latency, memory & uptime |
| `GET` | `/api/admin/users-permissions` | Admin | List users & broadcast quota permissions |
| `PATCH` | `/api/admin/users/:uid/role` | Admin | Update user role (`member`, `moderator`, `admin`) |
| `PUT` | `/api/admin/score-rules/:key` | Admin | Update live scoring rule multiplier |
| `PUT` | `/api/admin/system/maintenance` | Admin | Toggle Maintenance Mode |
| `POST` | `/api/admin/telegram/set-webhook` | Admin | Register Telegram webhook URL |
| `POST` | `/api/admin/telegram/sync-commands` | Admin | Push scoped Telegram bot menus via `setMyCommands` |
| `GET` | `/api/admin/backup` | Admin | Export full sanitized PostgreSQL JSON backup |

---

## 7. Complete Telegram Bot Command Matrix (138-Command Blueprint · 639 Unique Registered Commands)

### A. Main Navigation
- `/start`, `/help [category]`, `/commands`, `/menu`, `/alive`

### B. Ranking System
- `/ranking`, `/leaderboard`, `/top`, `/daily`, `/weekly`, `/monthly`, `/groupscore`, `/rank`, `/rankhistory`, `/rankstats` *(plus `/top3`, `/top10`, `/top20`, `/top50`, `/top100`, `/dailytop`, `/weeklytop`, `/monthlytop`)*

### C. User Profile & Activity
- `/profile`, `/userinfo`, `/userhistory`, `/mystats`, `/myrank`, `/myscore`, `/activity`, `/badges`

### D. Group Management
- `/groupinfo`, `/groupstats`, `/groupactivity`, `/groupmembers`, `/grouprank`, `/groupdaily`, `/groupweekly`, `/groupmonthly`, `/setscore`, `/resetscore`

### E. Tag System (Rate-Limited + Permission Checks + Stop/Pause Controls)
- `/tagall`, `/tagadmins`, `/admintag`, `/ownertag`, `/tagstop`, `/tagpause`, `/tagresume`, `/tagstatus`

### F. Moderation
- `/warn`, `/warnings`, `/mute`, `/unmute`, `/ban`, `/unban`, `/kick`, `/purge`, `/pin`, `/unpin`

### G. PIC WORK BOT
- `/pic`, `/editphoto`, `/removebg`, `/enhance`, `/filter`, `/crop`, `/resize`, `/sticker`, `/addtext`, `/convert`

### H. Group Games
- `/game`, `/mines`, `/quiz`, `/trivia`, `/wordgame`, `/dice`, `/rps`, `/gamestats` *(plus `/hangman`, `/wordle`, `/chess`, `/uno`, `/cricket`)*

### I. Music & Voice (PyTgCalls/NTgCalls Worker Integrated)
- `/play`, `/pause`, `/resume`, `/skip`, `/stop`, `/queue`, `/nowplaying`, `/volume`, `/shuffle`, `/loop`, `/clearqueue`, `/remove`, `/musichelp`

### J. Admin System
- `/admin`, `/addadmin`, `/removeadmin`, `/broadcast`, `/channelbroadcast`, `/clonebot`, `/clonestatus`, `/botstats`, `/systemstatus`, `/apistatus`, `/backup`, `/maintenance`

### K. Advanced Message Tools & Auto Moderation (44 Commands)
- **Message Management**: `/reply`, `/quote`, `/msginfo`, `/searchmsg`, `/editmsg`, `/delmsg`, `/msgstats`, `/msgcount`, `/msgclean`, `/msghistory`, `/forwardmsg`, `/copymessage`
- **Auto Message System**: `/autodelete`, `/setdeletetime`, `/autoclean`, `/cleanservice`, `/cleanedited`, `/cleanlinks`, `/cleanbio`
- **Keyword & Auto-Reply System**: `/keyword`, `/addkeyword`, `/delkeyword`, `/keywordlist`, `/keywordsearch`, `/autoresp`, `/delautoresp`, `/autoresplist`, `/wordfilter`, `/badword`
- **Message Formatting**: `/bold`, `/italic`, `/underline`, `/strike`, `/mono`, `/spoiler`, `/code`, `/linktext`, `/markdown`, `/textstyle`
- **Message Moderation**: `/antispam`, `/antilink`, `/antiflood`, `/lockmessages`, `/unlockmessages`, `/slowmode`, `/messageaudit`
