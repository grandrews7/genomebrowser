#!/usr/bin/env bash
# Put the AG2 corpus browser behind AWS SSO, at an address of its own:
#
#   ./browser-sso.sh [--apply]     an admin's gesture, once, by an AWS admin
#
# Prints the plan unless --apply; idempotent. Follows the assembly of lm-seoul's
# cluster-health page and bigrun's team page (living-models-research:
# cloud_setup/aws/seoul/monitoring/README.md, bigrun/deploy/aws/page-sso.sh),
# reusing their Cognito pool, Lambda@Edge role and `cognito-at-edge` bundle.
# Lambda@Edge reads no environment: the client secret is inlined in the
# function's code, built in a temporary directory, never printed.
#
# What it adds to that pattern: the browser is not one page, it is a page plus
# the corpus it reads. Both are served by ONE distribution, the app at / and the
# tracks at /tracks/*, for two reasons:
#
#   - same origin means no CORS at all. These formats are read with range
#     requests, which need `Content-Range` and `Accept-Ranges` exposed
#     cross-origin; served from the page's own origin the question does not
#     arise, and a missing header cannot render an empty track.
#   - the SSO gate covers the data as well as the page. A second distribution
#     for the corpus would either be open or need its own gate, and a
#     cross-origin fetch through a Cognito redirect does not survive contact
#     with a reader expecting bytes.
set -euo pipefail
if [[ ${BASH_SOURCE[0]} != "$0" ]]; then
  echo "browser-sso: run it (./browser-sso.sh), do not source it: its exits would close your shell" >&2
  return 1
fi

REGION=us-east-1 # Lambda@Edge accepts no other; CloudFront and Cognito are global/here
NAME=${NAME:-ag2-browser}
APP_REGION=${APP_REGION:-ap-northeast-2}            # the app's bucket, beside the corpus
CORPUS_BUCKET=${CORPUS_BUCKET:-lm-seoul-ag2-corpus} # exists; this script only reads and grants
CORPUS_REGION=${CORPUS_REGION:-ap-northeast-2}
CORPUS_PREFIX=${CORPUS_PREFIX:-bulk/v1.0}           # becomes the origin path
# The single-cell collection, which is granted in the bucket policy but is NOT
# an origin path. CloudFront appends the whole request URI to an origin path
# rather than stripping the matched pattern, so `/tracks/*` works against
# `/bulk/v1.0` only because `tracks/` is a real directory there. Nothing under
# `sc/v0/` is called `sc`, so its origin takes no origin path at all and the
# app asks for `/sc/v0/...`, making the URL path the key path.
SC_PREFIX=${SC_PREFIX:-sc/v0}
# The AlphaGenome 1 reconstruction, served the same way and for the same reason:
# nothing under `ag1/v1/tracks/` is called `ag1`, so its origin takes no origin
# path and the app asks for `/ag1/v1/tracks/...` in full. These are bigWigs
# rather than figwigs, which changes nothing here - both are read with range
# requests and neither may be compressed in transit.
AG1_PREFIX=${AG1_PREFIX:-ag1/v1/tracks}
POOL_ID=${POOL_ID:-us-east-1_f8W9FlsHA}
POOL_DOMAIN=${POOL_DOMAIN:-cherrydash-lm-9flsha.auth.us-east-1.amazoncognito.com}
EDGE_ROLE=${EDGE_ROLE:-arn:aws:iam::902883117927:role/cherrydash-edge-auth-role}
BUNDLE_FROM=${BUNDLE_FROM:-lm-seoul-health-edge-auth:1}
# Managed CloudFront policies: the page is never cached (it changes every deploy),
# the corpus always is (its objects are immutable once written).
CACHE_DISABLED=4135ea2d-6df8-44a3-9df3-4b5a84be39ad
CACHE_OPTIMIZED=658327ea-f89d-4fab-a63d-7e88639e58f6
APPLY=0
[[ ${1:-} == --apply ]] && APPLY=1

