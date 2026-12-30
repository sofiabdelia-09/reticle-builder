import { type RGB } from './color.ts';
import { linearToRgb, rgbToLinear } from './colorspaces.ts';

export type ColorVision = 'protanopia' | 'deuteranopia' | 'tritanopia';

// Machado, Oliveira y Fernandes (2009), severidad 1.0. Se aplican en RGB lineal.
const MATRICES: Record<ColorVision, readonly number[]> = {
  protanopia: [
    0.152286, 1.052583, -0.204868,
    0.114503, 0.786281, 0.099216,
    -0.003882, -0.048116, 1.051998,
  ],
  deuteranopia: [
    0.367322, 0.860646, -0.227968,
    0.280085, 0.672501, 0.047413,
    -0.01182, 0.04294, 0.968881,
  ],
  tritanopia: [
    1.255528, -0.076749, -0.178779,
    -0.078411, 0.930809, 0.147602,
    0.004733, 0.691367, 0.3039,
  ],
};

/** Cómo vería (aproximadamente) este color una persona con esa condición. */
export function simulateColorVision(rgb: RGB, type: ColorVision): RGB {
  const [r, g, b] = rgbToLinear(rgb);
  const m = MATRICES[type];
  return linearToRgb([
    m[0] * r + m[1] * g + m[2] * b,
    m[3] * r + m[4] * g + m[5] * b,
    m[6] * r + m[7] * g + m[8] * b,
  ]);
}
