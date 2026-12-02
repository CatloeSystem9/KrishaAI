import { CDP, sleep } from './cdp.mjs';

const cdp = await CDP.connect(9222);
await cdp.send('Runtime.enable');

const info = await cdp.evaluate(`(() => {
  const inputs = [...document.querySelectorAll('textarea, input')].map((e) => ({
    tag: e.tagName, placeholder: e.placeholder, aria: e.getAttribute('aria-label'), type: e.type || null,
  }));
  const buttons = [...document.querySelectorAll('button')].map((b) => ({
    text: (b.innerText || '').trim().slice(0, 40),
    aria: b.getAttribute('aria-label'),
    title: b.getAttribute('title'),
  })).filter(b => b.text || b.aria || b.title);
  const lsKeys = Object.keys(localStorage);
  return { url: location.href, title: document.title, inputs, buttons: buttons.slice(0, 30), lsKeys,
           bodyLen: document.body.innerText.length, bodyHead: document.body.innerText.slice(0, 400) };
})()`);

console.log(JSON.stringify(info, null, 2));
cdp.close();
process.exit(0);
