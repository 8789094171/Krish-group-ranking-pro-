#!/usr/bin/env bash
set -euo pipefail

# KRISH GROUP RANKING PRO — Standalone Cloud Run Deploy for krish-voice-worker
# Leaves existing krish-2415 web/bot service, Firebase, and Cloud SQL completely untouched.
#
# Required Google Cloud Secret Manager secrets:
#   - TG_API_ID
#   - TG_API_HASH
#   - TG_ASSISTANT_SESSION
#   - WORKER_SECRET
#
# Usage:
#   PROJECT_ID=your-gcp-project REGION=asia-northeast1 bash deploy/deploy-voice-worker.sh

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
REGION="${REGION:-asia-northeast1}"
AR_REPO="${AR_REPO:-krish-rank-pro}"
WORKER_SERVICE="krish-voice-worker"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Error: Set PROJECT_ID or run 'gcloud config set project <PROJECT_ID>' first." >&2
  exit 1
fi

echo "==> Deploying ${WORKER_SERVICE} to project=${PROJECT_ID}, region=${REGION} (krish-2415 untouched)"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com --project="${PROJECT_ID}"

if ! gcloud artifacts repositories describe "${AR_REPO}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="KRISH GROUP RANKING PRO container images" \
    --project="${PROJECT_ID}"
fi

REQUIRED_SECRETS=("TG_API_ID" "TG_API_HASH" "TG_ASSISTANT_SESSION" "WORKER_SECRET")
for secret_name in "${REQUIRED_SECRETS[@]}"; do
  if ! gcloud secrets describe "${secret_name}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
    echo "Missing Secret Manager secret: ${secret_name}" >&2
    echo "Create via: printf '%s' '<VALUE>' | gcloud secrets create ${secret_name} --data-file=- --project=${PROJECT_ID}" >&2
    exit 1
  fi
done

IMAGE_TAG="$(date +%Y%m%d-%H%M%S)"
WORKER_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${WORKER_SERVICE}:${IMAGE_TAG}"

echo "==> Building ${WORKER_IMAGE}..."
gcloud builds submit ./voice-worker --tag "${WORKER_IMAGE}" --project="${PROJECT_ID}"

echo "==> Deploying ${WORKER_SERVICE} (gen2, min=1, max=1, no-cpu-throttling)..."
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
  --set-secrets="TG_API_ID=TG_API_ID:latest,TG_API_HASH=TG_API_HASH:latest,TG_ASSISTANT_SESSION=TG_ASSISTANT_SESSION:latest,WORKER_SECRET=WORKER_SECRET:latest"

WORKER_URL="$(gcloud run services describe "${WORKER_SERVICE}" --region="${REGION}" --project="${PROJECT_ID}" --format='value(status.url)')"
echo "==> Deployed URL: ${WORKER_URL}"
echo "==> Probing /health..."
curl -sS "${WORKER_URL}/health"
echo ""
echo "==> Next step (in Telegram DM with your bot as Admin):"
echo "    /setworker ${WORKER_URL} <YOUR_WORKER_SECRET>"
