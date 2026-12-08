// PromptAssay 0.5.0.0, built 9 Dec 2026. Part of the Wellspring tools.
// Directed by Harahel-Whot. Written by Claude Opus 5.5 (Anthropic).
// Licence: MIT (see LICENSE.txt). Source: https://github.com/Harahel-Whot/contextweir

// ============================================================================
// Run tags and log packages (pure functions: no files, no server)
// ----------------------------------------------------------------------------
// RUN TAGS. A card or script may write a short tag into its prompt, by default
//   [[run:20261209-111012-417]]
// so that turns from different chats (two people on one model, two test runs
// at once) can be told apart in one session. PromptAssay finds the tag while
// reading; the pattern is a setting ("runTagPattern"), so any card can use its
// own form. The first capture group is the tag (the whole match if there is
// no group). Patterns are screened for the shapes that can freeze a program,
// and only the first part of each message is searched.
//
// PACKAGES. A package is a range of turns saved to share: one JSON Lines file
// (*.pa-package.jsonl). Line 1 is the header; every later line is one turn:
//   { "s": <index into header.sessions>, "n": <the turn's number there>, "rec": <the record> }
// The header lists the sessions the turns came from (with the versions they
// were recorded with), the range, and the lorebook and card pieces those
// turns contained, so the reader sees the labels without the sender's files.
// A received package is UNTRUSTED: everything read from it is checked,
// clipped and given a fixed shape here before PromptAssay uses it.
// ============================================================================

'use strict';

const PACKAGE_FORMAT = 'promptassay-package';
const PACKAGE_VERSION = 1;
const PACKAGE_SUFFIX = '.pa-package.jsonl';
// A package file name PromptAssay will list: plain characters only, no folders.
const PACKAGE_NAME_RE = /^[A-Za-z0-9 ._()+-]{1,160}\.pa-package\.jsonl$/;

const LIMITS = {
  patternChars: 200,          // longest run tag pattern accepted
  searchChars: 20000,         // characters searched for the tag at the start of each message
  tagChars: 60,               // longest tag kept
  headerBytes: 16 * 1024 * 1024,   // longest header line (it carries the pieces)
  lineBytes: 64 * 1024 * 1024,     // longest turn line
  fileBytes: 1024 * 1024 * 1024,   // largest package listed (1 GB)
  sessions: 5000,             // most sessions one package may name
  pieces: 20000,              // most pieces one package may carry
  pieceChars: 200000,         // longest piece text
  labelChars: 200,
};

const DEFAULT_RUN_TAG_PATTERN = '\\[\\[run:([A-Za-z0-9._-]{1,40})\\]\\]';

// ----------------------------------------------------------------------------
// Run tags
// ----------------------------------------------------------------------------

// A quantified group that is itself quantified, e.g. (a+)+ or (\w*)*: the classic shape
// that makes a regular expression take forever on some text. Also back-references.
const RISKY_PATTERN_RE = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)|\\[1-9]/;

// Turn the setting into a regular expression. Returns { re, problem }:
// re is null when tags are off (an empty setting) or the pattern was refused.
function compileRunPattern(source) {
  if (source === undefined || source === null) source = DEFAULT_RUN_TAG_PATTERN;
  if (typeof source !== 'string') return { re: null, problem: 'runTagPattern must be text' };
  if (!source.trim()) return { re: null, problem: null };   // switched off on purpose
  if (source.length > LIMITS.patternChars) return { re: null, problem: `runTagPattern is longer than ${LIMITS.patternChars} characters` };
  if (RISKY_PATTERN_RE.test(source)) return { re: null, problem: 'runTagPattern has a repeated group or a back-reference, which can freeze a search' };
  try {
    return { re: new RegExp(source), problem: null };
  } catch (e) {
    return { re: null, problem: `runTagPattern is not a valid pattern (${e.name})` };
  }
}

// Keep a found tag printable and short.
function cleanTag(t) {
  const s = String(t || '').replace(/[^\x21-\x7e]/g, '').slice(0, LIMITS.tagChars);
  return s || null;
}

