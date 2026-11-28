# KRISH GROUP RANKING PRO — Production Telegram Voice Chat Worker (PyTgCalls / NTgCalls)

## Why a Dedicated Persistent Worker Is Required
Telegram's standard Bot API (`TELEGRAM_BOT_TOKEN`) cannot join or stream audio into Group Voice Chats. Real-time voice chat playback requires an authorized Telegram MTProto assistant session (`Pyrogram` + `PyTgCalls` / `NTgCalls` + `ffmpeg`) maintaining a persistent WebRTC/MTProto connection.

## Hosting Options & Realistic Monthly Cost

| Option | Configuration | Persistent Voice Support | Estimated Cost |
|---|---|---|---|
| **Google Cloud Run (Always-On)** | `min-instances=1`, `max-instances=1`, `--no-cpu-throttling`, `1 vCPU`, `1 GiB RAM`, `gen2` (`voice-worker/cloudrun-worker.yaml`) | Keeps container alive 24/7 with CPU always allocated. Note: Cloud Run egress runs over TCP/NAT; if WebRTC UDP packet loss occurs in your region, move worker to GCE VM. | **~$50–$65 / month** (≈ ₹4,200–₹5,500/mo) for 24/7 1 vCPU + 1 GiB always-allocated CPU |
| **Google Compute Engine (Recommended Lowest Cost on GCP)** | `e2-small` (2 shared vCPU, 2 GB RAM) or `e2-micro` running Docker (`voice-worker/Dockerfile`) | Full direct outbound UDP + WebRTC + persistent memory, zero idle throttling | **~$7–$14 / month** (≈ ₹600–₹1,200/mo; `e2-micro` qualifies for GCP Always Free tier in eligible US regions) |
| **VPS / Managed Always-On Container** | Hetzner / DigitalOcean / Fly.io / Railway (1 vCPU, 1–2 GB RAM) | Full persistent TCP + UDP WebRTC | **~$5–$12 / month** (≈ ₹450–₹1,000/mo) |

> **Important:** Scale-to-zero serverless settings (`min-instances=0` or default request-only CPU throttling) will drop live Telegram Voice Chats as soon as HTTP requests finish.

## Step 1: Authorize Your Telegram Assistant Locally (Owner Only)
Never put Telegram account sessions in the frontend, Git, or public chats. Run this locally on your own machine:
```bash
pip install pyrogram tgcrypto
python3 voice-worker/generate_session.py
```
Telegram will send the official login verification code to your Telegram app. Copy the resulting `TG_ASSISTANT_SESSION` string directly into **Google Cloud Secret Manager**.

## Step 2: Store Secrets Safely in Google Cloud Secret Manager
```bash
openssl rand -hex 32 | gcloud secrets create krish-music-worker-secret --data-file=-
printf '%s' '<YOUR_TG_API_ID>' | gcloud secrets create krish-tg-api-id --data-file=-
printf '%s' '<YOUR_TG_API_HASH>' | gcloud secrets create krish-tg-api-hash --data-file=-
printf '%s' '<YOUR_TG_ASSISTANT_SESSION>' | gcloud secrets create krish-tg-assistant-session --data-file=-
```

## Step 3: Deploy Both Services to Google Cloud Run
Run the automated deployment script from the project root:
```bash
PROJECT_ID=<your-gcp-project-id> REGION=asia-northeast1 bash deploy/deploy-cloudrun.sh
```
This script:
1. Builds and deploys `krish-music-worker` with `min-instances=1`, `max-instances=1`, `--no-cpu-throttling`, and Secret Manager bindings.
2. Reads the **real deployed HTTPS URL** of `krish-music-worker` from Cloud Run.
3. Deploys your existing `krish-group-ranking-pro` Node.js backend wired to that real `MUSIC_WORKER_URL` and shared `MUSIC_WORKER_SECRET` without modifying your existing Firebase project or Cloud SQL database.

## Endpoints Exposed by This Worker
- `GET /live` — Always-200 container liveness probe for Cloud Run.
- `GET /health` — Honest readiness check (`ok: true` and `status: "connected"` **only** after `pyro_client.get_me()` verifies real Assistant authorization).
- `GET /voice/status` — Active per-group voice sessions (requires `X-Music-Worker-Secret`).
- `GET /voice/logs` — Recent worker errors (requires `X-Music-Worker-Secret`).
- `POST /voice/play` — Join/stream audio into a Telegram Group Voice Chat (requires `X-Music-Worker-Secret`).
- `POST /voice/{pause|resume|stop|mute|unmute|volume}` — Live voice call controls (requires `X-Music-Worker-Secret`).