die() { echo "browser-sso: $*" >&2; exit 1; }
say() { echo "browser-sso: $*" >&2; }
A=(aws --region "$REGION" --output text)

# A change, printed or made. In a print run it answers with a placeholder, so
# the calls that follow still print with something in the id's place.
change() {
  local placeholder=$1
  shift
  if ((APPLY)); then
    "$@"
  else
    { printf '+'; printf ' %q' "$@"; printf '\n'; } >&2
    echo "$placeholder"
  fi
}

command -v aws >/dev/null || die "no aws CLI here: run it from a machine signed in to the account"
ACCOUNT=$("${A[@]}" sts get-caller-identity --query Account 2>/dev/null) \
  || die "not signed in to AWS: \`aws login\`, then \`aws sts get-caller-identity\`"
BUCKET=${BUCKET:-$NAME-$ACCOUNT}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

aws --region "$CORPUS_REGION" --output text s3api head-bucket --bucket "$CORPUS_BUCKET" >/dev/null 2>&1 \
  || die "cannot see s3://$CORPUS_BUCKET from this identity"

# ── the app's bucket: private, holds the built site only ────────────────────
if aws --region "$APP_REGION" --output text s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  say "bucket $BUCKET exists"
else
  change "" aws --region "$APP_REGION" --output text s3api create-bucket --bucket "$BUCKET" \
    --create-bucket-configuration "LocationConstraint=$APP_REGION" >/dev/null
  change "" aws --region "$APP_REGION" --output text s3api put-public-access-block --bucket "$BUCKET" \
    --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true \
    >/dev/null
fi

# ── CloudFront reads both buckets under its own identity (OAC) ──────────────
oac_for() {
  local oac_name=$1 id
  id=$("${A[@]}" cloudfront list-origin-access-controls \
    --query "OriginAccessControlList.Items[?Name=='$oac_name'].Id | [0]")
  if [[ $id == None || -z $id ]]; then
    change "<oac-$oac_name>" "${A[@]}" cloudfront create-origin-access-control \
      --origin-access-control-config \
      "Name=$oac_name,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3" \
      --query OriginAccessControl.Id
  else
    say "origin access control $id exists ($oac_name)" >&2
    echo "$id"
  fi
}
APP_OAC=$(oac_for "$NAME-app-oac")
CORPUS_OAC=$(oac_for "$NAME-corpus-oac")

# ── the distribution, first without its gate: the gate's client needs the
#    distribution's domain as a callback ────────────────────────────────────
DIST=$("${A[@]}" cloudfront list-distributions \
  --query "DistributionList.Items[?Comment=='$NAME'].Id | [0]")
