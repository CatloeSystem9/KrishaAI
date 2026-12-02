import { open } from './krix-lib.mjs';
const cdp = await open();
const out = await cdp.evaluate(`(() => {
  const els = [...document.querySelectorAll('input, textarea, form')].map(e => ({
    tag: e.tagName, id: e.id, type: e.type || null, placeholder: e.placeholder || null,
    cls: (e.className || '').toString().slice(0, 80),
    formId: e.form ? e.form.id || '(no id)' : null,
    visible: !!(e.offsetParent || e.getClientRects().length),
  }));
  const forms = [...document.querySelectorAll('form')].map(f => ({ id: f.id, cls: (f.className||'').toString().slice(0,60), inner: f.innerText.slice(0,60) }));
  return { els, forms };
})()`);
console.log(JSON.stringify(out, null, 2));
cdp.close(); process.exit(0);
