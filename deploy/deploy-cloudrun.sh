#!/usr/bin/env bash
set -euo pipefail

# KRISH GROUP RANKING PRO — Production Google Cloud Run Deployment Script
# Preserves existing Firebase project and existing Cloud SQL PostgreSQL database.
# Never hardcodes secrets or uses fake URLs.
#
# Prerequisites:
#   1. gcloud auth login && gcloud config set project <YOUR_PROJECT_ID>
#   2. Create secrets in Google Cloud Secret Manager (once):
#        krish-music-worker-secret   (openssl rand -hex 32)
#        krish-tg-api-id             (from https://my.telegram.org)
#        krish-tg-api-hash           (from https://my.telegram.org)
#        krish-tg-assistant-session  (output of local: python3 voice-worker/generate_session.py)
#        krish-telegram-bot-token    (existing @BotFather token)
#        krish-telegram-webhook-secret
#        krish-sql-password          (existing Cloud SQL password)
#        krish-bot-token-enc-key     (32+ char key)
#   3. Run:
#        PROJECT_ID=my-gcp-project REGION=asia-northeast1 bash deploy/deploy-cloudrun.sh

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
REGION="${REGION:-asia-northeast1}"
AR_REPO="${AR_REPO:-krish-rank-pro}"
WEB_SERVICE="${WEB_SERVICE:-krish-group-ranking-pro}"
WORKER_SERVICE="${WORKER_SERVICE:-krish-music-worker}"
CLOUDSQL_INSTANCE="${CLOUDSQL_INSTANCE:-}"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: Set PROJECT_ID or run 'gcloud config set project <PROJECT_ID>' first." >&2
  exit 1
fi

echo "==> Project: ${PROJECT_ID} | Region: ${REGION}"
echo "==> Ensuring required APIs and Artifact Registry repository exist..."
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com --project="${PROJECT_ID}"

if ! gcloud artifacts repositories describe "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="KRISH GROUP RANKING PRO container images" \
    --project="${PROJECT_ID}"
fi

echo "==> Verifying required Secret Manager entries exist..."
REQUIRED_SECRETS=(
  "krish-music-worker-secret"
  "krish-tg-api-id"
  "krish-tg-api-hash"
  "krish-tg-assistant-session"
  "krish-telegram-bot-token"
  "krish-telegram-webhook-secret"
)
for secret_name in "${REQUIRED_SECRETS[@]}"; do
  if ! gcloud secrets describe "${secret_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    echo "Missing Secret Manager secret: ${secret_name}" >&2
    echo "Create it safely via: printf '%s' '<VALUE>' | gcloud secrets create ${secret_name} --data-file=- --project=${PROJECT_ID}" >&2
    exit 1
  fi
done

IMAGE_TAG="$(date +%Y%m%d-%H%M%S)"
WORKER_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${WORKER_SERVICE}:${IMAGE_TAG}"
WEB_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${WEB_SERVICE}:${IMAGE_TAG}"

echo "==> Building persistent Music Worker image (${WORKER_IMAGE})..."
gcloud builds submit ./voice-worker --tag "${WORKER_IMAGE}" --project="${PROJECT_ID}"

echo "==> Deploying persistent Music Worker to Cloud Run (min=1, max=1, CPU always allocated)..."
gcloud run deploy "${WORKER_SERVICE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${WORKER_IMAGE}" \
  --platform=managed \
  --execution-environment=gen2 \
  --min-instances=1 \
  --max-instances=1 \
  --no-cpu-throttling \
  --cpu=1 \
  --memory=1Gi \
  --port=8080 \
  --allow-unauthenticated \
  --set-secrets="MUSIC_WORKER_SECRET=krish-music-worker-secret:latest,TG_API_ID=krish-tg-api-id:latest,TG_API_HASH=krish-tg-api-hash:latest,TG_ASSISTANT_SESSION=krish-tg-assistant-session:latest"

REAL_WORKER_URL="$(gcloud run services describe "${WORKER_SERVICE}" --region="${REGION}" --project="${PROJECT_ID}" --format='value(status.url)')"
echo "==> Deployed real MUSIC_WORKER_URL: ${REAL_WORKER_URL}"

