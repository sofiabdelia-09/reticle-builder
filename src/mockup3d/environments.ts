// Presets de escena del Estudio 3D. Cada uno describe el set completo:
// fondo (degradé + halo + viñeta, compuesto en espacio de pantalla), piso
// (charco de luz y tinte de sombra), softboxes del entorno IBL procedural y
// las tres luces directas (clave / relleno / contraluz).
//
// Los colores de fondo se mezclan en sRGB (como un degradé de CSS); los de
// luces y softboxes se interpretan como color de luz y van con intensidad.

import type { ScenePreset } from './types';

/** Color + intensidad. */
export type Lamp = [color: string, intensity: number];

export interface SceneSpec extends ScenePreset {
  bg: {
    top: string;
    bottom: string;
    /** Halo radial (simula el rebote de luz sobre el sinfín). */
    glow: string;
    glowAt: [number, number]; // uv de pantalla, y = 0 abajo
    glowRadius: number; // en alturas de imagen
    glowStrength: number; // 0..1
    vignette: number; // 0..1, oscurece hacia los bordes
    grain: number; // 0..~0.08, ruido de papel
  };
  floor: {
    /** Charco de luz en el piso alrededor del producto (anclado al mundo). */
    light: string;
    lightStrength: number; // 0..1
    /** Tinte de la sombra (casi nunca es negro puro en una foto real). */
    shadow: string;
    shadowStrength: number; // multiplicador del preset sobre el control del usuario
  };
  /** Softboxes del entorno (lo que se refleja en el producto). */
  env: { room: string; top: Lamp; key: Lamp; fill: Lamp; rim: Lamp; intensity: number };
  /** Luces directas. `keyDir` apunta desde el producto hacia la luz clave. */
  key: Lamp;
  keyDir: [number, number, number];
  /** Radio del desenfoque de la sombra proyectada (0 = dura). */
  keySoftness: number;
  fill: Lamp;
  rim: Lamp;
  exposure: number;
}

const KEY_DIR: [number, number, number] = [-0.55, 0.85, 0.6];

