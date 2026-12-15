import type { TrackInteraction } from "@weng-lab/genomebrowser";
import type { FigWigValueRecord } from "@weng-lab/genomic-reader";
import type { SignalPoint } from "../shared/signal";
import type { FigWigConfig } from "./schema";

export type FigWigDisplay = "full" | "dense";

/**
 * Per-base values, run-length merged by the reader.
 *
 * Structurally a subset of the bigwig module's data, which is what lets the two
 * share renderers: a figwig read returns value records only, never the summary
 * records a bigWig's zoom levels produce.
 */
export type FigWigData = FigWigValueRecord[];

export type FigWigInteraction = TrackInteraction<SignalPoint, FigWigConfig>;

export type { FigWigConfig, FigWigConfigInput } from "./schema";
export type { FigWigValueRecord } from "@weng-lab/genomic-reader";
