// Mirrors engine/src/model/mod.rs
export interface Project {
  name: string;
  stage: { width: number; height: number };
  fps: number;
  nodes: { id: string; name: string; ip: string; universes_per_output: number; first_universe: number }[];
  fixtures: Fixture[];
}

export interface Fixture {
  id: string;
  name: string;
  points: [number, number][];
  pixel_count: number;
  patch: { node: string; output: number; start_pixel?: number };
}
