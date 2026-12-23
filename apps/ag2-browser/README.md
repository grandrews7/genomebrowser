# AG2 corpus browser

Selects tracks from the AG2 corpus by assay, cell type or any other facet, and
shows the chosen subset. Started from `apps/_template`, so everything in that
README about the app's structure still applies.

The bucket `s3://lm-seoul-ag2-corpus` holds three collections, and the catalog
holds all of them:

| Collection | Prefix          | Tracks | Format | What it is                                      |
| ---------- | --------------- | -----: | ------ | ----------------------------------------------- |
| `bulk`     | `bulk/v1.0`     | 13,317 | figwig | Bulk assays, two assemblies, eight modalities   |
| `sc`       | `sc/v0`         |  1,063 | figwig | Single-cell pseudobulk ATAC, human, 14 datasets |
| `ag1`      | `ag1/v1/tracks` |    557 | bigWig | AlphaGenome 1's DNase and ATAC, rebuilt         |

They differ in more than content, and a `collection` facet carries the
difference: `bulk` publishes one manifest and names files after the track id,
`sc` publishes a table per dataset and names them after the columns, and `ag1`
keeps AlphaGenome 1's own filenames. The three prefixes are served by separate
CloudFront behaviours, so the collection also says which origin to read from -
and, for `ag1`, which reader opens the file.

### AlphaGenome 1

`ag1/v1` is not corpus data: it is AG1's published training arrays
(`gs://alphagenome-datasets/v1/train/`, `ALL_FOLDS/TRAIN`) rebuilt as bigWigs,
with the evidence of faithfulness in its own README - every matched pair peaks
at lag 0 against its corpus track, and no difference exceeds bfloat16 rounding.
It is here to be compared against the corpus, so three things are arranged to
make the comparison honest:

- **The labels are the corpus's.** AG1 names a file for its column index and an
  ontology slug; the manifest's `ag2_track` says which corpus track each was
  matched to, and that track's biosample label is what the facet carries. So
  `blood T-cell · DNase-seq` finds both, and the AG1 one is marked `[AG1]`.
- **The ids are ours.** `ag1.human.dnase.col0000`, from AG1's column index. A
  corpus track id would collide with the corpus row of the same name, and a
  shared link names tracks by id.
- **The scale is shared.** An AG1 track joins the y-range group its assay
  names, so a difference on screen is a difference in the data.

Three mouse ATAC columns match no corpus track at all - different ENCODE
experiments, not failures - and keep AG1's own slug as their label.

**AG1 covers 92% of GRCh38 and none of chrY.** A bigWig stores no zeros, so
absence means "zero" inside a window and "not covered" outside one, and nothing
in the file distinguishes them; the browser fills with zero, which is right
where AG1 has windows and wrong where it does not. `ag1/v1/windows/<genome>.bed`
is the window set, which nothing here reads yet.

Single-cell RNA exists in `sc/v0` - 4,204 rows - but has no figwig files, only
`h5ad`, so it is not in the catalog. When those are written the builder picks
them up with no change: a row with an empty `figwig` is what it skips.

## The catalog

The picker needs to know what tracks exist without opening 14,000 files, so a
build step turns the bucket's `tracks.tsv` tables into one file the app fetches
once:

```sh
aws s3 cp s3://lm-seoul-ag2-corpus/bulk/v1.0/manifest/tracks.tsv \
  tools/manifest/tracks.tsv
for ds in $(aws s3 ls s3://lm-seoul-ag2-corpus/sc/v0/ | awk '$2 ~ /\/$/ {print $2}'); do
  aws s3 cp "s3://lm-seoul-ag2-corpus/sc/v0/${ds}tracks.tsv" \
    "tools/sc-manifest/${ds%/}.tsv"
done
aws s3 cp s3://lm-seoul-ag2-corpus/ag1/v1/manifest.tsv \
  tools/ag1-manifest/manifest.tsv
pnpm --filter @living-models/ag2-browser catalog
```

The extra inputs are optional - `--sc` and `--ag1` left off build the bulk
corpus alone, and every consumer still works because the collection facet then
has one value.

That writes `public/catalog.json`: 14,324 tracks, 1.8 MB raw and **175 KB
gzipped**, holding the facets to select on and enough to address each file.
`public/` is gitignored, so the catalog is data served beside the corpus, not
part of the bundle — the same rule the other apps follow.

`src/catalog/` reads it: `loadCatalog`, `selectTracks` (facets ANDed, values
within a facet ORed, plus free text), `facetCounts` for the panel, and
`trackUrl` for the reader. The document is columnar with dictionary-encoded
facets, so filtering 14,000 rows is integer comparison and needs no memoising.

