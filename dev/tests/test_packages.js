// Test-only: PromptAssay 0.5's run tags and packages, built from the made-up demo only (no real
// logs needed, so it runs anywhere). Checks: the run tag pattern (default, off, refused shapes,
// the search limit); tags found and counted per session; the export plan for a range within one
// session and across sessions (order, swapping, run filter, refusals); the package itself (file
// name, header, versions with no paths, only the pieces the turns used, one line per turn); a
// package in the imports folder listed and read back with its labels; hostile packages (not a
// package, junk lines, odd shapes, bad file names) read without a crash and cleaned; and that
// nothing new can be posted or reached from another site.
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./helpers');
const PKG = require(path.join(H.TOOLS, 'promptassay', 'lib', 'packages.js'));

const W = path.join(H.T, 'packages_work');
const DEMO = path.join(H.TOOLS, 'demo');
const c = H.counter(), ok = c.ok;
const get = (port, p, headers) => H.request({ port, pathName: p, headers });
const enc = encodeURIComponent;

// A session folder made from the demo's first session, with a run tag put into the first
// system message of each record (tags: a list, one per record, or null for none).
function makeSession(name, tags, summaryExtra = {}) {
  const src = path.join(DEMO, 'logs', 'session_2026-01-01T10-00-00-000Z');
  const dir = path.join(W, 'logs', name);
  fs.mkdirSync(dir, { recursive: true });
  const lines = fs.readFileSync(path.join(src, 'records.jsonl'), 'utf8').split('\n').filter(Boolean);
  const out = lines.map((line, i) => {
    const rec = JSON.parse(line);
    const tag = tags && tags[i % tags.length];
    if (tag) rec.request.messages[0].content = `[[run:${tag}]]\n` + rec.request.messages[0].content;
    return JSON.stringify(rec);
  });
  fs.writeFileSync(path.join(dir, 'records.jsonl'), out.join('\n') + '\n');
  const sum = JSON.parse(fs.readFileSync(path.join(src, 'summary.json'), 'utf8'));
  delete sum.demo;
  sum.session = name;
  sum.frontend.readFrom = '/home/someone/SillyTavern/package.json';
  Object.assign(sum, summaryExtra);
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(sum, null, 2));
  return lines.length;
}

