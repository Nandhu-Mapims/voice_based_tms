// Report exports as CSV or XLSX. Columns hold workload and service data only: no issue text,
// messages, requester, phone numbers, passwords or audio. Restricted tickets appear only in the
// exports of their own department's heads (the report scope decides, see query.js).
import writeXlsxFile from 'write-excel-file/node';

/** [header, value(row), type] */
export const TICKET_COLUMNS = [
  ['Ticket', (r) => r.number],
  ['Opened', (r) => r.createdAt, Date],
  ['Department', (r) => r.department],
  ['Category', (r) => r.category],
  ['Priority', (r) => r.priority],
  ['Status', (r) => r.status],
  ['Source', (r) => r.source],
  ['Location', (r) => r.location],
  ['Owner (HoD)', (r) => r.owner],
  ['Delegated to', (r) => r.assignee],
  ['Routing', (r) => r.routing],
  ['Routing overridden', (r) => (r.overridden ? 'Yes' : 'No')],
  ['Response due', (r) => r.responseDueAt, Date],
  ['First response', (r) => r.firstResponseAt, Date],
  ['Response target missed', (r) => (r.responseMissed ? 'Yes' : 'No')],
  ['Resolution due', (r) => r.resolutionDueAt, Date],
  ['Resolved', (r) => r.resolvedAt, Date],
  ['Resolution target missed', (r) => (r.resolutionMissed ? 'Yes' : 'No')],
  ['Closed', (r) => r.closedAt, Date],
  ['Times reopened', (r) => r.reopenCount, Number],
  ['Transferred', (r) => (r.transferred ? 'Yes' : 'No')],
];

// A cell starting with one of these could run as a formula when the CSV is opened in a
// spreadsheet; a leading apostrophe keeps it as text.
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value) {
  if (value == null) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV text with a byte-order mark, so Excel reads Tamil and other non-ASCII text correctly. */
export function toCsv(columns, rows) {
  const lines = [
    columns.map(([header]) => csvCell(header)).join(','),
    ...rows.map((row) => columns.map(([, get]) => csvCell(get(row))).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export async function toXlsx(columns, rows, sheet = 'Tickets') {
  const data = [
    columns.map(([header]) => ({ value: header, fontWeight: 'bold' })),
    ...rows.map((row) =>
      columns.map(([, get, type]) => {
        const value = get(row);
        if (value == null) return null;
        if (type === Date)
          return { value: new Date(value), type: Date, format: 'yyyy-mm-dd hh:mm' };
        if (type === Number) return { value: Number(value), type: Number };
        return { value: String(value), type: String };
      }),
    ),
  ];
  return writeXlsxFile(data, { sheet, stickyRowsCount: 1 }).toBuffer();
}
