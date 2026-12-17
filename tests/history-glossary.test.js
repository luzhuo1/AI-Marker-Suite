const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHistoryMode() {
const store = new Map();
const context = {
console,
GM_getValue: (key, fallback) => store.has(key)? store.get(key): fallback,
GM_setValue: (key, value) => store.set(key, value),
extractFieldText: field => typeof field === 'string'? field: String(field?.text || ''),
resolveMaxScore: config => config?.scoring?.maxScore || config?.maxScore || 0,
};
context.globalThis = context;
vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, '..', 'src/core/history-mode.js'), 'utf8');
vm.runInContext(source + `
;globalThis.__historyGlossaryExports = {
HISTORY_GLOSSARY_PRESETS,
loadHistoryGlossary,
saveHistoryGlossary,
queueHistoryGlossaryCandidates,
approveHistoryGlossaryPending,
rejectHistoryGlossaryPending,
upsertHistoryGlossaryTerm,
setHistoryGlossaryTermEnabled,
exportHistoryGlossaryData,
importHistoryGlossaryData,
extractHistoryGlossaryCandidatesFromPoints,
extractHistoryGlossaryCandidatesFromCorrection,
selectRelevantHistoryGlossaryTerms,
buildHistoryGlossaryPromptSection,
buildHistoryPromptSection,
buildSplitPointsPrompt,
parseSplitPoints
};`, context);
return { api: context.__historyGlossaryExports, store};
}

test('预置术语完整且本地保存后可增删改启停', () => {
const { api} = loadHistoryMode();
const data = api.loadHistoryGlossary();
assert.ok(data.terms.length >= 24);
for (const name of ['君主专制', '中央集权', '分封制', '郡县制', '行省制', '重农抑商', '闭关锁国', '海禁', '洋务运动', '维新变法', '辛亥革命', '新文化运动', '土地改革', '改革开放']) {
const term = data.terms.find(t => t.term === name);
assert.ok(term, name);
assert.ok(term.synonyms.length && term.colloquial.length && term.confusions.length && term.scale);
}
api.upsertHistoryGlossaryTerm({ term: '测试术语', synonyms: ['近义表述'], colloquial: ['口语说法'], confusions: ['混淆项'], scale: '准确且有史实支撑给分'});
assert.equal(api.loadHistoryGlossary().terms.find(t => t.term === '测试术语').enabled, true);
const id = api.loadHistoryGlossary().terms.find(t => t.term === '测试术语').id;
api.setHistoryGlossaryTermEnabled(id, false);
assert.equal(api.loadHistoryGlossary().terms.find(t => t.id === id).enabled, false);
});

test('拆点未知必含词进入待审核，批准入表、拒绝不再排队', () => {
const { api} = loadHistoryMode();
const points = api.parseSplitPoints(`1. [所学]（2分）加强君主专制
必含词：君主专制 / 皇帝独裁
给分尺度：答全=2分；答到核心=1分；沾边=0分
2. [所学]（2分）推行摊丁入亩
必含词：摊丁入亩 / 地丁银
给分尺度：答全=2分；答到核心=1分；沾边=0分
3. [所学·教师补充]（2分）教师补充点
必含词：教师自加词
给分尺度：答全=2分；答到核心=1分；沾边=0分`);
const candidates = api.extractHistoryGlossaryCandidatesFromPoints(points, 'split');
assert.deepEqual(Array.from(candidates, c => c.term), ['摊丁入亩', '地丁银']);
const added = api.queueHistoryGlossaryCandidates(candidates);
assert.equal(added.length, 2);
assert.equal(api.loadHistoryGlossary().terms.some(t => t.term === '摊丁入亩'), false);

const pending = api.loadHistoryGlossary().pending;
api.approveHistoryGlossaryPending(pending.find(p => p.term === '摊丁入亩').id, {
synonyms: ['地丁银'], colloquial: ['按地收人头税'], confusions: ['一条鞭法']
});
const approved = api.loadHistoryGlossary().terms.find(t => t.term === '摊丁入亩');
assert.equal(approved.enabled, true);
assert.deepEqual(Array.from(approved.synonyms), ['地丁银']);

const rejectId = api.loadHistoryGlossary().pending.find(p => p.term === '地丁银').id;
assert.equal(api.rejectHistoryGlossaryPending(rejectId), true);
assert.equal(api.queueHistoryGlossaryCandidates(candidates).length, 0);
});

