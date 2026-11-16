import { sanitizeCellStyle } from './cell-style.ts';
import { formatCellHtml } from './cell-display.ts';
import type { SpreadsheetColumn } from './types.ts';

/**
 * The sheet's single in-cell editor, when it currently lives in this cell.
 * `mountSpreadsheet` keeps one `<input>` and moves it onto the active editable cell.
 */
export function getCellEditor(cell: HTMLElement): HTMLInputElement | null {
  return cell.querySelector<HTMLInputElement>('.sheet-cell-input');
}

/** Render a cell's display content (select chips, escaped text) from its raw value. */
export function applyCellDisplay(
  content: HTMLDivElement,
  column: SpreadsheetColumn | undefined,
  value: string,
): void {
  content.innerHTML = formatCellHtml(column, value);
}

/** Attribute tracking which inline CSS keys were applied by {@link applyCellInlineStyleRecord}. */
const SHEET_STYLE_PROPS_ATTR = 'data-sheet-style-props';

/** Apply kebab-case CSS declarations; clears previously applied keys tracked on the element. */
export function applyCellInlineStyleRecord(
  el: HTMLDivElement,
  style: Record<string, string> | undefined,
): void {
  const prev = el.getAttribute(SHEET_STYLE_PROPS_ATTR)?.split(',').filter(Boolean) ?? [];
  for (const prop of prev) {
    el.style.removeProperty(prop);
  }
  const safe = sanitizeCellStyle(style);
  if (!safe) {
    el.removeAttribute(SHEET_STYLE_PROPS_ATTR);
    return;
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(safe)) {
    const name = k.trim();
    if (!name || v === undefined || v === '') continue;
    el.style.setProperty(name, v);
    keys.push(name);
  }
  if (keys.length === 0) {
    el.removeAttribute(SHEET_STYLE_PROPS_ATTR);
    return;
  }
  el.setAttribute(SHEET_STYLE_PROPS_ATTR, keys.join(','));
}
