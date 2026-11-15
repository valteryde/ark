# Spreadsheet: backend-driven CRUD surface

## Why this exists

Ark’s spreadsheet is meant to sit **on top of any REST (or RPC) API**. The backend owns the data model, validation, and authorization; the frontend is a **generic grid** that renders whatever shape the API describes. A backend developer should be able to ship CRUD flows **without writing custom frontend code**: they expose configuration + HTTP endpoints, and the grid loads, edits, and saves through a thin adapter.

This document is the contract that both sides should align on.

## Architecture

1. **`SpreadsheetConfig`** — Declares columns (id, header, width, optional `readOnly` for system/computed columns shown darker and non-editable), optional **value typing** (`valueType`, `selectOptions`, `allowEmpty`), row count, default row height, which **UI capabilities** the backend says are available (toolbar, future actions), optional **`cellOverflow`** (`'spill'` default: long text paints across empty columns; `'clip'` keeps the ellipsis-in-its-own-box behaviour), and optional **`showValueBar`** (`false` hides the value bar above the grid; default shown), and optional **`growRowCountForPaste`** — when a paste would extend past the last row, the host can remount with a larger **`rowCount`** and replay the paste (partner shell uses this). **Ghost rows** (`ghostRowCount`): extra blank rows below the data area; selection and editing never move into them. **Ghost columns** (default on): the client adds non-data columns to the right until the grid fills the sheet viewport width (`ResizeObserver`); they are lighter than ghost rows, do not take focus, and are excluded from copy/paste, row selection width, and collab cell indices. Disable with `enableGhostColumns: false`, or tune `ghostColumnWidthPx` / `maxGhostColumns`. Embedders should call **`mountHandle.disconnectLayout?.()`** before removing the sheet container so the viewport observer is released.
2. **`SpreadsheetDataStore`** — Synchronous `get` / `set` per `(row, col)` plus optional **`getCellStyle(row, col)`** returning inline CSS as kebab-case keys (e.g. `{ "background-color": "#f5f5f5", "color": "#111827" }`) applied to the cell shell. **`mergeCellStyle`** patches those keys; **`setCellStyle`** replaces the whole map. The bundled Ark server persists them (see **[PARTNER_API.md](PARTNER_API.md)** — `cellStyles`). The default **`createInMemoryDataStore(initial)`** accepts either a plain `string | number` or `{ value, style? }` per `"row:col"` key for demos and tests. For **undo/redo**, the in-memory store also implements **`hasCell`**, **`getStoredCell`**, and **`replaceCell(row, col, cell | null)`** (`null` removes the key). Custom adapters that omit these methods get **`historyEnabled: false`** on the mount handle; undo/redo shortcuts and toolbar actions stay inert. Declarations are allowlisted (color, background, font, alignment, borders, wrap); anything else is dropped before it is stored or painted.
3. **Select column chips** — For `valueType: 'select'`, each **`selectOptions`** entry can include optional **`color`**, **`backgroundColor`**, and **`icon`** (Phosphor icon name). The UI renders a small chip when any of these are present; see **[PARTNER_API.md](PARTNER_API.md)**.
4. **`enabledUiCapabilities`** — Optional set of toolbar/feature flags (undo, bold, fill, …). The shell hides or disables controls based on this; it is the **documented contract** for API payloads.

### Naming: `mergeCellStyle` vs merged cells

The data store’s **`mergeCellStyle`** (and the mount handle’s **`mergeCellStyleOnSelection`**) means **merge CSS property patches** onto a cell (bold, background, borders). Spanning merges are a separate list, **`cellSpans`**, described under **Merged cells**. The toolbar capability is **`merge-cells`**.

### Toolbar behavior (v1)

- **Zoom** — The toolbar zoom control is interactive (50%–200%); it drives the mount handle’s `setZoom`/`getZoom`/`subscribeZoomChange` and scales the grid content only (popovers stay 1:1).
- **`functions`** — If listed in `enabledUiCapabilities`, the toolbar may show a **disabled** control (not implemented yet).
- **`align`** — Left / center / right write `justify-content` on the selected cells (`undefined` clears back to the column default; numbers right-align by default).
- **`wrap-text`** — Toggles `white-space: pre-wrap` on the selection (one undo step). Wrapped text is only painted while it still fits the row height; see **Text overflow and wrap**.
- **`link`** — Uses a browser **`prompt`** for URL entry; clearing the URL toggles underline styling. Document if you expose this capability to end users.
- **`comment`** — Requires `comment` in `enabledUiCapabilities` **and** a history-capable store (`getStoredCell` / `replaceCell`) for the comment UI to be active.

