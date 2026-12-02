import { classifyStep } from '../src/agent/planner';

const cases: Array<[string, string]> = [
  ['create a spreadsheet about planets of the solar system', 'spreadsheet.generate'],
  ['create spreadsheet budget.xlsx with columns Date, Item, Amount', 'spreadsheet.create'],
  ['add rows to budget.xlsx: pens, 3, 1.5 | books, 2, 4.25', 'spreadsheet.edit'],
  ['read the spreadsheet budget.xlsx', 'spreadsheet.read'],
  ['create a presentation about photosynthesis for class 10', 'presentation.generate'],
  ['make a pptx named demo.pptx with slides: Intro; Data; Conclusion', 'presentation.create'],
  // File-open intents — Office/media extensions and "report" in a filename
  // must reach the file-open detector, not the chat-report matcher.
  ['open overview.txt', 'files.open'],
  ['open budget.xlsx', 'files.open'],
  ['open the report.pdf', 'files.open'],
  ['find resume.pdf and open it', 'filesystem.find_open'],
  ['what is a spreadsheet', 'none'],
  ['open notepad', 'none'],
];

let pass = 0;
for (const [text, expected] of cases) {
  const cls = classifyStep(text);
  const got = cls?.toolName ?? 'none';
  const okNow =
    expected === 'none'
      ? got === 'none' || got === 'system.note' || got === 'app.launch' || got === 'files.open'
      : got === expected;
  console.log((okNow ? 'PASS' : 'FAIL') + ' [' + got + '] ' + text);
  if (okNow) pass++;
}
console.log((pass === cases.length ? 'PLANNER INTENT CHECK: PASS' : 'PLANNER INTENT CHECK: FAIL') + ' (' + pass + '/' + cases.length + ')');
process.exit(pass === cases.length ? 0 : 1);
