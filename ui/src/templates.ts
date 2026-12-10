// Built-in fixture templates. A template fills in the add-fixture form; every value stays editable.
import type { ColorOrder } from "./types";

export type Template =
  | { id: string; label: string; kind: "strip"; ledsPerM: number; lengthM: number; ledType: string }
  | { id: string; label: string; kind: "matrix"; cols: number; rows: number; spacingCm: number; ledType: string }
  | { id: string; label: string; kind: "ring"; pixels: number; diameterCm: number; ledType: string };

export const TEMPLATES: Template[] = [
  { id: "strip-30", label: "LED strip, 30 LEDs/m", kind: "strip", ledsPerM: 30, lengthM: 1, ledType: "WS2812B 30/m" },
  { id: "strip-60", label: "LED strip, 60 LEDs/m", kind: "strip", ledsPerM: 60, lengthM: 1, ledType: "WS2812B 60/m" },
  { id: "strip-96", label: "LED strip, 96 LEDs/m", kind: "strip", ledsPerM: 96, lengthM: 1, ledType: "WS2812B 96/m" },
  { id: "strip-120", label: "LED strip, 120 LEDs/m", kind: "strip", ledsPerM: 120, lengthM: 1, ledType: "WS2812B 120/m" },
  { id: "strip-144", label: "LED strip, 144 LEDs/m", kind: "strip", ledsPerM: 144, lengthM: 1, ledType: "WS2812B 144/m" },
  { id: "matrix-8x8", label: "Matrix 8 x 8 (1 cm pitch)", kind: "matrix", cols: 8, rows: 8, spacingCm: 1, ledType: "WS2812B panel" },
  { id: "matrix-16x16", label: "Matrix 16 x 16 (1 cm pitch)", kind: "matrix", cols: 16, rows: 16, spacingCm: 1, ledType: "WS2812B panel" },
  { id: "matrix-32x8", label: "Matrix 32 x 8 (1 cm pitch)", kind: "matrix", cols: 32, rows: 8, spacingCm: 1, ledType: "WS2812B panel" },
  { id: "ring-12", label: "Ring, 12 LEDs (3.7 cm)", kind: "ring", pixels: 12, diameterCm: 3.7, ledType: "WS2812B ring" },
  { id: "ring-24", label: "Ring, 24 LEDs (6.6 cm)", kind: "ring", pixels: 24, diameterCm: 6.6, ledType: "WS2812B ring" },
  { id: "ring-60", label: "Ring, 60 LEDs (15.8 cm)", kind: "ring", pixels: 60, diameterCm: 15.8, ledType: "WS2812B ring" },
];

export const COLOR_ORDERS: ColorOrder[] = ["RGB", "GRB", "BRG", "RBG", "GBR", "BGR"];
