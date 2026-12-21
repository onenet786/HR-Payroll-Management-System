import type { CompanyOptions, Employee, PayrollAdjustmentType } from '../types';
import { IMPORTABLE_TYPES, splitCsvLine } from './payrollComponents';

/**
 * Bonus / reward / commission import from Excel (.xlsx) or CSV. The .xlsx reader is built in (a workbook is a ZIP
 * of XML files), so no spreadsheet library is needed: it reads the first worksheet's cell values as text.
 */

const textDecoder = new TextDecoder();

const u16 = (view: DataView, offset: number) => view.getUint16(offset, true);
const u32 = (view: DataView, offset: number) => view.getUint32(offset, true);

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Reads the files of a ZIP archive (stored or deflated entries) as text, by name. */
export async function unzipText(buffer: ArrayBuffer, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (u32(view, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This file is not an Excel workbook (.xlsx). Save it as .xlsx or CSV and try again.');
  const count = u16(view, end + 10);
  let offset = u32(view, end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    if (u32(view, offset) !== 0x02014b50) break;
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const nameLength = u16(view, offset + 28);
    const extraLength = u16(view, offset + 30);
    const commentLength = u16(view, offset + 32);
    const localOffset = u32(view, offset + 42);
    const name = textDecoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if (!wanted(name)) continue;
    const dataStart = localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) files.set(name, textDecoder.decode(raw));
    else if (method === 8) files.set(name, textDecoder.decode(await inflateRaw(raw)));
  }
  return files;
}

const decodeXml = (value: string) => value
  .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
  .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The text of every <t> inside `xml` (rich text is several runs). */
const allText = (xml: string) => Array.from(xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map(match => decodeXml(match[1])).join('');

const columnIndex = (reference: string) => {
  const letters = (reference.match(/^[A-Z]+/i)?.[0] || 'A').toUpperCase();
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
};

/** The first worksheet of an .xlsx file as rows of cell text (empty rows dropped). */
export async function readXlsxRows(buffer: ArrayBuffer): Promise<string[][]> {
  const files = await unzipText(buffer, name => name === 'xl/workbook.xml' || name === 'xl/_rels/workbook.xml.rels'
    || name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  const shared = Array.from((files.get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)).map(match => allText(match[1]));
  // The first sheet in workbook order (its file name need not be sheet1.xml).
  const firstSheetId = files.get('xl/workbook.xml')?.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  const target = firstSheetId && files.get('xl/_rels/workbook.xml.rels')?.match(new RegExp(`<Relationship\\b[^>]*Id="${firstSheetId}"[^>]*Target="([^"]+)"`))?.[1]
    || files.get('xl/_rels/workbook.xml.rels')?.match(new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${firstSheetId}"`))?.[1];
  const sheetName = target ? `xl/${target.replace(/^\/?xl\//, '').replace(/^\//, '')}` : '';
  const sheet = files.get(sheetName) || files.get('xl/worksheets/sheet1.xml')
    || Array.from(files.entries()).find(([name]) => name.startsWith('xl/worksheets/'))?.[1];
  if (!sheet) throw new Error('The workbook has no worksheet.');
  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const cell of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cell[1];
      const body = cell[2] || '';
      const reference = attributes.match(/\br="([A-Z]+)\d+"/i)?.[1];
      const column = reference ? columnIndex(reference) : next;
      const type = attributes.match(/\bt="([^"]+)"/)?.[1];
      const value = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let text = '';
      if (type === 's') text = shared[Number(value)] ?? '';
      else if (type === 'inlineStr') text = allText(body);
      else if (value !== undefined) text = decodeXml(value);
      row[column] = text.trim();
      next = column + 1;
    }
    const filled = Array.from(row, cell => cell ?? '');
    if (filled.some(Boolean)) rows.push(filled);
  }
  return rows;
}

/** CSV text (comma or semicolon separated) as rows of cells. */
export function csvRows(text: string): string[][] {
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    .map(line => splitCsvLine(line, line.includes(';') && !line.includes(',') ? ';' : ','));
}

export interface PayImportRow {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  type: PayrollAdjustmentType;
  amount: number;
  periodMonth: number;
  periodYear: number;
  remarks: string;
  /** Spreadsheet line numbers this row came from (several when duplicates were added together). */
  lines: number[];
}

export interface PayImportResult { rows: PayImportRow[]; errors: string[]; duplicates: string[] }

export const PAY_IMPORT_TEMPLATE = 'Employee Code,Type,Amount,Month,Remarks\r\n1001,Bonus,5000,,Eid bonus\r\n1002,Commission,12500.50,,March sales\r\n1003,Reward,3000,,Best attendance\r\n';

const HEADER_NAMES: Record<string, keyof typeof COLUMN_DEFAULTS> = {
  'employee code': 'code', 'emp code': 'code', code: 'code', 'folio no': 'code', 'folio no.': 'code', folio: 'code', 'employee id': 'code',
  type: 'type', 'pay type': 'type', component: 'type',
  amount: 'amount', 'amount (pkr)': 'amount', pkr: 'amount',
  month: 'month', period: 'month', 'pay month': 'month',
  remarks: 'remarks', reason: 'remarks', remark: 'remarks', note: 'remarks', notes: 'remarks', reference: 'remarks',
};
const COLUMN_DEFAULTS = { code: 0, type: 1, amount: 2, month: 3, remarks: 4 };

const normaliseCode = (code: string) => code.trim().toUpperCase();

/** Reads "2026-03", "03/2026", "3-2026", "Mar 2026", "March-2026" or an Excel date serial; undefined if empty. */
export function parseImportMonth(value: string): { month: number; year: number } | null | undefined {
  const text = String(value || '').trim();
  if (!text) return undefined;
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Number(text) * 86400000);
    return { month: date.getUTCMonth() + 1, year: date.getUTCFullYear() };
  }
  let match = text.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);
  if (match) return valid(Number(match[2]), Number(match[1]));
  match = text.match(/^(?:\d{1,2}[-/.])?(\d{1,2})[-/.](\d{4})$/);
  if (match) return valid(Number(match[1]), Number(match[2]));
  match = text.match(/^([A-Za-z]{3,9})[\s,.-]*(\d{4})$/);
  if (match) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(match[1].slice(0, 3).toLowerCase()) + 1;
    return month ? valid(month, Number(match[2])) : null;
  }
  return null;
  function valid(month: number, year: number) { return month >= 1 && month <= 12 && year >= 2020 && year <= 2100 ? { month, year } : null; }
}

