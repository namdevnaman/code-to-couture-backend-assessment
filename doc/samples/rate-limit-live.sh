#!/usr/bin/env bash
set -euo pipefail

: "${API_BASE_URL:?Set API_BASE_URL to your deployed base URL}"
: "${ORDER_ID:?Set ORDER_ID to a synthetic order already cancelled}"
base_url="${API_BASE_URL%/}"
auth_headers=()
if [[ -n "${API_KEY:-}" ]]; then
  auth_headers=(--header "X-API-Key: $API_KEY")
fi
if [[ ! "$ORDER_ID" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]]; then
  printf 'ORDER_ID must be a UUID.\n' >&2
  exit 1
fi

headers="$(mktemp)"
body="$(mktemp)"
trap 'rm -f "$headers" "$body"' EXIT
order_path="/v1/orders/$ORDER_ID"

curl --fail --silent --show-error --max-time 30 "$base_url$order_path" |
  jq -e '.status == "cancelled"' >/dev/null

printf 'Rate-limit check against %s\n' "$base_url"
for ((attempt = 1; attempt <= 12; attempt++)); do
  status="$(curl --silent --show-error --max-time 30 \
    --request POST "${auth_headers[@]}" \
    --dump-header "$headers" --output "$body" --write-out '%{http_code}' \
    "$base_url$order_path/cancel")"
  printf 'Attempt %02d -> HTTP %s\n' "$attempt" "$status"
  case "$status" in
    200) ;;
    429)
      retry_after="$(awk 'tolower($1) == "retry-after:" {sub(/\r$/, "", $2); print $2}' "$headers")"
      printf 'Retry-After: %s\n' "${retry_after:-missing}"
      jq . "$body"
      if [[ "$attempt" == 1 ]]; then
        printf 'The window already appears exhausted. Wait for reset and retry.\n' >&2
        exit 1
      fi
      [[ "$retry_after" =~ ^[1-9][0-9]*$ ]]
      exit
      ;;
    *)
      printf 'Unexpected status. Check credentials, order state, and deployment.\n' >&2
      exit 1
      ;;
  esac
done
printf 'No rate limit observed in 12 requests. Check the configured write limit.\n' >&2
exit 1