if [[ $DIST == None || -z $DIST ]]; then
  cat >"$WORK/dist.json" <<JSON
{
  "CallerReference": "$NAME-$(date +%s)",
  "Comment": "$NAME",
  "Enabled": true,
  "DefaultRootObject": "index.html",
  "PriceClass": "PriceClass_100",
  "HttpVersion": "http2",
  "Origins": {"Quantity": 3, "Items": [
    {
      "Id": "app",
      "DomainName": "$BUCKET.s3.$APP_REGION.amazonaws.com",
      "S3OriginConfig": {"OriginAccessIdentity": ""},
      "OriginAccessControlId": "$APP_OAC"
    },
    {
      "Id": "corpus",
      "DomainName": "$CORPUS_BUCKET.s3.$CORPUS_REGION.amazonaws.com",
      "OriginPath": "/$CORPUS_PREFIX",
      "S3OriginConfig": {"OriginAccessIdentity": ""},
      "OriginAccessControlId": "$CORPUS_OAC"
    },
    {
      "Id": "sc",
      "DomainName": "$CORPUS_BUCKET.s3.$CORPUS_REGION.amazonaws.com",
      "S3OriginConfig": {"OriginAccessIdentity": ""},
      "OriginAccessControlId": "$CORPUS_OAC"
    },
    {
      "Id": "ag1",
      "DomainName": "$CORPUS_BUCKET.s3.$CORPUS_REGION.amazonaws.com",
      "S3OriginConfig": {"OriginAccessIdentity": ""},
      "OriginAccessControlId": "$CORPUS_OAC"
    }
  ]},
  "DefaultCacheBehavior": {
    "TargetOriginId": "app",
    "ViewerProtocolPolicy": "redirect-to-https",
    "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"],
      "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
    "CachePolicyId": "$CACHE_DISABLED",
    "Compress": true
  },
  "CacheBehaviors": {"Quantity": 3, "Items": [
    {
      "PathPattern": "/tracks/*",
      "TargetOriginId": "corpus",
      "ViewerProtocolPolicy": "redirect-to-https",
      "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"],
        "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
      "CachePolicyId": "$CACHE_OPTIMIZED",
      "Compress": false
    },
    {
      "PathPattern": "/sc/*",
      "TargetOriginId": "sc",
      "ViewerProtocolPolicy": "redirect-to-https",
      "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"],
        "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
      "CachePolicyId": "$CACHE_OPTIMIZED",
      "Compress": false
    },
    {
      "PathPattern": "/ag1/*",
      "TargetOriginId": "ag1",
      "ViewerProtocolPolicy": "redirect-to-https",
      "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"],
        "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
      "CachePolicyId": "$CACHE_OPTIMIZED",
      "Compress": false
    }
  ]}
}
JSON
  DIST=$(change "<distribution-id>" "${A[@]}" cloudfront create-distribution \
    --distribution-config "file://$WORK/dist.json" --query Distribution.Id)
  ((APPLY)) || { say "the distribution:"; cat "$WORK/dist.json" >&2; }
fi
# ── a distribution made before a collection existed ────────────────────────
#
# The block above runs only when there is no distribution yet, so one made
# earlier is missing whichever collections came later, and would answer their
# requests from the app bucket instead: a 200 holding index.html where the
# reader expects track bytes, which renders an empty track and no error at all.
#
# Reconciling it is read-modify-write against the live config, so it adds only
# what is missing, by origin id and path pattern, and leaves everything else as
# it found it. Without --apply it prints the whole reconciled config and changes
# nothing.
if [[ $DIST != "<distribution-id>" ]]; then
  "${A[@]}" cloudfront get-distribution-config --id "$DIST" \
    --query DistributionConfig --output json >"$WORK/live.json"
  ETAG=$("${A[@]}" cloudfront get-distribution-config --id "$DIST" --query ETag)
  # Both additions are clones of what already serves the bulk corpus, with only
  # the id, origin path and path pattern changed. UpdateDistribution rejects an
  # origin written out by hand - it wants OriginCustomHeaders, ConnectionAttempts
  # and more besides - and a clone carries all of it without this script knowing
  # what "all of it" is this year. It also inherits the SSO gate, so the new
  # path is gated in the same deployment that creates it.
  # Each collection is reconciled over the output of the last, so a single
  # update carries all of them: two updates would mean two propagations, and
  # the window between them is one where a behaviour exists ungated.
  cp "$WORK/live.json" "$WORK/next.json"
  ADDED=""
  for collection in sc ag1; do
    more=$(python3 "$(dirname "$0")/reconcile-collection.py" \
      "$WORK/next.json" "$WORK/next.step.json" "$collection" "" "/$collection/*")
    mv "$WORK/next.step.json" "$WORK/next.json"
    if [[ -n $more ]]; then ADDED="${ADDED:+$ADDED, }$more"; fi
  done
  if [[ -n $ADDED ]]; then
    say "distribution $DIST needs: $ADDED"
    ((APPLY)) || { say "the distribution config, reconciled:"; cat "$WORK/next.json" >&2; }
    change "" "${A[@]}" cloudfront update-distribution --id "$DIST" \
      --distribution-config "file://$WORK/next.json" --if-match "$ETAG" >/dev/null
  else
    say "distribution $DIST already serves /sc/* and /ag1/*"
  fi
fi

