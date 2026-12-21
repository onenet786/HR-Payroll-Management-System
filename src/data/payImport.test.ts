import test from 'node:test';
import assert from 'node:assert/strict';
import { csvRows, parseImportMonth, parsePayImport, readXlsxRows } from './payImport';

const employees = [
  { id: 'e1', employeeCode: '0012', fullName: 'Ali', status: 'Active' },
  { id: 'e2', employeeCode: 'ONS-IT-00002', fullName: 'Sara', status: 'Active' },
  { id: 'e3', employeeCode: '0099', fullName: 'Left', status: 'Terminated' },
] as never[];
const period = { month: 3, year: 2026 };

// Minimal ZIP writer (one deflated entry, the rest stored) to build a real .xlsx in memory.
async function zip(files: Record<string, string>): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  let first = true;
  for (const [name, text] of Object.entries(files)) {
    const raw = encoder.encode(text);
    const deflate = first;
    first = false;
    const data = deflate ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : raw;
    const nameBytes = encoder.encode(name);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true); header.setUint16(8, deflate ? 8 : 0, true);
    header.setUint32(18, data.length, true); header.setUint32(22, raw.length, true); header.setUint16(26, nameBytes.length, true);
    local.push(new Uint8Array(header.buffer), nameBytes, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(10, deflate ? 8 : 0, true);
    entry.setUint32(20, data.length, true); entry.setUint32(24, raw.length, true); entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return new Blob([...local, ...central, new Uint8Array(end.buffer)]).arrayBuffer();
}

test('reads the first worksheet of an .xlsx file', async () => {
  const buffer = await zip({
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
      + '<row r="2"><c r="A2"><v>12</v></c><c r="B2" t="inlineStr"><is><t>Bonus</t></is></c><c r="C2"><v>5000</v></c><c r="E2" t="s"><v>3</v></c></row></sheetData></worksheet>',
    'xl/sharedStrings.xml': '<sst><si><t>Employee Code</t></si><si><t>Type</t></si><si><r><t>Amo</t></r><r><t>unt</t></r></si><si><t>Eid &amp; more</t></si></sst>',
  });
  const rows = await readXlsxRows(buffer);
  assert.deepEqual(rows, [['Employee Code', 'Type', 'Amount'], ['12', 'Bonus', '5000', '', 'Eid & more']]);
});

test('import rows: codes, types, months, errors and duplicates', () => {
  const rows = csvRows('Employee Code,Type,Amount,Month,Remarks\n12,Bonus,"5,000",,Eid\nons-it-00002,commission,1200.5,2026-02,Feb sales\n0012,Bonus,1000,,extra\n0099,Bonus,10,,\nX1,Bonus,10,,\n0012,Salary,10,,\n0012,Reward,-5,,\n0012,Reward,5,13/2026,');
  const result = parsePayImport(rows, employees, period);
  assert.deepEqual(result.rows.map(row => [row.employeeId, row.type, row.amount, row.periodMonth, row.periodYear]), [['e1', 'Bonus', 6000, 3, 2026], ['e2', 'Commission', 1200.5, 2, 2026]]);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.errors.length, 5);
  const strict = parsePayImport(rows.slice(0, 4), employees, period, { payImportRejectDuplicates: true });
  assert.match(strict.errors.join(' '), /Duplicate rows are not allowed/);
});

test('month formats', () => {
  assert.deepEqual(parseImportMonth('Mar 2026'), { month: 3, year: 2026 });
  assert.deepEqual(parseImportMonth('03/2026'), { month: 3, year: 2026 });
  assert.deepEqual(parseImportMonth('46082'), { month: 3, year: 2026 });
  assert.equal(parseImportMonth(''), undefined);
  assert.equal(parseImportMonth('soon'), null);
});
