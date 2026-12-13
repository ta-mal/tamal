import type { CodePage } from './codepage';

/**
 * What the app must know about one physical printer to print on it: which commands it
 * understands, how many characters fit on its paper and which code page number means what.
 *
 * Printers of different makers disagree on all three, so they are data here and never
 * constants in the encoder. The numbers below were checked on 2026-12-01 against the makers'
 * own published documents:
 *
 * - [EPSON-TRG] Epson, "TM-T88V Technical Reference Guide" (rev. E): printing specifications
 *   (80 mm: 512 dots, 42 characters of font A; 58 mm: 360 dots, 30 characters), the list of
 *   ESC/POS command functions, the buzzer (it sounds with the drawer kick pulse) and the
 *   character code tables (page 0 PC437, 2 PC850, 16 WPC1252, 19 PC858).
 *   https://files.support.epson.com/pdf/pos/bulk/tmt88v_trg_reve.pdf
 * - [STAR-ESCPOS] Star Micronics, "Line Thermal Printer ESC/POS Mode Command Specifications",
 *   rev. 2.52: Star's own description of the ESC/POS commands. ESC t (0 PC437, 2 PC850,
 *   16 WPC1252, 19 PC858), ESC p, GS V, GS r, DLE EOT and appendix 2 (status).
 *   https://starmicronics.com/support/Mannualfolder/escpos_cm_en.pdf
 * - [STAR-LINE] Star Micronics, "STAR Line Mode Command Specifications", rev. 1.80:
 *   ESC GS t (1 PC437, 4 PC858, 32 Windows-1252; there is no PC850), ESC i, ESC d, BEL,
 *   ESC GS BEL, ESC ACK SOH, ESC GS ETX and appendix 2 (status).
 *   https://starmicronics.com/support/Mannualfolder/starline_cm_en.pdf
 * - [EPSON-REF] Epson, "ESC/POS Command Reference": the canonical description of each
 *   command, at https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/ (one page per
 *   command: esc_lt.html, gs_cv.html, dle_eot.html...). The site refused to be read by a
 *   program on the day, so each ESC/POS command here was checked against [STAR-ESCPOS]
 *   instead, page by page. Read it against Epson's own pages before trusting a detail that
 *   only an Epson printer has.
 *
 * The generic profile is the Epson command set as the low-cost 58 and 80 mm printers copy
 * it. Two things in it come from those printers' own manuals and not from Epson or Star, and
 * are marked UNVERIFIED where they are used: the built-in beeper (`ESC B n t`) and the need to
 * leave the Chinese character mode (`FS .`) before accents print.
 */

/** The command set a printer speaks. */
export type Dialect = 'escpos' | 'star';

export type PrinterModel = 'epson' | 'star-escpos' | 'star-line' | 'generic';

/** The roll: 80 mm (72 mm printed) or 58 mm (48 mm printed). */
export type PaperWidth = 80 | 58;

export type CutMode = 'partial' | 'full' | 'none';

/** none: no beeper. builtin: the printer's own. drawer-port: a buzzer plugged where a drawer goes. */
export type Beeper = 'none' | 'builtin' | 'drawer-port';

interface ModelDefinition {
  dialect: Dialect;
  /** The number that selects each code page on this family. A page left out does not exist there. */
  codePageIds: Readonly<Partial<Record<Exclude<CodePage, 'ascii'>, number>>>;
  defaultCodePage: CodePage;
  /** Characters of the standard font per line, for each paper, most likely first. */
  columns: Readonly<Record<PaperWidth, readonly number[]>>;
  /** Send `FS .` first: leave the two-byte (Chinese) character mode some printers start in. */
  cancelKanji: boolean;
  /** How this family's own beeper is rung. */
  builtinBeeper: 'drawer-pulse' | 'esc-b' | 'star-buzzer';
}

