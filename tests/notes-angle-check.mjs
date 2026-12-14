// case: note-cut
// rule: note-keeps-text
// Replay and unit test for P1, "notes keep every character": the real markdownToBlocks of lib/notes-convert.ts must
// keep the less-than sign and everything after it, and refuse a write whose ending was lost. Run:
// node --experimental-strip-types --no-warnings tests/notes-angle-check.mjs   (Node 22.6+; the sign is written LT below)
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const LT = String.fromCharCode(60);
const GT = String.fromCharCode(62);
const FENCE = '```';
const EMPTY = pathToFileURL(join(ROOT, 'node_modules/server-only/empty.js')).href;
// lib/notes-convert.ts imports 'server-only' (throws outside the server) and relative files without an extension.
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'server-only') return next(EMPTY, ctx);
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^(\.|file:)/.test(spec) && !/\.[a-z]+$/.test(spec)) return next(spec + '.ts', ctx);
      throw e;
    }
  },
});
const C = await import(pathToFileURL(join(ROOT, 'lib/notes-convert.ts')).href);

let failed = 0;
const TAG = 'case: note-cut, rule: note-keeps-text:';
const show = s => JSON.stringify(s);
const t = async (name, fn) => {
  let ok = false;
  let extra = '';
  try {
    const r = await fn();
    ok = r === true || (!!r && r.ok === true);
    if (!ok) extra = r && r.extra ? r.extra : '';
  } catch (e) {
    extra = `threw ${e && e.name}: ${e && e.message}`;
  }
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${TAG} ${name}${ok ? '' : ' ' + extra}`);
};
const roundTrip = async md => C.blocksToMarkdown(await C.markdownToBlocks(md));
const has = (s, ...parts) => ({ ok: parts.every(p => s.includes(p)), extra: `got ${show(s)}, wanted ${parts.map(show).join(' and ')}` });

// Case A: the 35-character, three-paragraph text with a title between the signs.
const CASE_A = `Para one.\n\nPara ${LT}title${GT} gone?\n\nlast`;
await t('Case A has 35 characters', () => CASE_A.length === 35);
await t('Case A through markdownToBlocks then blocksToMarkdown keeps "gone?" and "last"', async () => has(await roundTrip(CASE_A), 'gone?', 'last'));
await t('Case A stores three paragraphs', async () => {
  const b = await C.markdownToBlocks(CASE_A);
  return { ok: b.length === 3, extra: `got ${b.length} blocks: ${show(C.plainText(b))}` };
});
await t('the stored block text holds the real sign and no "&lt;"', async () => {
  const b = await C.markdownToBlocks(CASE_A);
  const txt = C.plainText(b);
  const raw = JSON.stringify(b);
  return { ok: txt.includes(`Para ${LT}title${GT} gone?`) && !raw.includes('&lt;') && !raw.includes(''), extra: `plainText ${show(txt)}` };
});
await t('words between the signs are kept ("session id")', async () => has(await roundTrip(`Open ${LT}session id${GT} then go on and on.\n\nend`), 'session id', 'end'));

// An app-typed sign (blocks from the editor never pass through markdown) survives an agent's edit of another word.
await t('an app-typed sign survives an unrelated edit', async () => {
  const block = { id: 'b1', type: 'paragraph', props: {}, content: [{ type: 'text', text: `keep ${LT}here${GT} old word after`, styles: {} }], children: [] };
  const md = await C.blocksToMarkdown([block]);
  const edited = await C.markdownToBlocks(md.replace('old', 'new'));
  const txt = C.plainText(edited);
  return { ok: txt.includes(`${LT}here${GT}`) && txt.includes('new word after'), extra: `export ${show(md)}, after edit ${show(txt)}` };
});

// Kept: each place a sign can sit.
const kept = [
  ['a generic type', `Use List${LT}string${GT} here.\n\nafter`, `List${LT}string${GT}`],
  ['a backslash before the sign', `a \\${LT} b is less.\n\nafter`, `${LT} b`],
  ['the sign in a heading', `# Head ${LT}x${GT} y\n\nafter`, `${LT}x${GT} y`],
  ['the sign in a list', `- one ${LT}a${GT} two\n- three\n\nafter`, `${LT}a${GT} two`],
  ['the sign in a table cell', `| a | b |\n|---|---|\n| ${LT}c${GT} | d |\n\nafter`, `${LT}c${GT}`],
  ['the sign in a code fence', `${FENCE}html\n${LT}div${GT}hi${LT}/div${GT}\n${FENCE}\n\nafter`, `${LT}div${GT}hi${LT}/div${GT}`],
  ['the sign in a code span', `use \`${LT}b${GT}\` for bold and more.\n\nafter`, `${LT}b${GT}`],
  ['the sign in link text', `see [${LT}x${GT} page](https://a.test/p) now.\n\nafter`, `${LT}x${GT} page`],
  ['the sign in a link target', `see [page](https://a.test/p?a=${LT}1) now.\n\nafter`, `a=${LT}1`],
];
for (const [name, md, want] of kept) {
  await t(`kept: ${name}`, async () => {
    const b = await C.markdownToBlocks(md);
    const s = JSON.stringify(b) + C.plainText(b);
    const back = await C.blocksToMarkdown(b);
    return { ok: (s.includes(want) || back.includes(want)) && back.includes('after'), extra: `export ${show(back)}` };
  });
}
await t('kept: the sign in an image target', async () => {
  const b = await C.markdownToBlocks(`Intro words here today.\n\n![alt words here](https://a.test/p${LT}1.png)\n\nafter`);
  const raw = JSON.stringify(b);
  return { ok: !raw.includes('%EE%80') && !raw.includes(''), extra: raw };
});
await t('br still gives a hard break, not text', async () => {
  const b = await C.markdownToBlocks(`one${LT}br${GT}two and some more words here.\n\nafter`);
  const txt = C.plainText(b);
  return { ok: txt.includes('one\ntwo') && !txt.includes(`${LT}br`), extra: `plainText ${show(txt)}` };
});

