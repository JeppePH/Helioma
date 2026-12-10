import { useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { applyPlace, distanceKm, placeLabel } from "../location";
import type { Place, Project } from "../types";

type SetProject = (p: Project | ((p: Project) => Project), mergeKey?: string) => void;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The position from Windows location (through the app window), or null when it is off or slow. */
function devicePosition(): Promise<{ latitude: number; longitude: number } | null> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve(null);
    const t = setTimeout(() => resolve(null), 9000); // a prompt nobody answers, or no fix
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(t);
        resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude });
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
      { timeout: 8000, maximumAge: 3600_000 },
    );
  });
}

/** Set the location by searching a city, or from where this PC is. */
export function LocationFinder({ setProject }: { setProject: SetProject }) {
  const pcZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState<"search" | "here" | null>(null);
  const [note, setNote] = useState<{ text: string; warn?: boolean } | null>(null);

  const use = (place: Place, how?: string) => {
    let tz: string | undefined;
    setProject((p) => {
      const r = applyPlace(p, place, pcZone);
      tz = r.timezone;
      return r.project;
    });
    setResults(null);
    setQuery("");
    setNote({
      text: [how ?? `Location set to ${placeLabel(place)}.`, tz ? `Time zone set to ${tz}.` : ""].filter(Boolean).join(" "),
    });
  };

  const search = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    setBusy("search");
    setNote(null);
    try {
      const found = await api.get<Place[]>(`/api/geo/search?q=${encodeURIComponent(q)}`);
      setResults(found);
      if (found.length === 0) setNote({ text: `No place called "${q}" found.`, warn: true });
    } catch (e) {
      setResults(null);
      setNote({ text: `${errText(e)}. Needs internet; you can still type latitude and longitude.`, warn: true });
    } finally {
      setBusy(null);
    }
  };

  const here = async () => {
    setBusy("here");
    setNote(null);
    setResults(null);
    // Ask Windows and the internet-address lookup at once: Windows is precise when location is on,
    // the address lookup names the city and works on a PC without location.
    const [pos, ip] = await Promise.all([devicePosition(), api.get<Place>("/api/geo/here").catch((e: unknown) => errText(e))]);
    setBusy(null);
    if (pos) {
      const near = typeof ip !== "string" && distanceKm(pos.latitude, pos.longitude, ip.latitude, ip.longitude) < 50;
      use(
        {
          name: near ? `Near ${ip.name}` : "Current position",
          detail: near ? ip.detail : "",
          latitude: pos.latitude,
          longitude: pos.longitude,
          timezone: near ? ip.timezone : pcZone,
        },
        "Location set from Windows location.",
      );
    } else if (typeof ip !== "string") {
      use(ip, `Location set to ${placeLabel(ip)}, from this PC's internet address (city level, check it).`);
    } else {
      setNote({ text: `Could not find this PC's location: ${ip}. Search a city or type latitude and longitude.`, warn: true });
    }
  };

  return (
    <div style={{ marginBottom: 8 }}>
      <div className="row" style={{ gap: 4 }}>
        <input
          className="grow"
          placeholder="Search a city…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void search()}
          style={{ minWidth: 0 }}
        />
        <button onClick={() => void search()} disabled={busy !== null || query.trim().length < 2} title="Find places with this name">
          <Icon name="search" size={14} />
        </button>
        <button onClick={() => void here()} disabled={busy !== null} title="Use where this PC is: Windows location if it is on, else its internet address">
          <Icon name="pin" size={14} />
        </button>
      </div>
      {busy && (
        <div className="small muted" style={{ marginTop: 4 }}>
          {busy === "search" ? "Searching…" : "Finding this PC…"}
        </div>
      )}
      {results && results.length > 0 && (
        <div style={{ display: "grid", gap: 2, marginTop: 4 }}>
          {results.map((p, i) => (
            <button key={i} className="ghost small" style={{ textAlign: "left" }} onClick={() => use(p)}>
              <b>{p.name}</b> <span className="muted">{p.detail}</span>
            </button>
          ))}
        </div>
      )}
      {note && (
        <div className={`small ${note.warn ? "warn" : "muted"}`} style={{ marginTop: 4 }}>
          {note.text}
        </div>
      )}
    </div>
  );
}