// The run tag in a list of texts (the prompt's messages, in order), or null.
function findRunTag(re, texts) {
  if (!re) return null;
  for (const t of texts) {
    if (typeof t !== 'string' || !t) continue;
    const m = re.exec(t.length > LIMITS.searchChars ? t.slice(0, LIMITS.searchChars) : t);
    if (m) return cleanTag(m[1] !== undefined ? m[1] : m[0]);
  }
  return null;
}

// ----------------------------------------------------------------------------
// Packages: writing
// ----------------------------------------------------------------------------

// A file name for a package: the first and last session stamps and turn numbers.
function packageFileName(from, to, run) {
  const stamp = name => String(name).replace(/^(session|run)_/, '').replace(/[^0-9TZ-]/g, '').slice(0, 24) || 'x';
  const tag = run ? '_run-' + String(run).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) : '';
  return `log_${stamp(from.session)}_n${from.n}_to_${stamp(to.session)}_n${to.n}${tag}${PACKAGE_SUFFIX}`;
}

function makeHeader({ tool, version, made, from, to, run, sessions, pieces, count }) {
  return {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    made: { tool, version, time: made },
    note: 'Holds the full prompts and replies of these turns, as they were sent and received.',
    range: { from, to, run: run || null, count },
    sessions,
    pieces,
  };
}

// ----------------------------------------------------------------------------
// Packages: reading (untrusted input)
// ----------------------------------------------------------------------------

const str = (v, n) => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);
const int = v => (Number.isInteger(v) && v >= 0 && v < 1e9 ? v : null);
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

function cleanVersionOf(v) {
  if (!isObj(v)) return null;
  return { name: str(v.name, 60) || '?', version: str(v.version, 30) || '?', ...(v.note ? { note: str(v.note, 80) } : {}) };
}

// One session entry of a header, in a fixed shape.
function cleanSession(s) {
  if (!isObj(s)) return { name: '?', kind: 'contextweir', count: 0, summary: null };
  const sum = isObj(s.summary) ? s.summary : null;
  const ms = sum && isObj(sum.modelServer) ? sum.modelServer : null;
  return {
    name: str(s.name, 80) || '?',
    kind: s.kind === 'old-logger' ? 'old-logger' : 'contextweir',
    count: int(s.count) || 0,
    summary: sum ? {
      tool: str(sum.tool, 60),
      toolVersion: str(sum.toolVersion, 30),
      frontend: cleanVersionOf(sum.frontend),
      modelServer: ms ? {
        server: cleanVersionOf(ms.server),
        reachable: ms.reachable === true,
        models: Array.isArray(ms.models) ? ms.models.slice(0, 5).map(m => str(m, 120)) : [],
      } : null,
      hasFrontend: 'frontend' in sum,
    } : null,
  };
}

// The header line of a received package. Throws an Error with a plain message if it is not one.
function readHeader(line) {
  if (typeof line !== 'string' || !line.trim()) throw new Error('the file is empty');
  if (Buffer.byteLength(line) > LIMITS.headerBytes) throw new Error('the header is too large');
  let h;
  try { h = JSON.parse(line); } catch (_) { throw new Error('the first line is not JSON'); }
  if (!isObj(h) || h.format !== PACKAGE_FORMAT) throw new Error('not a PromptAssay package');
  if (h.version !== PACKAGE_VERSION) throw new Error(`package version ${str(h.version, 10)} is not one this PromptAssay reads`);
  const made = isObj(h.made) ? h.made : {};
  const range = isObj(h.range) ? h.range : {};
  const end = e => (isObj(e) ? { session: str(e.session, 80), n: int(e.n) } : { session: '', n: null });
  const sessions = Array.isArray(h.sessions) ? h.sessions.slice(0, LIMITS.sessions).map(cleanSession) : [];
  const pieces = [];
  if (Array.isArray(h.pieces)) {
    for (const p of h.pieces.slice(0, LIMITS.pieces)) {
      if (!isObj(p) || typeof p.content !== 'string') continue;
      pieces.push({
        label: str(p.label, LIMITS.labelChars) || 'piece',
        kind: p.kind === 'card' ? 'card' : 'lorebook',
        content: p.content.slice(0, LIMITS.pieceChars),
      });
    }
  }
  return {
    made: { tool: str(made.tool, 40), version: str(made.version, 30), time: str(made.time, 40) },
    range: { from: end(range.from), to: end(range.to), run: range.run ? cleanTag(range.run) : null, count: int(range.count) },
    sessions,
    pieces,
  };
}

