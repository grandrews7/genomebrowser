import {
  defineTrackModule,
  type ModuleCreateInput,
  type ModuleInstance,
} from "@weng-lab/genomebrowser";
import { DenseBigWig, FullBigWig } from "../bigwig/render";
import { BigWigTooltip } from "../bigwig/tooltip";
import type { SignalPoint } from "../shared/signal";
import { fetchFigWig } from "./fetch";
import { configSchema } from "./schema";
import { FigWigSettings } from "./settings";

/**
 * Per-base signal from a figwig file.
 *
 * A figwig holds any number of tracks over one genome and is read over range
 * requests like the other formats here, so one file can back many tracks. The
 * values it returns are the same shape a bigWig's are, which is why this module
 * draws them with the bigwig module's renderers and tooltip rather than its own:
 * a figwig converted from a bigWig should be indistinguishable on screen.
 *
 * What differs is the cost of the first read. A figwig's index covers the whole
 * genome rather than the region, so the first fetch of a track is several
 * hundred kilobytes on a mammalian genome, and every later pan is a single
 * request of a few hundred bytes. The handle holding that index lives on the
 * track's resources, so it is paid once per track per session.
 */
export const figWigModule = defineTrackModule<SignalPoint>()({
  type: "figwig",
  defaults: { height: 80, color: "#2266aa" },
  configSchema,
  fetch: fetchFigWig,
  render: { full: FullBigWig, dense: DenseBigWig },
  settingsComponent: FigWigSettings,
  tooltipComponent: BigWigTooltip,
});

export type FigWigCreateInput = ModuleCreateInput<typeof figWigModule>;
export type FigWigConfigOutput = ModuleInstance<typeof figWigModule>["config"];
export type {
  FigWigConfig,
  FigWigConfigInput,
  FigWigData,
  FigWigDisplay,
  FigWigInteraction,
  FigWigValueRecord,
} from "./types";
