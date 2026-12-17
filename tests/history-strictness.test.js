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
;globalThis.__exports = {
normalizeHistoryStrictness, historyStrictness, historyStrictnessLabel,
HISTORY_STRICTNESS_DESCS, historyScaleThirdLabel, defaultHistoryScaleText,
buildHistoryPromptSection, buildHistoryGlossaryPromptSection,
buildSplitPointsPrompt, buildFixSplitPrompt, formatPointsRubric,
parseSplitPoints, scalePointsToMax, validatePointSum
};`, context);
return context.__exports;
}

const base = {
historyMode: true,
question: '概括影响',
answer: '加强君主专制。',
rubric: '1. [所学]（2分）加强君主专制\n必含词：君主专制 / 皇权强化\n给分尺度：答全=2分；答到核心=1分；沾边=0分',
scoring: { maxScore: 2 }
};

test('口径默认正常、非法值回退正常、标签正确', () => {
const api = loadHistoryMode();
assert.equal(api.historyStrictness({}), 'normal');
assert.equal(api.historyStrictness(null), 'normal');
assert.equal(api.historyStrictness({ historyStrictness: 'loose' }), 'loose');
assert.equal(api.historyStrictness({ historyStrictness: 'strict' }), 'strict');
assert.equal(api.normalizeHistoryStrictness('bogus'), 'normal');
assert.equal(api.historyStrictnessLabel({ historyStrictness: 'strict' }), '严格');
assert.equal(api.historyStrictnessLabel('loose'), '宽松');
assert.equal(api.historyStrictnessLabel(undefined), '正常');
});

test('三档评分提示词差异：严格全开/正常酌情/宽松意思对，共同底线不变', () => {
const api = loadHistoryMode();
const strict = api.buildHistoryPromptSection({ ...base, historyStrictness: 'strict' });
const normal = api.buildHistoryPromptSection({ ...base });
const loose = api.buildHistoryPromptSection({ ...base, historyStrictness: 'loose' });

assert.match(strict, /严格口径/);
assert.match(strict, /沾边.*按未答到处理（0分/);
assert.match(strict, /口语化表述替代术语.*降档或不给分/);
assert.match(strict, /术语孤立出现、无史实支撑不给分/);
assert.doesNotMatch(strict, /沾边给该点一半|意思对即可给分/);

assert.match(normal, /正常口径/);
assert.match(normal, /近义表述表达核心含义可/);
assert.match(normal, /沾边.*至多给该点一半以内/);
assert.match(normal, /口语化但意思准确可酌情给部分分/);

assert.match(loose, /宽松口径/);
assert.match(loose, /意思对即可给分/);
assert.match(loose, /口语化表述.*接受/);
assert.match(loose, /沾边但史实方向正确的给该点部分分/);
assert.match(loose, /史实方向错误、错用混淆概念的0分/);

for (const p of [strict, normal, loose]) {
assert.match(p, /禁止.*补分/);
assert.match(p, /先逐条定分，再把逐条得分相加/);
assert.match(p, /每条必须引用学生作答原话作证据/);
assert.match(p, /历史术语表/);
}
assert.notEqual(strict, normal);
assert.notEqual(normal, loose);
});

test('术语表注入随口径调整，未批准仍不注入', () => {
const api = loadHistoryMode();
const strict = api.buildHistoryGlossaryPromptSection({ ...base, historyStrictness: 'strict' });
const normal = api.buildHistoryGlossaryPromptSection({ ...base });
const loose = api.buildHistoryGlossaryPromptSection({ ...base, historyStrictness: 'loose' });
assert.match(strict, /术语判分口径（严格档）/);
assert.match(strict, /口语化表述替代学科术语的，不给该术语对应分/);
assert.match(normal, /术语判分口径（正常档）/);
assert.match(normal, /口语化表述替代学科术语但意思准确的，可酌情给该点部分分/);
assert.match(loose, /术语判分口径（宽松档/);
assert.match(loose, /口语化表述只要表达该术语核心含义/);
for (const s of [strict, normal, loose]) {
assert.match(s, /准确术语「君主专制」/);
assert.match(s, /易错用混淆项错用/);
assert.doesNotMatch(s, /准确术语「改革开放」/);
}
});

test('分层赋分定档提示随口径微调，严禁跨档不变', () => {
const api = loadHistoryMode();
const lvl = { ...base, historyGradeMode: 'level', scoring: { maxScore: 12 } };
const strict = api.buildHistoryPromptSection({ ...lvl, historyStrictness: 'strict' });
const normal = api.buildHistoryPromptSection({ ...lvl });
const loose = api.buildHistoryPromptSection({ ...lvl, historyStrictness: 'loose' });
assert.match(strict, /严格口径定档/);
assert.match(normal, /正常口径定档/);
assert.match(loose, /宽松口径定档.*可就高定档/);
for (const p of [strict, normal, loose]) assert.match(p, /严禁跨档取分/);
});

test('拆点尺度文案随口径，拆点口径本身不变', () => {
const api = loadHistoryMode();
const input = { question: '概括', answer: '①政治影响；②经济影响。', maxScore: 4 };
const strict = api.buildSplitPointsPrompt({ ...input, strictness: 'strict' });
const normal = api.buildSplitPointsPrompt({ ...input });
const loose = api.buildSplitPointsPrompt({ ...input, strictness: 'loose' });
assert.match(strict, /当前评分口径】严格档/);
assert.match(strict, /沾边（0分）/);
assert.match(normal, /当前评分口径】正常档/);
assert.match(normal, /沾边（给该条分一半以内/);
assert.match(loose, /当前评分口径】宽松档/);
assert.match(loose, /沾边（给部分分/);
for (const p of [strict, normal, loose]) {
assert.match(p, /答案里的一点拆成一条得分点/);
assert.match(p, /不得编造答案没有的点/);
assert.doesNotMatch(p, /AI.*补充.*要点|自行补充/);
}
assert.equal(api.historyScaleThirdLabel('strict'), '沾边=0分');
assert.match(api.defaultHistoryScaleText(2, 'loose'), /沾边=部分分/);
assert.match(api.defaultHistoryScaleText(2), /沾边=该条分一半以内/);
});

test('清单格式化与缩放默认尺度随口径，合计校验不变', () => {
const api = loadHistoryMode();
const points = [{ type: '所学', score: 2, content: '加强君主专制', keys: '君主专制', scale: '' }];
assert.match(api.formatPointsRubric(points, 2, 'strict'), /严格口径.*沾边不给分/);
assert.match(api.formatPointsRubric(points, 2, 'strict'), /沾边=0分/);
assert.match(api.formatPointsRubric(points, 2), /正常口径.*沾边给该点一半以内/);
assert.match(api.formatPointsRubric(points, 2, 'loose'), /宽松口径.*意思对即可给分/);
assert.match(api.formatPointsRubric(points, 2, 'loose'), /沾边=部分分/);
const scaled = api.scalePointsToMax(points, 2, 'loose');
assert.match(scaled[0].scale, /沾边=部分分/);
assert.equal(api.validatePointSum('1. 加强君主专制: 得2分', 2).ok, true);
assert.equal(api.validatePointSum('1. 加强君主专制: 得2分', 1).ok, false);
});

test('设置面板口径保存/读取与确认弹窗显示已接线', () => {
const settings = fs.readFileSync(path.join(__dirname, '..', 'src/core/ui-settings.js'), 'utf8');
assert.match(settings, /name="history-strictness" value="loose"/);
assert.match(settings, /name="history-strictness" value="normal" id="history-strictness-normal" checked/);
assert.match(settings, /name="history-strictness" value="strict"/);
assert.match(settings, /historyStrictness\(config\)/); // 读取方案
assert.match(settings, /historyStrictness: \(typeof normalizeHistoryStrictness/); // 保存方案
const dialog = fs.readFileSync(path.join(__dirname, '..', 'src/core/ui-submit-dialog.js'), 'utf8');
assert.match(dialog, /historyStrictnessLabel\(cfgForLevels\)/);
assert.match(dialog, /历史·.*口径/);
const mode = fs.readFileSync(path.join(__dirname, '..', 'src/core/history-mode.js'), 'utf8');
assert.match(mode, /AI 拆得分点（历史学科模式 · \$\{strictnessLabel\}口径）/);
});