The demo app shell (tabs, header) is **not** part of the spreadsheet package; only the grid and toolbar are driven by config.

### Column value types (`valueType`)

- **`text`** (default) — Free text; commit stores the string as entered (no extra validation in v1).
- **`number`** — Commit accepts a trimmed string that parses to a finite number; empty string is allowed; invalid input is rejected and the editor reverts to the last stored value. Number cells are **right-aligned by default** (an explicit toolbar alignment overrides this per cell). A rejected commit shows a brief inline hint near the cell.
- **`select`** — Constrained to **`selectOptions`**: each entry is `{ "value": string, "label"?: string, "color"?: string, "backgroundColor"?: string, "icon"?: string }` (see PARTNER_API for chip fields). The store always holds the canonical **`value`**. The cell editor is still a text field; a **suggestion list** filters options as the user types (prefix then substring, case-insensitive). Editable select cells show a **dropdown caret** on hover/active; clicking it opens the full list. **Alt+ArrowDown** opens the full list. With the list open, **ArrowUp/ArrowDown** move the highlight, **Enter** applies the highlight (or commits the typed value if none), **Tab** applies the highlight or the first match, **Escape** closes the list. On commit, paste, or grid paste, a cell is accepted if it **exactly** matches an option’s **`value`**, or if it case-insensitively matches that option’s display string (`label`, or `value` when `label` is absent); otherwise the input is rejected and the editor reverts. **Copy** (cell, range, or copy row) puts the **display** string on the clipboard for select cells. If **`allowEmpty`** is `false`, an empty cell commits as the first option’s value (default `allowEmpty` is true).
- **`link`** — The cell value is a URL, drawn as an icon with text beside it (no in-cell editor). The text is column **`label`**, or the column **`header`** when **`label`** is omitted. A blank header and label leave an icon-only button. Click the button, or press **Enter** on the cell, to open it. The default icon is Phosphor **`arrow-square-out`** (open in a new tab). Set column **`icon`** to another Phosphor regular name to replace it. **`openInNewTab`** defaults to **`true`**; set **`false`** to stay in the same tab. Allowed values are **`http:`**, **`https:`**, **`mailto:`**, or a same-origin path starting with **`/`**. Empty or unsafe values show no button. Typing, paste, and Delete skip these cells; the partner supplies the URL. Copy and Find use the URL string. A link column is not the record-id column unless you also set **`readOnly`**.

Chip styling uses the canonical **`value`** to find the option; **`label`** is for display text when set.

## Data flow (REST mental model)

- **Read**: `GET /sheets/:id` or `GET /rows?offset=&limit=` → map response rows into `data.set(row, col, value)` (or a store that delegates to cached API state).
- **Write**: On cell commit (`persist`), `data.set` → your adapter calls `PATCH` with `{ fieldId, rowId, value }` derived from column `id` and row identity (you may add a parallel `rowIdByIndex` map from the API).
- **Schema**: Column `id` should match API field names so the adapter stays dumb.

## Security note

Rich cell HTML for select chips is built from **sanitized** `color` / `backgroundColor` strings, a restricted **`icon`** name, and **escaped** labels. Link-column buttons use the same icon sanitizer and only **`http:`**, **`https:`**, **`mailto:`**, or same-origin **`/`** paths. Do not pipe arbitrary server HTML into cells without a separate, explicit escape hatch and sanitization policy.

## Merged cells

A merge is a rectangle stored beside the cells, not a new kind of value. The list is **`cellSpans`**: each entry is `{ row, col, rowSpan, colSpan }` with 1-based indexes. **`row` / `col`** is the anchor (top-left). The anchor’s value, style, and comment are what the rectangle shows. Every other coordinate in the rectangle is empty. Creating a merge keeps the anchor and clears the rest, including their styles and comments.

The grid is not an HTML table. A merge that stays on one row is the anchor cell drawn wider. A merge that crosses rows grows that cell out of its row and stacks the row above the cells it covers. Covered cells stay in the model so addresses do not shift, and they are left out of hit testing, copy, paste, and find.

Selection, typing, and formatting land on the anchor. Arrow keys, Tab, and Enter step off the rectangle instead of stopping on a covered coordinate. A range that touches a merge grows to include the whole rectangle. Paste writes the anchor when the paste cell is the anchor and skips covered coordinates, so a block paste does not split the merge. Copy still writes TSV values (the anchor value and empty covered cells); it does not put the rectangle on the clipboard.

