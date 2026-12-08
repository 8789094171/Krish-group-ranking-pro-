# KRISH GROUP RANKING PRO — Deployment & Telegram Webhook Setup Guide

This platform strictly uses real Telegram Bot API data and PostgreSQL persistence. There is no demo mode, no mock records, and no invented statistics.

---

## 1. Create & Configure Your Telegram Bot

1. Open `@BotFather` in Telegram and run `/newbot`.
2. Copy the generated bot token (`TELEGRAM_BOT_TOKEN`).
3. **Group Privacy Setting (Important for Activity Counting)**:
   - Run `/mybots` -> select your bot -> **Bot Settings** -> **Group Privacy** -> **Turn off** (or make the bot an Administrator in each participating group so Telegram delivers group message activity and `chat_member` join/leave events).
4. Generate a strong random webhook secret (32–64 URL-safe characters):
   ```bash
   openssl rand -hex 32
   ```
   Save this value as `TELEGRAM_WEBHOOK_SECRET`.

---

## 2. Configure Server Secrets (Never Expose to Browser)

Set the following secrets in your hosting environment (AI Studio Secrets panel, Cloud Run, or server `.env`):

- `TELEGRAM_BOT_TOKEN` — Token from `@BotFather`
- `TELEGRAM_WEBHOOK_SECRET` — Random secret validated on `X-Telegram-Bot-Api-Secret-Token`
- `APP_URL` — Public HTTPS URL of the deployed web server (e.g. `https://your-app.run.app`)
- `INITIAL_ADMIN_EMAIL` — Email address granted initial Administrator privileges upon Google Sign-In

> **Database**:
> - In AI Studio, the provisioned Cloud SQL for PostgreSQL database is connected automatically using `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME`.
> - For standalone Supabase PostgreSQL deployment, run the SQL migrations in `/supabase/migrations/001_initial_schema.sql` and `/supabase/migrations/002_rls_and_policies.sql` inside the Supabase SQL Editor. Keep `SUPABASE_SERVICE_ROLE_KEY` exclusively on the backend server.

---

## 3. Register the Telegram Webhook

### Option A: One-Click from Admin Panel
1. Sign in with your Administrator account.
2. Open **Admin Panel -> Telegram Webhook** and click **Register Webhook with Telegram**.

### Option B: Manual `curl` Command
```bash
curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "'"${APP_URL}"'/api/telegram/webhook",
    "secret_token": "'"${TELEGRAM_WEBHOOK_SECRET}"'",
    "allowed_updates": ["message", "edited_message", "chat_member", "my_chat_member"],
    "drop_pending_updates": false
  }'
```

Verify webhook status:
```bash
curl "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo"
```

---

## 4. Running the Standalone Python Telegram Bot API Service (Optional Relay)

If you want to run the dedicated Python webhook microservice in `/telegram_bot/`:

```bash
cd telegram_bot
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Fill TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, PUBLIC_BOT_WEBHOOK_URL, BACKEND_WEBHOOK_FORWARD_URL
uvicorn bot_service:app --host 0.0.0.0 --port 8000
```

Then register the Python service webhook:
```bash
curl -X POST http://localhost:8000/webhook/register
```

---

## 5. Adding & Verifying Real Telegram Groups

1. Add your authorized Telegram bot to a Telegram group or supergroup (recommended: grant Administrator permission with permission to view members so `chat_member` join/leave events are delivered).
2. Obtain the real Telegram group ID (e.g. `-1001234567890`) or public `@username`.
3. In the web app, click **Register Group** and submit the real chat ID or `@username`.
4. The backend verifies live via Telegram `getChat`, `getChatMember`, and `getChatMemberCount` that the authorized bot is actually inside the group before saving it.

---

## 6. Production Verification Checklist

Before declaring a deployment production-ready:
- [ ] `GET /api/integration/status` reports `status: "CONNECTED"` with real `@bot_username` and matching `webhook.url`.
- [ ] Sending an unauthenticated POST to `/api/telegram/webhook` returns `403 Forbidden`.
- [ ] Registering a group where the bot has NOT been added is rejected with `400 Bad Request`.
- [ ] Registering a group where the bot HAS been added saves real title, `@username`, and member count.
- [ ] Sending messages in the registered Telegram group increments verified daily/weekly/monthly/all-time scores and blocks rapid spam messages within the cooldown window.
- [ ] Exporting CSV reports and updating scoring rules write immutable entries to `audit_logs`.

---

## 7. Google Cloud Run Production Deployment (Web Backend + Persistent Music Worker)

