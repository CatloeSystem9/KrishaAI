// reload.mjs — HARD reload the app page (bypass browser cache) and report state.
import { CDP, sleep } from './cdp.mjs';

const cdp = await CDP.connect(9222);
await cdp.send('Page.enable');
await cdp.send('Network.enable');
try {
  await cdp.send('Network.clearBrowserCache');
} catch (e) {
  console.log('cache clear failed: ' + String(e).slice(0, 80));
}
await cdp.send('Page.reload', { ignoreCache: true });
await sleep(8000);
const t = await cdp.evaluate(
  `JSON.stringify({ title: document.title, input: !!document.getElementById('main-chat-input'), url: location.href })`
);
console.log(t);
cdp.close();
process.exit(0);
