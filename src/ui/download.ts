/** Descarga un Blob con el nombre dado. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = filename;
  a.href = url;
  a.click();
  // Con demora: Safari cancela la descarga si la URL se libera en el acto.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Convierte un texto cualquiera en un nombre de archivo sin sorpresas
 *  (sin barras, espacios ni acentos). No incluye la extensión. */
export function safeFileName(text: string, fallback = 'archivo'): string {
  const s = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return s || fallback;
}
