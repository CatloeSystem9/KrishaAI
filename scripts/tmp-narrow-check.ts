// TEMP: reproduce the narrowing question for the SanitizeResult union.
type R = { ok: true; action: number } | { ok: false; error: string };
declare function f(): R;
const s = f();
if (s.ok === false) {
  const e = s.error;
  console.log(e);
}
type R2 = { ok: 'yes'; action: number } | { ok: 'no'; error: string };
declare function f2(): R2;
const s2 = f2();
if (s2.ok === 'no') {
  const e = s2.error;
  console.log(e);
}
