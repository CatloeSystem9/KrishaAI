// run-suites.mjs — run the existing Memory / Knowledge Graph / Skills / Learning
// test suites with tsx and report pass/fail per suite.
import { spawnSync } from 'node:child_process';

const suites = [
  'test-learning-mechanism.ts',
  'test-learning-verification.ts',
  'test-learning-phase12.ts',
  'test-memory-phase2.ts',
  'test-memory-consolidation.ts',
  'test-knowledge-graph.ts',
  'test-skills.ts',
  'test-agent-core.ts',
];

const results = [];
for (const s of suites) {
  const t0 = Date.now();
  const r = spawnSync('node_modules\\.bin\\tsx.cmd', [`scripts\\${s}`], {
    encoding: 'utf8',
    timeout: 300000,
    shell: true,
    cwd: process.cwd(),
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const lines = out.split(/\r?\n/).filter((l) => l.trim() !== '');
  const tail = lines.slice(-5);
  results.push({
    suite: s,
    exitCode: r.status,
    ms: Date.now() - t0,
    passed: r.status === 0,
    tail,
  });
  console.log(`SUITE ${s} exit=${r.status} ms=${Date.now() - t0}`);
  for (const l of tail) console.log('   ' + l.slice(0, 220));
}

console.log('\nSUMMARY ' + JSON.stringify({
  total: results.length,
  passed: results.filter((r) => r.passed).length,
  failed: results.filter((r) => !r.passed).map((r) => r.suite),
}, null, 2));
process.exit(0);
