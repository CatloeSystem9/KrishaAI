// e2e-06-petnames.mjs — §12 scenario 12: pet-name extraction cases against the
// LIVE /api/memory/extract endpoint (no user memory is modified: the endpoint
// only returns candidates).
const CASES = [
  'My cat died.',
  'My cat died last Tuesday.',
  'My cat is sleeping.',
  'I have a dog.',
  'My cat is named Milo.',
  'My dog is called Bruno.',
];

const out = [];
for (const userMessage of CASES) {
  const res = await fetch('http://127.0.0.1:3000/api/memory/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userMessage, botMessage: 'Noted, Darling.', existingMemories: [] }),
  });
  const body = await res.json();
  const newMemories = body.newMemories || [];
  const petLine = newMemories.find((m) => /cat|dog|pet|puppy|kitten/i.test(m)) || null;
  out.push({
    userMessage,
    httpStatus: res.status,
    newMemories,
    petMemory: petLine,
    treatsEventAsName: Boolean(petLine && /\bnamed\s+(died|dead|sleeping|last|tuesday)\b/i.test(petLine)),
  });
}

const expectations = [
  { userMessage: 'My cat died.', mustNotInclude: /\bnamed\s+died\b/i, mustInclude: null },
  { userMessage: 'My cat died last Tuesday.', mustNotInclude: /\bnamed\s+(died|last)\b/i, mustInclude: null },
  { userMessage: 'My cat is sleeping.', mustNotInclude: /\bnamed\s+sleeping\b/i, mustInclude: null },
  { userMessage: 'I have a dog.', mustNotInclude: /\bnamed\b/i, mustInclude: /has a dog/i },
  { userMessage: 'My cat is named Milo.', mustNotInclude: null, mustInclude: /named milo/i },
  { userMessage: 'My dog is called Bruno.', mustNotInclude: null, mustInclude: /named bruno/i },
];

const results = out.map((o, i) => {
  const e = expectations[i];
  const notOk = e.mustNotInclude ? !e.mustNotInclude.test(JSON.stringify(o.newMemories)) : true;
  const incOk = e.mustInclude ? e.mustInclude.test(JSON.stringify(o.newMemories)) : true;
  return { ...o, passed: notOk && incOk };
});

console.log(
  JSON.stringify(
    {
      scenario: '12.12 — pet-name extraction (live /api/memory/extract)',
      endpoint: 'POST http://127.0.0.1:3000/api/memory/extract',
      results,
      passedCount: results.filter((r) => r.passed).length,
      total: results.length,
      passed: results.every((r) => r.passed),
    },
    null,
    2
  )
);
process.exit(0);