This project ships ready-to-deploy Google Cloud Run artifacts that preserve your existing Firebase Authentication project, Cloud SQL PostgreSQL database, Ranking, Leaderboard, Broadcast, Admin, and Multi-Bot features while adding the separate persistent Telegram Voice Chat worker:

- `/Dockerfile` & `/.dockerignore` — Main Node.js 22 + React SPA container (includes `ffmpeg`/`ffprobe`).
- `/deploy/cloudrun-web.yaml` — Declarative Cloud Run manifest for `krish-group-ranking-pro`.
- `/voice-worker/Dockerfile` & `/voice-worker/cloudrun-worker.yaml` — Always-on persistent Python PyTgCalls/NTgCalls worker (`minScale: 1`, `maxScale: 1`, `cpu-throttling: false`).
- `/cloudbuild.yaml` & `/deploy/deploy-cloudrun.sh` — End-to-end Cloud Build / `gcloud` deployment that injects the **real deployed `MUSIC_WORKER_URL`** automatically after deploying `krish-music-worker`.

### Required Google Cloud Secret Manager Entries (Server-Side Only)
Create these secrets once (never put them in frontend code or Git):
- `krish-telegram-bot-token` — Existing `@BotFather` token
- `krish-telegram-webhook-secret` — Webhook verification secret
- `krish-music-worker-secret` — Shared 32+ char secret between Web Backend and Music Worker (`openssl rand -hex 32`)
- `krish-tg-api-id` — Telegram API ID from `https://my.telegram.org`
- `krish-tg-api-hash` — Telegram API Hash from `https://my.telegram.org`
- `krish-tg-assistant-session` — Generated locally via `python3 voice-worker/generate_session.py`

### Deploy Command
```bash
PROJECT_ID=<your-gcp-project-id> \
REGION=asia-northeast1 \
CLOUDSQL_INSTANCE=<project:region:instance> \
bash deploy/deploy-cloudrun.sh
```

### 24/7 Production Uptime Architecture & Estimated Monthly Hosting Costs
- **Main Web + Telegram Bot Backend (`krish-group-ranking-pro` on Cloud Run)**:
  - Configured with `min-instances=1`, `max-instances=5`, `--no-cpu-throttling` (CPU always allocated), `/api/ready` PostgreSQL startup probe, `/api/health` liveness probe, and automatic webhook self-healing + duplicate `update_id` protection.
  - **Estimated Cost (always-on 1 vCPU / 1 GiB)**: ~$45–$60/month. *(Optional lower-cost webhook-only mode: `min-instances=1` with request-only CPU billing is ~$12–$18/month when relying on Cloud Scheduler for background jobs instead of in-memory clone pollers.)*
- **Managed Scheduled Jobs (Google Cloud Scheduler)**:
  - `deploy/deploy-cloudrun.sh` creates `krish-rank-pro-cron-tick` (`* * * * *`) calling `POST /api/internal/cron/tick` with `X-Cron-Secret` to trigger due scheduled broadcasts and verify/self-heal the production Telegram webhook independently of AI Studio Preview.
  - **Estimated Cost**: $0/month (Google Cloud Free Tier includes 3 Cloud Scheduler jobs).
- **Persistent Music Voice Worker (`krish-music-worker`)**:
  - Deployed as a **separate** always-on service (`min-instances=1`, `max-instances=1`, `--no-cpu-throttling`). Cloud Run HTTP requests alone cannot keep Telegram PyTgCalls/WebRTC voice-chat sessions alive.
  - **Cloud Run Always-On Cost (`1 vCPU / 1 GiB`)**: ~$50–$65/month (₹4,200–₹5,500/mo).
  - **Lower-Cost GCP Alternative (`Compute Engine e2-small` Docker VM)**: ~$7–$14/month (₹600–₹1,200/mo) with native UDP/WebRTC support. Point `MUSIC_WORKER_URL` on Cloud Run to your VM's HTTPS URL.
- **Required GCP IAM Permissions for `deploy/deploy-cloudrun.sh`**:
  - `roles/run.admin`, `roles/cloudbuild.builds.editor`, `roles/artifactregistry.admin`, `roles/secretmanager.secretAccessor`, `roles/cloudscheduler.admin`, `roles/iam.serviceAccountUser`, and `roles/cloudsql.client` (on the Cloud Run runtime service account).

