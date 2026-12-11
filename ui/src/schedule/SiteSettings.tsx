// Where the lights are (for sun times and weather) and how long a change by hand holds.
import { Icon } from "../icons";
import type { Project, ScheduleStatus } from "../types";
import { NumberInput } from "../ui";
import { LocationFinder } from "./LocationFinder";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

/** Location and time zone: sunrise and sunset for modes, and the weather. */
export function LocationSection({ project, setProject, schedule }: { project: Project; setProject: SetProject; schedule: ScheduleStatus | null }) {
  return (
    <section>
      <h3>Location</h3>
      <LocationFinder setProject={setProject} />
      {project.place && project.site && (
        <div className="small" style={{ marginBottom: 6 }}>
          <Icon name="pin" size={12} /> {project.place}
        </div>
      )}
      <div className="grid2">
        <label>Latitude</label>
        <NumberInput
          value={project.site?.latitude ?? 0}
          step={0.01}
          width={90}
          onChange={(v) =>
            setProject(
              (p) => ({
                ...p,
                site: { latitude: v, longitude: p.site?.longitude ?? 0 },
                place: undefined,
              }),
              "site-lat",
            )
          }
        />
        <label>Longitude</label>
        <NumberInput
          value={project.site?.longitude ?? 0}
          step={0.01}
          width={90}
          onChange={(v) =>
            setProject(
              (p) => ({
                ...p,
                site: { latitude: p.site?.latitude ?? 0, longitude: v },
                place: undefined,
              }),
              "site-lon",
            )
          }
        />
      </div>
      <TimeZoneInput
        value={project.timezone}
        onChange={(tz) =>
          setProject((p) => {
            const next = { ...p };
            if (tz) next.timezone = tz;
            else delete next.timezone;
            return next;
          }, "tz")
        }
      />
      {!project.site && (
        <div className="small warn" style={{ marginTop: 6 }}>
          Set the location to use sunrise and sunset: search a city, use this PC's location, or type latitude and longitude (e.g. Copenhagen: 55.68, 12.57).
        </div>
      )}
      {schedule?.sun && (
        <div className="small muted" style={{ marginTop: 6 }}>
          Today: dawn {schedule.sun.dawn ?? "–"} · sunrise {schedule.sun.sunrise ?? "–"} · sunset {schedule.sun.sunset ?? "–"} · dusk {schedule.sun.dusk ?? "–"}
        </div>
      )}
    </section>
  );
}

/** How long a scene picked by hand pauses the running mode. */
export function ManualChangesSection({ project, setProject }: { project: Project; setProject: SetProject }) {
  return (
    <section>
      <h3>Manual changes</h3>
      <div className="row small">
        Hold for
        <NumberInput
          value={project.override_minutes ?? 120}
          min={0}
          step={15}
          width={64}
          onChange={(v) =>
            setProject(
              (p) => ({
                ...p,
                override_minutes: Math.max(0, Math.round(v)),
              }),
              "override",
            )
          }
        />
        min
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        Picking a scene by hand (here, on Live or from Home Assistant) pauses the mode this long. 0: until you press Resume.
      </div>
    </section>
  );
}

/** IANA time zone of the site; empty: the engine PC's own zone. */
function TimeZoneInput({ value, onChange }: { value?: string; onChange: (tz: string | undefined) => void }) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return (
    <div className="grid2" style={{ marginTop: 6 }}>
      <label title="Clock slots and sun times use this zone. Empty: the zone of the PC the engine runs on.">Time zone</label>
      <div className="row" style={{ gap: 4 }}>
        <input
          list="tz-list"
          value={value ?? ""}
          placeholder={`PC's zone (${here})`}
          onChange={(e) => onChange(e.target.value.trim() || undefined)}
          style={{ width: 150 }}
        />
        <datalist id="tz-list">
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {!value && (
          <button className="ghost small" onClick={() => onChange(here)} title="Fix the zone, so a PC set to another zone can't move the schedule">
            Set
          </button>
        )}
      </div>
    </div>
  );
}
