#!/bin/bash
# Copies corpus tracks into ./public, at the paths the catalog derives, so the
# dev server can serve them over range requests.
#
# The bucket is private, so the browser cannot read it directly: until there is
# a public origin in front of it, local work means having the files locally.
# Without one, Vite answers an unknown path with index.html and a 200, and the
# track reports "Expected a 206 Partial Content response, received 200" - the
# reader refusing an HTML page, not a problem with the URL.
#
# Usage:
#   aws login --profile lm-sso          # once per session
#   tools/stage-tracks.sh human.CLO0013950.encode.ATACseq.paired.unstranded ...
#
# Track ids come from the picker, the catalog, or a dataset's tracks.tsv. The
# modality directory is derived from the id the same way the catalog derives it.
set -euo pipefail

BUCKET=lm-seoul-ag2-corpus
PREFIX=bulk/v1.0/tracks/human_GRCh38
PUBLIC="$(cd "$(dirname "$0")/.." && pwd)/public/human_GRCh38"
AWS=${AWS:-aws}
export AWS_PROFILE=${AWS_PROFILE:-lm-sso}

if [ $# -eq 0 ]; then
  echo "usage: $0 <track_id> [track_id ...]" >&2
  exit 2
fi

# Modality from the assay segment of the id, which is how the files are grouped.
modality_of() {
  case "$1" in
    *ATACseq*) echo atac ;;
    *DNaseseq*) echo dnase ;;
    *TF_ChIPseq*) echo tf_chip ;;
    *Histone_ChIPseq*) echo histone_chip ;;
    *CAGE*) echo cage ;;
    *SSU*) echo splice_site_usage ;;
    *RNAseq*) echo rna_seq ;;
    *WGBS* | *snmCseq*) echo methylation ;;
    *) echo "" ;;
  esac
}

for id in "$@"; do
  modality=$(modality_of "$id")
  if [ -z "$modality" ]; then
    echo "skip: cannot tell the modality of $id" >&2
    continue
  fi
  target="$PUBLIC/$modality/$id.fw"
  if [ -f "$target" ]; then
    echo "have: $modality/$id.fw"
    continue
  fi
  mkdir -p "$PUBLIC/$modality"
  echo "get:  $modality/$id.fw"
  "$AWS" s3 cp "s3://$BUCKET/$PREFIX/$modality/$id.fw" "$target" --no-progress
done

du -sh "$PUBLIC" 2>/dev/null || true