echo "==> Checking live Music Worker /health..."
curl -sS "${REAL_WORKER_URL}/health"
echo ""

echo "==> Building main KRISH GROUP RANKING PRO web/backend image (${WEB_IMAGE})..."
gcloud builds submit . --tag "${WEB_IMAGE}" --project="${PROJECT_ID}"

EXTRA_SQL_FLAGS=()
if [[ -n "${CLOUDSQL_INSTANCE}" ]]; then
  EXTRA_SQL_FLAGS+=("--add-cloudsql-instances=${CLOUDSQL_INSTANCE}")
fi

echo "==> Deploying main KRISH GROUP RANKING PRO backend (24/7 min-instances=1, always-on CPU)..."
gcloud run deploy "${WEB_SERVICE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --image="${WEB_IMAGE}" \
  --platform=managed \
  --execution-environment=gen2 \
  --allow-unauthenticated \
  --min-instances=1 \
  --max-instances=5 \
  --no-cpu-throttling \
  --cpu=1 \
  --memory=1Gi \
  --port=8080 \
  "${EXTRA_SQL_FLAGS[@]}" \
  --update-env-vars="NODE_ENV=production,MUSIC_WORKER_URL=${REAL_WORKER_URL}" \
  --set-secrets="TELEGRAM_BOT_TOKEN=krish-telegram-bot-token:latest,TELEGRAM_WEBHOOK_SECRET=krish-telegram-webhook-secret:latest,MUSIC_WORKER_SECRET=krish-music-worker-secret:latest"

REAL_WEB_URL="$(gcloud run services describe "${WEB_SERVICE}" --region="${REGION}" --project="${PROJECT_ID}" --format='value(status.url)')"
echo "==> Deployed real WEB_URL: ${REAL_WEB_URL}"

echo "==> Syncing APP_URL, PUBLIC_WEB_URL, and BACKEND_CALLBACK_URL..."
gcloud run services update "${WEB_SERVICE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --update-env-vars="APP_URL=${REAL_WEB_URL},PUBLIC_WEB_URL=${REAL_WEB_URL}"

gcloud run services update "${WORKER_SERVICE}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --update-env-vars="BACKEND_CALLBACK_URL=${REAL_WEB_URL}"

echo "==> Configuring Google Cloud Scheduler (1-minute managed background tick + webhook self-heal)..."
gcloud services enable cloudscheduler.googleapis.com --project="${PROJECT_ID}"
CRON_SECRET="$(gcloud secrets versions access latest --secret=krish-telegram-webhook-secret --project="${PROJECT_ID}")"
if gcloud scheduler jobs describe krish-rank-pro-cron-tick --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud scheduler jobs update http krish-rank-pro-cron-tick \
    --location="${REGION}" \
    --project="${PROJECT_ID}" \
    --schedule="* * * * *" \
    --uri="${REAL_WEB_URL}/api/internal/cron/tick" \
    --http-method=POST \
    --update-headers="X-Cron-Secret=${CRON_SECRET}"
else
  gcloud scheduler jobs create http krish-rank-pro-cron-tick \
    --location="${REGION}" \
    --project="${PROJECT_ID}" \
    --schedule="* * * * *" \
    --uri="${REAL_WEB_URL}/api/internal/cron/tick" \
    --http-method=POST \
    --headers="X-Cron-Secret=${CRON_SECRET}"
fi

echo "==> Final Live Verification:"
echo "1. Web Readiness:    ${REAL_WEB_URL}/api/ready"
curl -sS "${REAL_WEB_URL}/api/ready"; echo ""
echo "2. Webhook Self-Heal & Cron Tick:"
curl -sS -X POST -H "X-Cron-Secret: ${CRON_SECRET}" "${REAL_WEB_URL}/api/internal/cron/tick"; echo ""
echo "3. Integration Status:"
curl -sS "${REAL_WEB_URL}/api/integration/status?refresh=true"; echo ""
echo "4. Music VC Health:  ${REAL_WEB_URL}/api/music/voice/health"
curl -sS "${REAL_WEB_URL}/api/music/voice/health"; echo ""
echo "Deployment complete. Production Telegram webhook and 1-minute Cloud Scheduler cron tick are active."