The toolbar shows **Merge cells** and **Unmerge cells** when **`merge-cells`** is in **`enabledUiCapabilities`** (included when the payload omits the list). Merge needs two or more editable cells in a rectangle. Read-only columns, hidden columns, and link columns cannot be part of a merge. Unmerge removes every span the selection touches and leaves the anchor value where it is. Both actions are one undo step, together with the cells the merge cleared.

Deleting a row clears that row and does not shift later rows. Any span that included the row is removed. The anchor value remains if it sat on a different row.

Stores that implement **`getCellSpans` / `setCellSpans`** (the in-memory store and the partner store) can merge. The bundled server persists the list on the sheet. See **[PARTNER_API.md](PARTNER_API.md)**.

## Floating images

Pictures are a list on the sheet, **`floatingImages`**, not a cell value. Each one is `{ id, x, y, width, height, src }`. **`x`** and **`y`** are pixels from the top-left of cell A1: below the column headers and to the right of the row-number gutter. They scroll and zoom with the grid and stay where you dropped them when a column is resized.

The toolbar button **Insert image** (capability **`insert-image`**, included when the payload omits the list) reads a PNG, JPEG, or GIF. The longer side starts at most 240px, at the current scroll position. Drag the picture to move it. The corner handles resize it; Shift keeps the aspect ratio. Click selects it and brings it to the front. Delete or Backspace removes the selection when a cell is not being edited. Escape clears the selection. A sheet holds at most 20 images, each under about 1.5 MB.

One gesture is one undo step. Undo and redo are saved with the sheet. A move sends the new box only; the file bytes stay on the server until the picture is new or restored. See **[PARTNER_API.md](PARTNER_API.md)**.

## Text overflow and wrap

Long values are handled in three layers, in this order.

1. **Value bar** (unless `showValueBar: false`) — a single-line `<input>` above the grid showing the active cell. It is a real text field, so the caret can be clicked mid-string and text selected. It mirrors the in-cell editor: typing in the cell shows here, and typing here is committed by the ordinary commit paths (Enter, Tab, blur, moving the selection, toolbar actions, undo, copy/paste). Enter commits and moves down (Shift+Enter up, Tab right, Shift+Tab left, Escape reverts); a value the column rejects (non-numeric, unknown select option) is not written — the bar shows the reason (`Enter a number`, `Pick a value from the list`) and the selection stays put. Read-only, link, and padding cells render the value without allowing edits. `getActiveCellAddress()` returns the current coordinate (`A1`, or `A1:C3` for a range) and `focusValueBar()` moves keyboard focus into it.
2. **Spill across empty columns** (default, `cellOverflow: 'spill'`) — text wider than its box paints across the columns to its right **while those are empty**: no value, no style declarations, no comment, and not part of a merge. Anything stored in the neighbour, including a fill colour alone, stops the spill, and the text then ellipsizes at that boundary instead of at the cell edge. Hidden columns are skipped (they occupy no width) and ghost padding columns are usable space. Right-aligned cells (numbers, or an explicit `justify-content: flex-end`) spill to the **left**; centered cells need room on both sides. Link columns never spill (they are icon buttons). The allowance is computed from the model (`cell-overflow.ts`) — widths, blockers, alignment — so a cell whose text already fits paints nothing extra, and no per-cell DOM measurement is needed. Set `cellOverflow: 'clip'` (config, or the partner payload) to keep the old clipped look.
3. **Wrap** (`white-space: pre-wrap` on the cell, from the **Wrap text** toolbar button or a partner `cellStyles` entry) — wraps inside the cell's own width and takes vertical precedence over spill. Wrapping is only kept while the wrapped lines still fit the row's height, or the full height of a merged rectangle; when they do not, JS marks the cell (`sheet-cell--wrap-nofit`) and the cell falls back to a single line that spills or ellipsizes. That measurement runs in a coalesced microtask after values, styles, column widths, merges, zoom, and font loading change the layout. Row heights are still fixed (`defaultRowHeightPx`); taller rows and resizable row heights remain on the roadmap, and merged rectangles are today's way to give a value vertical room.

The hover truncation tooltip is unchanged: it appears only while the text is genuinely still clipped after spill/wrap. Column autofit (double-click a resize grip) ignores spill and fits the column to its own content.


## Keyboard / selection

The grid models two modes per cell, mirroring Google Sheets / Excel:

