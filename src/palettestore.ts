import { isHex } from './color.ts';

/** Todas las paletas con nombre. */
export const PALETTES_KEY = 'dt-palettes';
/**
 * Clave histórica: lista de HEX. La lee el Generador de Pixel Art, así que se
 * sigue escribiendo con los colores de la paleta activa. No cambiarle el formato.
 */
export const ACTIVE_PALETTE_KEY = 'dt-palette';

export interface PaletteColor {
  readonly hex: string; // #RRGGBB en mayúsculas
  readonly name?: string;
}

export interface Palette {
  readonly id: string;
  readonly name: string;
  readonly colors: readonly PaletteColor[];
}

export interface PaletteState {
  readonly palettes: readonly Palette[]; // nunca vacío
  readonly activeId: string;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

type Deletion =
  | { kind: 'color'; paletteId: string; index: number; color: PaletteColor }
  | { kind: 'palette'; index: number; palette: Palette; wasActive: boolean; replacementId?: string };

const DEFAULT_NAME = 'Mi paleta';

function newId(): string {
  // crypto.randomUUID no existe al probar por http en la red local
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function makeColor(hex: unknown, name?: unknown): PaletteColor | null {
  if (typeof hex !== 'string' || !isHex(hex)) return null;
  const value = `#${hex.trim().replace('#', '').toUpperCase()}`;
  const label = typeof name === 'string' ? name.trim() : '';
  return label ? { hex: value, name: label } : { hex: value };
}

function isColor(c: PaletteColor | null): c is PaletteColor {
  return c !== null;
}

function emptyPalette(name = DEFAULT_NAME): Palette {
  return { id: newId(), name, colors: [] };
}

function readJson(storage: Storage | null, key: string): unknown {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Valida lo guardado campo por campo; `null` si no hay nada aprovechable. */
function readState(data: unknown): PaletteState | null {
  const raw = data as { palettes?: unknown; activeId?: unknown } | null;
  if (!raw || !Array.isArray(raw.palettes)) return null;
  const palettes: Palette[] = [];
  for (const p of raw.palettes as (Record<string, unknown> | null)[]) {
    if (!p || typeof p.id !== 'string' || !Array.isArray(p.colors)) continue;
    if (palettes.some((q) => q.id === p.id)) continue;
    palettes.push({
      id: p.id,
      name: (typeof p.name === 'string' && p.name.trim()) || DEFAULT_NAME,
      colors: p.colors.map((c) => makeColor(c?.hex, c?.name)).filter(isColor),
    });
  }
  if (!palettes.length) return null;
  const active = palettes.find((p) => p.id === raw.activeId) ?? palettes[0];
  return { palettes, activeId: active.id };
}

function loadState(storage: Storage | null): PaletteState {
  const saved = readState(readJson(storage, PALETTES_KEY));
  if (saved) return saved;
  // migración: la lista suelta de antes pasa a ser la primera paleta
  const legacy = readJson(storage, ACTIVE_PALETTE_KEY);
  const colors = Array.isArray(legacy) ? legacy.map((h) => makeColor(h)).filter(isColor) : [];
  const first = { ...emptyPalette(), colors };
  return { palettes: [first], activeId: first.id };
}

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

function insert<T>(list: readonly T[], index: number, item: T): T[] {
  const out = [...list];
  out.splice(Math.min(index, out.length), 0, item);
  return out;
}

const validIndex = (i: number, length: number) => Number.isInteger(i) && i >= 0 && i < length;

export type PaletteStore = ReturnType<typeof createPaletteStore>;

function defaultStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // almacenamiento bloqueado
  }
}

/**
 * Paletas con nombre, guardadas en cada cambio. El estado es inmutable: lo que
 * devuelven `state()` y `active()` no cambia después. Las operaciones de color
 * actúan sobre la paleta activa.
 */
export function createPaletteStore(storage: Storage | null = defaultStorage()) {
  let state = loadState(storage);
  let lastDeletion: Deletion | null = null;
  let saved = true;

  function commit(next: PaletteState): void {
    state = next;
    try {
      if (!storage) throw new Error('sin almacenamiento');
      storage.setItem(PALETTES_KEY, JSON.stringify(state));
      storage.setItem(ACTIVE_PALETTE_KEY, JSON.stringify(active().colors.map((c) => c.hex)));
      saved = true;
    } catch {
      saved = false; // sin cupo o bloqueado: se sigue en memoria
    }
  }

  const find = (id: string) => state.palettes.find((p) => p.id === id);
  const active = (): Palette => find(state.activeId)!;

  function replace(id: string, patch: Partial<Palette>): void {
    commit({
      ...state,
      palettes: state.palettes.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  }

  /** Agrega los que no estén ya (ni repetidos ni inválidos); devuelve cuántos entraron. */
  function addColors(colors: readonly { hex: string; name?: string }[]): number {
    const list = [...active().colors];
    const before = list.length;
    for (const { hex, name } of colors) {
      const c = makeColor(hex, name);
      if (c && !list.some((x) => x.hex === c.hex)) list.push(c);
    }
    if (list.length > before) replace(state.activeId, { colors: list });
    return list.length - before;
  }

  return {
    state: (): PaletteState => state,
    active,
    /** `false` si el último guardado falló y los cambios sólo están en memoria. */
    isSaved: (): boolean => saved,
    canUndo: (): boolean => lastDeletion !== null,

    /** Relee el almacenamiento (p. ej. ante el evento `storage` de otra pestaña). */
    reload(): void {
      state = loadState(storage);
      lastDeletion = null;
    },

    // ---- Paletas ----
    /** Crea una paleta, la deja activa y devuelve su id. */
    createPalette(name = DEFAULT_NAME, colors: readonly { hex: string; name?: string }[] = []): string {
      const p: Palette = {
        id: newId(),
        name: name.trim() || DEFAULT_NAME,
        colors: colors.map((c) => makeColor(c.hex, c.name)).filter(isColor),
      };
      commit({ palettes: [...state.palettes, p], activeId: p.id });
      return p.id;
    },
    selectPalette(id: string): boolean {
      if (!find(id)) return false;
      commit({ ...state, activeId: id });
      return true;
    },
    renamePalette(id: string, name: string): boolean {
      if (!find(id) || !name.trim()) return false;
      replace(id, { name: name.trim() });
      return true;
    },
    /** Copia una paleta a continuación de la original y la deja activa. */
    duplicatePalette(id: string): string | null {
      const index = state.palettes.findIndex((p) => p.id === id);
      if (index < 0) return null;
      const source = state.palettes[index];
      const copy = { ...source, id: newId(), name: `${source.name} (copia)` };
      commit({ palettes: insert(state.palettes, index + 1, copy), activeId: copy.id });
      return copy.id;
    },
    movePalette(from: number, to: number): boolean {
      const n = state.palettes.length;
      if (!validIndex(from, n) || !validIndex(to, n)) return false;
      commit({ ...state, palettes: move(state.palettes, from, to) });
      return true;
    },
    /** Borra una paleta. Si era la única, queda una vacía en su lugar. */
    removePalette(id: string): boolean {
      const index = state.palettes.findIndex((p) => p.id === id);
      if (index < 0) return false;
      const palette = state.palettes[index];
      const wasActive = id === state.activeId;
      let palettes = state.palettes.filter((p) => p.id !== id);
      let replacementId: string | undefined;
      if (!palettes.length) {
        palettes = [emptyPalette()];
        replacementId = palettes[0].id;
      }
      lastDeletion = { kind: 'palette', index, palette, wasActive, replacementId };
      const neighbor = palettes[Math.min(index, palettes.length - 1)].id;
      commit({ palettes, activeId: wasActive ? neighbor : state.activeId });
      return true;
    },

    // ---- Colores de la paleta activa ----
    addColors,
    /** `false` si el HEX no es válido o el color ya estaba. */
    addColor: (hex: string, name?: string): boolean => addColors([{ hex, name }]) === 1,
    /** Un nombre vacío lo quita. */
    renameColor(index: number, name: string): boolean {
      const { id, colors } = active();
      if (!validIndex(index, colors.length)) return false;
      const renamed = makeColor(colors[index].hex, name)!;
      replace(id, { colors: colors.map((c, i) => (i === index ? renamed : c)) });
      return true;
    },
    moveColor(from: number, to: number): boolean {
      const { id, colors } = active();
      if (!validIndex(from, colors.length) || !validIndex(to, colors.length)) return false;
      replace(id, { colors: move(colors, from, to) });
      return true;
    },
    removeColor(index: number): boolean {
      const { id, colors } = active();
      if (!validIndex(index, colors.length)) return false;
      lastDeletion = { kind: 'color', paletteId: id, index, color: colors[index] };
      replace(id, { colors: colors.filter((_, i) => i !== index) });
      return true;
    },

    /** Deshace el último borrado (color o paleta), en su posición original. */
    undoDelete(): boolean {
      const d = lastDeletion;
      lastDeletion = null;
      if (!d) return false;
      if (d.kind === 'color') {
        const target = find(d.paletteId);
        if (!target) return false;
        replace(target.id, { colors: insert(target.colors, d.index, d.color) });
        return true;
      }
      // la paleta vacía que ocupó el lugar se va, salvo que ya la hayan usado
      const rest = state.palettes.filter((p) => p.id !== d.replacementId || p.colors.length > 0);
      const palettes = insert(rest, d.index, d.palette);
      const activeAlive = palettes.some((p) => p.id === state.activeId);
      commit({ palettes, activeId: d.wasActive || !activeAlive ? d.palette.id : state.activeId });
      return true;
    },
  };
}
