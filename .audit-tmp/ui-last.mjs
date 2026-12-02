// ui-last.mjs — read the last visible chat bubble text from the live app UI.
import { open, sleep } from './krix-lib.mjs';

const cdp = await open();
await sleep(500);
const out = await cdp.evaluate(`(() => {
  const txt = document.body.innerText;
  const quotes = [...txt.matchAll(/"([^"]{5,900})"/g)].map(m => m[1]);
  return {
    bubbleCount: quotes.length,
    lastBubble: quotes.length ? quotes[quotes.length - 1] : null,
    mentionsSolventum: /solventum/i.test(txt),
    allBubbles: quotes.slice(-4),
    inputPlaceholder: (document.getElementById('main-chat-input') || {}).placeholder || null,
    inputDisabled: (document.getElementById('main-chat-input') || {}).disabled,
  };
})()`);
console.log(JSON.stringify(out, null, 2));
cdp.close(); process.exit(0);
