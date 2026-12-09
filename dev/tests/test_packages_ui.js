// Test-only: PromptAssay 0.5's page for run tags and packages, in headless Chrome, from the
// made-up demo only. Checks: the run filter appears only for a session with tags and narrows the
// list; the Package window opens on the request on show, says what the range holds, follows the
// first/last choices across sessions, and its Save link is the package; a package dropped into
// the imports folder is listed as imported, opens with its package line, and each turn says where
// it came from; no script errors. Screenshots go to packages_ui_work\ for a look by eye.
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./helpers');

const W = path.join(H.T, 'packages_ui_work');
const DEMO = path.join(H.TOOLS, 'demo');
const c = H.counter(), ok = c.ok;

function makeSession(name, tags) {
  const src = path.join(DEMO, 'logs', 'session_2026-01-01T10-00-00-000Z');
  const dir = path.join(W, 'logs', name);
  fs.mkdirSync(dir, { recursive: true });
  const lines = fs.readFileSync(path.join(src, 'records.jsonl'), 'utf8').split('\n').filter(Boolean).map((line, i) => {
    const rec = JSON.parse(line);
    if (tags) rec.request.messages[0].content = `[[run:${tags[i % tags.length]}]]\n` + rec.request.messages[0].content;
    return JSON.stringify(rec);
  });
  fs.writeFileSync(path.join(dir, 'records.jsonl'), lines.join('\n') + '\n');
  fs.copyFileSync(path.join(src, 'summary.json'), path.join(dir, 'summary.json'));
  return lines.length;
}

