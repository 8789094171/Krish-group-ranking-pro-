#!/usr/bin/env bash
# KRISH GROUP RANKING PRO — Real Persistent Telegram Voice Worker Cloud Run Deploy Script
# Provisions Secret Manager secrets (never hardcodes secrets) and deploys voice-worker/
# to Google Cloud Run with min-instances=1, max-instances=1, and always-allocated CPU.
set -euo pipefail

PROJECT_ID="${GOOGLE_CLOUD_PROJECT:-${PROJECT_ID:-}}"
REGION="${REGION:-asia-northeast1}"
SERVICE_NAME="${SERVICE_NAME:-krish-music-worker}"
BACKEND_CALLBACK_URL="${BACKEND_CALLBACK_URL:-}"

if [[ -z "$PROJECT_ID" ]]; then
  echo "ERROR: Set PROJECT_ID (or GOOGLE_CLOUD_PROJECT) before running." >&2
  exit 1
fi
if [[ -z "$BACKEND_CALLBACK_URL" ]]; then
  echo "ERROR: Set BACKEND_CALLBACK_URL to your deployed KRISH GROUP RANKING PRO web app URL." >&2
  exit 1
fi

ensure_secret() {
  local name="$1"
  local value="$2"
  if ! gcloud secrets describe "$name" --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud secrets create "$name" --replication-policy="automatic" --project="$PROJECT_ID"
  fi
  if [[ -n "$value" ]]; then
    printf "%s" "$value" | gcloud secrets versions add "$name" --data-file=- --project="$PROJECT_ID" >/dev/null
  fi
}

# Generate a fresh 64-hex-char MUSIC_WORKER_SECRET if not supplied and secret has no versions yet
if [[ -z "${MUSIC_WORKER_SECRET:-}" ]]; then
  if ! gcloud secrets versions access latest --secret="krish-music-worker-secret" --project="$PROJECT_ID" >/dev/null 2>&1; then
    MUSIC_WORKER_SECRET="$(openssl rand -hex 32)"
    echo "Generated new MUSIC_WORKER_SECRET and stored in Secret Manager (krish-music-worker-secret)."
  fi
fi

ensure_secret "krish-music-worker-secret" "${MUSIC_WORKER_SECRET:-}"
ensure_secret "krish-tg-api-id" "${TG_API_ID:-}"
ensure_secret "krish-tg-api-hash" "${TG_API_HASH:-}"
ensure_secret "krish-tg-assistant-session" "${TG_ASSISTANT_SESSION:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

gcloud run deploy "$SERVICE_NAME" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --source="$SCRIPT_DIR" \
  --allow-unauthenticated \
  --execution-environment=gen2 \
  --min-instances=1 \
  --max-instances=1 \
  --no-cpu-throttling \
  --cpu=1 \
  --memory=1Gi \
  --port=8080 \
  --set-env-vars="LOG_LEVEL=INFO,BACKEND_CALLBACK_URL=${BACKEND_CALLBACK_URL}" \
  --set-secrets="MUSIC_WORKER_SECRET=krish-music-worker-secret:latest,TG_API_ID=krish-tg-api-id:latest,TG_API_HASH=krish-tg-api-hash:latest,TG_ASSISTANT_SESSION=krish-tg-assistant-session:latest"

WORKER_URL="$(gcloud run services describe "$SERVICE_NAME" --project="$PROJECT_ID" --region="$REGION" --format='value(status.url)')"
echo ""
echo "Deployed Voice Worker URL: ${WORKER_URL}"
echo "Verify health: curl -s ${WORKER_URL}/health"
echo "Set MUSIC_WORKER_URL=${WORKER_URL} and matching MUSIC_WORKER_SECRET on the main KRISH GROUP RANKING PRO backend."
