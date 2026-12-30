// Juego de letras de ejemplo, dibujado a mano sobre un lienzo de 1000 de alto con la
// línea de base en 800 (las métricas por defecto). Trae el acento y la virgulilla
// sueltos para que se vea cómo se arman las letras acentuadas.
import { recommendedFileName } from './glyphtemplate.ts';

const SHAPES: Array<[char: string, width: number, path: string]> = [
  ['A', 680, 'M270 100H410L650 800H510L460 650H220L170 800H30ZM340 270L255 540H425Z'],
  ['E', 550, 'M80 100H480V220H210V385H455V500H210V680H480V800H80Z'],
  ['H', 640, 'M80 100H210V380H430V100H560V800H430V500H210V800H80Z'],
  ['I', 290, 'M80 100H210V800H80Z'],
  ['L', 530, 'M80 100H210V680H490V800H80Z'],
  ['N', 670, 'M80 100H210L460 540V100H590V800H460L210 360V800H80Z'],
  ['O', 720, 'M360 90A290 360 0 1 1 360 810A290 360 0 1 1 360 90ZM360 215A155 235 0 1 0 360 685A155 235 0 1 0 360 215Z'],
  ['U', 650, 'M80 100H210V540A115 125 0 0 0 440 540V100H570V540A245 260 0 0 1 80 540Z'],
  ['¡', 270, 'M70 100H200V230H70ZM90 330H180L200 800H70Z'],
  ['!', 270, 'M70 100H200L180 570H90ZM70 670H200V800H70Z'],
  ['´', 360, 'M160 15H280L190 75H90Z'],
  ['˜', 400, 'M60 75V45C60 5 130 5 200 35S290 55 300 15H345V40C345 85 270 85 200 55S110 35 105 75Z'],
];

export const EXAMPLE_SAMPLE = '¡HOLA NIÑA!';

export const EXAMPLE_FILES = SHAPES.map(([char, width, d]) => ({
  name: recommendedFileName(char.codePointAt(0)!),
  text: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 1000"><path d="${d}"/></svg>`,
}));
