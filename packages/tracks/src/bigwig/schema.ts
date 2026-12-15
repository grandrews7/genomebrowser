import { fetchOnChange } from "@weng-lab/genomebrowser";
import { z } from "zod";
import { hexColorSchema } from "../shared/schemas";

const yRangeSchema = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .refine((range) => range.min === undefined || range.max === undefined || range.min < range.max, {
    error: "min must be less than max",
    path: ["min"],
  });
export const configSchema = z.object({
  url: fetchOnChange(z.string().min(1)),
  fillWithZero: z.boolean().default(false),
  yRange: yRangeSchema.optional(),
  /**
   * A name shared with the tracks this one should be read against.
   *
   * Tracks naming the same group are drawn to the widest range any of them
   * needs, so equal heights mean equal values down a column. Left out, the
   * track scales to its own data as before. An explicit `yRange` still wins:
   * the group settles the automatic range, not a range someone chose.
   */
  yRangeGroup: z.string().min(1).optional(),
  /**
   * Draws the signal downward from the top rather than upward from the bottom.
   *
   * For the minus strand of a stranded pair, read against the plus strand in
   * the row above: the two then meet at a shared baseline, which is how a
   * stranded signal is usually shown.
   */
  mirror: z.boolean().default(false),
  showClampIndicators: z.boolean().default(true),
  clampIndicatorColor: hexColorSchema.default("#ff0000"),
});
