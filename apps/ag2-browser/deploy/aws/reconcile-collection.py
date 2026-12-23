"""Add a collection's origin and behaviour to a distribution that predates it.

Read-modify-write against a live CloudFront config: it adds only what is
missing - matched by origin id and by path pattern - and leaves everything else
exactly as it found it. A distribution made before a collection
existed answers its paths from the app bucket instead: a 200 holding index.html
where the reader expects track bytes, which renders an empty track and reports
no error.

It is run once per collection - `sc`, then `ag1` - each time over the output of
the last, so one `update-distribution` carries every addition.

Both additions are **clones** of the ones already serving the bulk corpus, with
only the id, the origin path and the path pattern changed. That is the intent -
the single-cell prefix is served exactly as the bulk prefix is - and it is also
the only way this works. `UpdateDistribution` is far stricter than
`CreateDistribution`: it rejects an origin written out by hand with
`IllegalUpdate: The 'OriginCustomHeaders' field is missing`, and would go on to
ask for `ConnectionAttempts`, `ConnectionTimeout` and `OriginShield`. Cloning
carries every field CloudFront expects, in the shape it expects, without this
script having to know what they are.

Cloning the behaviour also means the new path is gated from birth, inheriting
`LambdaFunctionAssociations` from `/tracks/*`. `browser-sso.sh` attaches the
gate to every behaviour, but it does so in a second `update-distribution`, and
each takes minutes to propagate - so a behaviour added ungated would leave a
window in which `/sc/*` serves corpus bytes to anyone who asks.

These origins' origin paths are **empty**, and that is not an oversight.
CloudFront appends the whole request URI to the origin path; it does not strip
the matched path pattern. `/tracks/*` works against `/bulk/v1.0` only because
`tracks/` is a real directory there, so the pattern coincides with a real key
segment. Nothing under `sc/v0/` is called `sc` - the first segment is the
dataset - so `/sc/zhu_cortex/x.fw` against `/sc/v0` would ask for
`sc/v0/sc/zhu_cortex/x.fw` and 403. With no origin path the URL path is the key
path, and the app asks for `/sc/v0/zhu_cortex/x.fw` directly. The same holds
for `ag1/v1/tracks`, which the app asks for in full.

Usage:
  reconcile-collection.py <live.json> <out.json> <origin-id> <origin-path> <path-pattern>

where the clone sources are found by `TargetOriginId` on the behaviour: the
behaviour whose target is not the default's is the corpus one. Writes the
reconciled config to <out.json> and prints what it added, or nothing at all
when both are already there, which `browser-sso.sh` reads as "no change".
"""

import copy
import json
import sys


def corpus_behaviour(config: dict) -> dict:
    """The behaviour serving the bulk corpus, which the new one is cloned from.

    Found by elimination rather than by path pattern, so that renaming the bulk
    path does not quietly turn this into a clone of the wrong thing: it is the
    behaviour whose origin is not the one the default behaviour targets.
    """
    app = config.get("DefaultCacheBehavior", {}).get("TargetOriginId")
    for behaviour in config.get("CacheBehaviors", {}).get("Items", []):
        if behaviour.get("TargetOriginId") != app:
            return behaviour
    raise SystemExit(
        "reconcile-collection: this distribution has no corpus behaviour to clone; "
        "it was not made by browser-sso.sh, or its behaviours were edited by hand"
    )


def main() -> int:
    live, out, origin_id, origin_path, path_pattern = sys.argv[1:6]
    config = json.load(open(live))
    added = []

    source = corpus_behaviour(config)
    source_origin_id = source["TargetOriginId"]

    origins = config["Origins"]
    items = origins["Items"]
    existing = next((o for o in items if o.get("Id") == origin_id), None)
    if existing is None:
        template = next(o for o in items if o["Id"] == source_origin_id)
        origin = copy.deepcopy(template)
        origin["Id"] = origin_id
        origin["OriginPath"] = origin_path
        items.append(origin)
        origins["Quantity"] = len(items)
        added.append(f"origin {origin_id}")
    elif existing.get("OriginPath", "") != origin_path:
        # An origin path is corrected, not left alone, because getting it wrong
        # is silent: CloudFront appends the whole request URI to it, so a stale
        # one asks S3 for a key that does not exist and every track 403s.
        was = existing.get("OriginPath", "")
        existing["OriginPath"] = origin_path
        added.append(f"origin {origin_id} path {was!r} -> {origin_path!r}")

    behaviours = config["CacheBehaviors"]
    patterns = behaviours["Items"]
    if not any(b.get("PathPattern") == path_pattern for b in patterns):
        behaviour = copy.deepcopy(source)
        behaviour["PathPattern"] = path_pattern
        behaviour["TargetOriginId"] = origin_id
        patterns.append(behaviour)
        behaviours["Quantity"] = len(patterns)
        added.append(f"behaviour {path_pattern}")

    json.dump(config, open(out, "w"), indent=2)
    if added:
        print(", ".join(added))
    return 0


if __name__ == "__main__":
    sys.exit(main())
