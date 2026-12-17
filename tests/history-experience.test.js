const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadHistoryMode() {
const store = new Map();
const context = {
console,
GM_getValue: (key, fallback) => store.has(key) ? store.get(key) : fallback,
GM_setValue: (key, value) => store.set(key, value),
extractFieldText: field => typeof field === 'string' ? field : String(field?.text || ''),
resolveMaxScore: config => config?.scoring?.maxScore || config?.maxScore || 0,
};
context.globalThis = context;
vm.createContext(context);
const source = fs.readFileSync(path.join(__dirname, '..', 'src/core/history-mode.js'), 'utf8');
vm.runInContext(source + `
;globalThis.__expExports = {
loadHistoryExperience, saveHistoryExperience,
extractHistoryExperienceCandidatesFromCorrection,
queueHistoryExperienceFromCorrection, queueHistoryExperienceCandidates,
approveHistoryExperiencePending, rejectHistoryExperiencePending, mergeHistoryExperiencePending,
upsertHistoryExperienceEntry, deleteHistoryExperienceEntry, setHistoryExperienceEntryEnabled,
exportHistoryExperienceData, importHistoryExperienceData,
selectRelevantHistoryExperiences, historyExperienceSimilarity, inferHistoryQuestionType,
buildHistoryExperiencePromptSection, buildHistoryPromptSection, buildSplitPointsPrompt
};`, context);
return { api: context.__expExports, store };
}

const materialConfig = {
historyMode: true, historyStrictness: 'normal',
question: { text: '根据材料，概括唐朝对外交往的特点。' },
answer: { text: '开放包容；海陆并举。' },
rubric: { text: '1. [材料]（2分）开放包容\n 必含词：开放包容\n 给分尺度：答全=2分' },
scoring: { maxScore: 8 }
};

test('纠错生成待审核经验，未批准不注入拆点与判分', () => {
const { api } = loadHistoryMode();
const result = api.queueHistoryExperienceFromCorrection({
config: materialConfig,
experienceText: '[材料] 材料题概括类要点须含材料关键词才给分\n[论述] 评价类题只表态无论证最高给一半',
teacherReason: '概括没扣材料关键词不该给分',
question: materialConfig.question.text
});
assert.equal(result.added.length, 2);
assert.equal(api.loadHistoryExperience().entries.length, 0);
assert.equal(api.loadHistoryExperience().pending.length, 2);
assert.equal(api.loadHistoryExperience().pending[0].type, '材料');
assert.ok(api.loadHistoryExperience().pending[0].sourceQuestion.includes('唐朝'));
const grading = api.buildHistoryPromptSection(materialConfig);
assert.ok(!grading.includes('须含材料关键词'));
const split = api.buildSplitPointsPrompt({ question: materialConfig.question.text, answer: '开放包容。', maxScore: 8, config: materialConfig });
assert.ok(!split.includes('须含材料关键词'));
});

test('批准后按题型注入拆点与判分，冲突以本题标准为准', () => {
const { api } = loadHistoryMode();
api.queueHistoryExperienceFromCorrection({
config: materialConfig,
experienceText: '[材料] 材料题概括类要点须含材料关键词才给分\n[小论文] 小论文只堆史实无论证不得进二档以上',
question: materialConfig.question.text
});
for (const p of [...api.loadHistoryExperience().pending]) api.approveHistoryExperiencePending(p.id);
assert.equal(api.loadHistoryExperience().entries.length, 2);
const grading = api.buildHistoryPromptSection(materialConfig);
assert.ok(grading.includes('批改经验库'));
assert.ok(grading.includes('须含材料关键词'));
assert.ok(!grading.includes('只堆史实'), '小论文经验不注入材料题');
assert.ok(grading.includes('以本题标准为准'));
const split = api.buildSplitPointsPrompt({ question: materialConfig.question.text, answer: '开放包容。', maxScore: 8, config: materialConfig });
assert.ok(split.includes('须含材料关键词'));
assert.ok(split.includes('以参考答案为准'));
const entry = api.loadHistoryExperience().entries.find(e => e.type === '材料');
assert.ok(entry.hits >= 1, '注入计命中');
});

