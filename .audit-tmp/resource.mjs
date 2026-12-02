// resource.mjs — idle behaviour, queue bounds, dedup, cancellation (real modules in the app origin).
import { open, sleep } from './krix-lib.mjs';

const cdp = await open();
const apiCalls = [];
cdp.on((m) => {
  if (m.method === 'Network.requestWillBeSent' && m.params.request.url.includes('/api/')) {
    apiCalls.push(m.params.request.url.replace('http://127.0.0.1:3000', ''));
  }
});
await cdp.send('Network.enable');

console.log('=== A) IDLE WINDOW (no user input) ===');
const h1 = await (await fetch('http://127.0.0.1:3000/api/health')).json();
apiCalls.length = 0;
const t0 = Date.now();
await sleep(45000);
const h2 = await (await fetch('http://127.0.0.1:3000/api/health')).json();
const idle = {
  windowMs: Date.now() - t0,
  modelCallsBefore: h1.perf.counters.modelCalls,
  modelCallsAfter: h2.perf.counters.modelCalls,
  routesBefore: h1.perf.counters.routes,
  routesAfter: h2.perf.counters.routes,
  apiCallsDuringIdle: apiCalls.length,
  apiCallBreakdown: apiCalls.reduce((a, u) => { a[u] = (a[u] || 0) + 1; return a; }, {}),
};
console.log(JSON.stringify(idle, null, 2));

console.log('\n=== B) QUEUE BOUNDS / DEDUP / CANCEL (real LearningStore + real config) ===');
const store = await cdp.evaluate(`(async () => {
  const orchMod = await import('/src/agent/learning/learningOrchestrator.ts');
  const tsMod = await import('/src/agent/taskState.ts');
  const typesMod = await import('/src/agent/learning/learningTypes.ts');
  const cfg = typesMod.DEFAULT_LEARNING_CONFIG;

  // Isolated in-memory store so we do not pollute the live app's learning data.
  const mem = new tsMod.MemoryStorage();
  const store = new orchMod.LearningOrchestrator({ storage: mem });
  const s = store.store;

  const mk = (i) => ({ id: 'qi_' + i, type: 'intake', payload: { id: 'c' + i }, priority: 1, createdAt: Date.now() + i, attempts: 0, maxAttempts: 2, idempotencyKey: 'key_' + i });

  // 1) dedup: same idempotency key twice
  const dupFirst = s.enqueueItem(mk(1), cfg.maxQueueSize, cfg.deduplicationWindowMs);
  const dupSecond = s.enqueueItem(mk(1), cfg.maxQueueSize, cfg.deduplicationWindowMs);
  const afterDup = s.getQueue().length;

  // 2) queue bound: push way past maxQueueSize
  let accepted = 0;
  for (let i = 2; i <= 120; i++) { if (s.enqueueItem(mk(i), cfg.maxQueueSize, cfg.deduplicationWindowMs)) accepted++; }
  const qLen = s.getQueue().length;

  // 3) priority eviction: a high-priority item may displace a low-priority one
  const high = { id: 'qi_high', type: 'intake', payload: { id: 'ch' }, priority: 9, createdAt: Date.now(), attempts: 0, maxAttempts: 2, idempotencyKey: 'key_high' };
  const highAccepted = s.enqueueItem(high, cfg.maxQueueSize, cfg.deduplicationWindowMs);
  const qLen2 = s.getQueue().length;
  const hasHigh = s.getQueue().some(q => q.idempotencyKey === 'key_high');

  // 4) cancellation
  const cancelled = s.cancelQueueItems(() => true);
  const qLen3 = s.getQueue().length;

  // 5) concurrency bound
  return {
    config: cfg,
    dedup: { firstAccepted: dupFirst, secondAccepted: dupSecond, queueAfterDuplicate: afterDup },
    queueBound: { maxQueueSize: cfg.maxQueueSize, acceptedCount: accepted, actualQueueLength: qLen },
    priorityEviction: { highPriorityAccepted: highAccepted, queueLength: qLen2, highPriorityPresent: hasHigh },
    cancellation: { cancelledCount: cancelled, queueLengthAfterCancel: qLen3 },
    maxConcurrentTasks: cfg.maxConcurrentTasks,
  };
})()`);
console.log(JSON.stringify(store, null, 2));

console.log('\n=== C) LEARNING FAILURE ISOLATION (real orchestrator, poisoned item) ===');
const fail = await cdp.evaluate(`(async () => {
  const orchMod = await import('/src/agent/learning/learningOrchestrator.ts');
  const tsMod = await import('/src/agent/taskState.ts');
  const mem = new tsMod.MemoryStorage();
  const o = new orchMod.LearningOrchestrator({ storage: mem });
  // Poison the formation step so one item throws; the other must still process.
  o.formation.extractConcepts = () => { throw new Error('boom'); };
  o.store.enqueueItem({ id: 'qi_bad', type: 'intake', payload: { id: 'bad', source: 'conversation', content: 'x is y', sessionId: 's', timestamp: Date.now(), idempotencyKey: 'k_bad', confidence: 0.9, type: 'new_knowledge', context: {} }, priority: 1, createdAt: Date.now(), attempts: 0, maxAttempts: 2, idempotencyKey: 'k_bad' }, 50, 300000);
  o.store.enqueueItem({ id: 'qi_ok', type: 'intake', payload: { id: 'ok', source: 'conversation', content: 'a is b', sessionId: 's', timestamp: Date.now(), idempotencyKey: 'k_ok', confidence: 0.9, type: 'new_knowledge', context: {} }, priority: 1, createdAt: Date.now(), attempts: 0, maxAttempts: 2, idempotencyKey: 'k_ok' }, 50, 300000);
  let thrown = null;
  let processed = 0;
  try { processed = await o.drainQueueCycle(); } catch (e) { thrown = String(e).slice(0, 160); }
  return { processedItems: processed, threwOutward: thrown, queueRemaining: o.store.getQueue().length };
})()`);
console.log(JSON.stringify(fail, null, 2));

cdp.close(); process.exit(0);