- **Navigation mode** is the default after any movement (arrow keys, click, Tab/Enter, Home/End, Page Up/Down). The active cell renders its formatted display (select chips, number formatting, styling), keyboard focus is on the viewport, and there is no caret. Copy (**Cmd/Ctrl+C**), paste (**Cmd/Ctrl+V**), and range selection (drag, Shift+Click, Shift+Arrow, Cmd/Ctrl+A) operate on the grid rather than on a focused text field.
- **Selection outline** — A multi-cell selection draws a solid accent border around the whole range; the active cell keeps a 2px inset border.
- **Truncation tooltip** — Hovering a cell whose text is clipped shows the full value as a native tooltip (the plain display text, matching Find). Spill and the value bar are the primary affordances; the tooltip is the last one.
- **Copy marquee** — After **Copy** or **Cut** (including **Copy row** from the context menu), a dashed animated outline marks the source range until you **paste**, press **Escape**, or copy/cut again. Selection can move independently while the marquee stays visible.
- **Edit mode** swaps the active cell to its `<input>` and gives it focus. Enter it with **F2**, **double-click**, or by typing a printable character (the character replaces the current value as the seed). **Backspace** with no range, on a populated cell, clears the cell and stays in navigation. **Escape** reverts a pending edit and returns to navigation; **Tab** / **Enter** commit the edit and move (Enter returns to the Tab-anchor column on the next row). Plain **Arrow** keys (no modifiers) also commit and move to the adjacent cell — they do not move the text caret within the input. **Blur** (clicking outside the editor, including the value bar) commits and leaves the selection where it is. An arrow or Enter that cannot move, because the cell is already at the edge of the sheet, still commits. Hiding or reloading the page commits an open edit. The suggestion list and comment popovers can take focus without committing.
- **Select columns**: from navigation, **Alt+ArrowDown** opens the full options list (entering edit mode); from edit, the same shortcut and the typed-prefix suggestion list behave as before.

## Undo / redo

- **Gestures**: Each committed cell edit, range clear (**Backspace** with a multi-cell selection), formatting change (toolbar applying CSS via `mergeCellStyle`), and merge or unmerge is one undo step. Fill color drags in the native picker are **batched** into one step per pick session.
- **Keyboard**: **Cmd+Z** / **Ctrl+Z** undo; **Cmd+Shift+Z** / **Ctrl+Shift+Z** redo; **Ctrl+Y** redo (Windows-style).
- **Handle**: `SpreadsheetMountHandle` exposes **`undo()`**, **`redo()`**, **`canUndo()`**, **`canRedo()`**, **`subscribeHistoryChange`**, **`runHistoryBatch`**, **`beginHistoryBatch`**, **`endHistoryBatch`**, **`historyEnabled`**, **`applyExternalValue`** (collab), **`replayClipboardPaste`** (same paste pipeline as native paste, for host-driven replay after row growth), and collab/persist helpers documented in TypeScript.

## Find in sheet

- **Behavior**: Search scans **data cells only** (`rowCount` × column count; not ghost rows/columns). Matching is **case-insensitive substring** on plain text as the user sees it: **select** columns use the same display string as the grid (**label** when present); **link** columns use the URL; **number** and **text** use trimmed string forms.
- **Navigation**: **Next** starts at the cell **after** the current selection in row-major order and **wraps**. **Previous** scans backward with wrap.
- **Bundled Ark app**: Header **Find in sheet** field, **Enter** = next match, **Shift+Enter** = previous, **Cmd+F** / **Ctrl+F** focuses the field. Browser page find is not used for cell values.
- **Embeds**: Use **`findInSheet({ query, forward })`** on the mount handle to drive your own UI; it returns whether a match was found and moves the selection + scrolls the match into view.

## Export PDF

The bundled app shows an **Export PDF** button in the header. It is on when the sheet payload omits **`pdfExport`**. Set **`pdfExport`** to **`false`** to hide the button; the browser download route then returns **403**. The partner route `GET /api/partner/sheets/{path}/pdf` still returns the file. See **[PARTNER_API.md](PARTNER_API.md)** for the PDF contents and cell styles it paints.

The button always exports what the sheet shows: headers and every visible column and row. A partner integration can leave the header row out, or drop the columns and rows that hold no value and no style, with the query flags on that route.

A sheet taller than one page is packed into pages by row height, so the header row prints once at the top of each page and never twice on the same page. A merge that reaches the page edge is cut there: its fill and border keep running on the next page, and the merged text prints on the page where the merge starts.

## Zoom

- **Handle**: `getZoom()`, `setZoom(factor)` (clamped 0.5–2, returns the applied value), and `subscribeZoomChange(cb)`. Zoom scales the grid content only; overlays/popovers stay 1:1. The bundled toolbar renders a zoom dropdown wired to these.

## Accessibility