test('题型推断与筛选：通用全注入、最多10条、停用不注入', () => {
const { api } = loadHistoryMode();
assert.equal(api.inferHistoryQuestionType('根据材料概括特点'), '材料');
assert.equal(api.inferHistoryQuestionType('论述改革的影响'), '论述');
assert.equal(api.inferHistoryQuestionType('围绕主题展开论证，写一篇小论文'), '小论文');
api.upsertHistoryExperienceEntry({ rule: '学生写近义表述时先看核心意思再定分', type: '通用' });
for (let i = 0; i < 12; i++) api.upsertHistoryExperienceEntry({ rule: `材料题第${i}条口径规则须扣材料信息`, type: '材料' });
const selected = api.selectRelevantHistoryExperiences('材料');
assert.equal(selected.length, 10);
const general = api.loadHistoryExperience().entries.find(e => e.type === '通用');
api.setHistoryExperienceEntryEnabled(general.id, false);
assert.ok(!api.selectRelevantHistoryExperiences('论述').some(e => e.id === general.id));
assert.equal(api.selectRelevantHistoryExperiences('论述').length, 0);
});

test('去重：高度相似标注合并提示，合并后不新增、拒绝不再排队', () => {
const { api } = loadHistoryMode();
api.upsertHistoryExperienceEntry({ rule: '材料题概括类要点须含材料关键词才给分', type: '材料' });
const result = api.queueHistoryExperienceCandidates([
{ rule: '材料题概括要点必须包含材料关键词才可以给分', type: '材料' },
{ rule: '评价类题只表态无论证最高给一半', type: '论述' }
]);
assert.equal(result.added.length, 2);
assert.equal(result.duplicates.length, 1);
assert.ok(result.duplicates[0].similarity >= 0.55);
assert.ok(result.duplicates[0].similarToRule.includes('材料关键词'));
const before = api.loadHistoryExperience().entries.length;
api.mergeHistoryExperiencePending(result.duplicates[0].id);
assert.equal(api.loadHistoryExperience().entries.length, before);
assert.equal(api.loadHistoryExperience().pending.length, 1);
const pending = api.loadHistoryExperience().pending[0];
api.rejectHistoryExperiencePending(pending.id);
const again = api.queueHistoryExperienceCandidates([{ rule: '评价类题只表态无论证最高给一半', type: '论述' }]);
assert.equal(again.added.length, 0);
});

test('经验增删改与导入导出 JSON', () => {
const { api } = loadHistoryMode();
api.upsertHistoryExperienceEntry({ rule: '套话万能句无具体史实支撑不给分', type: '通用' });
api.queueHistoryExperienceCandidates([{ rule: '时空错位的表述即使意思接近也不给分', type: '通用' }]);
const exported = api.exportHistoryExperienceData();
const parsed = JSON.parse(exported);
assert.equal(parsed.entries.length, 1);
assert.equal(parsed.pending.length, 1);
const { api: api2 } = loadHistoryMode();
const imported = api2.importHistoryExperienceData(exported, 'replace');
assert.equal(imported.entries.length, 1);
assert.equal(imported.pending.length, 1);
const merged = api2.importHistoryExperienceData(exported, 'merge');
assert.equal(merged.entries.length, 1, '合并导入同规则不重复');
const id = api2.loadHistoryExperience().entries[0].id;
api2.upsertHistoryExperienceEntry({ id, rule: '套话万能句没有具体史实人物事件支撑一律不给分', type: '通用' });
assert.ok(api2.loadHistoryExperience().entries[0].rule.includes('一律'));
assert.equal(api2.deleteHistoryExperienceEntry(id), true);
assert.equal(api2.loadHistoryExperience().entries.length, 0);
});

test('纠错理由兜底提炼与非历史模式不入队', () => {
const { api } = loadHistoryMode();
const r = api.queueHistoryExperienceFromCorrection({
config: materialConfig, experienceText: '无',
teacherReason: '只抄材料原文不结合所学，补充点不得给分',
question: materialConfig.question.text
});
assert.equal(r.added.length, 1);
const r2 = api.queueHistoryExperienceFromCorrection({
config: { historyMode: false },
experienceText: '[材料] 材料题概括类要点须含材料关键词才给分',
question: '根据材料概括'
});
assert.equal(r2.added.length, 0);
});