export const SCENES: SceneSpec[] = [
  {
    id: 'studio-light',
    dark: false,
    label: 'Estudio claro',
    swatch: 'radial-gradient(circle at 50% 40%, #ffffff, #dfe3e8)',
    bg: { top: '#eceff3', bottom: '#dde1e7', glow: '#ffffff', glowAt: [0.5, 0.46], glowRadius: 0.62, glowStrength: 0.85, vignette: 0.1, grain: 0 },
    floor: { light: '#ffffff', lightStrength: 0.28, shadow: '#1a2030', shadowStrength: 0.85 },
    env: { room: '#8d9299', top: ['#ffffff', 7], key: ['#fff8f0', 11], fill: ['#eaf2ff', 3.2], rim: ['#ffffff', 5], intensity: 0.85 },
    key: ['#fff6ec', 2.1],
    keyDir: KEY_DIR,
    keySoftness: 5,
    fill: ['#e4eeff', 0.35],
    rim: ['#ffffff', 0.6],
    exposure: 1.0,
  },
  {
    id: 'studio-dark',
    dark: true,
    label: 'Estudio oscuro',
    swatch: 'radial-gradient(circle at 50% 45%, #3a3f48, #0b0c0f)',
    bg: { top: '#16181c', bottom: '#0a0b0d', glow: '#3b414b', glowAt: [0.5, 0.44], glowRadius: 0.55, glowStrength: 0.8, vignette: 0.45, grain: 0 },
    floor: { light: '#9aa4b4', lightStrength: 0.16, shadow: '#000000', shadowStrength: 1 },
    env: { room: '#15171a', top: ['#ffffff', 5], key: ['#fff4e6', 12], fill: ['#9db4d8', 1.2], rim: ['#dfeaff', 9], intensity: 0.8 },
    key: ['#fff1e0', 2.6],
    keyDir: [-0.65, 0.8, 0.5],
    keySoftness: 4,
    fill: ['#8fa8d0', 0.18],
    rim: ['#dce8ff', 1.6],
    exposure: 1.0,
  },
  {
    id: 'neutral-gray',
    dark: false,
    label: 'Gris neutro',
    swatch: 'linear-gradient(180deg, #a3a6aa, #7b7e83)',
    bg: { top: '#9c9fa4', bottom: '#7f8287', glow: '#b9bcc1', glowAt: [0.5, 0.45], glowRadius: 0.7, glowStrength: 0.55, vignette: 0.18, grain: 0 },
    floor: { light: '#ffffff', lightStrength: 0.12, shadow: '#0c0e12', shadowStrength: 0.9 },
    env: { room: '#5f6266', top: ['#ffffff', 6], key: ['#ffffff', 9], fill: ['#ffffff', 3], rim: ['#ffffff', 4], intensity: 0.85 },
    key: ['#ffffff', 2.0],
    keyDir: KEY_DIR,
    keySoftness: 5,
    fill: ['#ffffff', 0.35],
    rim: ['#ffffff', 0.5],
    exposure: 1.0,
  },
  {
    id: 'sunset',
    dark: false,
    label: 'Atardecer cálido',
    swatch: 'linear-gradient(180deg, #f3a37a, #c9566b 60%, #6d3f7a)',
    bg: { top: '#f2a57c', bottom: '#b9566e', glow: '#ffd9a8', glowAt: [0.3, 0.6], glowRadius: 0.75, glowStrength: 0.7, vignette: 0.22, grain: 0.012 },
    floor: { light: '#ffc890', lightStrength: 0.22, shadow: '#3a1232', shadowStrength: 0.95 },
    // El clima cálido lo ponen el fondo, el contraluz y el piso. La luz que
    // cae sobre el arte va apenas tibia y con relleno generoso: una clave
    // naranja saturada volvía negro lo azul y viraba los colores del diseño.
    env: { room: '#8f6a6c', top: ['#ffdcc4', 4], key: ['#ffe2c6', 9], fill: ['#c9c2ff', 3.6], rim: ['#ff7a9c', 6], intensity: 0.85 },
    key: ['#ffd7b0', 2.4],
    keyDir: [-0.85, 0.42, 0.45],
    keySoftness: 3,
    fill: ['#b9b0ff', 0.8],
    rim: ['#ff86a6', 1.1],
    exposure: 1.0,
  },
  {
    id: 'neon',
    dark: true,
    label: 'Neón',
    swatch: 'linear-gradient(120deg, #22d3ee, #120a2a 45%, #120a2a 55%, #ff2bd6)',
    bg: { top: '#0d0820', bottom: '#05030d', glow: '#3b1d7a', glowAt: [0.5, 0.42], glowRadius: 0.6, glowStrength: 0.75, vignette: 0.5, grain: 0 },
    floor: { light: '#7a4dff', lightStrength: 0.2, shadow: '#000008', shadowStrength: 1 },
    // El color fuerte vive en el contraluz y en los reflejos del entorno; el
    // relleno magenta directo va bajo para no teñir el arte.
    env: { room: '#0b0718', top: ['#8f86ff', 2.4], key: ['#5fe2f5', 14], fill: ['#ff2bd6', 7], rim: ['#ff2bd6', 12], intensity: 0.9 },
    key: ['#8fecff', 2.3],
    keyDir: [-0.8, 0.55, 0.45],
    keySoftness: 4,
    fill: ['#ff5fdc', 0.5],
    rim: ['#ff2bd6', 2.4],
    exposure: 1.05,
  },
  {
    id: 'pastel',
    dark: false,
    label: 'Pastel',
    swatch: 'linear-gradient(160deg, #f9d7e3, #dcd6f7 55%, #cfe6f5)',
    bg: { top: '#d9dcf6', bottom: '#f6d5e0', glow: '#fff4f7', glowAt: [0.5, 0.48], glowRadius: 0.6, glowStrength: 0.7, vignette: 0.06, grain: 0 },
    floor: { light: '#ffffff', lightStrength: 0.25, shadow: '#5b3a78', shadowStrength: 0.7 },
    env: { room: '#b8a9c4', top: ['#fff6fb', 7], key: ['#fff2e6', 9], fill: ['#d8e6ff', 5], rim: ['#ffd9ea', 4], intensity: 0.9 },
    key: ['#fff3e8', 1.7],
    keyDir: [-0.45, 0.9, 0.55],
    keySoftness: 7,
    fill: ['#d9e6ff', 0.5],
    rim: ['#ffd6e8', 0.5],
    exposure: 1.02,
  },
  {
    id: 'kraft',
    dark: false,
    label: 'Papel kraft',
    swatch: 'linear-gradient(170deg, #cfab7e, #a98557)',
    bg: { top: '#c8a477', bottom: '#b08a5c', glow: '#dcbc92', glowAt: [0.45, 0.5], glowRadius: 0.7, glowStrength: 0.6, vignette: 0.24, grain: 0.05 },
    floor: { light: '#f1d6ae', lightStrength: 0.16, shadow: '#2e1a08', shadowStrength: 0.95 },
    env: { room: '#7d6245', top: ['#fff1dc', 6], key: ['#ffe9cc', 11], fill: ['#ffe0b8', 2.5], rim: ['#fff4e0', 4], intensity: 0.85 },
    key: ['#ffedd2', 2.3],
    keyDir: [-0.6, 0.75, 0.55],
    keySoftness: 4,
    fill: ['#ffd9aa', 0.3],
    rim: ['#fff0dc', 0.5],
    exposure: 1.0,
  },
  {
    id: 'night-spot',
    dark: true,
    label: 'Noche con spot',
    swatch: 'radial-gradient(circle at 50% 62%, #5b6478 0%, #11141c 45%, #030407 100%)',
    bg: { top: '#030407', bottom: '#07090e', glow: '#1b2130', glowAt: [0.5, 0.36], glowRadius: 0.42, glowStrength: 0.7, vignette: 0.6, grain: 0 },
    floor: { light: '#cfd9ee', lightStrength: 0.42, shadow: '#000000', shadowStrength: 1 },
    env: { room: '#05060a', top: ['#eef3ff', 16], key: ['#dfe8ff', 4], fill: ['#3a4a70', 1], rim: ['#9db8ff', 6], intensity: 0.75 },
    key: ['#f2f5ff', 3.4],
    keyDir: [-0.18, 1, 0.3],
    keySoftness: 6,
    fill: ['#4a5c8c', 0.15],
    rim: ['#9fb9ff', 1.2],
    exposure: 1.0,
  },
  {
    id: 'mint',
    dark: true,
    label: 'Menta',
    swatch: 'radial-gradient(circle at 50% 45%, #1f5a40, #06100c)',
    bg: { top: '#0c1c15', bottom: '#060d0a', glow: '#1e6b49', glowAt: [0.5, 0.44], glowRadius: 0.58, glowStrength: 0.75, vignette: 0.42, grain: 0 },
    floor: { light: '#33ff88', lightStrength: 0.1, shadow: '#000402', shadowStrength: 1 },
    env: { room: '#0c1712', top: ['#eafff3', 5], key: ['#f4fff8', 11], fill: ['#22d3ee', 2.5], rim: ['#33ff88', 8], intensity: 0.85 },
    key: ['#f2fff7', 2.4],
    keyDir: [-0.6, 0.8, 0.55],
    keySoftness: 4,
    fill: ['#22d3ee', 0.3],
    rim: ['#33ff88', 1.5],
    exposure: 1.0,
  },
  {
    id: 'sky',
    dark: false,
    label: 'Cielo',
    swatch: 'linear-gradient(180deg, #8ec5ff, #e8f4ff)',
    bg: { top: '#9ccbfb', bottom: '#e3f0fc', glow: '#ffffff', glowAt: [0.5, 0.3], glowRadius: 0.7, glowStrength: 0.6, vignette: 0.04, grain: 0 },
    floor: { light: '#ffffff', lightStrength: 0.3, shadow: '#16335c', shadowStrength: 0.8 },
    env: { room: '#8fb4dc', top: ['#dcecff', 8], key: ['#fff7e8', 12], fill: ['#cfe4ff', 4], rim: ['#ffffff', 5], intensity: 0.85 },
    key: ['#fff5e2', 2.4],
    keyDir: [-0.5, 0.9, 0.5],
    keySoftness: 4,
    fill: ['#cfe3ff', 0.45],
    rim: ['#ffffff', 0.6],
    exposure: 1.0,
  },
];

export const DEFAULT_SCENE_ID = SCENES[0].id;

export function getScene(id: string): SceneSpec {
  return SCENES.find((s) => s.id === id) ?? SCENES[0];
}