// plainText gains table text and a mention's label.
await t('plainText of "Intro" plus a table holds the last cell text', async () => {
  const b = await C.markdownToBlocks('Intro\n\n| a | b |\n|---|---|\n| c | lastcell |');
  return has(C.plainText(b), 'lastcell');
});
await t('plainText of a table cell holds a mention label', async () => {
  const b = await C.markdownToBlocks('Intro\n\n| a | b |\n|---|---|\n| [cell task](/tasks/12) | d |');
  return has(C.plainText(b), 'cell task');
});
await t('plainText holds a mention label', async () => {
  const b = await C.markdownToBlocks('see [the task](/tasks/12)');
  return has(C.plainText(b), 'the task');
});

// The tail check does not refuse a normal ending (these pass on dev, which has no check; they must pass after).
const long = 'Intro words here today and more words after that.';
const endings = [
  ['a table', `${long}\n\n| name | value |\n|---|---|\n| alpha beta | gamma delta |\n| epsilon zeta | final words here now |`],
  ['a link', `${long}\n\nsee [the docs page](https://a.test/docs/page-one) please`],
  ['a task link', `${long}\n\nsee [the task here](/tasks/12) please`],
  ['an image', `${long}\n\n![alpha beta gamma delta](https://a.test/i.png)`],
  ['three images, each with an alt of four or more words', `${long}\n\n![first alt text here](https://a.test/1.png)\n\n![second alt text here](https://a.test/2.png)\n\n![third alt text here](https://a.test/3.png)`],
  ['a bash fence with no long word in the code', `${long}\n\n${FENCE}bash\nls -la\n${FENCE}`],
  ['an empty python fence', `${long}\n\n${FENCE}python\n${FENCE}`],
  ['a four-backtick typescript fence', `${long}\n\n${FENCE}\`typescript\nx = 1;\n${FENCE}\``],
  ['a tilde json fence', `${long}\n\n~~~json\n{"id": 1}\n~~~`],
  ['a four-backtick block whose last line starts with three backticks and words', `${long}\n\n${FENCE}\`\nline one\n${FENCE}python print hello world now\n${FENCE}\``],
  ['a code block', `${long}\n\n${FENCE}js\nconst alpha = beta + gamma + delta;\n${FENCE}`],
  ['a numbered list', `${long}\n\n1. first item here\n2. second item here\n3. third item here`],
  ['a checkbox list', `${long}\n\n- [ ] first task here\n- [x] second task here\n- [ ] third task here`],
  ['a heading', `${long}\n\n## Final heading words here`],
  ['twelve images in a row', `${long}\n\n` + Array.from({ length: 12 }, (_, i) => `![img ${i} alt words here](https://a.test/${i}.png)`).join('\n\n')],
  ['a list of 13 numbers', `${long}\n\n` + Array.from({ length: 13 }, (_, i) => `- 1.${i} ms`).join('\n')],
  ['reference-link definitions', `${long}\n\n` + Array.from({ length: 20 }, (_, i) => `[ref${i}]: https://a.test/ref/${i} "Title number ${i}"`).join('\n')],
  ['text with the sign', `${long}\n\nend ${LT}tag${GT} with several words after it`],
];
for (const [name, md] of endings) await t(`tail check accepts a note ending in ${name}`, async () => (await C.markdownToBlocks(md)).length > 0);

