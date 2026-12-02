import { classifyStep } from '../src/agent/planner';

const cases: Array<[string, string]> = [
  ['open overview.txt', 'files.open'],
  ['open krix-open-check.xlsx', 'files.open'],
  ['open the report.pdf', 'files.open'],
  ['find resume.pdf and open it', 'filesystem.find_open'],
  ['open notepad', 'app.launch'],
];

let pass = 0;
for (const [text, expected] of cases) {
  const got = classifyStep(text)?.toolName ?? 'none';
  const okNow = got === expected;
  console.log((okNow ? 'PASS' : 'FAIL') + ' [' + got + '] ' + text);
  if (okNow) pass++;
}
console.log((pass === cases.length ? 'OPEN-INTENT CHECK: PASS' : 'OPEN-INTENT CHECK: FAIL') + ' (' + pass + '/' + cases.length + ')');
process.exit(pass === cases.length ? 0 : 1);
