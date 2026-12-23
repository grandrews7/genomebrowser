# Deploying the AG2 corpus browser

Hosted the way the group hosts its other internal pages: a private S3 bucket
read by CloudFront through an Origin Access Control, gated by AWS SSO at
`viewer-request` with a Lambda@Edge running `cognito-at-edge`, reusing the
Cognito pool the cherry dashboard and bigrun's page already federate to Identity
Center through. `deploy/aws/browser-sso.sh` builds it; the pattern it follows is
documented in living-models-research at
`cloud_setup/aws/seoul/monitoring/README.md` and `bigrun/deploy/aws/page-sso.sh`.

## One distribution, two origins

| Path        | Origin                                          | Cache                                    |
| ----------- | ----------------------------------------------- | ---------------------------------------- |
| `/`         | `ag2-browser-<account>` (new, private)          | disabled — the page changes every deploy |
| `/tracks/*` | `lm-seoul-ag2-corpus`, origin path `/bulk/v1.0` | optimized — corpus objects are immutable |
| `/sc/*`     | `lm-seoul-ag2-corpus`, **no origin path**       | optimized — corpus objects are immutable |

The corpus is two collections under two prefixes, and a CloudFront origin takes
one origin path, so each needs its own behaviour. They are otherwise identical:
same bucket, same OAC, same cache policy, same `Compress: false`.

**The single-cell origin takes no origin path, and that is not an oversight.**
CloudFront _appends_ the whole request URI to the origin path; it does not strip
the matched pattern. `/tracks/*` works against `/bulk/v1.0` only because
`tracks/` is a real directory there, so the pattern coincides with a real key
segment. The same holds for `ag1/v1/tracks`, which the app asks for in full.
Nothing under `sc/v0/` is called `sc` — the first segment is the
dataset — so `/sc/zhu_cortex/x.fw` against an origin path of `/sc/v0` asks S3
for `sc/v0/sc/zhu_cortex/x.fw` and 403s, every track, silently. With no origin
path the URL path is the key path and the app asks for `/sc/v0/...` directly,
which is why `VITE_SC_CORPUS_BASE` is `/sc/v0` and not `/sc`.

Serving all of them from one distribution is the point, not a convenience:

- **No CORS at all.** Every format here is read with HTTP range requests, which
  cross-origin need `Content-Range` and `Accept-Ranges` exposed. Served from the
  page's own origin the question never arises — and a missing exposure header
  renders an empty track rather than an error, which is expensive to diagnose.
- **The gate covers the data.** A second distribution for the corpus would be
  either open or separately gated, and a cross-origin fetch that meets a Cognito
  redirect returns a login page to a reader expecting bytes.
- **`Compress: false` on `/tracks/*`.** A compressed response invalidates the
  byte offsets these formats are indexed by. Same failure mode: an empty track.

The cost of gating the data is one Lambda@Edge invocation per range request, so
a pan across twenty tracks is twenty invocations.

Single-cell tracks are sparser than they look: a pseudobulk stores single-base
Tn5 insertions, not coverage, so a track from 10 nuclei holds a couple of dozen
records in 30 kb and renders as a flat line. That is the data, not a failed
read - which is why every pseudobulk's title carries its cell count.

## Once, by an AWS admin

```sh
aws login --profile lm-sso
cd apps/ag2-browser
./deploy/aws/browser-sso.sh            # prints the plan; anyone may read it
./deploy/aws/browser-sso.sh --apply    # makes it
```

Idempotent, and it prints every policy it would write. It touches one bucket it
does not own — `lm-seoul-ag2-corpus`, to let the new distribution read
`bulk/v1.0/tracks/*` — and **merges** that policy by `Sid` rather than replacing
it, printing the result whole. At the time of writing that bucket has no policy
at all, so the statement is the first one.

Two things the pattern already learned the hard way, inherited here:

- **The gate runs at `viewer-request`, not `origin-request`.** CloudFront
  rewrites `Host` to the bucket before `origin-request`, so `cognito-at-edge`
  builds a `redirect_uri` on the bucket's name and Cognito refuses it as an
  unregistered callback.
- **The client secret is inlined in the function source**, because Lambda@Edge
  reads no environment. That generated `index.js` is never committed; the script
  builds it in a temporary directory from the secret it reads at deploy time.

## Every deploy