// Real losses the fence strip must not hide (real editor): the parser drops these words.
const refusedReal = async md => {
  try {
    await C.markdownToBlocks(md);
    return { ok: false, extra: 'no error' };
  } catch (e) {
    return { ok: /would lose text/.test(String(e && e.message)), extra: String(e && e.message) };
  }
};
await t('tail check refuses text then an inline-fence line "```js some longer inline words here```"', () => refusedReal(`${long}\n\n${FENCE}js some longer inline words here${FENCE}`));
await t('tail check refuses text then "~~~ wavy separator words here now"', () => refusedReal(`${long}\n\n~~~ wavy separator words here now`));

// The tail check through markdownToBlocks only (no private helper): stub the editor's parse to return a cut result.
const g = globalThis;
const realEditor = await g.__workosNoteEditor;
const para = text => ({ id: text, type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] });
const cutEditor = { tryParseMarkdownToBlocks: async md => md.split('\n\n').slice(0, 1).map(para) };
const TEXT = 'First part is kept here.\n\nSecond part words are lost forever.\n\nThird part words also vanish quietly.';
const withStub = async (fn, editorStub = cutEditor) => {
  g.__workosNoteEditor = Promise.resolve(editorStub);
  try {
    return await fn();
  } finally {
    g.__workosNoteEditor = Promise.resolve(realEditor);
  }
};
await t('tail check fires when the parse drops the tail', () =>
  withStub(async () => {
    try {
      await C.markdownToBlocks(TEXT);
      return { ok: false, extra: 'no error: the cut text was returned' };
    } catch (e) {
      const m = String(e && e.message);
      return { ok: /would lose text/.test(m) && /Nothing was saved/.test(m), extra: `message ${show(m)}` };
    }
  }));
await t('a stored body that would fail the check still reads (keepTail: false)', () =>
  withStub(async () => {
    const b = await C.markdownToBlocks(TEXT, { keepTail: false });
    return { ok: b.length === 1, extra: `got ${b.length} blocks` };
  }));
await t('tail check skips a text with fewer than four words of three letters', () =>
  withStub(async () => (await C.markdownToBlocks('One.\n\nTwo is it.\n\nGo on.')).length === 1));

// Ordered match tied to the end: the cuts a set lookup accepted (the parse returns what dev returned).
const refuses = (md, cutTo) =>
  withStub(
    async () => {
      try {
        await C.markdownToBlocks(md);
        return { ok: false, extra: 'no error: the cut text was returned' };
      } catch (e) {
        return { ok: /would lose text/.test(String(e && e.message)), extra: `message ${show(String(e && e.message))}` };
      }
    },
    { tryParseMarkdownToBlocks: async () => [para(cutTo)] },
  );
await t('tail check refuses Case A cut to "Para one. Para"', () => refuses(CASE_A, 'Para one. Para'));
await t('tail check refuses Case A cut to "Para one."', () => refuses(CASE_A, 'Para one.'));
await t('tail check refuses "Para one. Para two. Para three." cut after "Para"', () => refuses('Para one. Para two. Para three.', 'Para one. Para two. Para'));

await t('a literal %EE%80%80 in the text is kept', async () => {
  const b = await C.markdownToBlocks('A literal %EE%80%80 code and more words here.\n\nafter');
  return has(C.plainText(b), '%EE%80%80 code');
});
await t('plainText of a hand-built table block holds a mention label in a cell', () => {
  const cell = { type: 'tableCell', props: {}, content: [{ type: 'mention', props: { kind: 'task', target: '12', label: 'cell task' } }] };
  const block = { id: 't1', type: 'table', props: {}, content: { type: 'tableContent', rows: [{ cells: [cell] }] }, children: [] };
  return has(C.plainText([block]), 'cell task');
});

console.log(failed ? `\n${failed} FAILED` : '\nnotes-angle-check ok');
process.exit(failed ? 1 : 0);
