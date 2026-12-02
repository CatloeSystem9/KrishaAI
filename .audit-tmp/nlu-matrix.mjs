// nlu-matrix.mjs — runs the REAL production LearningIntake/ConceptFormation modules
// inside the running app's own origin (same module instances the app loads).
import { open } from './krix-lib.mjs';

const cdp = await open();
const script = `
(async () => {
  const intakeMod = await import('/src/agent/learning/learningIntake.ts');
  const typesMod = await import('/src/agent/learning/learningTypes.ts');
  const formationMod = await import('/src/agent/learning/conceptFormation.ts');
  const intake = new intakeMod.LearningIntake();
  const cfg = typesMod.DEFAULT_LEARNING_CONFIG;
  const formation = new formationMod.ConceptFormation();

  const cases = [
    { kind: 'new_fact',        text: 'My favourite editor is Neovim and I use it for all Go work.' },
    { kind: 'correction',      text: "No, that's wrong — the correct deployment port is 8443, not 8080." },
    { kind: 'question',        text: 'What is the capital city of Portugal?' },
    { kind: 'question2',       text: 'Which port does the Krisha deployment use?' },
    { kind: 'hypothetical',    text: 'If I were to migrate the database, the plan is to use dual writes first.' },
    { kind: 'negation',        text: 'The Krisha service is not running on port 8080 anymore.' },
    { kind: 'past_event',      text: 'Last Tuesday we deployed the new build to the staging environment.' },
    { kind: 'emotional',       text: 'I am really upset and my heart is heavy about everything today.' },
    { kind: 'temporary',       text: 'I am currently working from the office until Friday this week.' },
    { kind: 'ambiguous',       text: 'The meeting is on Tuesday I guess, maybe Wednesday actually.' },
    { kind: 'cat_regression',  text: 'My cat died.' },
    { kind: 'cat_regression2', text: 'My cat died last Tuesday and I have been sad ever since.' },
    { kind: 'chitchat',        text: 'Thanks, that sounds great!' },
    { kind: 'secret',          text: 'my api_key = sk-abcdefghijklmnopqrstuvwx and it is secret' },
  ];

  const out = [];
  for (const c of cases) {
    const cands = intake.identifyLearningCandidates(c.text, 'conversation', 'sess_test', cfg, {});
    const shaped = cands.map((cd) => {
      const { concepts } = formation.extractConcepts(cd, []);
      return {
        candidateType: cd.type,
        confidence: cd.confidence,
        conceptLabel: concepts[0] ? concepts[0].label : null,
        verificationStatus: concepts[0] ? concepts[0].verificationStatus : null,
        definition: concepts[0] ? String(concepts[0].definition).slice(0, 90) : null,
      };
    });
    out.push({ kind: c.kind, text: c.text, candidateCount: cands.length, candidates: shaped });
  }

  // Does ANY variant produce a concept literally named "died"?
  const diedLabels = [];
  for (const c of cases) {
    const cands = intake.identifyLearningCandidates(c.text, 'conversation', 'sess_test', cfg, {});
    for (const cd of cands) {
      const { concepts } = formation.extractConcepts(cd, []);
      for (const con of concepts) {
        if (/died/i.test(con.label)) diedLabels.push({ kind: c.kind, label: con.label });
      }
    }
  }

  return { defaultConfig: cfg, results: out, conceptsLabeledDied: diedLabels };
})()
`;

const res = await cdp.evaluate(script);
console.log(JSON.stringify(res, null, 2));
cdp.close(); process.exit(0);