### Post-Deploy Verification
- `GET <WEB_URL>/api/ready` -> `{"ok": true, "status": "ready", "dbLatencyMs": ...}`
- `GET <WEB_URL>/api/integration/status?refresh=true` -> reports `"status": "CONNECTED"`, `"webhookConnected": true`, `"deployment": { "alwaysOnVerified": true }`.
- `GET <WEB_URL>/api/music/voice/health` -> reports `"assistantAuthorized": true` and `"ready": true` **only** once your Telegram Assistant session is verified live by `pyro_client.get_me()`.
- Never treat 24/7 uptime or voice playback as active until those live endpoints confirm it.

---

## 8. v5.3.0 Expansion — PIC WORK Studio, 741 Bot Commands, Group Systems & Native Android Companion

### Database Schema, Migrations & Firestore Rules
- Sync PostgreSQL tables (including `pic_work_edits`, `pic_work_saved_projects`, `pic_work_usage_stats`, `group_event_logs`, and `command_activity_logs`) with:
  ```bash
  npx drizzle-kit push
  ```
- Deploy `firestore.rules` (which includes owner-scoped RBAC for `/picwork_projects/{docId}` along with existing ranking/settings collections) via the Firebase Console or AI Studio Firebase Deploy action.

### Sync All 741 Telegram Bot Commands
- Trigger `/api/telegram/sync-commands` from **Admin Panel** (or `POST /api/telegram/sync-commands`) after setting `TELEGRAM_BOT_TOKEN` so Telegram command menus update with the full 741-command registry (including all 28 PIC WORK Studio tools and 34 Group Systems/Translation/QR/Utility commands).
- Build and run the full-stack server in production:
  ```bash
  npm run build
  npm start
  ```

### PIC WORK BOT — 26-Tool AI Photo Studio Configuration
- **Local Sharp Engine (24 Studio Tools Active Without External Keys)**:
  `remove_bg`, `bg_blur`, `bg_color`, `upscale`, `denoise`, `sharpen`, `restore`, `colorize`, `cartoon`, `avatar`, `logo`, `thumbnail`, `collage`, `meme`, `watermark`, `compress`, `rotate`, `flip`, `border`, `frame`, `shadow`, `brightness`, `contrast`, `saturation`, `palette`, `img_info`, `enhance`, `filter`, `crop_resize`, `to_sticker`, `text_overlay`, `convert`.
- **AI Prompt Engine (`gemini-4-hydrogen`)**:
  Set `GEMINI_API_KEY` on the backend server environment to enable `/aiimg`, `ai_edit`, `ai_tools`, and smart AI translation. If `GEMINI_API_KEY` is omitted, AI-dependent endpoints return an explicit `503 Service Unavailable` error rather than fake outputs.
- **Safety, Quotas & Privacy**:
  - Upload validation caps images at 12 MB (`jpg`, `jpeg`, `png`, `webp`, `avif`, `tiff`), enforces a 28s processing timeout, persists editing history (`GET/DELETE /api/picwork/history`) and saved projects (`GET/POST/DELETE /api/picwork/projects` + Firestore `picwork_projects`), and enforces free daily usage limits (`50/day` UTC, `500/day` for Admins).
  - Verify studio health anytime via `GET /api/picwork/status` and `GET /api/picwork/tools`.

### Group Systems, Reminders, QR Codes & Utilities
- Overview & configuration endpoints are mounted under `/api/group-systems/overview`, `/api/group-systems/config/:groupId`, `/api/group-systems/reminders`, `/api/group-systems/reports/:id/resolve`, `/api/group-systems/tools/qr`, `/api/group-systems/tools/translate`, and `/api/group-systems/tools/utility`.

### Native Android App (`/android/` — Jetpack Compose Client)
1. Download `google-services.json` from Firebase Console (`phonic-insight-401dl`) and save it at `android/app/google-services.json`. Do not embed `GEMINI_API_KEY` or `TELEGRAM_BOT_TOKEN` in Android source code; all AI and Telegram calls route securely through `KrishApiClient.kt` to your backend server.
2. Verify all Compose modules in `DashboardScreen.kt` (including the 26-tool **PIC WORK BOT** studio with before/after comparison, daily quota & editing history, plus **Tools & Systems** with QR Code PNG generator, Multi-Language Translator, Event Logs & Group Reminders) target your live `KRISH_API_BASE_URL`.
3. Build the signed release APK/AAB targeting your live backend URL:
   ```bash
   cd android
   KRISH_API_BASE_URL="https://your-deployed-service.run.app" ./gradlew assembleRelease
   ```
4. The compiled APK will be generated under `android/app/build/outputs/apk/release/`.



