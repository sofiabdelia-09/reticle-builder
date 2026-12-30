import { DEFAULT_CONFIG, MM_PER_UNIT, type GridConfig } from './types.ts';
import { PAGE_SIZE_IDS, UNITS, buildControls, type FieldErrors } from './controls.ts';
import { buildSVG } from './svg.ts';
import { computeGrid, computeSquareGrid, pageDimsMM } from './grid.ts';
import { alertDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { downloadBlob, safeFileName } from './ui/download.ts';
import { mountShell } from './ui/shell.ts';
import { toast } from './ui/toast.ts';

const STORAGE_KEY = 'dt-reticulas';
const PRINT_DPI = 300;

/** Claves que se convierten al cambiar de unidad. */
const MEASURES = [
  'customW', 'customH', 'gutterColumn', 'gutterRow', 'cellWidth', 'cellHeight',
  'marginTop', 'marginBottom', 'marginInner', 'marginOuter',
] as const;

const round = (n: number): number => Math.round(n * 1000) / 1000;

// ------------------------------------------------------------- guardado ----

/** Valida campo por campo: lo que falte o no sirva queda en su valor inicial. */
function loadConfig(): GridConfig {
  const cfg: GridConfig = { ...DEFAULT_CONFIG };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Record<string, unknown>;
  } catch {
    return cfg;
  }
  if (!raw || typeof raw !== 'object') return cfg;

  const choices: Partial<Record<keyof GridConfig, string[]>> = {
    unit: UNITS,
    pageSize: PAGE_SIZE_IDS,
    orientation: ['vertical', 'horizontal'],
    side: ['derecha', 'izquierda'],
    gridType: ['modular', 'cuadricula'],
  };
  const positive: Array<keyof GridConfig> = ['customW', 'customH', 'cellWidth', 'cellHeight', 'columns', 'rows'];
  const out = cfg as unknown as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_CONFIG) as Array<keyof GridConfig>) {
    const v = raw[key];
    if (typeof v !== typeof DEFAULT_CONFIG[key]) continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || v < 0 || (v === 0 && positive.includes(key))) continue;
      if (/Opacity$/.test(key) && v > 1) continue;
      if ((key === 'columns' || key === 'rows') && (!Number.isInteger(v) || v > 200)) continue;
    } else if (typeof v === 'string') {
      const allowed = choices[key];
      if (allowed ? !allowed.includes(v) : !/^#[0-9a-f]{6}$/i.test(v)) continue;
    }
    out[key] = v;
  }
  return cfg;
}

// ----------------------------------------------------------- validación ----

interface Report {
  valid: boolean;
  errors: FieldErrors;
  /** Pares [nombre, valor] para la barra de información. */
  info: Array<[string, string]>;
}

function inspect(cfg: GridConfig): Report {
  const f = MM_PER_UNIT[cfg.unit];
  const digits = cfg.unit === 'cm' || cfg.unit === 'in' ? 2 : 1;
  const num = (mm: number): string => String(Number((mm / f).toFixed(digits))).replace('.', ',');
  const size = (w: number, h: number): string => `${num(w)} × ${num(h)} ${cfg.unit}`;
  const errors: FieldErrors = {};
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const info: Report['info'] = [['Página', size(pageW, pageH)]];

  const checkMargins = (area: { w: number; h: number }): void => {
    if (area.w <= 0) errors.marginInner = 'Los márgenes interno y externo ocupan todo el ancho.';
    if (area.h <= 0) errors.marginTop = 'Los márgenes superior e inferior ocupan todo el alto.';
  };

  if (cfg.gridType === 'cuadricula') {
    const g = computeSquareGrid(cfg);
    if (g.valid) {
      info.push(['Celda', size(g.cellW, g.cellH)]);
      info.push(['Celdas', `${Math.max(0, g.vLines.length - 1)} × ${Math.max(0, g.hLines.length - 1)}`]);
    } else {
      checkMargins(g.area);
      if (!errors.marginInner && !errors.marginTop) {
        // Lo único que queda es una celda tan chica que serían miles de líneas.
        const wide = g.area.w / g.cellW >= g.area.h / g.cellH;
        errors[wide ? 'cellWidth' : 'cellHeight'] = 'La celda es demasiado chica para esta página.';
      }
    }
    return { valid: g.valid, errors, info };
  }

  const g = computeGrid(cfg);
  if (g.valid) {
    info.push(['Módulo', size(g.modules[0].w, g.modules[0].h)]);
    info.push(['Grilla', `${cfg.columns} × ${cfg.rows}`]);
  } else {
    checkMargins(g.margin);
    const noCols = g.margin.w > 0 && g.margin.w <= (cfg.columns - 1) * cfg.gutterColumn * f;
    const noRows = g.margin.h > 0 && g.margin.h <= (cfg.rows - 1) * cfg.gutterRow * f;
    if (noCols) errors.gutterColumn = `No entran ${cfg.columns} columnas con este medianil.`;
    if (noRows) errors.gutterRow = `No entran ${cfg.rows} filas con este medianil.`;
    if (!Object.keys(errors).length) errors.columns = 'La retícula no entra en la página.';
  }
  return { valid: g.valid, errors, info };
}