if ((APPLY)) || [[ $DIST != "<distribution-id>" ]]; then
  DOMAIN=$("${A[@]}" cloudfront get-distribution --id "$DIST" --query Distribution.DomainName)
  say "distribution $DIST, https://$DOMAIN/"
else
  DOMAIN="<domain>.cloudfront.net"
fi

# `Compress: false` on the corpus is not a detail: a compressed response
# invalidates the byte offsets every one of these formats is indexed by, and the
# failure is an empty track rather than an error.

# ── the app bucket's policy: CloudFront reads, a deployer writes ────────────
DEPLOY_PRINCIPAL=${DEPLOY_PRINCIPAL:-arn:aws:iam::$ACCOUNT:root}
cat >"$WORK/app-policy.json" <<JSON
{"Version": "2012-10-17", "Statement": [
  {"Sid": "CloudFrontReads", "Effect": "Allow",
   "Principal": {"Service": "cloudfront.amazonaws.com"},
   "Action": "s3:GetObject", "Resource": "arn:aws:s3:::$BUCKET/*",
   "Condition": {"StringEquals":
     {"AWS:SourceArn": "arn:aws:cloudfront::$ACCOUNT:distribution/$DIST"}}},
  {"Sid": "TheDeployerWrites", "Effect": "Allow",
   "Principal": {"AWS": "$DEPLOY_PRINCIPAL"},
   "Action": ["s3:PutObject", "s3:DeleteObject", "s3:ListBucket"],
   "Resource": ["arn:aws:s3:::$BUCKET", "arn:aws:s3:::$BUCKET/*"]}
]}
JSON
have=$(aws --region "$APP_REGION" --output text s3api get-bucket-policy --bucket "$BUCKET" \
  --query Policy 2>/dev/null || true)
if [[ -n $have ]] && python3 -c 'import json, sys
a, b = json.loads(sys.argv[1]), json.load(open(sys.argv[2]))
sys.exit(a != b)' "$have" "$WORK/app-policy.json"; then
  say "app bucket policy in place"
else
  ((APPLY)) || { say "the app bucket's policy:"; cat "$WORK/app-policy.json" >&2; }
  change "" aws --region "$APP_REGION" --output text s3api put-bucket-policy --bucket "$BUCKET" \
    --policy "file://$WORK/app-policy.json" >/dev/null
fi

# ── the corpus bucket's policy: one statement added, nothing else touched ───
#
# This is the only edit to a bucket this script does not own, so it merges
# rather than replaces: the existing policy is read, the statement appended by
# Sid, and the result printed whole. A replacement here would silently drop
# whatever else grants access to the corpus.
cat >"$WORK/corpus-stmt.json" <<JSON
{"Sid": "AG2BrowserDistributionReads", "Effect": "Allow",
 "Principal": {"Service": "cloudfront.amazonaws.com"},
 "Action": "s3:GetObject",
 "Resource": ["arn:aws:s3:::$CORPUS_BUCKET/$CORPUS_PREFIX/tracks/*",
              "arn:aws:s3:::$CORPUS_BUCKET/$SC_PREFIX/*",
              "arn:aws:s3:::$CORPUS_BUCKET/$AG1_PREFIX/*"],
 "Condition": {"StringEquals":
   {"AWS:SourceArn": "arn:aws:cloudfront::$ACCOUNT:distribution/$DIST"}}}
JSON
corpus_have=$(aws --region "$CORPUS_REGION" --output text s3api get-bucket-policy \
  --bucket "$CORPUS_BUCKET" --query Policy 2>/dev/null || echo '{"Version":"2012-10-17","Statement":[]}')