export const PRINTER_MODELS: Readonly<Record<PrinterModel, ModelDefinition>> = {
  // Epson TM series. 42 columns first: a TM-T88 prints 42 on 80 mm paper and would break a
  // 48-character line in two, while a TM-T20 (48) only shows a margin at 42. [EPSON-TRG]
  epson: {
    dialect: 'escpos',
    codePageIds: { cp437: 0, cp850: 2, cp1252: 16, cp858: 19 },
    defaultCodePage: 'cp850',
    columns: { 80: [42, 48], 58: [30, 32] },
    cancelKanji: false,
    builtinBeeper: 'drawer-pulse',
  },
  // A Star printer switched to its ESC/POS emulation (TSP650II, TSP700II, mC-Print...).
  // [STAR-ESCPOS]
  'star-escpos': {
    dialect: 'escpos',
    codePageIds: { cp437: 0, cp850: 2, cp1252: 16, cp858: 19 },
    defaultCodePage: 'cp850',
    columns: { 80: [48, 42], 58: [32, 30] },
    cancelKanji: false,
    builtinBeeper: 'star-buzzer',
  },
  // A Star printer in its own mode (Star Line Mode, which StarPRNT extends). [STAR-LINE]
  'star-line': {
    dialect: 'star',
    codePageIds: { cp437: 1, cp858: 4, cp1252: 32 },
    defaultCodePage: 'cp858',
    columns: { 80: [48, 42], 58: [32, 30] },
    cancelKanji: false,
    builtinBeeper: 'star-buzzer',
  },
  // Everything else that says "ESC/POS compatible" on the box.
  generic: {
    dialect: 'escpos',
    codePageIds: { cp437: 0, cp850: 2, cp1252: 16, cp858: 19 },
    defaultCodePage: 'cp850',
    columns: { 80: [48, 42], 58: [32, 30] },
    cancelKanji: true,
    builtinBeeper: 'esc-b',
  },
};

/** What a person chooses for a printer. Everything but the first two has a default. */
export interface PrinterSettings {
  model: PrinterModel;
  paper: PaperWidth;
  /** Characters per line. Default: the model's first choice for the paper. */
  columns?: number;
  /** Default: the model's (PC850, or PC858 on a Star in its own mode). */
  codePage?: CodePage;
  /** Default: partial, which leaves one point attached so a ticket does not fall on the floor. */
  cut?: CutMode;
  /** The pin of the drawer connector the cash drawer hangs from. Default 2. */
  drawerPin?: 2 | 5;
  beeper?: Beeper;
}

/** Everything the encoder needs, with every default resolved. */
export interface PrinterProfile {
  model: PrinterModel;
  dialect: Dialect;
  paper: PaperWidth;
  columns: number;
  codePage: CodePage;
  /** Null when no code page command is sent: plain ASCII needs none. */
  codePageId: number | null;
  cancelKanji: boolean;
  cut: CutMode;
  drawerPin: 2 | 5;
  /** How to ring, already resolved for this model. */
  beep: 'none' | 'drawer-pulse' | 'esc-b' | 'star-buzzer';
}

/** The code pages a model can print, best for Spanish first. `ascii` always works. */
export function codePagesOf(model: PrinterModel): CodePage[] {
  const ids = PRINTER_MODELS[model].codePageIds;
  const order: CodePage[] = ['cp850', 'cp858', 'cp1252', 'cp437'];
  return [...order.filter((page) => page !== 'ascii' && ids[page] !== undefined), 'ascii'];
}

export function columnChoices(model: PrinterModel, paper: PaperWidth): readonly number[] {
  return PRINTER_MODELS[model].columns[paper];
}

/** Fills in every default. A value the model cannot do falls back to the model's own. */
export function resolveProfile(settings: PrinterSettings): PrinterProfile {
  const model = PRINTER_MODELS[settings.model];
  const choices = model.columns[settings.paper];
  const columns =
    settings.columns !== undefined && choices.includes(settings.columns)
      ? settings.columns
      : (choices[0] ?? 32);
  const wanted = settings.codePage ?? model.defaultCodePage;
  const codePage = codePagesOf(settings.model).includes(wanted) ? wanted : model.defaultCodePage;
  const beeper = settings.beeper ?? 'none';
  return {
    model: settings.model,
    dialect: model.dialect,
    paper: settings.paper,
    columns,
    codePage,
    codePageId: codePage === 'ascii' ? null : (model.codePageIds[codePage] ?? null),
    cancelKanji: model.cancelKanji,
    cut: settings.cut ?? 'partial',
    drawerPin: settings.drawerPin ?? 2,
    beep:
      beeper === 'none' ? 'none' : beeper === 'drawer-port' ? 'drawer-pulse' : model.builtinBeeper,
  };
}

/** A profile for a preview with no printer behind it: every Spanish letter, the usual width. */
export function previewProfile(paper: PaperWidth): PrinterProfile {
  return resolveProfile({ model: 'generic', paper });
}