```sh
pnpm --filter @living-models/ag2-browser catalog    # if the corpus changed
VITE_CORPUS_BASE=/tracks VITE_SC_CORPUS_BASE=/sc/v0 \
  VITE_AG1_CORPUS_BASE=/ag1/v1/tracks \
  pnpm --filter @living-models/ag2-browser build

B=s3://ag2-browser-<account>
EX="--exclude .* --exclude human_GRCh38/* --exclude mouse_mm10/* --exclude sc/* --exclude ag1/*"
aws s3 sync apps/ag2-browser/dist/ $B/ --delete $EX \
  --exclude 'index.html' --exclude 'catalog.json' \
  --cache-control 'public, max-age=31536000, immutable'
aws s3 cp apps/ag2-browser/dist/index.html   $B/index.html \
  --cache-control 'no-cache' --content-type 'text/html'
aws s3 cp apps/ag2-browser/dist/catalog.json $B/catalog.json \
  --cache-control 'no-cache' --content-type 'application/json'
```

**The `no-cache` on `index.html` is not optional**, and its absence is what
makes a deploy look like it silently did nothing. The distribution's
`CachingDisabled` policy stops _CloudFront_ caching the page; it sends the
browser nothing. With no `Cache-Control` and no `Expires`, a browser falls back
to heuristic caching - a fraction of the object's age - and reuses the page it
already has, which still names the previous bundle hash. The new assets are
uploaded and reachable and simply never requested. `catalog.json` needs it for
the same reason: it changes every deploy and its name does not.

The assets can be cached forever because Vite content-hashes their names, so a
changed file is a new URL.

`VITE_CORPUS_BASE=/tracks` is what points the reader at the second origin; left
unset, the app reads tracks from its own origin root and finds nothing.
`VITE_SC_CORPUS_BASE=/sc/v0` does the same for the single-cell collection and
`VITE_AG1_CORPUS_BASE=/ag1/v1/tracks` for AlphaGenome 1; left unset each falls
back to `VITE_CORPUS_BASE`, which in a deployment means every track of that
collection resolves under `/tracks/` and 404s. Note the `/v0` and the
`/v1/tracks`: the whole prefix lives in these values rather than in the origin
path, for the reason above.

The `.*` exclude keeps `public/.gitignore`, which Vite copies into `dist/`,
out of the bucket.

**The track excludes are not optional.** Tracks staged into `public/` for local work
are copied into `dist/` by the build, and without the excludes a deploy would
push hundreds of megabytes of corpus into the app's bucket and serve it from
there instead of from the corpus origin. `tools/stage-tracks.sh` is a local
convenience only.

**One exclude per staged directory**, and the list has to grow with the corpus:
`sc/*` was added when the single-cell collection was, and until it was, a build
with three pseudobulk tracks staged carried 372 MB into `dist/`. Check with
`du -sh dist/` before a sync - the bundle is about 800 KB, so anything in
megabytes is staged corpus.

The catalog (`public/catalog.json`, ~155 KB gzipped) _is_ part of the deploy: it
is what the picker reads, and it is built from the bucket's `tracks.tsv` tables
rather than from the figwig files themselves.

## Checking it afterwards

```sh
curl -I https://<domain>.cloudfront.net/                      # 302 to Cognito when signed out
curl -r 0-127 -o /dev/null -w '%{http_code}\n' \
  https://<domain>.cloudfront.net/tracks/human_GRCh38/atac/<track>.fw   # 206, signed in
```

A `200` where a `206` was asked for means the path missed the `/tracks/*`
behaviour and the app's bucket answered with `index.html`; a `403` means the
corpus bucket policy did not take.

Check the headers too, since a wrong one is silent:

```sh
aws s3api head-object --bucket ag2-browser-<account> --key index.html \
  --query '[CacheControl,ETag]' --output text      # no-cache, and the hash just built
```

Check the single-cell behaviour too, since it is a separate origin path and a
missing one fails exactly like a missing track:

```sh
curl -r 0-127 -o /dev/null -w '%{http_code}\n' \
  https://<domain>.cloudfront.net/sc/v0/zhu_cortex/atac/figwig/<track>.fw   # 206
  https://<domain>.cloudfront.net/ag1/v1/tracks/human_GRCh38/dnase/<f>.bw   # 206
```

Conservation is the one thing not served from this distribution: phyloP and the
hg38 two-bit file are read from `hgdownload.soe.ucsc.edu`, which allows any
origin and answers range requests. If that track alone is empty, check it
there rather than here.
