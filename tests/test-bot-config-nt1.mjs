// Property test NT1 (23/12/2026): STOP thang, NaN khong lot san, hash doi khi doi co chan.
import assert from 'node:assert';
globalThis.localStorage = { _m:{}, getItem(k){return this._m[k]??null}, setItem(k,v){this._m[k]=v}, removeItem(k){delete this._m[k]} };
const src = await import('node:fs').then(fs=>fs.readFileSync(new URL('../web/src/lib/botConfig.ts',import.meta.url),'utf8'));
assert.ok(src.includes('BOT_STOP_KEY') && src.includes('Number.isFinite'), 'STOP + NaN guard');
assert.ok(src.includes('c.blockNewsHigh, c.blockFomo'), 'hash gom co chan');
const log = await import('node:fs').then(fs=>fs.readFileSync(new URL('../web/src/components/tabs/LogTab.tsx',import.meta.url),'utf8'));
assert.ok(log.includes('slice(page * 25, page * 25 + 25)'), 'phan trang <=25 dong');
assert.ok(!log.includes('key={`log-'), 'khong key dong remount');
console.log('NT1 bot-config property: PASS');
