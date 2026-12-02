// Fast websocket diagnosis
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page');
console.log('target:', page && page.url, 'ws:', page && page.webSocketDebuggerUrl);

const ws = new WebSocket(page.webSocketDebuggerUrl);
const timer = setTimeout(() => { console.log('TIMEOUT: no open event'); process.exit(1); }, 8000);
ws.addEventListener('open', () => { console.log('OPEN ok'); clearTimeout(timer); ws.close(); process.exit(0); });
ws.addEventListener('error', (e) => { console.log('ERROR event:', e && e.message ? e.message : JSON.stringify(e && e.error ? e.error : e)); clearTimeout(timer); process.exit(2); });
ws.addEventListener('close', (e) => { console.log('CLOSED code=', e.code, 'reason=', e.reason); });
