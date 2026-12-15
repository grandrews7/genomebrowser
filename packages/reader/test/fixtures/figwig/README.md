# figwig fixtures

Written by the `figwig` Python package, over a two-chromosome test genome
(`chr1` 200,000 bases, `chr2` 50,000) with a tile of 1,024, from nine intervals
chosen to land in several tiles and to include a single-base interval, two
adjacent runs, and the top of `uint16`.

| file                  | what it covers                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `basic.fw`            | one `uint16` track, compressed chunks (level 6)                                                                                        |
| `basic-unc.fw`        | the same track written with `level=0`, so chunks are stored bytes and only the index's CRC-32 values can detect damage                 |
| `multi.fw`            | three `float32` tracks in one group, so slots within a chunk and a float element type are exercised; one track is zero in one interval |
| `basic-trackorder.fw` | `basic.fw` rewritten with `--order tracks`, for the refusal path                                                                       |
| `basic.bedGraph`      | the source intervals                                                                                                                   |
| `expectations.json`   | what figwig's own reader returns for each fixture and window, as `[slot, start, end, value]` runs                                      |

`expectations.json` is the point of the set: the TypeScript reader is compared
with the package that wrote the files, rather than with a second reading of the
specification by the same hand.

## Regenerating

```sh
python -m venv .venv && ./.venv/bin/pip install figwig
./.venv/bin/python make_fixtures.py <this directory>
./.venv/bin/figwig reorder basic.fw basic-trackorder.fw --order tracks -f
./.venv/bin/python make_expectations.py <this directory>
```

`make_fixtures.py` writes the `.fw` files and the bedGraph; `make_expectations.py`
reads them back with figwig and writes `expectations.json`. figwig's writer is
deterministic given the values and the calls that wrote them, so a regeneration
reproduces these files byte for byte.
