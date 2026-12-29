#!/usr/bin/env bash
set -euo pipefail

: "${API_BASE_URL:?Set API_BASE_URL to your deployed base URL}"
: "${API_KEY:?Set API_KEY to your demo write key}"
base_url="${API_BASE_URL%/}"
evidence_dir="${EVIDENCE_DIR:-doc/evidence}"
mkdir -p "$evidence_dir"

request() {
  local name="$1" method="$2" path="$3" expected="$4" status
  shift 4
  status="$(curl --silent --show-error --max-time 30 \
    --request "$method" --output "$evidence_dir/$name.json" \
    --write-out '%{http_code}' --header 'Accept: application/json' \
    "$@" "$base_url$path")"
  printf '%s %s %s %s\n' "$name" "$method" "$path" "$status" |
    tee -a "$evidence_dir/smoke-statuses.txt"
  if [[ "$status" != "$expected" ]]; then
    printf 'Expected %s, got %s. Inspect %s/%s.json.\n' \
      "$expected" "$status" "$evidence_dir" "$name" >&2
    exit 1
  fi
}

order_payload='{"customerId":"e0d71492-f936-4f92-aead-8c89fb569049","currency":"INR","lineItems":[{"productId":"f458df04-bb13-4c78-8d03-ea564b7f7fd0","quantity":2,"unitPriceMinor":199900}]}'
write_header="X-API-Key: $API_KEY"
json_header='Content-Type: application/json'
printf 'Base URL %s\n' "$base_url" > "$evidence_dir/smoke-statuses.txt"
printf '%s\n' "$order_payload" | jq . > "$evidence_dir/create-request.json"
printf '%s\n' '{"status":"paid"}' | jq . > "$evidence_dir/patch-request.json"
request ready GET /health/ready 200
request unauthenticated POST /v1/orders 401 \
  --header "$json_header" --data "$order_payload"
request malformed POST /v1/orders 400 \
  --header "$write_header" --header "$json_header" --data '{'
request create POST /v1/orders 201 \
  --header "$write_header" --header "$json_header" --data "$order_payload"
order_id="$(jq -er '.id | select(type == "string") | select(test("^[0-9a-fA-F-]{36}$"))' "$evidence_dir/create.json")"
jq -e '.status == "pending" and .totalMinor == 399800' "$evidence_dir/create.json" >/dev/null
order_path="/v1/orders/$order_id"
request read GET "$order_path" 200
jq -e --arg id "$order_id" '.id == $id and .status == "pending"' "$evidence_dir/read.json" >/dev/null
request patch PATCH "$order_path" 200 \
  --header "$write_header" --header "$json_header" --data '{"status":"paid"}'
jq -e '.status == "paid"' "$evidence_dir/patch.json" >/dev/null
request cancel POST "$order_path/cancel" 200 --header "$write_header"
jq -e '.status == "cancelled"' "$evidence_dir/cancel.json" >/dev/null
request repeated-cancel POST "$order_path/cancel" 200 --header "$write_header"
jq -e --slurp '.[0] == .[1]' "$evidence_dir/cancel.json" "$evidence_dir/repeated-cancel.json" >/dev/null
request missing GET /v1/orders/614639c3-3683-4812-9108-84a67294998d 404
printf 'Live smoke checks passed. Cancelled order: %s\n' "$order_id"
