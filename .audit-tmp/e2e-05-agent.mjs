// e2e-05-agent.mjs — §12 scenarios 10 & 11: Agent Core delegated execution and
// learned context reaching an actual MODEL-BACKED tool request.
// usage: node e2e-05-agent.mjs "<delegated request>"
import { open, newConversation, chat, store, sleep } from './e2e-lib.mjs';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const request = process.argv[2] || 'Create a spreadsheet about my 3D printer setup';

const cdp = await open();
const hits = [];
const off = cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/office/generate')) {
    hits.push({ url: m.params.request.url, postData: m.params.request.postData || '' });
  }
});
await cdp.send('Network.enable');
const before = await store(cdp);
await newConversation(cdp);
const res = await chat(cdp, request, { timeoutMs: 240000, quietMs: 8000 });
await sleep(6000);
off();

const parsedHits = hits.map((h) => {
  let body = null;
  try { body = JSON.parse(h.postData); } catch (e) { /* ignore */ }
  return {
    url: h.url,
    kind: body?.kind,
    topic: body?.topic,
    path: body?.path,
    learnedContext: body?.learnedContext ?? null,
    learnedContextLen: body?.learnedContext ? body.learnedContext.length : 0,
  };
});

// Look for the generated artifact and check whether the learned fact reached it.
const files = readdirSync('.').filter((f) => /\.(xlsx|pptx)$/.test(f) && /3d|printer/i.test(f));
let artifact = null;
for (const f of files) {
  try {
    const raw = execFileSync('node', ['-e', `
      const fs=require('fs');
      const b=fs.readFileSync(process.argv[1]);
      let out='';
      // crude scan of the zip container for readable XML text
      const s=b.toString('latin1');
      const m=s.match(/[A-Za-z0-9 ,.:;()\\-]{0,80}/g)||[];
      out=m.join(' ');
      console.log(out.slice(0,4000));
    `, f], { encoding: 'utf8', timeout: 30000 });
    artifact = { file: f, size: readFileSync(f).length, mentionsKlipper: /klipper/i.test(raw), sample: String(raw).slice(0, 400) };
  } catch (e) {
    artifact = { file: f, error: String(e).slice(0, 200) };
  }
}

console.log(
  JSON.stringify(
    {
      scenario: '12.10 + 12.11 — Agent Core delegated path, learned context reaches a model-backed tool',
      request,
      agentReply: res.reply,
      officeGenerateRequests: parsedHits,
      learnedContextReachedToolRequest: parsedHits.some(
        (h) => typeof h.learnedContext === 'string' && h.learnedContext.length > 0
      ),
      generatedArtifact: artifact,
      conceptCountBefore: before.counts?.concepts,
      passed: parsedHits.some((h) => typeof h.learnedContext === 'string' && h.learnedContext.length > 0),
    },
    null,
    2
  )
);
cdp.close();
process.exit(0);