(async () => {
  fs.rmSync(W, { recursive: true, force: true });
  fs.mkdirSync(path.join(W, 'imports'), { recursive: true });
  const n1 = makeSession('session_2026-03-01T10-00-00-000Z', ['alpha', 'beta']);
  const n2 = makeSession('session_2026-03-02T10-00-00-000Z', null);
  fs.writeFileSync(path.join(W, 'settings.json'), JSON.stringify({
    logDirs: [path.join(W, 'logs')], showDemo: true, showThanks: false, importDir: path.join(W, 'imports'),
    worldsDir: path.join(DEMO, 'worlds'), charactersDir: path.join(DEMO, 'characters'),
  }));
  const pa = await H.startTool(H.PA, { PA_SETTINGS: path.join(W, 'settings.json'), PA_RUNNING: path.join(W, 'running.json') });
  const b = await H.browser(9353, W);
  const { js } = b;
  const waitJs = async (expr, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`return !!(${expr})`)) return true; await H.sleep(100); } return false; };
  try {
    await b.send('Page.navigate', { url: pa.url + '/' });
    ok(await waitJs(`document.querySelectorAll('#session option').length >= 4`), 'the page lists the sessions');
    const s1 = '0:session_2026-03-01T10-00-00-000Z';
    const s2 = '0:session_2026-03-02T10-00-00-000Z';

    // The newest session (no tags): no run filter.
    await js(`const s = document.querySelector('#session'); s.value = ${JSON.stringify(s2)}; s.dispatchEvent(new Event('change'));`);
    await waitJs(`document.querySelectorAll('#turns > *').length === ${n2}`);
    ok(await js(`return document.querySelector('#runFilter').hidden`), 'no run filter for a session without run tags');

    // The tagged session: the filter shows both runs and narrows the list.
    await js(`const s = document.querySelector('#session'); s.value = ${JSON.stringify(s1)}; s.dispatchEvent(new Event('change'));`);
    ok(await waitJs(`!document.querySelector('#runFilter').hidden`), 'the run filter appears for a session with run tags');
    const opts = await js(`return [...document.querySelectorAll('#runFilter option')].map(o => o.textContent)`);
    ok(opts.length === 3 && /run alpha/.test(opts[1]) && /run beta/.test(opts[2]), 'it lists each run with its count', opts.join(' | '));
    await js(`const f = document.querySelector('#runFilter'); f.value = 'beta'; f.dispatchEvent(new Event('change'));`);
    const listed = await js(`return document.querySelectorAll('#turns > *').length`);
    ok(listed === Math.floor(n1 / 2), 'picking a run narrows the turn list', listed);
    ok(await waitJs(`/run\\s*beta/.test(document.querySelector('.facts') ? document.querySelector('.facts').textContent : '')`), 'the request on show says its run');
    await js(`const f = document.querySelector('#runFilter'); f.value = ''; f.dispatchEvent(new Event('change'));`);
    ok(!(await js(`return [...document.querySelectorAll('#runFilter option')].some(o => o.value === ' none')`)), 'no "(no run tag)" choice when every turn has a tag');
    await js(`document.querySelectorAll('#turns > *')[5].click();`);   // the list shows the newest first
    await H.sleep(300);
    const onShow = await js(`return currentN`);

    // The Package window.
    await js(`document.querySelector('#exportBtn').click();`);
    ok(await js(`return document.querySelector('#exportDialog').open`), 'Package opens its window');
    ok(await waitJs(`/turns? from 1 session/.test(document.querySelector('#exPlan').textContent)`), 'it says what the range holds', await js(`return document.querySelector('#exPlan').textContent`));
    ok(await js(`return document.querySelector('#exFromS').value === ${JSON.stringify(s1)} && Number(document.querySelector('#exFromN').value) === ${onShow}`), 'it starts at the request on show', onShow);
    ok(await js(`return [...document.querySelectorAll('#exFromS option')].every(o => !o.value.startsWith('import:'))`), 'received packages are not offered as a source');
    await js(`const s = document.querySelector('#exToS'); s.value = ${JSON.stringify(s2)}; s.dispatchEvent(new Event('change')); document.querySelector('#exToEnd').click();`);
    ok(await waitJs(`/from 2 sessions/.test(document.querySelector('#exPlan').textContent)`), 'a last turn in the next session: the range spans both', await js(`return document.querySelector('#exPlan').textContent`));
    await js(`const s = document.querySelector('#exRun'); s.value = 'alpha'; s.dispatchEvent(new Event('change'));`);
    ok(await waitJs(`/run alpha/.test(document.querySelector('#exPlan').textContent)`), 'narrowed to one run', await js(`return document.querySelector('#exPlan').textContent`));
    ok(await js(`return [...document.querySelectorAll('#exRun option')].some(o => o.value === ' none' && /no run tag/.test(o.textContent))`), 'the Package window offers "(no run tag)" when the range has untagged turns');
    await js(`const s = document.querySelector('#exRun'); s.value = ' none'; s.dispatchEvent(new Event('change'));`);
    ok(await waitJs(`/no run tag/.test(document.querySelector('#exPlan').textContent) && /untagged=1/.test(document.querySelector('#exSave').getAttribute('href'))`), 'picking it narrows the package to untagged turns');
    await js(`const t = document.querySelector('#exNote'); t.value = 'look at turn 3'; t.dispatchEvent(new Event('input'));`);
    ok(await waitJs(`/note=look/.test(document.querySelector('#exSave').getAttribute('href'))`), 'the sender\'s note goes with the package');
    await js(`const t = document.querySelector('#exNote'); t.value = ''; t.dispatchEvent(new Event('input'));`);
    await js(`const s = document.querySelector('#exRun'); s.value = ''; s.dispatchEvent(new Event('change'));`);
    await waitJs(`!/run alpha/.test(document.querySelector('#exPlan').textContent)`);
    await H.sleep(400);
    await b.shot(path.join(W, 'package_window.png'));
    const href = await js(`return document.querySelector('#exSave').getAttribute('href')`);
    ok(/^\/api\/export\?/.test(href) && href.includes('fromN=' + onShow), 'Save the package links to the download', href);
    const body = await js(`const r = await fetch(${JSON.stringify(href)}); const b = new Uint8Array(await r.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return { status: r.status, cd: r.headers.get('content-disposition'), b64: btoa(s) };`);
    ok(body.status === 200 && /\.pa-package\.jsonl\.br/.test(body.cd || ''), 'the link gives the package file, compressed by default');
    await js(`const n = document.querySelector('#exFromN'); n.value = '99999'; n.dispatchEvent(new Event('input')); const t = document.querySelector('#exToN'); const s = document.querySelector('#exToS'); s.value = ${JSON.stringify(s1)}; s.dispatchEvent(new Event('change')); t.value = '99999'; t.dispatchEvent(new Event('input'));`);
    ok(await waitJs(`document.querySelector('#exSave').classList.contains('off') && /no turns/.test(document.querySelector('#exPlan').textContent)`), 'an empty range: said plainly, Save is off');
    await js(`document.querySelector('#exClose').click();`);

    // A package dropped into the imports folder.
    const name = (body.cd.match(/filename="([^"]+)"/) || [])[1];
    fs.writeFileSync(path.join(W, 'imports', name), Buffer.from(body.b64, 'base64'));
    await b.send('Page.navigate', { url: pa.url + '/' });
    ok(await waitJs(`[...document.querySelectorAll('#session option')].some(o => o.textContent.startsWith('imported:'))`), 'the received package is listed as imported');
    await js(`const s = document.querySelector('#session'); s.value = ${JSON.stringify('import:' + name)}; s.dispatchEvent(new Event('change'));`);
    ok(await waitJs(`/Imported package/.test(document.querySelector('#versions').textContent)`), 'it opens with its package line', await js(`return document.querySelector('#versions').textContent.slice(0, 160)`));
    ok(await waitJs(`/from\\s*session_2026-03-0/.test(document.querySelector('.facts') ? document.querySelector('.facts').textContent : '')`), 'each turn says where it came from');
    ok(await js(`return /from the package/.test(document.querySelector('.facts').textContent)`), 'and that its labels come from the package');
    ok(await js(`return !/Sender's note/.test(document.querySelector('#versions').textContent)`), 'no note line when the sender wrote none');
    await H.sleep(300);
    await b.shot(path.join(W, 'imported.png'));
    ok(b.problems.length === 0, 'no script errors on the page', b.problems.join(' | ').slice(0, 200));
  } finally {
    b.close();
    pa.proc.kill();
  }
  c.done('test_packages_ui.js');
})().catch(e => { console.log('FAIL  crashed: ' + e.stack); process.exitCode = 1; });
