// probe-page.mjs — wait for the app to be interactive and report state.
import { CDP, sleep } from './cdp.mjs';

const cdp = await CDP.connect(9222);
const end = Date.now() + 60000;
let ready = false;
while (Date.now() < end) {
  const r = await cdp.evaluate(
    `(() => { const i = document.getElementById('main-chat-input'); return { hasInput: !!i, disabled: i ? !!i.disabled : null, err: window.__err || null }; })()`
  );
  if (r && r.hasInput) {
    ready = true;
    console.log('READY ' + JSON.stringify(r));
    break;
  }
  await sleep(2000);
}
if (!ready) {
  const body = await cdp.evaluate(`document.body.innerText.slice(0, 900)`);
  const html = await cdp.evaluate(`document.body.innerHTML.length`);
  console.log('NOT_READY htmlLen=' + html);
  console.log('BODY: ' + String(body).replace(/\s+/g, ' ').slice(0, 900));
}
cdp.close();
process.exit(0);