python3 - "$corpus_have" "$WORK/corpus-stmt.json" "$WORK/corpus-policy.json" <<'PY'
import json, sys
policy = json.loads(sys.argv[1])
statement = json.load(open(sys.argv[2]))
statements = policy.setdefault("Statement", [])
kept = [s for s in statements if s.get("Sid") != statement["Sid"]]
dropped = len(statements) - len(kept)
policy["Statement"] = kept + [statement]
json.dump(policy, open(sys.argv[3], "w"), indent=2)
print(f"corpus policy: {len(kept)} statement(s) kept, {dropped} replaced, 1 added", file=sys.stderr)
PY
if python3 -c 'import json, sys
a, b = json.loads(sys.argv[1]), json.load(open(sys.argv[2]))
sys.exit(a != b)' "$corpus_have" "$WORK/corpus-policy.json"; then
  say "corpus bucket policy already grants this distribution"
else
  ((APPLY)) || { say "the corpus bucket's policy, merged:"; cat "$WORK/corpus-policy.json" >&2; }
  change "" aws --region "$CORPUS_REGION" --output text s3api put-bucket-policy \
    --bucket "$CORPUS_BUCKET" --policy "file://$WORK/corpus-policy.json" >/dev/null
fi

# ── the Cognito client: its callbacks are the distribution's domain ─────────
CLIENT=$("${A[@]}" cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" \
  --max-results 60 --query "UserPoolClients[?ClientName=='$NAME'].ClientId | [0]")
if [[ $CLIENT == None || -z $CLIENT ]]; then
  CLIENT=$(change "<client-id>" "${A[@]}" cognito-idp create-user-pool-client \
    --user-pool-id "$POOL_ID" --client-name "$NAME" --generate-secret \
    --callback-urls "https://$DOMAIN" "https://$DOMAIN/" \
    --logout-urls "https://$DOMAIN" \
    --supported-identity-providers IdentityCenter \
    --allowed-o-auth-flows code --allowed-o-auth-scopes openid email profile \
    --allowed-o-auth-flows-user-pool-client \
    --query UserPoolClient.ClientId)
else
  say "cognito client $CLIENT exists"
fi

# ── the gate: Lambda@Edge, the client secret inlined ────────────────────────
FN=$NAME-edge-auth
FN_ARN=$("${A[@]}" lambda list-versions-by-function --function-name "$FN" \
  --query 'Versions[-1].FunctionArn' 2>/dev/null || true)
if [[ $FN_ARN == arn:* && $FN_ARN != *:\$LATEST ]]; then
  say "lambda@edge $FN_ARN exists"
elif ((APPLY)); then
  secret=$("${A[@]}" cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" \
    --client-id "$CLIENT" --query UserPoolClient.ClientSecret)
  curl -fsS "$("${A[@]}" lambda get-function --function-name "${BUNDLE_FROM%:*}" \
    --qualifier "${BUNDLE_FROM##*:}" --query Code.Location)" -o "$WORK/base.zip"
  mkdir "$WORK/fn" && (cd "$WORK/fn" && unzip -oq "$WORK/base.zip")
  cat >"$WORK/fn/index.js" <<JS
// Lambda@Edge (viewer-request): the AG2 browser behind Cognito, which federates
// to Identity Center. Generated by apps/ag2-browser/deploy/aws/browser-sso.sh;
// never committed, since it holds the client secret.
const { Authenticator } = require('cognito-at-edge');
const authenticator = new Authenticator({
  region: '$REGION',
  userPoolId: '$POOL_ID',
  userPoolAppId: '$CLIENT',
  userPoolAppSecret: '$secret',
  userPoolDomain: '$POOL_DOMAIN',
});
exports.handler = async (request) => authenticator.handle(request);
JS
  (cd "$WORK/fn" && zip -qr "$WORK/fn.zip" .)
  if ! "${A[@]}" lambda get-function --function-name "$FN" >/dev/null 2>&1; then
    "${A[@]}" lambda create-function --function-name "$FN" --runtime nodejs20.x \
      --handler index.handler --role "$EDGE_ROLE" --timeout 5 --memory-size 128 \
      --zip-file "fileb://$WORK/fn.zip" >/dev/null
    "${A[@]}" lambda wait function-active-v2 --function-name "$FN"
  else
    "${A[@]}" lambda update-function-code --function-name "$FN" \
      --zip-file "fileb://$WORK/fn.zip" >/dev/null
    "${A[@]}" lambda wait function-updated-v2 --function-name "$FN"
  fi
  FN_ARN=$("${A[@]}" lambda publish-version --function-name "$FN" --query FunctionArn)
  say "lambda@edge $FN_ARN published"
else
  say "would build $FN from $BUNDLE_FROM's bundle, the client secret inlined, and publish a version"
  FN_ARN="<function-version-arn>"
fi

# ── the gate on both behaviours, at viewer-request ──────────────────────────
#
# viewer-request, not origin-request: CloudFront rewrites Host to the bucket
# before origin-request, and cognito-at-edge would then build a callback on the
# bucket's name, which Cognito refuses. The /tracks/* behaviour carries the gate
# too, so the corpus is no more public than the page; the cost is one function
# invocation per range request, which a pan of twenty tracks makes twenty of.
if ((APPLY)) || [[ $DIST != "<distribution-id>" ]]; then
  "${A[@]}" cloudfront get-distribution-config --id "$DIST" --output json >"$WORK/cur.json"
  gated=$(python3 -c 'import json, sys
config = json.load(open(sys.argv[1]))["DistributionConfig"]
behaviours = [config["DefaultCacheBehavior"]] + config.get("CacheBehaviors", {}).get("Items", [])
def has_gate(behaviour):
    items = behaviour.get("LambdaFunctionAssociations", {}).get("Items", [])
    return any(i["EventType"] == "viewer-request" for i in items)
print(all(has_gate(b) for b in behaviours) and len(behaviours) > 1)' "$WORK/cur.json")
else
  gated=False
fi
if [[ $gated == True ]]; then
  say "the SSO gate is on every behaviour of the distribution"
else
  if ((APPLY)); then
    etag=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["ETag"])' "$WORK/cur.json")
    python3 -c 'import json, sys
config = json.load(open(sys.argv[1]))["DistributionConfig"]
gate = {"Quantity": 1, "Items": [
    {"LambdaFunctionARN": sys.argv[2], "EventType": "viewer-request", "IncludeBody": False}]}
config["DefaultCacheBehavior"]["LambdaFunctionAssociations"] = gate
for behaviour in config.get("CacheBehaviors", {}).get("Items", []):
    behaviour["LambdaFunctionAssociations"] = gate
json.dump(config, open(sys.argv[3], "w"))' "$WORK/cur.json" "$FN_ARN" "$WORK/gated.json"
  else
    etag="<etag>"
  fi
  change "" "${A[@]}" cloudfront update-distribution --id "$DIST" --if-match "$etag" \
    --distribution-config "file://$WORK/gated.json" --query Distribution.Status >/dev/null
fi

say "browser: https://$DOMAIN/ (AWS SSO), app from s3://$BUCKET/,"
say "  bulk tracks from s3://$CORPUS_BUCKET/$CORPUS_PREFIX/tracks/"
say "  single-cell from s3://$CORPUS_BUCKET/$SC_PREFIX/"
say "  AlphaGenome 1 from s3://$CORPUS_BUCKET/$AG1_PREFIX/"
say "build and publish it with:"
say "  VITE_CORPUS_BASE=/tracks VITE_SC_CORPUS_BASE=/$SC_PREFIX \\"
say "    VITE_AG1_CORPUS_BASE=/$AG1_PREFIX \\"
say "    pnpm --filter @living-models/ag2-browser build"
say "  aws s3 sync apps/ag2-browser/dist/ s3://$BUCKET/ --delete \\"
say "    --exclude '.*' --exclude 'human_GRCh38/*' --exclude 'mouse_mm10/*' --exclude 'sc/*' \\"
say "    --exclude 'ag1/*'"
say "(the excludes keep tracks staged in public/ for local work out of the deploy;"
say " the distribution serves those from the corpus, not from the app's bucket."
say " one exclude per staged directory - check du -sh dist/ before syncing, since"
say " the bundle is about 800 KB and anything in megabytes is staged corpus)"
((APPLY)) || say "nothing was done: --apply does it"
