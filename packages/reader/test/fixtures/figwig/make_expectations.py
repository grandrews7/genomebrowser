"""Writes expectations.json: what figwig's own reader returns for the fixtures."""
import json, os, sys
import numpy
from figwig import FigWigReader

OUT = sys.argv[1]
expectations = {}
for name in ("basic.fw", "basic-unc.fw", "multi.fw"):
    reader = FigWigReader(os.path.join(OUT, name))
    entry = {"tracks": [t["name"] for t in reader.tracks], "windows": {}}
    for chrom, start, width in [("chr1", 0, 2048), ("chr1", 149_500, 1_500),
                                ("chr2", 9_900, 200), ("chr2", 49_000, 1_000)]:
        values = reader.read(numpy.array([chrom]), numpy.array([start]),
                             width=width, dtype="float64")[0]
        runs = []
        for slot in range(values.shape[0]):
            row, pos = values[slot], 0
            while pos < width:
                value = row[pos]; run_end = pos
                while run_end < width and row[run_end] == value: run_end += 1
                if value != 0: runs.append([slot, int(start + pos), int(start + run_end), float(value)])
                pos = run_end
        entry["windows"]["%s:%d-%d" % (chrom, start, start + width)] = runs
    expectations[name] = entry
with open(os.path.join(OUT, "expectations.json"), "w") as f:
    json.dump(expectations, f, indent=1, sort_keys=True)
print("wrote expectations.json for", ", ".join(expectations))