// A flag from a received record: { name, severity, match, target? } as short text.
function cleanFlag(f) {
  if (!isObj(f)) return null;
  const severity = ['note', 'warning', 'serious'].includes(f.severity) ? f.severity : 'warning';
  return {
    name: str(f.name, 120) || 'flag',
    severity,
    match: str(f.match, 400),
    ...(f.target === 'reply' || f.target === 'prompt' ? { target: f.target } : {}),
  };
}

// A message from a received request: a role (short text) and content (text, or a list of
// text parts). Anything else in it is dropped.
function cleanMessage(m) {
  if (!isObj(m)) return null;
  let content = '';
  if (typeof m.content === 'string') content = m.content;
  else if (Array.isArray(m.content)) content = m.content.filter(isObj).map(part => ({ type: 'text', text: str(part.text, 4e6) }));
  return { role: str(m.role, 40) || 'unknown', content, ...(typeof m.name === 'string' ? { name: str(m.name, 120) } : {}) };
}

// A record from a received package, rebuilt in the shape PromptAssay reads, so nothing in the
// file can surprise the code that shows it. The request keeps its messages (or its prompt) and
// its plain settings (numbers, text, true/false and short lists of those); nested objects go.
function cleanRecord(rec) {
  const req = isObj(rec.request) ? rec.request : null;
  let request;
  if (req) {
    request = {};
    for (const [k, v] of Object.entries(req).slice(0, 200)) {
      const key = str(k, 60);
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (key === 'messages') {
        if (Array.isArray(v)) request.messages = v.slice(0, 5000).map(cleanMessage).filter(Boolean);
      } else if (key === 'prompt') {
        if (typeof v === 'string') request.prompt = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') request[key] = v;
      else if (typeof v === 'string') request[key] = str(v, 2000);
      else if (Array.isArray(v)) request[key] = v.slice(0, 50).filter(x => ['string', 'number', 'boolean'].includes(typeof x)).map(x => (typeof x === 'string' ? str(x, 200) : x));
    }
  }
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    ...(request ? { request } : {}),
    time: str(rec.time, 40) || null,
    seconds: num(rec.seconds),
    swipe: rec.swipe === true,
    endpoint: str(rec.endpoint, 120),
    status: num(rec.status),
    replyShape: rec.replyShape ? str(rec.replyShape, 30) : null,
    reply: typeof rec.reply === 'string' ? rec.reply : '',
    flags: Array.isArray(rec.flags) ? rec.flags.slice(0, 200).map(cleanFlag).filter(Boolean) : [],
  };
}

// One turn line of a received package: { s, n, rec } with rec rebuilt by cleanRecord, or null
// to skip a line that is not a turn.
function readTurnLine(line, sessionCount) {
  if (typeof line !== 'string' || Buffer.byteLength(line) > LIMITS.lineBytes) return null;
  let t;
  try { t = JSON.parse(line); } catch (_) { return null; }
  if (!isObj(t) || !isObj(t.rec)) return null;
  const s = int(t.s);
  if (s === null || s >= sessionCount) return null;
  if (t.rec.request !== undefined && !isObj(t.rec.request)) return null;
  return { s, n: int(t.n), rec: cleanRecord(t.rec) };
}

module.exports = {
  PACKAGE_FORMAT, PACKAGE_VERSION, PACKAGE_SUFFIX, PACKAGE_NAME_RE, LIMITS, DEFAULT_RUN_TAG_PATTERN,
  compileRunPattern, findRunTag, cleanTag, packageFileName, makeHeader, readHeader, readTurnLine, cleanRecord,
};