(async () => {
  fs.rmSync(W, { recursive: true, force: true });
  fs.mkdirSync(path.join(W, 'imports'), { recursive: true });

  // --- the run tag pattern (lib/packages.js) ---------------------------------------------
  const def = PKG.compileRunPattern(undefined);
  ok(def.re && !def.problem, 'the default pattern compiles');
  ok(PKG.findRunTag(def.re, ['no tag here', 'x [[run:20261209-111012-417]] y']) === '20261209-111012-417', 'the default finds a clock-based tag in a later message');
  ok(PKG.findRunTag(def.re, ['[[run:A]] then [[run:B]]']) === 'A', 'the first tag wins');
  ok(PKG.findRunTag(def.re, ['x'.repeat(PKG.LIMITS.searchChars) + '[[run:late]]']) === null, 'a tag past the searched start of a message is not looked for');
  const off = PKG.compileRunPattern('');
  ok(off.re === null && off.problem === null, 'an empty pattern switches tags off without a problem');
  // Security review 9 Dec: free-form patterns slipped past a screen ((a|a)*b took 94 s on 30 characters), so a
  // pattern must now have one fixed shape: literal text, one ([class]{m,n}) group, literal text.
  for (const [bad, why] of [['(a+)+$', 'repeated group'], ['(\\w*)*x', 'repeated group'], ['(x)\\1', 'back-reference'],
    ['(a|a)*b', 'alternation repeated'], ['((a+))+b', 'group in a group'], ['(?:(a)+)+b', 'non-capturing repeat'],
    ['(?<x>a)\\k<x>', 'named back-reference'], ['\\w*\\w*\\w*x', 'stacked repeats'], ['x([a-z]+)y', 'unbounded repeat'],
    ['([a-z]{1,500})', 'repeat over 100'], ['(?=a)([a-z]{1,9})', 'look-ahead'], ['[', 'invalid'], ['a'.repeat(201), 'too long'], [42, 'not text']]) {
    const r = PKG.compileRunPattern(bad);
    ok(r.re === null && !!r.problem, `refused: ${why}`, r.problem);
  }
  const own = PKG.compileRunPattern('RUN=(\\w{1,20})');
  ok(PKG.findRunTag(own.re, ['RUN=chat7 ...']) === 'chat7', 'a pattern of the user\'s own works (first group is the tag)');
  const exact = PKG.compileRunPattern('#run-([a-z0-9]{4})');
  ok(PKG.findRunTag(exact.re, ['see #run-ab12']) === 'ab12', 'an exact {n} repeat is allowed');
  let slowest = 0;
  for (const src of [undefined, 'RUN=(\\w{1,20})', '([^\\]]{1,100})x', '#run-([a-z0-9]{4})']) {
    const re = PKG.compileRunPattern(src).re;
    for (const text of ['a'.repeat(20000), '[[run:' + 'a'.repeat(19990), 'RUN=' + 'b'.repeat(19990)]) {
      const t0 = Date.now(); PKG.findRunTag(re, [text]); slowest = Math.max(slowest, Date.now() - t0);
    }
  }
  ok(slowest < 100, 'every allowed shape searches a 20,000-character message quickly', slowest + ' ms at worst');
  const parts = PKG.cleanRecord({ request: { messages: [{ role: 'user', content: Array.from({ length: 5000 }, () => ({ text: 'x' })) }, ...Array.from({ length: 3000 }, () => ({ role: 'user', content: 'y' }))] } });
  ok(parts.request.messages.length === PKG.LIMITS.messages && parts.request.messages[0].content.length === PKG.LIMITS.contentParts, 'received messages and their parts are capped');
  const outgoing = PKG.withoutSecrets({ n: 1, api_key: 'k', request: { messages: [], api_key: 'sk-1', apiKey: 'x', auth_token: 'y', temperature: 1 } });
  ok(!JSON.stringify(outgoing).includes('sk-1') && outgoing.request.temperature === 1 && !('apiKey' in outgoing.request) && !('api_key' in outgoing), 'key-like fields are left out of an outgoing record');
  ok(PKG.cleanTag('a\u0000b\nc' + 'x'.repeat(100)).length === PKG.LIMITS.tagChars && !/[\u0000\n]/.test(PKG.cleanTag('a\u0000b\nc')), 'tags are kept printable and short');

  // --- sessions with run tags -----------------------------------------------------------
  const n1 = makeSession('session_2026-03-01T10-00-00-000Z', ['alpha', 'beta']);
  const n2 = makeSession('session_2026-03-02T10-00-00-000Z', ['alpha']);
  const n3 = makeSession('session_2026-03-03T10-00-00-000Z', null, { frontend: undefined });
  fs.writeFileSync(path.join(W, 'settings.json'), JSON.stringify({
    logDirs: [path.join(W, 'logs')], showDemo: true, showThanks: false, importDir: path.join(W, 'imports'),
    worldsDir: path.join(DEMO, 'worlds'), charactersDir: path.join(DEMO, 'characters'),
  }));
  const env = { PA_SETTINGS: path.join(W, 'settings.json'), PA_RUNNING: path.join(W, 'running.json') };
  let pa = await H.startTool(H.PA, env);
  ok(!!pa.port, 'PromptAssay starts with the new settings', pa.port ? '' : pa.out().slice(-300));
  const port = pa.port;
  const sessions = (await get(port, '/api/sessions')).json;
  ok(sessions.runTags && sessions.runTags.on === true, 'the session list says run tags are on');
  const id = name => `0:${name}`;
  const s1 = (await get(port, '/api/session?id=' + enc(id('session_2026-03-01T10-00-00-000Z')))).json;
  ok(s1.items.length === n1 && s1.items[0].run === 'alpha' && s1.items[1].run === 'beta', 'each turn carries its run tag');
  ok(s1.runTags.runs.alpha === Math.ceil(n1 / 2) && s1.runTags.runs.beta === Math.floor(n1 / 2), 'runs counted per session', JSON.stringify(s1.runTags.runs));
  const s3 = (await get(port, '/api/session?id=' + enc(id('session_2026-03-03T10-00-00-000Z')))).json;
  ok(s3.items.every(i => i.run === null) && Object.keys(s3.runTags.runs).length === 0, 'a session without tags has no runs');
  const rec = (await get(port, `/api/record?id=${enc(id('session_2026-03-01T10-00-00-000Z'))}&n=2`)).json;
  ok(rec.run === 'beta', 'a request taken apart says its run');

  // --- the export plan ------------------------------------------------------------------
  const plan = async q => (await get(port, '/api/export-plan?' + q)).json;
  let p = await plan(`from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&fromN=3&toN=6`);
  ok(p.count === 4 && p.from.n === 3 && p.to.n === 6 && p.sessions.length === 1, 'a range within one session', JSON.stringify(p).slice(0, 120));
  p = await plan(`from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&fromN=10&to=${enc(id('session_2026-03-03T10-00-00-000Z'))}&toN=2`);
  ok(p.count === (n1 - 9) + n2 + 2 && p.sessions.length === 3, 'a range across three sessions takes everything between', p.count);
  ok(p.sessions.map(x => x.name).join() === 'session_2026-03-01T10-00-00-000Z,session_2026-03-02T10-00-00-000Z,session_2026-03-03T10-00-00-000Z', 'oldest session first');
  ok(p.runs.alpha > 0 && p.runs.beta > 0, 'the plan lists the runs found in the range', JSON.stringify(p.runs));
  const back = await plan(`from=${enc(id('session_2026-03-03T10-00-00-000Z'))}&fromN=2&to=${enc(id('session_2026-03-01T10-00-00-000Z'))}&toN=10`);
  ok(back.count === p.count && back.from.session === p.from.session, 'first and last picked the other way round: swapped, same range');
  const onlyBeta = await plan(`from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&to=${enc(id('session_2026-03-03T10-00-00-000Z'))}&run=beta`);
  ok(onlyBeta.count === Math.floor(n1 / 2) && onlyBeta.run === 'beta', 'narrowed to one run', onlyBeta.count);
  ok(/no turns with run tag/.test((await plan(`from=${enc(id('session_2026-03-03T10-00-00-000Z'))}&run=nope`)).problem || ''), 'a run with no turns in the range: said plainly');
  ok(/demo cannot be mixed/.test((await plan(`from=${enc('demo:session_2026-01-01T10-00-00-000Z')}&to=${enc(id('session_2026-03-03T10-00-00-000Z'))}`)).problem || ''), 'the demo is never mixed with real sessions');
  ok(/pick the first and last/.test((await plan('from=0:nothing')).problem || ''), 'an unknown session is refused');
  ok(/pick the first and last/.test((await plan('from=' + enc('../../etc'))).problem || ''), 'a path in place of a session is refused');

  // --- the package ----------------------------------------------------------------------
  const q = `from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&fromN=10&to=${enc(id('session_2026-03-03T10-00-00-000Z'))}&toN=2`;
  const res = await get(port, '/api/export?compress=0&' + q);
  const fileName = ((res.headers['content-disposition'] || '').match(/filename="([^"]+)"/) || [])[1] || '';
  ok(res.status === 200 && /attachment/.test(res.headers['content-disposition'] || ''), 'the package is sent as a download');
  ok(PKG.PACKAGE_NAME_RE.test(fileName), 'its file name is one PromptAssay lists', fileName);
  const lines = res.body.split('\n').filter(Boolean);
  const header = PKG.readHeader(lines[0]);
  ok(lines.length - 1 === p.count && header.range.count === p.count, 'one line per turn after the header', lines.length - 1);
  ok(!res.body.includes('/home/someone') && !res.body.includes(W), 'no folder path in the package (summary readFrom left out)');
  ok(header.sessions.length === 3 && header.sessions[0].summary.frontend.version === '1.19.0' && header.sessions[2].summary.hasFrontend === false, 'each session\'s versions (none where none were noted)');
  const used = lines.slice(1).map(l => JSON.parse(l).rec.request.messages.map(m => m.content).join('\n')).join('\n');
  ok(header.pieces.length > 0 && header.pieces.every(pc => used.includes(pc.content.slice(0, 40)) || /\{\{/.test(pc.content)), 'it carries the pieces these turns used', header.pieces.length);
  const allPieces = JSON.parse(fs.readFileSync(path.join(DEMO, 'worlds', 'Lantern Coast.json'), 'utf8'));
  ok(header.pieces.length <= Object.keys(allPieces.entries).length + 6, 'and not the whole library by habit');
  const bare = await get(port, '/api/export?compress=0&' + q + '&labels=0');
  ok(PKG.readHeader(bare.body.split('\n')[0]).pieces.length === 0, 'labels off: no pieces');
  const one = await get(port, `/api/export?compress=0&from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&run=beta`);
  ok(/_run-beta\.pa-package\.jsonl/.test(one.headers['content-disposition'] || '') && one.body.split('\n').filter(Boolean).length - 1 === Math.floor(n1 / 2), 'one run only: its name says so');
  const badRange = await get(port, '/api/export?compress=0&from=0:nothing');
  ok(badRange.status === 400 && badRange.json && badRange.json.code === 'PA-EXPORT-RANGE', 'a bad range is refused with its code');

  // --- reading a package back -----------------------------------------------------------
  fs.writeFileSync(path.join(W, 'imports', fileName), res.body);
  const list = (await get(port, '/api/sessions'));
  const imp = list.json.sessions.find(x => x.name === fileName);
  ok(imp && imp.imported === true && imp.kind === 'package' && !('file' in imp), 'a package in the imports folder is listed as imported, without its path');
  ok(!list.body.includes(W), 'the session list holds no folder path');
  const v = (await get(port, '/api/session?id=' + enc(imp.id))).json;
  ok(v.items.length === p.count && v.items[0].n === 1 && v.items[v.items.length - 1].n === p.count, 'its turns are numbered 1 to N in the package');
  ok(v.items[0].origin.session === 'session_2026-03-01T10-00-00-000Z' && v.items[0].origin.n === 10, 'each turn keeps where it came from');
  ok(v.package && v.package.sessions.length === 3 && v.package.pieces === header.pieces.length && v.versions.imported === true, 'the package line: sessions, pieces, marked imported');
  ok(v.items.some(i => i.run === 'alpha'), 'run tags are found in received turns too (with the reader\'s own pattern)');
  const r1 = (await get(port, `/api/record?id=${enc(imp.id)}&n=1`)).json;
  ok(r1.libraryLoaded === header.pieces.length && r1.sections.some(sc => sc.contains.some(x => x.kind === 'lorebook')), 'a received turn is labelled with the package\'s own pieces', r1.libraryLoaded);
  const own1 = (await get(port, `/api/record?id=${enc(id('session_2026-03-01T10-00-00-000Z'))}&n=10`)).json;
  const labels = d => d.sections.map(sc => sc.contains.map(x => x.label).join('|')).join('/');
  ok(labels(r1) === labels(own1), 'the same labels as the sender saw', labels(r1).slice(0, 80));
  const firstOf2 = v.items.findIndex(i => i.origin.session === 'session_2026-03-02T10-00-00-000Z');
  const r2 = (await get(port, `/api/record?id=${enc(imp.id)}&n=${firstOf2 + 1}`)).json;
  ok(r2.entered.length === 0 && r2.sections.every(sc => !sc.isNew), 'the first turn of the next session is not compared with the last of the one before');

  // --- hostile packages -----------------------------------------------------------------
  const write = (name, text) => fs.writeFileSync(path.join(W, 'imports', name), text);
  write('not-a-package.pa-package.jsonl', '{"hello":"world"}\n{"s":0,"rec":{}}\n');
  write('newer.pa-package.jsonl', JSON.stringify({ format: 'promptassay-package', version: 99 }) + '\n');
  write('evil;name.pa-package.jsonl', lines[0] + '\n');
  write('notes.txt', 'not a package');
  const junkHeader = { format: 'promptassay-package', version: 1, made: { tool: { x: 1 } }, range: 5,
    sessions: [{ name: { a: 1 }, count: -4, summary: { frontend: 'x', modelServer: { server: [1], models: 'no' } } }, null],
    pieces: [null, { label: 7, kind: 'evil', content: 'A lantern is lit on the cliff path every night of the storm season.' }, { content: 5 }] };
  const junkLines = [
    JSON.stringify(junkHeader),
    'not json at all',
    JSON.stringify({ s: 0, n: 1, rec: null }),
    JSON.stringify({ s: 9, n: 2, rec: { request: { messages: [] } } }),
    JSON.stringify({ s: 0, n: 3, rec: { request: 'a string' } }),
    JSON.stringify({ s: 0, n: 4, rec: { request: { messages: [null, 5, { role: { r: 1 }, content: { c: 1 } }, { role: 'user', content: [null, { text: 7 }, { text: 'hello' }] }], prompt: 9, temperature: 0.7, nested: { a: { b: 1 } }, __proto__: { polluted: true } }, flags: [null, 5, { name: { x: 1 }, severity: 'catastrophic', match: ['m'] }], reply: { r: 1 }, seconds: 'slow', swipe: 'yes', time: 12 } }),
    JSON.stringify({ s: 1, n: 5, rec: { request: { prompt: '<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n' }, reply: 'ok' } }),
  ];
  write('junk.pa-package.jsonl', junkLines.join('\n') + '\n');
  const after = (await get(port, '/api/sessions')).json.sessions;
  const names = after.filter(x => x.imported).map(x => x.name);
  ok(!names.includes('evil;name.pa-package.jsonl') && !names.includes('notes.txt'), 'files with other names are not listed');
  for (const n of ['not-a-package.pa-package.jsonl', 'newer.pa-package.jsonl']) {
    const vv = await get(port, '/api/session?id=' + enc('import:' + n));
    ok(vv.status === 200 && vv.json.items.length === 0 && /not a PromptAssay package|not one this PromptAssay reads/.test(vv.json.package.problem || ''), `${n}: shown as unreadable, no crash`, vv.json && vv.json.package && vv.json.package.problem);
  }
  const jv = await get(port, '/api/session?id=' + enc('import:junk.pa-package.jsonl'));
  ok(jv.status === 200 && jv.json.items.length === 2 && jv.json.package.skipped === 4, 'junk lines skipped, usable ones kept', jv.json && `${jv.json.items.length} kept, ${jv.json.package.skipped} skipped`);
  ok(jv.json.package.sessions[0].name === '[object Object]' || typeof jv.json.package.sessions[0].name === 'string', 'odd header fields come back as text');
  const jr = await get(port, '/api/record?id=' + enc('import:junk.pa-package.jsonl') + '&n=1');
  ok(jr.status === 200 && Array.isArray(jr.json.sections), 'an odd-shaped turn is taken apart without a crash', jr.status);
  ok(jr.json.flags.length === 1 && jr.json.flags[0].severity === 'warning' && typeof jr.json.flags[0].name === 'string' && typeof jr.json.flags[0].match === 'string', 'its flags are cleaned');
  ok(jr.json.reply === '' && jr.json.seconds === null && jr.json.swipe === false && !('nested' in jr.json.settings) && jr.json.settings.temperature === 0.7, 'its reply, numbers and settings are cleaned');
  ok(({}).polluted === undefined && Object.prototype.polluted === undefined, 'nothing reached the object prototype');
  ok(jr.json.libraryLoaded === 1, 'only the usable piece was kept for labelling', jr.json.libraryLoaded);
  const jt = await get(port, '/api/record?id=' + enc('import:junk.pa-package.jsonl') + '&n=2');
  ok(jt.status === 200 && jt.json.mode === 'text', 'a received text-completion turn is read as one');

  // Security review 9 Dec, replayed: a line over the limit is skipped by its size alone; a package of
  // more turns than the cap is read up to the cap; pieces built to make labelling slow no longer do.
  write('bigline.pa-package.jsonl', JSON.stringify({ format: 'promptassay-package', version: 1, sessions: [{ name: 's' }] }) + '\n'
    + '{"s":0,"rec":{"request":{"messages":[{"role":"user","content":"' + 'x'.repeat(PKG.LIMITS.lineBytes + 10) + '"}]}}}\n'
    + JSON.stringify({ s: 0, n: 1, rec: { request: { messages: [{ role: 'user', content: 'fine' }] } } }) + '\n');
  let t0 = Date.now();
  const big = await get(port, '/api/session?id=' + enc('import:bigline.pa-package.jsonl'));
  ok(big.status === 200 && big.json.items.length === 1 && big.json.package.skipped === 1, 'a turn line over the size limit is skipped without being read', `${Date.now() - t0} ms`);
  const many = [JSON.stringify({ format: 'promptassay-package', version: 1, sessions: [{ name: 's' }] })];
  for (let i = 0; i < PKG.LIMITS.turns + 5000; i++) many.push('{"s":0,"rec":{}}');
  write('many.pa-package.jsonl', many.join('\n') + '\n');
  t0 = Date.now();
  const mv = await get(port, '/api/session?id=' + enc('import:many.pa-package.jsonl'));
  ok(mv.status === 200 && mv.json.items.length === PKG.LIMITS.turns && mv.json.package.cut === PKG.LIMITS.turns, 'a package is read up to the turn cap and says so', `${Date.now() - t0} ms`);
  const base = Array.from({ length: 3000 }, (_, i) => String.fromCharCode(97 + ((i * 7919) % 26))).join('');
  const slowPieces = Array.from({ length: 2000 }, (_, i) => ({ label: 'p' + i, kind: 'lorebook', content: base.slice(i, i + 24) + '{{user}}zyxwvutsrqponmlkjihgf' }));
  write('slow.pa-package.jsonl', JSON.stringify({ format: 'promptassay-package', version: 1, sessions: [{ name: 's' }], pieces: slowPieces }) + '\n'
    + JSON.stringify({ s: 0, n: 1, rec: { request: { messages: [{ role: 'system', content: base.repeat(200) }] } } }) + '\n');
  t0 = Date.now();
  const slow = await get(port, '/api/record?id=' + enc('import:slow.pa-package.jsonl') + '&n=1');
  const took = Date.now() - t0;
  ok(slow.status === 200 && took < 8000, 'pieces made to slow labelling down no longer freeze it (22 s before the fix)', took + ' ms');
  try {
    fs.symlinkSync(path.join(W, 'imports', fileName), path.join(W, 'imports', 'linked.pa-package.jsonl'));
    const linked = (await get(port, '/api/sessions')).json.sessions.some(x => x.name === 'linked.pa-package.jsonl');
    ok(!linked, 'a link in the imports folder is not followed');
  } catch (e) { ok(true, 'a link in the imports folder is not followed (links not allowed here: ' + e.code + ')'); }
  const keyDir = path.join(W, 'logs', 'session_2026-03-04T10-00-00-000Z');
  fs.mkdirSync(keyDir, { recursive: true });
  fs.writeFileSync(path.join(keyDir, 'records.jsonl'), JSON.stringify({ n: 1, request: { messages: [{ role: 'user', content: 'hi' }], api_key: 'sk-SECRET-123' }, reply: 'ok' }) + '\n');
  const keyed = await get(port, `/api/export?compress=0&from=${enc(id('session_2026-03-04T10-00-00-000Z'))}`);
  ok(keyed.status === 200 && !keyed.body.includes('sk-SECRET-123'), 'a key sent in the request body is left out of the package');

  // --- 0.5.0.1 (design review 9 Dec): F1 settings kept, F2 cut short, F3 sender's tags, F4 untagged, sender's note ---
  const setDir = path.join(W, 'logs', 'session_2026-03-05T10-00-00-000Z');
  fs.mkdirSync(setDir, { recursive: true });
  fs.writeFileSync(path.join(setDir, 'records.jsonl'), [
    { n: 1, request: { messages: [{ role: 'system', content: '[[run:keep1]]\nhello' }], max_tokens: 300, max_new_tokens: 300, ban_eos_token: false, skip_special_tokens: true, api_key: 'sk-SECRET-9', apiKey: 'k', Authorization: 'Bearer x', access_token: 't' }, reply: 'a' },
    { n: 2, request: { messages: [{ role: 'system', content: 'no tag here' }] }, reply: 'b' },
    { n: 3, request: { messages: [{ role: 'system', content: 'none here either' }] }, reply: 'c' },
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const sid5 = enc(id('session_2026-03-05T10-00-00-000Z'));
  const setPkg = await get(port, `/api/export?compress=0&from=${sid5}&note=${enc('it lost the plot at turn 2 <b>x</b>')}`);
  const setLines = setPkg.body.split('\n').filter(Boolean);
  const r1s = JSON.parse(setLines[1]).rec.request;
  ok(r1s.max_tokens === 300 && r1s.max_new_tokens === 300 && r1s.ban_eos_token === false && r1s.skip_special_tokens === true, 'F1: max_tokens and the other *token* settings are kept');
  ok(!setPkg.body.includes('sk-SECRET-9') && !('apiKey' in r1s) && !('Authorization' in r1s) && !('access_token' in r1s), 'F1: the secrets still go');
  ok(JSON.parse(setLines[1]).run === 'keep1' && !('run' in JSON.parse(setLines[2])), 'F3: each turn line carries its run tag as the sender found it');
  const setHeader = JSON.parse(setLines[0]);
  ok(setHeader.senderNote === 'it lost the plot at turn 2 <b>x</b>' && typeof setHeader.runTagPattern === 'string' && setHeader.runTagPattern.length > 0, 'the header carries the sender\'s note and pattern');
  const untaggedPlan = (await get(port, `/api/export-plan?from=${sid5}&untagged=1`)).json;
  ok(untaggedPlan.count === 2 && untaggedPlan.untagged === true && untaggedPlan.untaggedCount === 2, 'F4: the plan can take only the turns with no run tag', JSON.stringify(untaggedPlan).slice(0, 100));
  const allTagged = (await get(port, `/api/export-plan?from=${enc(id('session_2026-03-02T10-00-00-000Z'))}&untagged=1`)).json;
  ok(/every turn in that range has a run tag/.test(allTagged.problem || ''), 'F4: a range with none untagged says so');
  // The reader's pattern differs from the sender's: the sender's tags are still seen.
  const otherTag = setLines.map((l, i) => i === 0 ? l : l.replace('[[run:keep1]]', 'RUNX=keep1'));
  otherTag[1] = JSON.stringify({ ...JSON.parse(otherTag[1]), run: 'sender-own' });
  write('sendertags.pa-package.jsonl', otherTag.join('\n') + '\n');
  const sv = (await get(port, '/api/session?id=' + enc('import:sendertags.pa-package.jsonl'))).json;
  ok(sv.items[0].run === 'sender-own' && sv.runTags.runs['sender-own'] === 1, 'F3: the reader uses the sender\'s tag, even where its own pattern finds nothing');
  ok(sv.package.senderNote === 'it lost the plot at turn 2 <b>x</b>', 'the sender\'s note reaches the reader (as text)');
  // F2: a file cut short.
  write('cut.pa-package.jsonl', setLines.slice(0, 2).join('\n') + '\n');
  const cv = (await get(port, '/api/session?id=' + enc('import:cut.pa-package.jsonl'))).json;
  ok(cv.package.short && cv.package.short.got === 1 && cv.package.short.expected === 3, 'F2: a package cut short is noticed', JSON.stringify(cv.package.short));
  ok(!sv.package.short, 'F2: a whole package is not called short');

  // --- 0.5.1.0: compressed packages ----------------------------------------------------------
  const zlib = require('zlib');
  const cq = `from=${enc(id('session_2026-03-01T10-00-00-000Z'))}&to=${enc(id('session_2026-03-03T10-00-00-000Z'))}`;
  const plain = await get(port, '/api/export?compress=0&' + cq);
  const packed = await H.request({ port, pathName: '/api/export?' + cq, raw: true });
  const packedName = ((packed.headers['content-disposition'] || '').match(/filename="([^"]+)"/) || [])[1] || '';
  ok(packed.status === 200 && packedName.endsWith('.pa-package.jsonl.br') && PKG.PACKAGE_NAME_RE.test(packedName), 'saving is compressed by default (.br)', packedName);
  const packedBuf = Buffer.isBuffer(packed.body) ? packed.body : Buffer.from(packed.body, 'latin1');
  const unpackedText = PKG.unpack(packedBuf).toString('utf8');
  ok(unpackedText.split('\n').slice(1).join('\n') === plain.body.split('\n').slice(1).join('\n'), 'it unpacks to the same turns as the plain file');
  ok(packedBuf.length * 3 < Buffer.byteLength(plain.body), 'and is several times smaller', `${Buffer.byteLength(plain.body)} -> ${packedBuf.length} bytes`);
  fs.writeFileSync(path.join(W, 'imports', packedName), packedBuf);
  const pl = (await get(port, '/api/sessions')).json.sessions.find(x => x.name === packedName);
  ok(pl && pl.imported && !('file' in pl), 'a compressed package in the imports folder is listed');
  const pv = (await get(port, '/api/session?id=' + enc(pl.id))).json;
  ok(pv.items.length === unpackedText.split('\n').filter(Boolean).length - 1 && !pv.package.problem && !pv.package.short, 'it is read in full', pv.items.length);
  const pr = (await get(port, `/api/record?id=${enc(pl.id)}&n=3`)).json;
  ok(Array.isArray(pr.sections) && pr.libraryLoaded > 0, 'its turns are taken apart and labelled');
  write('damaged.pa-package.jsonl.br', packedBuf.subarray(0, Math.floor(packedBuf.length / 2)));
  const dv = (await get(port, '/api/session?id=' + enc('import:damaged.pa-package.jsonl.br'))).json;
  ok(dv.items.length === 0 && /damaged/.test(dv.package.problem || ''), 'a damaged compressed file is said to be damaged', dv.package.problem);
  write('notbrotli.pa-package.jsonl.br', 'just text, not compressed');
  const nb = (await get(port, '/api/session?id=' + enc('import:notbrotli.pa-package.jsonl.br'))).json;
  ok(nb.items.length === 0 && !!nb.package.problem, 'a .br file that is not compressed is refused');
  const bomb = zlib.brotliCompressSync(Buffer.alloc(8 * 1024 * 1024));
  let bombMsg = '';
  try { PKG.unpack(bomb, 1024 * 1024); } catch (e) { bombMsg = e.message; }
  ok(/unpacks to more than 1 MB/.test(bombMsg) && bomb.length < 10000, 'a small file that unpacks past the cap is refused before it is held (zip bomb)', `${bomb.length} bytes -> refused: ${bombMsg}`);
  fs.writeFileSync(path.join(W, 'imports', 'huge.pa-package.jsonl.br'), Buffer.alloc(PKG.LIMITS.compressedBytes + 1));
  const hugeListed = (await get(port, '/api/sessions')).json.sessions.some(x => x.name === 'huge.pa-package.jsonl.br');
  ok(!hugeListed, 'a compressed package over 64 MB is not listed');
  fs.rmSync(path.join(W, 'imports', 'huge.pa-package.jsonl.br'));
  const back1 = (await get(port, `/api/record?id=${enc(pl.id)}&n=1`)).json;
  const own1b = (await get(port, '/api/session?id=' + enc('import:' + fileName))).json;
  ok(back1.sections && own1b.items.length > 0, 'switching between a compressed and a plain package still reads both');

  // --- security review E (9 Dec), replayed -------------------------------------------------------
  const e1Dir = path.join(W, 'logs', 'session_2026-03-06T10-00-00-000Z');
  fs.mkdirSync(e1Dir, { recursive: true });
  fs.writeFileSync(path.join(e1Dir, 'records.jsonl'), JSON.stringify({ n: 1, endpoint: '/v1beta/models/x:generateContent?key=AIzaSECRET1',
    request: { messages: [{ role: 'user', content: 'hi' }], token: 'SECRET2', hf_token: 'SECRET3', 'x-goog-api-key': 'SECRET4',
      extra_body: { api_key: 'SECRET5', top_k: 40 }, headers: { Authorization: 'SECRET6' }, api_keys: ['SECRET7'], max_tokens: 250, ban_eos_token: true },
    reply: 'ok' }) + '\n');
  const e1 = await get(port, `/api/export?compress=0&from=${enc(id('session_2026-03-06T10-00-00-000Z'))}`);
  ok(!/SECRET\d/.test(e1.body), 'E1: no secret leaves: query string, bare token, hf_token, x-goog-api-key, nested and plural keys', (e1.body.match(/SECRET\d/g) || []).join(','));
  const e1rec = JSON.parse(e1.body.split('\n')[1]).rec;
  ok(e1rec.request.max_tokens === 250 && e1rec.request.ban_eos_token === true && e1rec.request.extra_body.top_k === 40 && e1rec.endpoint === '/v1beta/models/x:generateContent', 'E1: settings and the address path stay');
  write('badrun.pa-package.jsonl', [JSON.stringify({ format: 'promptassay-package', version: 1, sessions: [{ name: 's' }], senderNote: 'a‮b' }),
    '{"s":0,"run":{"toString":1},"rec":{"time":{"toString":1},"request":{"messages":[{"role":"user","content":"x"}]}}}',
    '{"s":0,"rec":{"request":{"messages":[{"role":"user","content":"y"}]}}}'].join('\n') + '\n');
  const br = await get(port, '/api/session?id=' + enc('import:badrun.pa-package.jsonl'));
  ok(br.status === 200 && br.json.items.length === 2 && br.json.items[0].run === null, 'E2: an object where a run tag or time should be is ignored, not a crash', br.status);
  ok(br.json.package.senderNote === 'ab', 'E7: bidi controls are taken out of received text');
  // E3: two compressed packages in turn are each unpacked once.
  const p2 = packedBuf;
  fs.writeFileSync(path.join(W, 'imports', 'second.pa-package.jsonl.br'), p2);
  for (const nm of [packedName, 'second.pa-package.jsonl.br']) await get(port, '/api/session?id=' + enc('import:' + nm));
  let t3 = Date.now();
  for (let i = 0; i < 6; i++) await get(port, `/api/record?id=${enc('import:' + (i % 2 ? packedName : 'second.pa-package.jsonl.br'))}&n=2`);
  ok(Date.now() - t3 < 3000, 'E3: switching between two compressed packages does not unpack each time', `${Date.now() - t3} ms for 6`);
  // E5: a cancelled compressed download leaves the server answering.
  await new Promise(resolve => {
    const r = require('http').get({ host: '127.0.0.1', port, path: '/api/export?' + cq, headers: { host: `127.0.0.1:${port}` } }, res => { res.once('data', () => { r.destroy(); resolve(); }); });
    r.on('error', () => resolve());
  });
  await H.sleep(300);
  ok((await get(port, '/api/about')).status === 200, 'E5: after a cancelled download the server still answers');

  // --- nothing new can be posted or reached from elsewhere ------------------------------
  const post = await H.request({ port, method: 'POST', pathName: '/api/export?compress=0&' + q, body: { a: 1 }, headers: { origin: `http://127.0.0.1:${port}` } });
  ok(post.status === 405, 'POST to the export address is refused (read-only)', post.status);
  const upload = await H.request({ port, method: 'POST', pathName: '/api/import', body: { a: 1 }, headers: { origin: `http://127.0.0.1:${port}` } });
  ok(upload.status === 405, 'there is no upload address', upload.status);
  const cross = await get(port, '/api/export?compress=0&' + q, { 'sec-fetch-site': 'cross-site' });
  ok(cross.status === 403, 'another site cannot make the browser fetch a package', cross.status);
  const evilHost = await get(port, '/api/export?compress=0&' + q, { host: 'evil.example:' + port });
  ok(evilHost.status === 403, 'a strange Host header is refused (DNS rebinding)', evilHost.status);
  pa.proc.kill();

  // --- a refused pattern, and tags off --------------------------------------------------
  fs.writeFileSync(path.join(W, 'settings.json'), JSON.stringify({ logDirs: [path.join(W, 'logs')], showDemo: false, showThanks: false, importDir: path.join(W, 'imports'), runTagPattern: '(a+)+' }));
  pa = await H.startTool(H.PA, env);
  const refused = (await get(pa.port, '/api/session?id=' + enc(id('session_2026-03-01T10-00-00-000Z')))).json;
  ok(refused.runTags.on === false && /must be literal text/.test(refused.runTags.problem || '') && refused.items.every(i => i.run === null), 'a refused pattern: tags off, the reason given');
  const errs = (await get(pa.port, '/api/errors')).json;
  ok(errs.recent.some(e => e.code === 'PA-RUN-PATTERN') && !!errs.codes['PA-RUN-PATTERN'], 'and noted with its code PA-RUN-PATTERN');
  const report = (await get(pa.port, '/api/diagnostic')).json.text;
  ok(/Run tags/i.test(report) && /REFUSED/.test(report) && /Received packages/.test(report), 'the diagnostic report says so, and counts received packages');
  pa.proc.kill();
  fs.writeFileSync(path.join(W, 'settings.json'), JSON.stringify({ logDirs: [path.join(W, 'logs')], showDemo: false, showThanks: false, importDir: path.join(W, 'imports'), runTagPattern: '' }));
  pa = await H.startTool(H.PA, env);
  const offView = (await get(pa.port, '/api/session?id=' + enc(id('session_2026-03-01T10-00-00-000Z')))).json;
  ok(offView.runTags.on === false && offView.runTags.problem === null && offView.items.every(i => i.run === null), 'an empty pattern: tags off, no problem');
  pa.proc.kill();

  c.done('test_packages.js');
})().catch(e => { console.log('FAIL  crashed: ' + e.stack); process.exitCode = 1; });