- The viewport is `role="grid"` with `aria-rowcount`/`aria-colcount`; rows are `role="row"` with `aria-rowindex`, headers `role="columnheader"`, and cells `role="gridcell"` with `aria-rowindex`/`aria-colindex` (header row is index 1, data rows start at 2). The active cell carries `aria-selected`. A visually-hidden polite live region announces the active cell (`<header>, row <n>: <value|empty>`) as the selection moves via keyboard.

## Column sizing

- When **`columnWidthPersistenceKey`** is set, header resize grips are shown. **Drag** to resize; **double-click** a grip to **autofit** the column to its widest header/cell content. Widths are validated, clamped (48–800px), and persisted to `sessionStorage`.

## Hidden columns

- **`hidden: true`** on a column (partner/template payload) keeps the column in the data model but **omits it from the grid** — no header, no cells, zero layout width. **`hidden` implies `readOnly`**. Row objects still supply values keyed by the column `id`; the first read-only column (including hidden) still drives **`recordId`** on collab/notify events. Keyboard navigation, selection, and clipboard copy skip hidden columns. This is distinct from **ghost columns** (client-only padding columns with no backing data).

## API entrypoints (TypeScript)

- `mountSpreadsheet(container, config)` — Build the grid once; returns a **`SpreadsheetMountHandle`** (apply CSS patches on selection, subscribe to selection changes, undo/redo when the store supports it) for `mountFormattingToolbar(toolbarEl, handle, resolveEnabledUiCapabilities(config.enabledUiCapabilities))`.
- `mountFormattingToolbar` — Renders toolbar controls from **`enabledUiCapabilities`**; styling actions call **`mergeCellStyle`** on the store (in-memory preset implements it).
- `createInMemoryDataStore(initial?, cellSpans?)` — In-memory `row:col` map for prototyping. The optional second argument seeds `cellSpans`.
- Presets (e.g. `createRoadmapPreset()`) — Example configs only; production should build config from JSON your API returns.

## Example API payload (schema only)

Your backend can return JSON that maps almost 1:1 to `SpreadsheetConfig` (minus `data`, which you implement client-side):

```json
{
  "rowCount": 100,
  "defaultRowHeightPx": 28,
  "cellOverflow": "spill",
  "enabledUiCapabilities": ["undo", "redo", "functions", "wrap-text"],
  "columns": [
    { "id": "title", "header": "TASK NAME", "widthPx": 240 },
    {
      "id": "priority",
      "header": "PRIORITY",
      "widthPx": 108,
      "valueType": "select",
      "selectOptions": [
        {
          "value": "HIGH",
          "backgroundColor": "#d8f3dc",
          "color": "#1b4332",
          "icon": "arrow-up"
        }
      ]
    },
    {
      "id": "status",
      "header": "STATUS",
      "widthPx": 128,
      "valueType": "select",
      "selectOptions": [
        {
          "value": "In Progress",
          "backgroundColor": "#dbeafe",
          "color": "#1d4ed8",
          "icon": "circle-notch"
        },
        { "value": "Not Started" },
        { "value": "Completed" }
      ]
    }
  ]
}
```

Load row values with `GET`, fill a `SpreadsheetDataStore` implementation, then `mountSpreadsheet(el, { ...schemaFromApi, data: myStore })`.

The bundled Ark app uses the HTTP + WebSocket contract in **[PARTNER_API.md](PARTNER_API.md)** (one sheet per URL, payloads with `rows`, collab events).

## Evolution

Planned directions that fit Ark’s **backend-driven CRUD** model (no in-grid formulas):

1. **Insert/delete rows & columns** — reshape the grid with partner tunnel events (today: clear/delete row only).
2. **Fill handle / copy-down** — drag to repeat values or simple patterns (not formula propagation).
3. **Display formats** — currency, percent, date/time formatting on `number` / new column types while the API stores canonical values (numbers are right-aligned today).
4. **Freeze panes** — keep header row (and optional columns) visible while scrolling.
5. **Row height resize** — user-resizable row heights (spill, wrap with an overflow fallback, column autofit, value bar, and truncation tooltips are done; see **Text overflow and wrap**).
6. **Sort & filter views** — UI sends view/query to the backend; server returns filtered row sets.
8. **Formatting persistence** — optional partner sync for `mergeCellStyle` (values and row delete are tunneled today).
9. **Multi-sheet workbook** — multiple tabs in one URL via nested `sheets[]` (partner mode is one sheet per path today).
10. **Stable row identity** — `rowId` in config so insert/delete/reorder do not rely on fragile row indices.

Also on the technical side: async data store (`Promise` get/set) and partial virtualization for large grids; server-sent `enabledUiCapabilities` alongside column definitions.
