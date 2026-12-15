"""Generates the figwig reader's test fixtures. See the README beside them."""
import json, os, sys
import numpy
from figwig import FigWigWriter, FigWigReader

OUT = sys.argv[1]
CHROMS = {"chr1": 200_000, "chr2": 50_000}
TILE = 1024

# (chrom, start, end, value) - chosen to land in several tiles, to include a
# single-base interval, a pair of adjacent runs, and the top of uint16.
INTERVALS = [
    ("chr1", 100, 110, 5),
    ("chr1", 110, 120, 7),
    ("chr1", 500, 501, 255),
    ("chr1", 1024, 1124, 3),
    ("chr1", 2000, 2010, 11),
    ("chr1", 150_000, 150_500, 9),
    ("chr2", 0, 50, 1),
    ("chr2", 10_000, 10_001, 65_535),
    ("chr2", 49_990, 50_000, 2),
]

def write(path, tracks, values, level=6, groups=None, dtype="uint16"):
    chroms = numpy.array([i[0] for i in INTERVALS])
    starts = numpy.array([i[1] for i in INTERVALS])
    ends = numpy.array([i[2] for i in INTERVALS])
    track_defs = [{"name": name, "dtype": dtype} for name in tracks]
    kwargs = {} if groups is None else {"groups": groups}
    with FigWigWriter(path, CHROMS, track_defs, genome="testgenome", tile=TILE,
                      level=level, zooms=2, n_jobs=1, **kwargs) as w:
        w.write(chroms, starts, values, ends=ends)

base_values = numpy.array([[i[3]] for i in INTERVALS], dtype="uint16")
write(os.path.join(OUT, "basic.fw"), ["signal"], base_values)
write(os.path.join(OUT, "basic-unc.fw"), ["signal"], base_values, level=0)

# Three float tracks in one group: exercises slots within a chunk and a float
# element type. Track 2 is deliberately zero in one interval so a group member
# with nothing in a tile is covered.
multi = numpy.array(
    [[i[3], i[3] * 0.5, 0 if n == 2 else i[3] * 2] for n, i in enumerate(INTERVALS)],
    dtype="float32",
)
write(os.path.join(OUT, "multi.fw"), ["a", "b", "c"], multi, groups=3, dtype="float32")

# A bedGraph of the nonzero intervals, for tests to build expectations from.
with open(os.path.join(OUT, "basic.bedGraph"), "w") as f:
    for chrom, start, end, value in INTERVALS:
        f.write(f"{chrom}\t{start}\t{end}\t{value}\n")
