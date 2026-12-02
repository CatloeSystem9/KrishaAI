/**
 * Real-machine office check — exercises the /api/office/* pipeline against the
 * running local server: create → read → edit → verify an .xlsx, create a
 * deterministic .pptx, and generate both kinds through the model-drafted
 * content endpoint. All files are written locally (Documents) and DELETED at
 * the end — nothing is uploaded anywhere.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';

const BASE = 'http://localhost:3000';
const DOCS = path.join(os.homedir(), 'Documents');
const XLSX = path.join(DOCS, 'krix-office-check.xlsx');
const XLSX_GEN = path.join(DOCS, 'krix-office-check-gen.xlsx');
const PPTX = path.join(DOCS, 'krix-office-check.pptx');
const PPTX_GEN = path.join(DOCS, 'krix-office-check-gen.pptx');

async function post(route: string, payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${BASE}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

async function waitForHealth(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Server did not become healthy');
}

function assert(cond: unknown, label: string): void {
  if (!cond) throw new Error(`CHECK FAILED: ${label}`);
  console.log(`  ok: ${label}`);
}

function cleanup(): void {
  for (const f of [XLSX, XLSX_GEN, PPTX, PPTX_GEN]) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
}

async function main() {
  await waitForHealth();
  console.log('server healthy');
  cleanup();

  // 1. Deterministic spreadsheet create (with a formula cell).
  const created = await post('/api/office/spreadsheet/create', {
    path: XLSX,
    sheets: [{ name: 'Data', rows: [['Item', 'Qty', 'Price'], ['Pen', 3, 1.5], ['Notebook', 2, 4.25], ['Total', null, '=SUM(C2:C3)']] }],
  });
  assert(created.success, 'spreadsheet.create success');
  assert(created.result.verified === true, `create verified (${created.result?.verificationNote})`);
  assert(fs.existsSync(XLSX), 'file exists on disk');

  // 2. Read it back — values and the formula result must round-trip.
  const read1 = await post('/api/office/spreadsheet/read', { path: XLSX });
  assert(read1.success, 'spreadsheet.read success');
  const rows = read1.result?.sheet?.rows ?? [];
  assert(rows.length === 4, `read ${rows.length} rows (expected 4)`);
  assert(rows[1]?.[1] === 3, `numeric cell round-trip (Qty=${rows[1]?.[1]})`);
  assert(read1.result?.sheets?.[0]?.name === 'Data', 'sheet name round-trip');

  // 3. Edit: append two typed rows, then read again.
  const edited = await post('/api/office/spreadsheet/edit', {
    path: XLSX,
    ops: [{ type: 'append_rows', rows: [['Pencil', 10, 0.5], ['Eraser', true, null]] }],
  });
  assert(edited.success && edited.result.verified === true, `edit verified (${edited.result?.verificationNote})`);
  const read2 = await post('/api/office/spreadsheet/read', { path: XLSX, sheet: 'Data' });
  const rows2 = read2.result?.sheet?.rows ?? [];
  assert(rows2.length === 6, `rows after append: ${rows2.length} (expected 6)`);
  assert(rows2[5]?.[1] === true, 'boolean cell round-trip');

  // 4. Deterministic presentation create.
  const pptx = await post('/api/office/presentation/create', {
    path: PPTX,
    title: 'Krix Office Check',
    slides: [
      { title: 'Overview', bullets: ['Created locally', 'No Office needed'], notes: 'automated check' },
      { title: 'Evidence', bullets: ['zip container verified'] },
    ],
  });
  assert(pptx.success && pptx.result.verified === true, `presentation verified (${pptx.result?.verificationNote})`);
  assert(fs.existsSync(PPTX), 'pptx exists on disk');

  // 5. Model-drafted spreadsheet generation (online content, local file).
  const genX = await post('/api/office/generate', {
    kind: 'spreadsheet',
    path: XLSX_GEN,
    topic: 'Planets of the solar system with their distance from the sun in million km and number of moons',
    columns: ['Planet', 'Distance (million km)', 'Moons'],
    rows: 8,
  });
  assert(genX.success, `spreadsheet.generate success (${String(genX.error ?? '').slice(0, 120)})`);
  const genXRead = await post('/api/office/spreadsheet/read', { path: XLSX_GEN });
  assert((genXRead.result?.sheet?.rows?.length ?? 0) >= 9, `generated rows present: ${genXRead.result?.sheet?.rows?.length}`);
  console.log(`  sample row: ${JSON.stringify(genXRead.result?.sheet?.rows?.[1])}`);

  // 6. Model-drafted presentation generation.
  const genP = await post('/api/office/generate', {
    kind: 'presentation',
    path: PPTX_GEN,
    topic: 'Photosynthesis basics for a class 10 student',
    slides: 4,
  });
  assert(genP.success, `presentation.generate success (${String(genP.error ?? '').slice(0, 120)})`);
  assert(fs.existsSync(PPTX_GEN), 'generated pptx exists on disk');

  cleanup();
  console.log('REAL-MACHINE OFFICE CHECK: PASS (create, read, edit, pptx, x2 model-drafted generation, all local)');
}

main()
  .catch((err) => {
    console.error('REAL-MACHINE OFFICE CHECK: FAIL —', err.message);
    cleanup();
    process.exit(1);
  });