### Things the catalog gets right that are easy to get wrong

- **A track's file is derived, never stored**, by a rule per collection. Bulk is
  `<modality>/<track_id>.fw`, except for 192 methylation rows whose file carries
  a `.total` suffix the id does not; single-cell is
  `<dataset>/atac/figwig/<ontology>__<assay>__<suspension>__<pipeline>__<cell_set>.fw`,
  in the corpus's own spellings - `UBERON0000948` becomes `UBERON-0000948` and
  the space in `scATAC-seq 10X` becomes an underscore. Exceptions go in
  `fileOverrides` rather than into the code, so a new one appears in the catalog
  instead of silently resolving to a URL that 404s. Both rules were checked
  against a full listing of the bucket: all 1,063 single-cell paths match, with
  none missing and none orphaned, so that collection has no overrides at all.
- **The single-cell tables have no `keep_for_fixed_reproduction` column.**
  Filtering on it the way the bulk manifest requires would read every
  single-cell row as unkept and drop the entire collection - silently, because
  an excluded track looks exactly like one that was never there. What AG2 uses
  is in `cell_set` instead, which is a facet rather than a filter.
- **298 single-cell rows have no `biosample_name`** - every row marked
  `in_table2 = False`, which is where the readable label comes from. Their
  `condition` holds the ontology pair the label would have named, so it stands
  in: one facet value per cell type beats 298 tracks sharing a blank.
- **Methylation tracks are a pair.** The main file counts the reads covering
  each base, a `.methylated` companion counts how many were methylated, and a
  beta value needs both. Nothing in the tables' `figwig` column names the
  companion, so the catalog carries it in `companions`; without it, 192 objects
  in the bucket would be unreachable with nothing to signal that. With it, the
  catalog names exactly the 14,201 `.fw` objects the bucket holds.

## Sharing a view

The address bar carries the view, and **Share** copies it:

```
?region=chr12:6534517-6538374&tracks=human.CLO0013950.encode.ATACseq.paired.unstranded,…
```

Tracks are named by catalog id rather than row number: a row number is shorter
but means something different after every catalog rebuild, so a link shared in
March would open different tracks in April without appearing to fail. A track
the catalog no longer holds is dropped and named, rather than silently missing.

The URL is rewritten with `replaceState` as the region and selection change, so
panning does not fill the back button.

## ENCODE cCREs

Shown under the gene models, from the files SCREEN serves
(`https://downloads.wenglab.org/{GRCh38,mm10}-cCREs.DCC.bigBed`), with the
Registry's own classification colours. These are Registry **V4**: 2,348,854
human cCREs and 926,843 mouse, which is what the files hold - the filenames
carry no version, so the way to tell is to count the records. The published
paper reports slightly more (about 2.37 M human), so the files are the
pre-publication V4 release. `CCRE_TRACK_URLS` in `src/config.ts` points at
them; set an entry to undefined to leave the track out.

Hovering one gives its accession, its classification in words, its coordinates
and its length. Clicking one opens its page on SCREEN in a new tab - the
evidence behind the call is per-biosample and lives there, not in the file this
app reads. `CCRE_SCREEN_ASSEMBLIES` maps each organism to the assembly name
SCREEN uses in that URL, which is not the browser's: the human genome is
`GRCh38` to SCREEN and `hg38` here. Set an entry to undefined to draw cCREs
without linking them.

No API key is involved, and that is the point of linking rather than querying.
SCREEN's GraphQL API refuses anonymous callers, so resolving an accession
through it would need a key _and_ a server to hold the key, which a static SPA
behind CloudFront does not have. A URL keyed by the accession needs neither.

The track is `src/ccre/module.tsx`: the packaged `ccre-bigbed` module with its
fetcher, renderers and settings reused by reference and only the tooltip
replaced, which is how core documents customising a module. `packages/` stays
identical to upstream.

## Running it locally

```sh
pnpm --filter @living-models/ag2-browser dev
```

The bucket is private, so the browser cannot read it directly: until the
distribution exists, local work means having the files locally.

```sh
aws login --profile lm-sso
tools/stage-tracks.sh human.CLO0013950.encode.ATACseq.paired.unstranded
```

That copies tracks into `public/` at the paths the catalog derives. Without the
file, Vite answers the request with `index.html` and a `200`, and the track
reports `Expected a 206 Partial Content response, received 200` — the reader
refusing an HTML page, not a bad URL.

## Deploying

See [DEPLOY.md](DEPLOY.md): one CloudFront distribution serving the app at `/`
and the corpus at `/tracks/*`, behind AWS SSO, following the pattern the
group's other internal pages use.
