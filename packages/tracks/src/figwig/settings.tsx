import type { TrackSettingsProps } from "@weng-lab/genomebrowser";
import {
  TrackBaseSettings,
  TrackSettingsFieldGrid,
  TrackSettingsFullRow,
  TrackSettingsLayout,
  TrackSettingsSection,
  TrackSettingsUrlField,
} from "../shared/settings";
import { TrackSettingsTextField } from "../shared/settings";
import { TrackHeightSettings } from "../shared/settings/trackHeightSettings";
import { SignalSettings } from "../bigwig/signalSettings";
import type { SignalPoint } from "../shared/signal";
import type { FigWigConfig } from "./types";

type Props = TrackSettingsProps<FigWigConfig, SignalPoint>;

/**
 * The bigwig module's rendering settings, plus the track name.
 *
 * Changing the name refetches, because a figwig's tracks are separate signals
 * in one file rather than views of one signal.
 */
export function FigWigSettings({ track, updateTrack, ...settings }: Props) {
  const { config } = track;
  return (
    <TrackSettingsLayout>
      <TrackBaseSettings
        track={track}
        updateTrack={updateTrack}
        displayOptions={settings.displayOptions}
      >
        <TrackHeightSettings track={track} updateTrack={updateTrack} {...settings} />
      </TrackBaseSettings>
      <TrackSettingsSection title="figwig source">
        <TrackSettingsFieldGrid>
          <TrackSettingsFullRow>
            <TrackSettingsUrlField
              disabled={track.source === "host"}
              required
              value={config.url}
              onCommit={(url) => updateTrack({ config: { url } })}
            />
          </TrackSettingsFullRow>
          <TrackSettingsFullRow>
            <TrackSettingsTextField
              label="Track in file"
              placeholder="name or index; empty for a single-track file"
              disabled={track.source === "host"}
              value={config.track === undefined ? "" : String(config.track)}
              validate={() => undefined}
              onCommit={(value) =>
                updateTrack({ config: { track: value.trim() === "" ? undefined : value.trim() } })
              }
            />
          </TrackSettingsFullRow>
        </TrackSettingsFieldGrid>
      </TrackSettingsSection>
      <SignalSettings config={config} onChange={(config) => updateTrack({ config })} />
    </TrackSettingsLayout>
  );
}
