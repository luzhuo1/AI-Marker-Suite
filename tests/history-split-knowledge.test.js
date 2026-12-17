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
;globalThis.__exports = { buildSplitPointsPrompt, buildFixSplitPrompt };`, context);
return context.__exports;
}

test('拆点提示词结合高中历史知识，拆点口径不回退', () => {
const api = loadHistoryMode();
const p = api.buildSplitPointsPrompt({ question: '据材料并结合所学，概括影响', answer: '①加强君主专制；②促进经济发展。', maxScore: 4 });
assert.match(p, /结合高中历史知识拆点/);
assert.match(p, /必含词优先用高中历史教材与课程标准的规范表述/);
assert.match(p, /配学生常见的同义说法/);
assert.match(p, /分封制与郡县制.*不可互换/);
assert.match(p, /易错点：时空错位.*概念混淆.*史实张冠李戴/);
assert.match(p, /材料\/所学标注结合设问与材料判断/);
for (const s of ['唯物史观', '时空观念', '史料实证', '历史解释', '家国情怀']) assert.match(p, new RegExp(s));
assert.match(p, /点明考查落点/);
assert.match(p, /不超纲，不引入大学史学争议观点/);
assert.match(p, /答案里的一点拆成一条得分点/);
assert.match(p, /教师可在审阅时手动新增/);
assert.match(p, /不得补充参考答案没有的要点/);
assert.match(p, /合计恰好=4分/);
});

test('自动修正提示词保留高中历史知识要求与口径', () => {
const api = loadHistoryMode();
const points = [
{ type: '所学', score: 4, content: '加强君主专制', keys: '君主专制', scale: '' },
{ type: '所学', score: 4, content: '促进经济发展', keys: '经济发展', scale: '' },
];
const p = api.buildFixSplitPrompt(points, 4, 'normal');
assert.match(p, /结合高中历史知识拆点/);
assert.match(p, /教材\/课标规范表述配常见同义说法/);
assert.match(p, /时空错位\/概念混淆\/史实张冠李戴/);
assert.match(p, /核心素养点明考查落点/);
assert.match(p, /不超纲、不引入大学史学争议观点/);
assert.match(p, /一一对应/);
assert.match(p, /不得自行补充参考答案没有的要点/);
assert.match(p, /合计=4分/);
});