test('判分注入只含已批准启用且与必含词相关的术语', () => {
const { api} = loadHistoryMode();
api.queueHistoryGlossaryCandidates([{ term: '摊丁入亩', synonyms: ['地丁银'], source: 'split'}]);
const config = {
historyMode: true,
question: '说明清代赋役制度变化',
answer: '推行摊丁入亩，加强君主专制。',
rubric: `共2条，合计4分（满分4分）。
1. [所学]（2分）加强君主专制
必含词：君主专制 / 皇帝独裁
给分尺度：答全=2分；答到核心=1分；沾边=0分
2. [所学]（2分）推行摊丁入亩
必含词：摊丁入亩 / 地丁银
给分尺度：答全=2分；答到核心=1分；沾边=0分`,
scoring: { maxScore: 4}
};
let section = api.buildHistoryGlossaryPromptSection(config);
assert.match(section, /准确术语「君主专制」/);
assert.match(section, /口语化不给分：皇帝独裁/);
assert.doesNotMatch(section, /准确术语「摊丁入亩」/);
assert.doesNotMatch(section, /准确术语「改革开放」/);
assert.match(section, /术语孤立出现、无史实支撑不给分/);
assert.match(section, /该得分点0分.*史实错误/);

const pendingId = api.loadHistoryGlossary().pending.find(p => p.term === '摊丁入亩').id;
api.approveHistoryGlossaryPending(pendingId);
section = api.buildHistoryGlossaryPromptSection(config);
assert.match(section, /准确术语「摊丁入亩」/);

const termId = api.loadHistoryGlossary().terms.find(t => t.term === '君主专制').id;
api.setHistoryGlossaryTermEnabled(termId, false);
section = api.buildHistoryGlossaryPromptSection(config);
assert.doesNotMatch(section, /准确术语「君主专制」/);
assert.match(api.buildHistoryPromptSection(config), /历史术语表/);
});

test('试改纠错新增必含词和术语口径理由生成待审核', () => {
const { api} = loadHistoryMode();
const candidates = api.extractHistoryGlossaryCandidatesFromCorrection({
teacherReason: '术语口径：「摊丁入亩」写成「按地收税」不能给满分',
oldRubric: `1. [所学]（2分）赋役改革
必含词：赋役改革
给分尺度：答全=2分；答到核心=1分；沾边=0分`,
newRubric: `1. [所学]（2分）推行摊丁入亩
必含词：摊丁入亩 / 地丁银
给分尺度：答全=2分；答到核心=1分；沾边=0分`
});
assert.deepEqual(Array.from(candidates, c => c.term), ['摊丁入亩', '地丁银', '按地收税']);
assert.ok(candidates.every(c => c.source === 'correction'));
});

test('术语表 JSON 导出、合并导入与替换导入', () => {
const { api} = loadHistoryMode();
api.upsertHistoryGlossaryTerm({ term: '摊丁入亩', synonyms: ['地丁银'], colloquial: [], confusions: ['一条鞭法'], scale: '准确且有史实支撑给分'});
api.queueHistoryGlossaryCandidates([{ term: '火耗归公', synonyms: ['耗羡归公'], source: 'correction'}]);
const exported = api.exportHistoryGlossaryData();
const parsed = JSON.parse(exported);
assert.ok(parsed.terms.some(t => t.term === '摊丁入亩'));
assert.ok(parsed.pending.some(p => p.term === '火耗归公'));

const second = loadHistoryMode().api;
const merged = second.importHistoryGlossaryData(exported, 'merge');
assert.ok(merged.terms.some(t => t.term === '摊丁入亩'));
assert.ok(merged.pending.some(p => p.term === '火耗归公'));

const replaced = second.importHistoryGlossaryData(JSON.stringify({
version: 1,
terms: [{ term: '唯一术语', synonyms: [], colloquial: [], confusions: [], scale: '尺度', enabled: true}],
pending: [],
rejected: ['已拒绝词']
}), 'replace');
assert.deepEqual(Array.from(replaced.terms, t => t.term), ['唯一术语']);
assert.deepEqual(Array.from(replaced.rejected), ['已拒绝词']);
});

test('拆点口径保持按答案一点一条、老师可新增、AI不补充', () => {
const { api} = loadHistoryMode();
const prompt = api.buildSplitPointsPrompt({ question: '概括影响', answer: '①政治影响；②经济影响。', maxScore: 4});
assert.match(prompt, /答案里的一点拆成一条得分点/);
assert.match(prompt, /不得编造答案没有的点/);
assert.doesNotMatch(prompt, /AI.*补充.*要点|自行补充/);
});
