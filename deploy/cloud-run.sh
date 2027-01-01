#!/usr/bin/env bash
# Deploys DocuRAG to Google Cloud Run. Run it in Cloud Shell, from the
# repository root:  bash deploy/cloud-run.sh
# Keys are typed in once, stored in Secret Manager and never written to disk.
set -euo pipefail

SERVICE=docurag
REGION=${REGION:-us-central1}
PROJECT=$(gcloud config get-value project 2>/dev/null)

if [[ -z "$PROJECT" || "$PROJECT" == "(unset)" ]]; then
  echo "Choose a project first:  gcloud config set project YOUR_PROJECT_ID"
  exit 1
fi
if [[ "$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)')" != "True" ]]; then
  echo "Billing is not active for $PROJECT. Link a billing account, then run this again."
  exit 1
fi
echo "Deploying $SERVICE to project $PROJECT ($REGION)"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com compute.googleapis.com

# The build runs as the default compute account. The app runs as its own
# account, which can read its three secrets and nothing else.
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
gcloud projects add-iam-policy-binding "$PROJECT" --condition=None --quiet >/dev/null \
  --member="serviceAccount:$NUMBER-compute@developer.gserviceaccount.com" \
  --role=roles/run.builder

RUNNER="$SERVICE-run@$PROJECT.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "$RUNNER" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$SERVICE-run" --display-name="DocuRAG"
  sleep 10 # new accounts take a moment to become usable
fi

# Asks for a value only when the secret has none yet.
save_secret() {
  local name=$1 prompt=$2 value=""
  if ! gcloud secrets versions describe latest --secret="$name" >/dev/null 2>&1; then
    while [[ -z "$value" ]]; do
      read -rsp "$prompt (hidden while typing): " value
      echo
    done
    gcloud secrets describe "$name" >/dev/null 2>&1 ||
      gcloud secrets create "$name" --replication-policy=automatic
    printf '%s' "$value" | gcloud secrets versions add "$name" --data-file=-
  fi
  gcloud secrets add-iam-policy-binding "$name" --condition=None --quiet >/dev/null \
    --member="serviceAccount:$RUNNER" --role=roles/secretmanager.secretAccessor
}
save_secret docurag-openai-key "OpenAI API key"
save_secret docurag-serpapi-key "SerpAPI key"
save_secret docurag-access-code "Choose an access code for visitors"

# One instance at most: documents are held in its memory, and it caps cost.
gcloud run deploy "$SERVICE" --source . --region "$REGION" --quiet \
  --service-account "$RUNNER" \
  --allow-unauthenticated \
  --min-instances 0 --max-instances 1 --memory 1Gi --cpu 1 --timeout 120 \
  --set-secrets "OPENAI_API_KEY=docurag-openai-key:latest,SERPAPI_KEY=docurag-serpapi-key:latest,ACCESS_CODE=docurag-access-code:latest"

echo
echo "Ready: $(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
