# AG2 corpus browser

Selects tracks from the AG2 corpus by assay, cell type or any other facet, and
shows the chosen subset. Started from `apps/_template`, so everything in that
README about the app's structure still applies.

The corpus is ~14,000 single-channel figwig tracks in
`s3://lm-seoul-ag2-corpus/bulk/v1.0/tracks/`, each paired with a bigWig, across
two assemblies (`human_GRCh38`, `mouse_mm10`) and eight modalities.

## The catalog

The picker needs to know what tracks exist without opening 14,000 files, so a
build step turns the per-dataset `tracks.tsv` tables in the bucket into one
file the app fetches once:

```sh
aws s3 cp --recursive --exclude '*' --include '*tracks.tsv' \
  s3://lm-seoul-ag2-corpus/bulk/v1.0/datasets/ tools/tracks-tsv/
pnpm --filter @living-models/ag2-browser catalog
```

That writes `public/catalog.json`: 14,009 tracks, 1.5 MB raw and **155 KB
gzipped**, holding the facets to select on and enough to address each file.
`public/` is gitignored, so the catalog is data served beside the corpus, not
part of the bundle — the same rule the other apps follow.

`src/catalog/` reads it: `loadCatalog`, `selectTracks` (facets ANDed, values
within a facet ORed, plus free text), `facetCounts` for the panel, and
`trackUrl` for the reader. The document is columnar with dictionary-encoded
facets, so filtering 14,000 rows is integer comparison and needs no memoising.

### Two things the catalog gets right that are easy to get wrong

- **A track's file is derived from its id** as `<modality>/<track_id>.fw`,
  except for 192 methylation rows whose file carries a `.total` suffix the id
  does not. Those are listed in `fileOverrides` rather than special-cased in
  code, so a new exception appears in the catalog instead of silently resolving
  to a URL that 404s. Every derived path was checked against a full listing of
  the bucket.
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
classification colours and tooltip the `ccre` track module already provides.
`CCRE_TRACK_URLS` in `src/config.ts` points at them; set an entry to undefined
to leave the track out.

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