/** `reticula-A4-vertical-12x1`, `cuadricula-800x600px-10x10px`… sin extensión. */
function fileName(cfg: GridConfig): string {
  const u = cfg.unit;
  const page =
    cfg.pageSize === 'Personalizada'
      ? cfg.orientation === 'horizontal'
        ? `${round(cfg.customH)}x${round(cfg.customW)}${u}`
        : `${round(cfg.customW)}x${round(cfg.customH)}${u}`
      : `${cfg.pageSize}-${cfg.orientation}`;
  return safeFileName(
    cfg.gridType === 'modular'
      ? `reticula-${page}-${cfg.columns}x${cfg.rows}`
      : `cuadricula-${page}-${round(cfg.cellWidth)}x${round(cfg.cellHeight)}${u}`,
    'reticula',
  );
}

// --------------------------------------------------------------- vista ----

export function mountReticulas(app: HTMLElement): () => void {
  const config = loadConfig();
  let prevUnit = config.unit;

  const shell = mountShell(app, {
    toolId: 'reticulas',
    actions: [
      { id: 'reset', label: 'Restablecer', icon: 'restart', variant: 'ghost', iconOnly: true, title: 'Volver a los valores iniciales', onClick: reset },
      { id: 'png', label: 'Exportar PNG', icon: 'image', onClick: () => void exportPNG() },
      { id: 'svg', label: 'Exportar SVG', icon: 'download', variant: 'primary', onClick: exportSVG },
    ],
  });

  const canvas = el('div', 'ui-canvas');
  const preview = el('div', 'rt-preview');
  preview.setAttribute('role', 'img');
  const info = el('p', 'ui-hud ui-hud--bottom ui-hud--info');
  canvas.append(preview, info);
  shell.stage.append(canvas);

  // ---- guardado ----
  let saveTimer = 0;
  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      /* sin lugar o sin permiso: se sigue sin guardar */
    }
  }
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 250);
  }
  const flushSave = (): void => {
    if (saveTimer) save();
  };
  window.addEventListener('pagehide', flushSave);

  // ---- render ----
  function render(): void {
    const report = inspect(config);
    preview.innerHTML = buildSVG(config);
    controls.setErrors(report.errors);
    info.replaceChildren(
      ...report.info.map(([name, value]) => {
        const item = el('span', undefined, `${name} `);
        item.append(el('b', undefined, value));
        return item;
      }),
    );
    if (!report.valid) info.append(el('span', 'rt-invalid', 'La retícula no entra en la página'));
    preview.setAttribute(
      'aria-label',
      `Vista previa. ${report.info.map(([n, v]) => `${n} ${v}`).join(', ')}${report.valid ? '' : '. La retícula no entra en la página'}.`,
    );
    for (const id of ['png', 'svg']) shell.action(id).disabled = !report.valid;
  }

  const controls = buildControls(shell.panel, config, (changed) => {
    // Al cambiar de unidad se convierten todas las medidas a la nueva.
    if (changed === 'unit' && config.unit !== prevUnit) {
      const factor = MM_PER_UNIT[prevUnit] / MM_PER_UNIT[config.unit];
      for (const key of MEASURES) config[key] = round(config[key] * factor);
      prevUnit = config.unit;
    }
    // Estas cambian qué campos se ven (o sus valores).
    if (changed === 'unit' || changed === 'pageSize' || changed === 'gridType' || changed === 'gridUseMargins') {
      controls.sync();
    }
    render();
    scheduleSave();
  });
  render();

  function replaceConfig(next: GridConfig): void {
    Object.assign(config, next);
    prevUnit = config.unit;
    controls.sync();
    render();
    save();
  }

  let undoReset: (() => void) | null = null; // cierra el aviso con "Deshacer"
  function reset(): void {
    const before = { ...config };
    replaceConfig(DEFAULT_CONFIG);
    undoReset?.();
    undoReset = toast('Volviste a los valores iniciales.', {
      action: { label: 'Deshacer', onClick: () => replaceConfig(before) },
    });
  }

  // ---- exportación ----
  function exportSVG(): void {
    const svg = buildSVG(config, { absolute: true });
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${fileName(config)}.svg`);
  }

  async function exportPNG(): Promise<void> {
    // En px se rasteriza 1:1 (el tamaño exacto que puso el usuario); en
    // unidades físicas, a 300 DPI.
    const { w, h } = pageDimsMM(config);
    const pxPerMM = config.unit === 'px' ? 1 / MM_PER_UNIT.px : PRINT_DPI / 25.4;
    const name = `${fileName(config)}.png`;
    const url = URL.createObjectURL(new Blob([buildSVG(config, { absolute: true })], { type: 'image/svg+xml' }));
    const btn = shell.action('png');
    btn.disabled = true;
    try {
      const img = await loadImage(url);
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(w * pxPerMM));
      out.height = Math.max(1, Math.round(h * pxPerMM));
      out.getContext('2d')!.drawImage(img, 0, 0, out.width, out.height);
      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('canvas vacío');
      downloadBlob(blob, name);
    } catch {
      void alertDialog({
        title: 'No se pudo generar el PNG',
        text: 'La página puede ser demasiado grande para este navegador. Probá con una más chica o exportá en SVG.',
        danger: true,
      });
    } finally {
      URL.revokeObjectURL(url);
      btn.disabled = !inspect(config).valid;
    }
  }

  return () => {
    flushSave();
    window.removeEventListener('pagehide', flushSave);
    undoReset?.();
    controls.destroy();
    shell.destroy();
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
