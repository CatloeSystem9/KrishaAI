// probe-pair.mjs — ask the LIVE browser which correction pair it extracts.
import { CDP } from './cdp.mjs';

const cdp = await CDP.connect(9222);
const r = await cdp.evaluate(`(async () => {
  const m = await import('/src/agent/learning/learningIntake.ts');
  return JSON.stringify({
    espresso: m.extractCorrectionPair('My espresso machine is not a Rancilio Silvia, it is a Gaggia Classic.'),
    coolant: m.extractCorrectionPair('The wrong coolant is water, and the correct coolant is a 50/50 ethylene glycol mix.'),
  });
})()`);
console.log(r);
cdp.close();
process.exit(0);
