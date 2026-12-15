# figwig

Use `figWigModule` to display quantitative signal from one track of a [figwig](https://figwig.readthedocs.io/en/latest/format.html) file. The module includes full and dense displays, a settings form, and a signal tooltip.

A figwig holds any number of tracks over one genome, so one file can back several browser tracks. The values it returns are the same shape a BigWig's are, and it draws with the same renderers, so a figwig converted from a BigWig looks the same on screen.

## Usage

Import the module from `@weng-lab/genomebrowser-tracks/figwig` and register it with core's track store:

```ts
import { createTrackStore } from "@weng-lab/genomebrowser";
import { figWigModule } from "@weng-lab/genomebrowser-tracks/figwig";

const useTrackStore = createTrackStore({
  modules: [figWigModule],
  tracks: [
    figWigModule.create({
      base: { id: "signal", title: "Signal" },
      config: { url: "YOUR_URL_HERE" },
    }),
  ],
});
```

Replace `YOUR_URL_HERE` with a browser-accessible figwig URL. This creates a track in the default `full` display.

## figWigModule

`figWigModule.create(input, interaction?)` returns a track with `type: "figwig"`. See [Create and validate tracks](trackCreation.md) for required base fields, source ownership, schemas, and validation errors.

| Base option | Default     | Description                                                        |
| ----------- | ----------- | ------------------------------------------------------------------ |
| `display`   | `"full"`    | Use `"full"` for signal height or `"dense"` for an intensity band. |
| `height`    | `80`        | Track height in logical SVG units.                                 |
| `color`     | `"#2266aa"` | Signal color.                                                      |

## Config

The rendering options are the BigWig module's, so the two can be swapped without changing a track's appearance. `track` is the addition.

| Option                | Type               | Default     | Description                                                                                                                  |
| --------------------- | ------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `url`                 | `string`           | Required    | Non-empty figwig source URL. Changing it requests data from the selected source.                                             |
| `track`               | `string \| number` | Unset       | Which track in the file, by name or by index in track order. Changing it refetches.                                          |
| `fillWithZero`        | `boolean`          | `false`     | Treats missing rendered pixels as zero for drawing, scaling, tooltips, and hover callbacks.                                  |
| `yRange`              | `YRangeOverride`   | Unset       | Optional finite `min` and `max` bounds. Omitted bounds are automatic. When both are supplied, `min` must be less than `max`. |
| `showClampIndicators` | `boolean`          | `true`      | Marks values above or below the resolved range in full display.                                                              |
| `clampIndicatorColor` | `string`           | `"#ff0000"` | Six-digit `#RRGGBB` color for clamp marks, accepting either letter case.                                                     |

`url` and `track` are the only fields whose change invalidates fetched data.

## Choosing a track in the file

A file holding exactly one track needs no `track`. A file holding more rejects a fetch that does not name one, rather than guessing at the first, and the track reports the error with the names it does hold.

```ts
figWigModule.create({
  base: { id: "k562-atac", title: "K562 ATAC-seq" },
  config: { url: "YOUR_URL_HERE", track: "k562.atac" },
});
```

Reading one track of a group decodes the whole group, because a group's tracks share chunks. Where a file is written with many tracks per group and only a few are shown, that is wasted decoding; where the displayed tracks are the group, it is one request for all of them.

## What the first fetch costs

A figwig's index covers the whole genome rather than the visible region, and it is per group. On a mammalian genome the first fetch of a track is several hundred kilobytes and four to six requests; every later pan is one request of a few hundred bytes to a few kilobytes.

The module keeps the file handle, and with it that index, on the track's resources, so the cost is paid once per track rather than once per pan. Two tracks reading the same file each keep their own handle.

## Failure behavior

Reader errors surface on the track. The ones worth planning for:

- **A track-order file is refused.** Rewrite it with `figwig reorder <in> <out> --order positions`.
- **A chromosome the file does not hold renders empty**, not an error, because panning onto an unknown contig is normal. Names must match exactly: `chr1` and `1` are different names.
- **Zero and "no data" are the same thing.** The format stores no value for a zero base, so a region with no signal draws as empty rather than as a line at zero.

The source must be reachable over HTTPS with CORS and HTTP range requests, like every other format here.
