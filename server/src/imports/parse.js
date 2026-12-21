// Turns an uploaded HR file into a header row and text cells. Every cell becomes text, so the
// rest of the import never sees Excel numbers or dates.
import { parse } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import { HttpError } from '../http.js';

export const MAX_IMPORT_ROWS = 20000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

function cellToText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

function decodeText(buffer) {
  // Excel's "Unicode text" export is UTF-16LE with a byte-order mark.
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  return buffer.toString('utf8');
}

async function readRows(buffer, fileName) {
  const lower = fileName.toLowerCase();
  try {
    if (lower.endsWith('.csv')) {
      return parse(decodeText(buffer), {
        bom: true,
        relax_column_count: true,
        relax_quotes: true,
        skip_empty_lines: false,
      });
    }
    if (lower.endsWith('.xlsx')) return await readSheet(buffer);
  } catch {
    throw new HttpError(
      400,
      'The file could not be read. Check that it is a valid .xlsx or .csv file.',
    );
  }
  throw new HttpError(400, 'Upload an .xlsx or .csv file. Save older .xls files as .xlsx first.');
}

function uniqueHeaders(cells) {
  const seen = new Map();
  return cells.map((cell, index) => {
    const base = cell || `Column ${index + 1}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

/**
 * @returns {Promise<{ headers: string[], rows: string[][], rowNumbers: number[] }>}
 *   rowNumbers holds each data row's line number in the original file, for error reports.
 */
export async function parseSpreadsheet(buffer, fileName) {
  const raw = (await readRows(buffer, fileName)).map((row) => row.map(cellToText));
  const numbered = raw
    .map((cells, index) => ({ cells, line: index + 1 }))
    .filter(({ cells }) => cells.some((cell) => cell !== ''));
  if (numbered.length < 2)
    throw new HttpError(400, 'The file needs a header row and at least one data row.');

  const [header, ...data] = numbered;
  if (data.length > MAX_IMPORT_ROWS)
    throw new HttpError(400, `The file has ${data.length} rows; the limit is ${MAX_IMPORT_ROWS}.`);
  const headers = uniqueHeaders(header.cells);
  return {
    headers,
    rows: data.map(({ cells }) => headers.map((_, column) => cells[column] ?? '')),
    rowNumbers: data.map(({ line }) => line),
  };
}
