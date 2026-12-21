/**
 * The cCRE track as this app shows it: the packaged module with a fuller
 * tooltip.
 *
 * The packaged `ccre-bigbed` module reads and draws the Registry correctly and
 * tooltips the accession, the raw class code and the location. This app wants
 * three more things on hover - the class in words, the element's length, and
 * the fact that clicking opens SCREEN - and a tooltip belongs to the module
 * rather than to a track instance.
 *
 * So the module is redefined around the packaged one rather than edited: the
 * fetcher, both renderers and the settings form are the packaged ones by
 * reference, and only `tooltipComponent` and `type` differ. That keeps the
 * fork's `packages/` identical to upstream, which the contribution rules ask
 * for, and it is the arrangement core documents for exactly this case
 * (`customizeTrackModules.md`). Reusing the module's own `configSchema` keeps
 * the config - and the `fetchOnChange` marks that decide when a URL change
 * refetches - the same object the packaged fetcher was written against.
 *
 * The click is not wired here. The module says a cCRE is clickable; what a
 * click does is the application's, and arrives as the second argument to
 * `create`.
 */
import { defineTrackModule, type TrackRuntimeContext } from "@weng-lab/genomebrowser";
import {
  ccreBigBedModule,
  type CcreBigBedConfig,
  type CcreBigBedRow,
} from "@weng-lab/genomebrowser-tracks/ccre";
import { TrackTooltip, formatGenomicInterval } from "@weng-lab/genomebrowser-tracks/shared";
import { ccreClassLabel, isCcreAccession } from "./screen";

function ScreenCcreTooltip({
  item,
}: {
  item: CcreBigBedRow;
  context: TrackRuntimeContext<CcreBigBedConfig>;
}) {
  // Registry elements run from about 150 bp to a few kilobases, and the width
  // on screen is no guide at a wide view, where a 200 bp element and a 2 kb one
  // are both a thin line. So the length is stated.
  const length = `${(item.end - item.start).toLocaleString()} bp`;
  const rows = [
    { label: "Classification", value: ccreClassLabel(item.ccreClass), color: item.color },
    { label: "Location", value: formatGenomicInterval(item.start, item.end, item.chromosome) },
    { label: "Length", value: length },
  ];
  // Said only when the click will actually go somewhere, since the same
  // schema reads files whose name column is not an accession.
  if (isCcreAccession(item.name)) {
    rows.push({ label: "SCREEN", value: "click to open ↗" });
  }
  return <TrackTooltip title={item.name} titleColor={item.color} rows={rows} />;
}

export const screenCcreModule = defineTrackModule<CcreBigBedRow>()({
  type: "screen-ccre",
  defaults: { height: 12, color: "#4b9560" },
  configSchema: ccreBigBedModule.configSchema,
  fetch: ccreBigBedModule.fetch,
  render: ccreBigBedModule.render,
  settingsComponent: ccreBigBedModule.settingsComponent,
  tooltipComponent: ScreenCcreTooltip,
});
