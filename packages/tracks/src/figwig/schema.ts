import { fetchOnChange } from "@weng-lab/genomebrowser";
import { z } from "zod";
import { configSchema as signalConfigSchema } from "../bigwig/schema";

/**
 * A figwig track's configuration: a bigWig's, plus which track in the file.
 *
 * The rendering options are shared with the bigwig module deliberately - both
 * draw per-base signal, and a figwig converted from a bigWig should look the
 * same - so they are extended from one schema rather than restated.
 */
export const configSchema = signalConfigSchema.extend({
  /**
   * Which track to read, by name or by index in the file's track order.
   *
   * A figwig holds any number of tracks. A file with exactly one needs no
   * value; a file with more rejects a read that does not name one, rather than
   * guessing at the first.
   */
  track: fetchOnChange(z.union([z.string().min(1), z.number().int().min(0)]).optional()),
});

export type FigWigConfigInput = z.input<typeof configSchema>;
export type FigWigConfig = z.output<typeof configSchema>;