/**
 * Checks imported rows against the employee list and the company's import options. Rows for the same employee, type
 * and month are added together, or reported as duplicates when `payImportRejectDuplicates` is on.
 */
export function parsePayImport(
  rows: string[][],
  employees: Pick<Employee, 'id' | 'employeeCode' | 'fullName' | 'status'>[],
  period: { month: number; year: number },
  options: CompanyOptions = {},
  allowedTypes: PayrollAdjustmentType[] = IMPORTABLE_TYPES,
): PayImportResult {
  const errors: string[] = [];
  const columns = { ...COLUMN_DEFAULTS };
  let start = 0;
  const header = (rows[0] || []).map(cell => String(cell || '').trim().toLowerCase());
  if (header.some(cell => HEADER_NAMES[cell])) {
    start = 1;
    const found: Partial<typeof COLUMN_DEFAULTS> = {};
    header.forEach((cell, index) => { const key = HEADER_NAMES[cell]; if (key && found[key] === undefined) found[key] = index; });
    if (found.code === undefined || found.type === undefined || found.amount === undefined) {
      return { rows: [], errors: ['The first row must name the columns Employee Code, Type and Amount (Month and Remarks are optional).'], duplicates: [] };
    }
    columns.code = found.code; columns.type = found.type; columns.amount = found.amount;
    columns.month = found.month ?? -1; columns.remarks = found.remarks ?? -1;
  }
  const byCode = new Map(employees.filter(item => item.status !== 'Terminated').map(item => [normaliseCode(item.employeeCode || ''), item]));
  const byNumber = new Map<number, typeof employees[number][]>();
  for (const item of byCode.values()) {
    if (/^\d+$/.test(item.employeeCode || '')) byNumber.set(Number(item.employeeCode), [...(byNumber.get(Number(item.employeeCode)) || []), item]);
  }
  const merged = new Map<string, PayImportRow>();
  const duplicates: string[] = [];
  for (let index = start; index < rows.length; index += 1) {
    const cells = rows[index];
    const line = index + 1;
    const code = String(cells[columns.code] ?? '').trim();
    const rawType = String(cells[columns.type] ?? '').trim();
    const rawAmount = String(cells[columns.amount] ?? '').trim();
    if (!code && !rawType && !rawAmount) continue;
    if (!code) { errors.push(`Line ${line}: employee code is missing.`); continue; }
    // Excel drops leading zeros from numbers (0012 -> 12): a digits-only code also matches by value when unique.
    const employee = byCode.get(normaliseCode(code))
      || (/^\d+$/.test(code) && byNumber.get(Number(code))?.length === 1 ? byNumber.get(Number(code))![0] : undefined);
    if (!employee) { errors.push(`Line ${line}: employee code ${code} was not found (or the employee has left).`); continue; }
    const type = allowedTypes.find(item => item.toLowerCase() === rawType.toLowerCase());
    if (!type) { errors.push(`Line ${line}: type "${rawType}" is not allowed (use ${allowedTypes.join(', ')}).`); continue; }
    const amount = Number(rawAmount.replace(/[^0-9.-]/g, ''));
    if (!rawAmount || !Number.isFinite(amount) || amount <= 0) { errors.push(`Line ${line}: amount "${rawAmount}" must be a number greater than zero.`); continue; }
    const monthCell = columns.month >= 0 ? String(cells[columns.month] ?? '') : '';
    const month = parseImportMonth(monthCell);
    if (month === null) { errors.push(`Line ${line}: month "${monthCell}" is not understood (use e.g. 2026-03 or Mar 2026).`); continue; }
    const periodMonth = month?.month ?? period.month;
    const periodYear = month?.year ?? period.year;
    const remarks = columns.remarks >= 0 ? String(cells[columns.remarks] ?? '').trim().slice(0, 300) : '';
    const key = `${employee.id}|${type}|${periodYear}-${periodMonth}`;
    const existing = merged.get(key);
    if (existing) {
      duplicates.push(`Line ${line}: ${employee.employeeCode} ${type} ${periodYear}-${String(periodMonth).padStart(2, '0')} repeats line ${existing.lines[0]}.`);
      existing.amount = Math.round((existing.amount + amount) * 100) / 100;
      existing.lines.push(line);
      if (remarks && !existing.remarks.includes(remarks)) existing.remarks = [existing.remarks, remarks].filter(Boolean).join('; ').slice(0, 300);
      continue;
    }
    merged.set(key, {
      employeeId: employee.id, employeeCode: employee.employeeCode, employeeName: employee.fullName, type,
      amount: Math.round(amount * 100) / 100, periodMonth, periodYear, remarks, lines: [line],
    });
  }
  if (options.payImportRejectDuplicates && duplicates.length) errors.push(...duplicates.map(item => `${item} Duplicate rows are not allowed (Company Options).`));
  if (!merged.size && !errors.length) errors.push('The file has no rows to import.');
  return { rows: Array.from(merged.values()), errors, duplicates };
}

/** Rows from an uploaded .xlsx or .csv file. */
export async function readPayImportFile(file: File): Promise<string[][]> {
  if (/\.xlsx$/i.test(file.name)) return readXlsxRows(await file.arrayBuffer());
  if (/\.xls$/i.test(file.name)) throw new Error('Old .xls files cannot be read. In Excel use File -> Save As -> Excel Workbook (.xlsx) or CSV.');
  return csvRows(await file.text());
}
