// ========== 历史学科模式（fork 自用增强，GPL-3.0） ==========
// 三件事：AI 拆答案出得分点清单 / 历史学科背景注入 / 防宽泛化给分硬约束。
// 不使用五维量规；采点给分，得分点清单写入方案「评卷标准」文本字段，
// 兼容原有纠错增量修订机制。

function isHistoryMode(config) {
return!!(config && config.historyMode);
}

// 采点给分（默认）/ 分层赋分（小论文、评析、开放题）
function historyGradeMode(config) {
return (config && config.historyGradeMode === 'level') ? 'level' : 'point';
}

// 三档评分口径：宽松（日常作业）/ 正常（默认）/ 严格（大考），按方案保存 config.historyStrictness
const HISTORY_STRICTNESS_LABELS = { loose: '宽松', normal: '正常', strict: '严格' };
const HISTORY_STRICTNESS_DESCS = {
loose: '宽松口径（适合日常作业）：意思对即可给分，同义/口语化表述接受，沾边给部分分；仍要求史实方向正确、错用混淆项不给。',
normal: '正常口径：证据规则保留，近义表述表达核心含义可给分，沾边给该点一半以内，术语口语化但意思准确可酌情给部分分。',
strict: '严格口径（适合大考）：证据规则全开，逐条引用原话、无证据0分、必含词未出现0分、沾边不给、套话不给、术语口语化不给、孤立术语不给。'
};
function normalizeHistoryStrictness(value) {
return (value === 'loose' || value === 'strict') ? value : 'normal';
}
function historyStrictness(config) {
return normalizeHistoryStrictness(config && config.historyStrictness);
}
function historyStrictnessLabel(configOrValue) {
const v = (configOrValue && typeof configOrValue === 'object') ? historyStrictness(configOrValue) : normalizeHistoryStrictness(configOrValue);
return HISTORY_STRICTNESS_LABELS[v];
}
// 拆点给分尺度第三档文案随口径
function historyScaleThirdLabel(strictness) {
return normalizeHistoryStrictness(strictness) === 'strict' ? '沾边=0分'
: normalizeHistoryStrictness(strictness) === 'loose' ? '沾边=部分分（意思方向对给该条分的一部分，史实方向错=0分）'
: '沾边=该条分一半以内（须沾到核心意思，完全沾边=0分）';
}
function defaultHistoryScaleText(score, strictness) {
return `答全=${score}分；答到核心=${score / 2}分；${historyScaleThirdLabel(strictness)}`;
}

const HISTORY_ERROR_TYPES = ['审题偏差','要点遗漏','史实错误','时空错位','史料误读','史论脱节','表述失范','套话模板'];

// 默认四档：满分四等分，区间相接（整数分口径，相邻档下限=上一档上限+1，首档0起）
function defaultHistoryLevels(maxScore) {
const max = Math.max(4, Math.round(Number(maxScore) || 12));
const names = ['水平一','水平二','水平三','水平四'];
const descs = [
'观点不明确或与材料无关，史实错误多，论述混乱，未形成论证。',
'观点基本明确，能提及相关史实但不准确或不充分，论证不完整。',
'观点明确，史实较准确且能结合材料，论证较完整，表述清楚。',
'观点鲜明且有深度，史实准确充分、史论结合紧密，论证严密，表述规范。'];
const cuts = [0, Math.round(max/4), Math.round(max/2), Math.round(max*3/4)];
return names.map((name,i)=>({ name, min: i===0?0:cuts[i]+1, max: i===3?max:cuts[i+1], desc: descs[i] }));
}

function normalizeHistoryLevels(config, maxScore) {
const raw = config && Array.isArray(config.historyLevels) ? config.historyLevels : null;
if (!raw || raw.length !== 4) return defaultHistoryLevels(maxScore);
return raw.map((l,i)=>({
name: String((l&&l.name)||('水平'+['一','二','三','四'][i])).trim(),
min: Number(l&&l.min), max: Number(l&&l.max),
desc: String((l&&l.desc)||'').trim()
}));
}

// 校验：四档、0起、满分止、区间相接不重叠不留缝、每档有描述
function validateHistoryLevels(levels, maxScore) {
const errors = [];
const max = Number(maxScore);
if (!Array.isArray(levels) || levels.length !== 4) return { ok:false, errors:['须配置四档'] };
levels.forEach((l,i)=>{
if (!l.name) errors.push('第'+(i+1)+'档缺名称');
if (!isFinite(l.min) || !isFinite(l.max)) errors.push(l.name+'区间须为数字');
else if (l.min > l.max) errors.push(l.name+'下限大于上限');
if (!l.desc) errors.push(l.name+'缺档位描述');
});
if (!errors.length) {
if (levels[0].min !== 0) errors.push('首档须从0分起');
if (isFinite(max) && max > 0 && levels[3].max !== max) errors.push('末档上限须等于满分'+max+'分');
for (let i=1;i<4;i++) {
if (levels[i].min !== levels[i-1].max + 1) errors.push(levels[i].name+'下限须与上一档上限相接（上一档上限+1）');
}
}
return { ok: errors.length===0, errors };
}

// 分数是否落在所报档位区间内；找不到档位返回 ok=null
function validateLevelScore(levelName, score, levels) {
const lv = (levels||[]).find(l => l && (l.name === levelName || String(levelName||'').includes(l.name)));
if (!lv || score === null || score === undefined || isNaN(Number(score))) return { ok:null, level: lv||null };
const sc = Number(score);
return { ok: sc >= lv.min && sc <= lv.max, level: lv, score: sc };
}

// 解析【定档】【置信度】【错因】段落
function parseHistoryMeta(sections) {
const sec = sections || {};
let level = null;
if (sec['定档']) {
const t = sec['定档'];
const nm = t.match(/档位[：:]\s*([^\n，。；;]+)/);
const rs = t.match(/定档理由[：:]\s*([\s\S]*?)(?=\n[^\n]*距上一档|$)/);
const gp = t.match(/距上一档[^：:]*[：:]\s*([\s\S]*)$/);
level = { name: nm ? nm[1].trim() : '', reason: rs ? rs[1].trim() : '', gap: gp ? gp[1].trim() : '' };
}
let confidence = null;
if (sec['置信度']) {
const t = sec['置信度'];
const vm = t.match(/(?:数值|置信度)?[：:]?\s*(0(?:\.\d+)?|1(?:\.0+)?)/);
if (vm) {
const rm = t.match(/原因[：:]\s*([\s\S]*)$/);
confidence = { value: Math.min(1, Math.max(0, parseFloat(vm[1]))), reason: rm ? rm[1].trim() : '' };
}
}
const errorTypes = [];
if (sec['错因'] && !/^\s*(无|无明显错因)/.test(sec['错因'])) {
for (const line of sec['错因'].split(/\r?\n/)) {
const m = line.match(new RegExp('(' + HISTORY_ERROR_TYPES.join('|') + ')\\s*[（(](高|中)[）)]\\s*[：:]?\\s*(.*)'));
if (m) errorTypes.push({ type: m[1], severity: m[2], evidence: (m[3]||'').trim() });
}
}
return { level, confidence, errorTypes };
}

function isLowConfidence(meta) {
return !!(meta && meta.confidence && typeof meta.confidence.value === 'number' && meta.confidence.value < 0.7);
}

// 错因分布统计：{类型:{count,high,mid}} + 总份数
function historyErrorDistribution(records) {
const dist = {};
let total = 0;
for (const r of (records||[])) {
const errs = (r && (r.errorTypes || (r.historyMeta && r.historyMeta.errorTypes))) || [];
if (errs.length) total++;
for (const e of errs) {
if (!e || !e.type) continue;
dist[e.type] = dist[e.type] || { count:0, high:0, mid:0 };
dist[e.type].count++;
if (e.severity === '高') dist[e.type].high++; else dist[e.type].mid++;
}
}
return { dist, papersWithErrors: total, totalPapers: (records||[]).length };
}


// ---------- 可审核的历史术语表 ----------
// 正式术语与待审核队列分开保存：只有老师批准（或预置）且启用的条目
// 才会注入评分提示词；待审核、已拒绝、已停用条目不影响判分口径。
const HISTORY_GLOSSARY_STORAGE_KEY = 'ai-marker-history-glossary-v1';
const HISTORY_GLOSSARY_GENERIC_KEYS = new Set([
'影响','作用','原因','背景','意义','特点','措施','内容','结果','发展','变化','表现','过程','方式','关系','地位','趋势','问题','政策','制度','经济','政治','文化','社会','思想','改革','革命','运动','请填写核心词','同义表达','无'
]);
let _historyGlossaryMemory = null;

function historyGlossaryDefaultScale(term) {
return `准确写出「${term}」并结合具体史实、制度内容或材料信息，按对应得分点给分尺度给分；仅孤立写术语、无史实支撑不给分；近义表述须表达核心含义才按尺度给分；口语化表述不给分；与易混淆项错用时该点0分并记史实错误。`;
}

const HISTORY_GLOSSARY_PRESETS = [
['君主专制',['君主集权','皇权专制','皇权强化'],['皇帝独裁','皇帝说了算','皇帝一个人说了算'],['中央集权','君主立宪制']],
['中央集权',['中央权力集中','加强中央对地方控制','中央集权制度'],['中央管得严','中央什么都管'],['君主专制','地方分权']],
['分封制',['分封诸侯','封邦建国','分封制度'],['把地分给亲戚','分地盘'],['郡县制','宗法制']],
['郡县制',['郡县并行','地方官由中央任命','郡县制度'],['派官员管地方','地方听中央的'],['分封制','行省制']],
['行省制',['行中书省制度','行省制度','中书省派出机构管理地方'],['省级管理','分省管理'],['三省六部制','郡县制']],
['宗法制',['宗法制度','嫡长子继承制','以血缘关系维系的制度'],['按辈分分家产','家族规矩'],['分封制','礼乐制度']],
['科举制',['科举制度','分科考试选官','以考试选拔官吏'],['考试当官','读书考试'],['察举制','九品中正制']],
['察举制',['察举制度','地方察举推荐人才','举孝廉'],['推荐当官','地方推荐人才'],['科举制','九品中正制']],
['九品中正制',['九品官人法','中正品评人才'],['按出身评级当官','门第选官'],['察举制','科举制']],
['三省六部制',['三省六部制度','中书门下尚书三省分工'],['三个部门管事','分工办事'],['行省制','内阁制']],
['重农抑商',['重本抑末','重视农业限制商业','重农抑商政策'],['不让做生意','看不起商人'],['海禁','闭关锁国']],
['海禁',['海禁政策','禁止民间出海贸易','严禁私人出海贸易'],['不让出海','不准下海'],['闭关锁国','朝贡贸易']],
['闭关锁国',['闭关政策','严格限制对外交往','闭关自守'],['关起门来','不和外国来往'],['海禁','朝贡贸易']],
['朝贡贸易',['朝贡体系下的贸易','官方朝贡贸易'],['外国来送礼做生意','进贡贸易'],['海禁','自由贸易']],
['洋务运动',['洋务派自强求富运动','师夷长技以自强','学习西方军事和工业技术'],['学西方技术','买洋枪洋炮'],['维新变法','清末新政']],
['维新变法',['戊戌变法','百日维新','资产阶级维新派改革'],['改制度学西方','变法图强'],['洋务运动','清末新政']],
['辛亥革命',['1911年革命','推翻清王朝的资产阶级民主革命'],['推翻皇帝','打倒清朝'],['五四运动','国民革命']],
['新文化运动',['提倡民主与科学的文化运动','反对旧道德旧文学的文化运动'],['反对旧文化','骂孔子'],['五四运动','新民主主义革命']],
['五四运动',['1919年爱国运动','反帝反封建的爱国运动'],['学生游行','抵制日货'],['新文化运动','五卅运动']],
['土地革命',['土地革命战争时期的土地政策','打土豪分田地','废除封建土地所有制的革命斗争'],['分地主土地','打土豪'],['土地改革','家庭联产承包责任制']],
['土地改革',['土改','废除封建土地所有制的改革','农民获得土地所有权'],['分土地','把地分给农民'],['土地革命','农业合作化']],
['农业合作化',['农业社会主义改造','合作社改造小农经济'],['农民一起种地','集体种地'],['人民公社化运动','家庭联产承包责任制']],
['家庭联产承包责任制',['包产到户','家庭承包经营','联产承包'],['分田到户','自己种自己的地'],['土地改革','农业合作化']],
['改革开放',['对内改革对外开放','改革开放政策'],['打开国门搞经济','放开搞活'],['社会主义市场经济体制','经济特区']],
['经济特区',['对外开放的特殊经济区域','深圳等经济特区'],['特殊开放区','优惠区'],['经济技术开发区','自由贸易试验区']],
['社会主义市场经济体制',['社会主义市场经济','市场在资源配置中起决定性作用的经济体制'],['市场经济','放开市场'],['改革开放','计划经济体制']],
['半殖民地半封建社会',['半殖民地半封建的社会性质','主权不完整且封建因素保留的社会'],['一半殖民地一半封建','外国控制中国'],['殖民地社会','封建社会']],
['民族资本主义',['民族资产阶级创办的资本主义经济','民族工商业'],['中国人办工厂','本土企业'],['官僚资本主义','外国资本主义']]
].map(([term, synonyms, colloquial, confusions], i) => ({
id: 'preset-' + (i + 1),
term,
synonyms,
colloquial,
confusions,
scale: historyGlossaryDefaultScale(term),
enabled: true,
source: 'preset',
createdAt: 0,
updatedAt: 0
}));

function normalizeHistoryGlossaryText(value) {
return String(value || '').trim().replace(/[\s　]+/g, '');
}

function splitHistoryGlossaryList(value) {
const raw = Array.isArray(value)? value: String(value || '').split(/[\/、,，;；\n]+/);
const seen = new Set();
const out = [];
for (const item of raw) {
const text = String(item || '').trim().replace(/^（|）$/g, '').trim();
const key = normalizeHistoryGlossaryText(text);
if (!text || seen.has(key)) continue;
seen.add(key);
out.push(text);
}
return out;
}

function normalizeHistoryGlossaryTerm(raw, fallbackSource) {
if (!raw || typeof raw!== 'object') return null;
const term = String(raw.term || raw.name || '').trim();
if (!term) return null;
const synonyms = splitHistoryGlossaryList(raw.synonyms || raw.synonym || raw.aliases)
.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(term));
return {
id: String(raw.id || ('term-' + normalizeHistoryGlossaryText(term))),
term,
synonyms,
colloquial: splitHistoryGlossaryList(raw.colloquial || raw.colloquialisms || raw.informal),
confusions: splitHistoryGlossaryList(raw.confusions || raw.confusedWith || raw.mistakes),
scale: String(raw.scale || raw.scoringScale || historyGlossaryDefaultScale(term)).trim(),
enabled: raw.enabled!== false,
source: String(raw.source || fallbackSource || 'teacher'),
createdAt: Number(raw.createdAt) || 0,
updatedAt: Number(raw.updatedAt) || 0
};
}

function normalizeHistoryGlossaryPending(raw) {
if (!raw || typeof raw!== 'object') return null;
const term = String(raw.term || raw.name || '').trim();
if (!term) return null;
return {
id: String(raw.id || ('pending-' + normalizeHistoryGlossaryText(term) + '-' + (Number(raw.createdAt) || 0))),
term,
synonyms: splitHistoryGlossaryList(raw.synonyms || raw.synonym || raw.aliases)
.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(term)),
colloquial: splitHistoryGlossaryList(raw.colloquial || raw.colloquialisms || raw.informal),
confusions: splitHistoryGlossaryList(raw.confusions || raw.confusedWith || raw.mistakes),
scale: String(raw.scale || raw.scoringScale || historyGlossaryDefaultScale(term)).trim(),
source: String(raw.source || 'split'),
context: String(raw.context || '').trim(),
status: 'pending',
createdAt: Number(raw.createdAt) || Date.now()
};
}

function normalizeHistoryGlossaryData(raw) {
let data = raw;
if (typeof data === 'string') {
try { data = JSON.parse(data);} catch (e) { data = null;}
}
if (!data || typeof data!== 'object') {
return { version: 1, terms: HISTORY_GLOSSARY_PRESETS.map(t => ({...t})), pending: [], rejected: []};
}
const terms = [];
const termKeys = new Set();
for (const item of (Array.isArray(data.terms)? data.terms: [])) {
const term = normalizeHistoryGlossaryTerm(item);
if (!term) continue;
const key = normalizeHistoryGlossaryText(term.term);
if (termKeys.has(key)) continue;
termKeys.add(key);
terms.push(term);
}
const pending = [];
const pendingKeys = new Set();
for (const item of (Array.isArray(data.pending)? data.pending: [])) {
const p = normalizeHistoryGlossaryPending(item);
if (!p) continue;
const key = normalizeHistoryGlossaryText(p.term);
if (pendingKeys.has(key) || termKeys.has(key)) continue;
pendingKeys.add(key);
pending.push(p);
}
return {
version: 1,
terms,
pending,
rejected: splitHistoryGlossaryList(data.rejected || [])
};
}

function readHistoryGlossaryStorage() {
try {
if (typeof GM_getValue === 'function') return GM_getValue(HISTORY_GLOSSARY_STORAGE_KEY, null);
} catch (e) { /* ignore */}
try {
if (typeof localStorage!== 'undefined') return localStorage.getItem(HISTORY_GLOSSARY_STORAGE_KEY);
} catch (e) { /* ignore */}
return _historyGlossaryMemory;
}

function writeHistoryGlossaryStorage(data) {
const text = JSON.stringify(data);
_historyGlossaryMemory = text;
try {
if (typeof GM_setValue === 'function') { GM_setValue(HISTORY_GLOSSARY_STORAGE_KEY, text); return true;}
} catch (e) { /* ignore */}
try {
if (typeof localStorage!== 'undefined') { localStorage.setItem(HISTORY_GLOSSARY_STORAGE_KEY, text); return true;}
} catch (e) { /* ignore */}
return false;
}

function loadHistoryGlossary() {
return normalizeHistoryGlossaryData(readHistoryGlossaryStorage());
}

function saveHistoryGlossary(data) {
const normalized = normalizeHistoryGlossaryData(data);
writeHistoryGlossaryStorage(normalized);
updateHistoryGlossaryBadge(normalized);
return normalized;
}

function historyGlossaryKnownExpressions(data) {
const known = new Set();
for (const term of (data?.terms || [])) {
for (const expr of [term.term,...(term.synonyms || []),...(term.colloquial || []),...(term.confusions || [])]) {
const key = normalizeHistoryGlossaryText(expr);
if (key) known.add(key);
}
}
return known;
}

function isHistoryGlossaryCandidateExpression(expr) {
const text = String(expr || '').trim();
const key = normalizeHistoryGlossaryText(text);
if (!key || key.length < 2 || key.length > 24) return false;
if (HISTORY_GLOSSARY_GENERIC_KEYS.has(key)) return false;
if (/请填写|待补充|核心词|同义表达/.test(text)) return false;
return true;
}

function extractHistoryGlossaryCandidatesFromPoints(points, source) {
const candidates = [];
const seen = new Set();
const known = historyGlossaryKnownExpressions(loadHistoryGlossary());
for (const point of (points || [])) {
if (point?.teacherAdded) continue;
const keys = splitHistoryGlossaryList(point?.keys || '');
for (const key of keys) {
const normalized = normalizeHistoryGlossaryText(key);
if (!isHistoryGlossaryCandidateExpression(key) || seen.has(normalized) || known.has(normalized)) continue;
seen.add(normalized);
candidates.push({
term: key,
synonyms: keys.filter(x => normalizeHistoryGlossaryText(x)!== normalized && isHistoryGlossaryCandidateExpression(x)),
colloquial: [],
confusions: [],
scale: historyGlossaryDefaultScale(key),
source: source || 'split',
context: String(point?.content || '').trim(),
createdAt: Date.now()
});
}
}
return candidates;
}

function extractHistoryGlossaryCandidatesFromRubric(rubricText, source) {
return extractHistoryGlossaryCandidatesFromPoints(parseSplitPoints(rubricText), source || 'split');
}

function queueHistoryGlossaryCandidates(candidates) {
const data = loadHistoryGlossary();
const known = historyGlossaryKnownExpressions(data);
const pendingKeys = new Set(data.pending.map(p => normalizeHistoryGlossaryText(p.term)));
const rejected = new Set(data.rejected.map(normalizeHistoryGlossaryText));
const added = [];
for (const raw of (candidates || [])) {
const candidate = normalizeHistoryGlossaryPending(raw);
if (!candidate) continue;
const key = normalizeHistoryGlossaryText(candidate.term);
if (!isHistoryGlossaryCandidateExpression(candidate.term)) continue;
if (known.has(key) || pendingKeys.has(key) || rejected.has(key)) continue;
candidate.synonyms = candidate.synonyms.filter(x => {
const k = normalizeHistoryGlossaryText(x);
return k && k!== key &&!known.has(k) &&!rejected.has(k);
});
data.pending.push(candidate);
pendingKeys.add(key);
added.push(candidate);
}
if (added.length) saveHistoryGlossary(data);
else updateHistoryGlossaryBadge(data);
return added;
}

function approveHistoryGlossaryPending(id, edits) {
const data = loadHistoryGlossary();
const idx = data.pending.findIndex(p => p.id === id);
if (idx < 0) return null;
const pending = data.pending[idx];
const merged = normalizeHistoryGlossaryTerm({...pending,...(edits || {}), enabled: true, source: 'approved', updatedAt: Date.now()});
if (!merged) return null;
data.pending.splice(idx, 1);
const existingIdx = data.terms.findIndex(t => normalizeHistoryGlossaryText(t.term) === normalizeHistoryGlossaryText(merged.term));
if (existingIdx >= 0) {
const old = data.terms[existingIdx];
data.terms[existingIdx] = {
...old,
synonyms: splitHistoryGlossaryList([...(old.synonyms || []),...(merged.synonyms || [])]),
colloquial: splitHistoryGlossaryList([...(old.colloquial || []),...(merged.colloquial || [])]),
confusions: splitHistoryGlossaryList([...(old.confusions || []),...(merged.confusions || [])]),
scale: merged.scale || old.scale,
enabled: true,
source: old.source === 'preset'? 'preset': 'approved',
updatedAt: Date.now()
};
} else {
data.terms.push(merged);
}
data.rejected = data.rejected.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(merged.term));
saveHistoryGlossary(data);
return data.terms.find(t => normalizeHistoryGlossaryText(t.term) === normalizeHistoryGlossaryText(merged.term)) || merged;
}

function rejectHistoryGlossaryPending(id) {
const data = loadHistoryGlossary();
const idx = data.pending.findIndex(p => p.id === id);
if (idx < 0) return false;
const [removed] = data.pending.splice(idx, 1);
if (!data.rejected.some(x => normalizeHistoryGlossaryText(x) === normalizeHistoryGlossaryText(removed.term))) {
data.rejected.push(removed.term);
}
saveHistoryGlossary(data);
return true;
}

function upsertHistoryGlossaryTerm(raw) {
const data = loadHistoryGlossary();
const term = normalizeHistoryGlossaryTerm({...(raw || {}), updatedAt: Date.now()}, 'teacher');
if (!term) return null;
const idx = data.terms.findIndex(t => t.id === term.id || normalizeHistoryGlossaryText(t.term) === normalizeHistoryGlossaryText(term.term));
if (idx >= 0) {
term.id = data.terms[idx].id;
term.createdAt = data.terms[idx].createdAt || term.createdAt;
data.terms[idx] = term;
} else {
if (!term.createdAt) term.createdAt = Date.now();
data.terms.push(term);
}
data.pending = data.pending.filter(p => normalizeHistoryGlossaryText(p.term)!== normalizeHistoryGlossaryText(term.term));
data.rejected = data.rejected.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(term.term));
saveHistoryGlossary(data);
return term;
}

function deleteHistoryGlossaryTerm(id) {
const data = loadHistoryGlossary();
const before = data.terms.length;
data.terms = data.terms.filter(t => t.id!== id);
if (data.terms.length === before) return false;
saveHistoryGlossary(data);
return true;
}

function setHistoryGlossaryTermEnabled(id, enabled) {
const data = loadHistoryGlossary();
const term = data.terms.find(t => t.id === id);
if (!term) return false;
term.enabled =!!enabled;
term.updatedAt = Date.now();
saveHistoryGlossary(data);
return true;
}

function exportHistoryGlossaryData(data) {
const normalized = normalizeHistoryGlossaryData(data || loadHistoryGlossary());
return JSON.stringify({
version: 1,
exportedAt: new Date().toISOString(),
terms: normalized.terms,
pending: normalized.pending,
rejected: normalized.rejected
}, null, 2);
}

function importHistoryGlossaryData(input, mode) {
let parsed = input;
if (typeof parsed === 'string') parsed = JSON.parse(parsed);
if (!parsed || typeof parsed!== 'object') throw new Error('术语表 JSON 格式不正确');
const incoming = normalizeHistoryGlossaryData(parsed);
if (mode === 'replace') return saveHistoryGlossary(incoming);
const data = loadHistoryGlossary();
for (const term of incoming.terms) {
const idx = data.terms.findIndex(t => normalizeHistoryGlossaryText(t.term) === normalizeHistoryGlossaryText(term.term));
if (idx >= 0) data.terms[idx] = {...term, id: data.terms[idx].id};
else data.terms.push(term);
}
const known = historyGlossaryKnownExpressions(data);
const pendingKeys = new Set(data.pending.map(p => normalizeHistoryGlossaryText(p.term)));
for (const p of incoming.pending) {
const key = normalizeHistoryGlossaryText(p.term);
if (!known.has(key) &&!pendingKeys.has(key)) { data.pending.push(p); pendingKeys.add(key);}
}
data.rejected = splitHistoryGlossaryList([...(data.rejected || []),...(incoming.rejected || [])])
.filter(x =>!known.has(normalizeHistoryGlossaryText(x)));
return saveHistoryGlossary(data);
}

function historyGlossaryFieldText(field) {
if (typeof extractFieldText === 'function') return extractFieldText(field);
if (typeof field === 'string') return field;
return String(field?.text || '');
}

function selectRelevantHistoryGlossaryTerms(config, data, limit) {
const glossary = normalizeHistoryGlossaryData(data || loadHistoryGlossary());
const rubricText = historyGlossaryFieldText(config?.rubric);
const questionText = historyGlossaryFieldText(config?.question);
const answerText = historyGlossaryFieldText(config?.answer);
const points = parseSplitPoints(rubricText);
const keyExpressions = [];
for (const point of points) keyExpressions.push(...splitHistoryGlossaryList(point.keys || ''));
const keySet = new Set(keyExpressions.map(normalizeHistoryGlossaryText));
const searchable = normalizeHistoryGlossaryText([rubricText, questionText, answerText].join('\n'));
const scored = [];
for (const term of glossary.terms) {
if (!term.enabled) continue;
const expressions = [term.term,...(term.synonyms || []),...(term.colloquial || []),...(term.confusions || [])];
let score = 0;
for (const expr of expressions) {
const key = normalizeHistoryGlossaryText(expr);
if (!key) continue;
if (keySet.has(key)) score = Math.max(score, expr === term.term? 100: 90);
else if ([...keySet].some(k => k.includes(key) || key.includes(k))) score = Math.max(score, 70);
else if (searchable.includes(key)) score = Math.max(score, expr === term.term? 60: 50);
}
if (score > 0) scored.push({ term, score});
}
return scored.sort((a, b) => b.score - a.score || a.term.term.localeCompare(b.term.term, 'zh-CN'))
.slice(0, Math.max(1, Number(limit) || 12)).map(x => x.term);
}

function buildHistoryGlossaryPromptSection(config) {
if (!isHistoryMode(config)) return '';
const strictness = historyStrictness(config);
const terms = selectRelevantHistoryGlossaryTerms(config);
if (!terms.length) return '';
const lines = terms.map(term => {
const parts = [`- 准确术语「${term.term}」`];
if (term.synonyms.length) parts.push(`近义可接受：${term.synonyms.join(' / ')}`);
if (term.colloquial.length) parts.push(`口语化不给分：${term.colloquial.join(' / ')}`);
if (term.confusions.length) parts.push(`易错用混淆：${term.confusions.join(' / ')}`);
parts.push(`给分尺度：${term.scale}`);
return parts.join('；');
});
const termRules = strictness === 'strict' ? `
术语判分口径（严格档）：
1. 准确术语命中且有具体史实、制度内容或材料信息支撑，才按对应得分点尺度给分；术语孤立出现、无史实支撑不给分。
2. 近义可接受表述须表达该术语核心含义，才按给分尺度给分；只沾边、只写空泛判断不给分。
3. 口语化表述替代学科术语的，不给该术语对应分。
4. 与易错用混淆项错用、张冠李戴的，该得分点0分，并在错因中记「史实错误」。
5. 未列入本表或未经老师批准的表述，不得自行扩大术语等同范围；仍按评分标准与必含词原口径判定。`
: strictness === 'loose' ? `
术语判分口径（宽松档，日常作业）：
1. 意思对即可：准确术语、近义表述、口语化表述只要表达该术语核心含义且史实方向正确，即可按对应得分点尺度给分，不因没写出标准术语扣分。
2. 术语孤立出现但方向正确、无史实支撑的，可给该点部分分，不得给满。
3. 只沾边、意思方向基本对的，给该点部分分；史实方向错误的不给分。
4. 与易错用混淆项错用、张冠李戴的，仍不给分，并在错因中记「史实错误」。
5. 表中「口语化不给分」列在本档改为口语化可接受；给分尺度说明与本档冲突处以本档为准。未列入本表的表述按意思是否正确判定，不得无依据扩大给分。`
: `
术语判分口径（正常档）：
1. 准确术语命中且有具体史实、制度内容或材料信息支撑，才按对应得分点尺度给分；术语孤立出现、无史实支撑不给分。
2. 近义可接受表述表达该术语核心含义的，可按给分尺度给分；只沾边、只写空泛判断的，至多给该点一半以内。
3. 口语化表述替代学科术语但意思准确的，可酌情给该点部分分（不超过该点一半）；意思含糊或方向不准的不给分。
4. 与易错用混淆项错用、张冠李戴的，该得分点0分，并在错因中记「史实错误」。
5. 表中「口语化不给分」列在本档按上一条酌情处理；给分尺度说明与本档冲突处以本档为准。未列入本表或未经老师批准的表述，不得自行扩大术语等同范围；仍按评分标准与必含词原口径判定。`;
return '\n\n【历史术语表（仅老师已批准且启用、与本题得分点相关的条目）】\n' + lines.join('\n') + termRules;
}

function extractHistoryGlossaryCandidatesFromCorrection(input) {
const teacherReason = String(input?.teacherReason || '');
const oldRubric = String(input?.oldRubric || '');
const newRubric = String(input?.newRubric || '');
const candidates = [];
const oldKeys = new Set();
for (const point of parseSplitPoints(oldRubric)) {
for (const key of splitHistoryGlossaryList(point.keys || '')) oldKeys.add(normalizeHistoryGlossaryText(key));
}
if (newRubric && newRubric!== '不变') {
for (const candidate of extractHistoryGlossaryCandidatesFromRubric(newRubric, 'correction')) {
if (!oldKeys.has(normalizeHistoryGlossaryText(candidate.term))) candidates.push(candidate);
}
}
if (/术语|必含词|同义|近义|口语|错用|表述/.test(teacherReason)) {
const quoted = [...teacherReason.matchAll(/[「“\"]([^」”\"]{2,24})[」”\"]/g)].map(m => m[1].trim());
for (const term of quoted) {
if (!isHistoryGlossaryCandidateExpression(term)) continue;
if (candidates.some(c => normalizeHistoryGlossaryText(c.term) === normalizeHistoryGlossaryText(term))) continue;
candidates.push({
term,
synonyms: [],
colloquial: [],
confusions: [],
scale: historyGlossaryDefaultScale(term),
source: 'correction',
context: teacherReason,
createdAt: Date.now()
});
}
}
return candidates;
}

function queueHistoryGlossaryFromCorrection(input) {
if (input?.config &&!isHistoryMode(input.config)) return [];
return queueHistoryGlossaryCandidates(extractHistoryGlossaryCandidatesFromCorrection(input));
}

function escapeHistoryGlossaryHtml(value) {
return String(value == null? '': value).replace(/[&<>"']/g, ch => ({
'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));
}

function updateHistoryGlossaryBadge(data) {
if (typeof document === 'undefined') return;
const glossary = normalizeHistoryGlossaryData(data || loadHistoryGlossary());
const count = glossary.pending.length;
document.querySelectorAll('#history-glossary-badge,.history-glossary-badge').forEach(el => {
el.textContent = count? String(count): '';
el.style.display = count? '': 'none';
});
const btn = document.getElementById('btn-history-glossary');
if (btn) btn.setAttribute('aria-label', count? `历史术语表管理，${count}条待审核`: '历史术语表管理');
}

function renderHistoryGlossaryPending(container, pendingIds, options) {
if (!container) return;
const data = loadHistoryGlossary();
const ids = Array.isArray(pendingIds)? new Set(pendingIds): null;
const pending = data.pending.filter(p =>!ids || ids.has(p.id));
if (!pending.length) {
container.innerHTML = options?.emptyText? `<div style="font-size:12px;color:#666;">${escapeHistoryGlossaryHtml(options.emptyText)}</div>`: '';
return;
}
container.innerHTML = `
<div style="margin-top:10px;padding:10px;border:1px solid #f2c94c;background:#fffbeb;border-radius:8px;">
<div style="font-size:13px;font-weight:700;color:#8d6e00;margin-bottom:6px;">待审核术语（${pending.length}条）</div>
<div style="font-size:12px;color:#666;line-height:1.6;margin-bottom:8px;">未批准前不进正式术语表、不注入判分口径。批准后才按术语表给分；拒绝后同名表述不再重复排队。</div>
<div style="max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:8px;">
${pending.map(p => `
<div style="background:#fff;border:1px solid #f0e0a6;border-radius:8px;padding:8px 10px;">
<div style="display:flex;gap:8px;align-items:flex-start;justify-content:space-between;">
<div style="font-size:13px;line-height:1.6;">
<b>${escapeHistoryGlossaryHtml(p.term)}</b>
<span style="color:#888;font-size:12px;">${p.source === 'correction'? '试改纠错': 'AI拆点'}</span>
${p.synonyms.length? `<div>同义建议：${escapeHistoryGlossaryHtml(p.synonyms.join(' / '))}</div>`: ''}
${p.context? `<div style="color:#666;">来源得分点：${escapeHistoryGlossaryHtml(p.context)}</div>`: ''}
</div>
<div style="display:flex;gap:6px;flex-shrink:0;">
${options?.onEditPending ? `<button type="button" data-hg-edit-pending="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:6px;cursor:pointer;">编辑审核</button>` : ''}<button type="button" data-hg-approve="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:none;background:#15803d;color:#fff;border-radius:6px;cursor:pointer;">批准</button>
<button type="button" data-hg-reject="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:1px solid #ccc;background:#fff;border-radius:6px;cursor:pointer;">拒绝</button>
</div>
</div>
</div>`).join('')}
</div>
</div>`;
container.querySelectorAll('[data-hg-edit-pending]').forEach(btn => {
btn.onclick = () => {
const pending = loadHistoryGlossary().pending.find(p => p.id === btn.getAttribute('data-hg-edit-pending'));
if (pending && typeof options?.onEditPending === 'function') options.onEditPending(pending);
};
});
container.querySelectorAll('[data-hg-approve]').forEach(btn => {
btn.onclick = () => {
approveHistoryGlossaryPending(btn.getAttribute('data-hg-approve'));
renderHistoryGlossaryPending(container, pendingIds, options);
if (typeof options?.onChange === 'function') options.onChange();
};
});
container.querySelectorAll('[data-hg-reject]').forEach(btn => {
btn.onclick = () => {
rejectHistoryGlossaryPending(btn.getAttribute('data-hg-reject'));
renderHistoryGlossaryPending(container, pendingIds, options);
if (typeof options?.onChange === 'function') options.onChange();
};
});
}

function showHistoryGlossaryManager() {
if (typeof document === 'undefined') return;
document.getElementById('history-glossary-manager')?.remove();
const overlay = document.createElement('div');
overlay.id = 'history-glossary-manager';
overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;';
overlay.innerHTML = `
<div style="background:#fff;border-radius:12px;width:min(900px,96vw);max-height:92vh;display:flex;flex-direction:column;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.25);color:#1f2937;">
<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
<div>
<div style="font-size:17px;font-weight:700;">历史术语表管理</div>
<div style="font-size:12px;color:#666;margin-top:3px;">只有已批准且启用的术语会按本题必含词筛选注入判分；待审核不影响判分口径。</div>
</div>
<button id="hg-close" style="border:none;background:transparent;font-size:22px;cursor:pointer;">×</button>
</div>
<div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 10px;">
<input id="hg-search" type="search" placeholder="搜索术语、同义、口语化或混淆项" style="flex:1;min-width:220px;padding:8px 10px;border:1px solid #ddd;border-radius:8px;">
<button id="hg-new" style="padding:8px 14px;border:none;background:#1d4ed8;color:#fff;border-radius:8px;cursor:pointer;">新增术语</button>
<button id="hg-export" style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">导出 JSON</button>
<label style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">导入 JSON<input id="hg-import" type="file" accept=".json,application/json" hidden></label>
</div>
<div id="hg-status" style="font-size:12px;color:#666;min-height:18px;"></div>
<div style="overflow:auto;padding-right:4px;">
<div id="hg-pending"></div>
<div id="hg-editor" style="display:none;margin:12px 0;padding:12px;border:1px solid #dbeafe;background:#eff6ff;border-radius:10px;">
<div id="hg-editor-title" style="font-weight:700;margin-bottom:8px;">编辑术语</div>
<input id="hg-edit-id" type="hidden">
<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
<label style="font-size:12px;">准确术语<input id="hg-edit-term" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;"></label>
<label style="font-size:12px;">近义可接受（用 / 分隔）<input id="hg-edit-synonyms" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;"></label>
<label style="font-size:12px;">口语化不给分（用 / 分隔）<input id="hg-edit-colloquial" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;"></label>
<label style="font-size:12px;">易错用混淆（用 / 分隔）<input id="hg-edit-confusions" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;"></label>
</div>
<label style="display:block;font-size:12px;margin-top:8px;">给分尺度说明<textarea id="hg-edit-scale" rows="3" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;line-height:1.6;"></textarea></label>
<label style="display:flex;gap:6px;align-items:center;font-size:13px;margin-top:8px;"><input id="hg-edit-enabled" type="checkbox" checked>启用并注入判分</label>
<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
<button id="hg-edit-cancel" style="padding:7px 14px;border:1px solid #ccc;background:#fff;border-radius:7px;cursor:pointer;">取消编辑</button>
<button id="hg-edit-save" style="padding:7px 14px;border:none;background:#1d4ed8;color:#fff;border-radius:7px;cursor:pointer;">保存术语</button>
</div>
</div>
<div id="hg-list" style="display:flex;flex-direction:column;gap:8px;margin-top:10px;"></div>
</div>
</div>`;
document.body.appendChild(overlay);
const $ = id => overlay.querySelector('#' + id);
const statusEl = $('hg-status');
let editingPendingId = '';
const setStatus = text => { statusEl.textContent = text || '';};
const openEditor = (term, pendingId) => {
editingPendingId = pendingId || '';
$('hg-editor').style.display = '';
$('hg-editor-title').textContent = pendingId? '审核并编辑待审核术语': (term?.id? '编辑术语': '新增术语');
$('hg-edit-id').value = term?.id || '';
$('hg-edit-term').value = term?.term || '';
$('hg-edit-synonyms').value = (term?.synonyms || []).join(' / ');
$('hg-edit-colloquial').value = (term?.colloquial || []).join(' / ');
$('hg-edit-confusions').value = (term?.confusions || []).join(' / ');
$('hg-edit-scale').value = term?.scale || '';
$('hg-edit-enabled').checked = term?.enabled!== false;
$('hg-edit-term').focus();
};
const closeEditor = () => { editingPendingId = ''; $('hg-editor').style.display = 'none';};
const render = () => {
const data = loadHistoryGlossary();
updateHistoryGlossaryBadge(data);
renderHistoryGlossaryPending($('hg-pending'), null, { onChange: render, onEditPending: pending => openEditor(pending, pending.id) });
const query = normalizeHistoryGlossaryText($('hg-search').value);
const terms = data.terms.filter(term => {
if (!query) return true;
const haystack = normalizeHistoryGlossaryText([
term.term,...(term.synonyms || []),...(term.colloquial || []),...(term.confusions || []), term.scale
].join(' '));
return haystack.includes(query);
});
$('hg-list').innerHTML = terms.length? terms.map(term => `
<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;opacity:${term.enabled? '1': '.62'};">
<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
<div style="line-height:1.65;font-size:13px;">
<b style="font-size:14px;">${escapeHistoryGlossaryHtml(term.term)}</b>
<span style="color:#888;font-size:12px;">${term.source === 'preset'? '预置': term.source === 'approved'? '审核批准': '教师维护'}${term.enabled? '': ' · 已停用'}</span>
${term.synonyms.length? `<div>近义可接受：${escapeHistoryGlossaryHtml(term.synonyms.join(' / '))}</div>`: ''}
${term.colloquial.length? `<div>口语化不给分：${escapeHistoryGlossaryHtml(term.colloquial.join(' / '))}</div>`: ''}
${term.confusions.length? `<div>易错用混淆：${escapeHistoryGlossaryHtml(term.confusions.join(' / '))}</div>`: ''}
<div style="color:#555;">给分尺度：${escapeHistoryGlossaryHtml(term.scale)}</div>
</div>
<div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
<label style="font-size:12px;display:flex;gap:4px;align-items:center;"><input type="checkbox" data-hg-enabled="${escapeHistoryGlossaryHtml(term.id)}" ${term.enabled? 'checked': ''}>启用</label>
<button data-hg-edit="${escapeHistoryGlossaryHtml(term.id)}" style="padding:5px 10px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:6px;cursor:pointer;">编辑</button>
<button data-hg-delete="${escapeHistoryGlossaryHtml(term.id)}" style="padding:5px 10px;border:1px solid #fca5a5;color:#b91c1c;background:#fef2f2;border-radius:6px;cursor:pointer;">删除</button>
</div>
</div>
</div>`).join(''): '<div style="font-size:13px;color:#666;padding:16px;text-align:center;">没有匹配的术语。</div>';
overlay.querySelectorAll('[data-hg-enabled]').forEach(el => {
el.onchange = () => { setHistoryGlossaryTermEnabled(el.getAttribute('data-hg-enabled'), el.checked); render();};
});
overlay.querySelectorAll('[data-hg-edit]').forEach(btn => {
btn.onclick = () => {
const term = loadHistoryGlossary().terms.find(t => t.id === btn.getAttribute('data-hg-edit'));
if (term) openEditor(term, '');
};
});
overlay.querySelectorAll('[data-hg-delete]').forEach(btn => {
btn.onclick = () => {
const term = loadHistoryGlossary().terms.find(t => t.id === btn.getAttribute('data-hg-delete'));
if (term && confirm(`删除术语「${term.term}」？`)) { deleteHistoryGlossaryTerm(term.id); setStatus(`已删除「${term.term}」。`); render();}
};
});
setStatus(`正式术语 ${data.terms.length} 条（启用 ${data.terms.filter(t => t.enabled).length} 条），待审核 ${data.pending.length} 条。`);
};
$('hg-close').onclick = () => overlay.remove();
overlay.onclick = e => { if (e.target === overlay) overlay.remove();};
$('hg-search').addEventListener('input', render);
$('hg-new').onclick = () => openEditor({ enabled: true, synonyms: [], colloquial: [], confusions: [], scale: ''}, '');
$('hg-edit-cancel').onclick = closeEditor;
$('hg-edit-save').onclick = () => {
const termText = $('hg-edit-term').value.trim();
if (!termText) { setStatus('准确术语不能为空。'); return;}
const edits = {
id: $('hg-edit-id').value || undefined,
term: termText,
synonyms: splitHistoryGlossaryList($('hg-edit-synonyms').value),
colloquial: splitHistoryGlossaryList($('hg-edit-colloquial').value),
confusions: splitHistoryGlossaryList($('hg-edit-confusions').value),
scale: $('hg-edit-scale').value.trim() || historyGlossaryDefaultScale(termText),
enabled: $('hg-edit-enabled').checked,
source: 'teacher'
};
if (editingPendingId) approveHistoryGlossaryPending(editingPendingId, edits);
else upsertHistoryGlossaryTerm(edits);
closeEditor();
setStatus(`已保存术语「${termText}」。`);
render();
};
$('hg-export').onclick = () => {
const blob = new Blob([exportHistoryGlossaryData()], { type: 'application/json;charset=utf-8'});
const url = URL.createObjectURL(blob);
const a = document.createElement('a');
a.href = url;
a.download = 'ai-marker-history-glossary.json';
a.click();
setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('hg-import').addEventListener('change', async e => {
const file = e.target.files && e.target.files[0];
if (!file) return;
try {
const text = await file.text();
const replace = confirm('导入术语表：点「确定」替换当前术语表；点「取消」合并导入（同名以导入文件为准）。');
const data = importHistoryGlossaryData(text, replace? 'replace': 'merge');
setStatus(`导入完成：正式术语 ${data.terms.length} 条，待审核 ${data.pending.length} 条。`);
render();
} catch (err) {
setStatus('导入失败：' + (err?.message || err));
} finally {
e.target.value = '';
}
});
render();
}



// ---------- 批改经验库（跨题保留试改纠错经验） ----------
// 试改纠错时 AI 修订评分标准产生的口径规则，提炼为可复用经验条目；
// 与术语表同流程：先入待审核队列，老师批准才入正式库并注入新题
// 拆得分点与判分提示词。未批准/已拒绝/已停用不注入。
const HISTORY_EXPERIENCE_STORAGE_KEY = 'ai-marker-history-experience-v1';
const HISTORY_EXPERIENCE_TYPES = ['材料', '论述', '小论文', '通用'];
let _historyExperienceMemory = null;
const _historyExperienceHitSeen = new WeakSet();

function normalizeHistoryExperienceType(value) {
const t = String(value || '').trim();
if (/小论文|评析|开放|论证题/.test(t)) return '小论文';
if (/论述|评价|阐释|说明/.test(t)) return '论述';
if (/材料|概括|提取|据材料/.test(t)) return '材料';
return '通用';
}

// 按设问文本推断题型（注入筛选与经验归类共用）
function inferHistoryQuestionType(questionText, config) {
if (config && historyGradeMode(config) === 'level') return '小论文';
const q = String(questionText || '');
if (/小论文|评析|论证|自拟题目|围绕.*展开论述/.test(q)) return '小论文';
if (/论述|评价|阐释|谈谈.*认识|说明.*理由/.test(q)) return '论述';
if (/材料|根据材料|结合材料|概括|提取/.test(q)) return '材料';
return '通用';
}

function normalizeHistoryExperienceRule(value) {
return String(value || '').trim().replace(/\s+/g, ' ').replace(/^[-\d.、）)]+\s*/, '').trim();
}

function normalizeHistoryExperienceEntry(raw, fallbackSource) {
if (!raw || typeof raw!== 'object') return null;
const rule = normalizeHistoryExperienceRule(raw.rule || raw.text || raw.content);
if (rule.length < 6) return null;
return {
id: String(raw.id || ('exp-' + normalizeHistoryGlossaryText(rule).slice(0, 24) + '-' + (Number(raw.createdAt) || 0))),
rule,
type: normalizeHistoryExperienceType(raw.type || raw.questionType),
sourceQuestion: String(raw.sourceQuestion || raw.source || '').trim().slice(0, 120),
enabled: raw.enabled!== false,
hits: Math.max(0, Number(raw.hits) || 0),
source: String(raw.sourceKind || fallbackSource || 'correction'),
createdAt: Number(raw.createdAt) || 0,
updatedAt: Number(raw.updatedAt) || 0
};
}

function normalizeHistoryExperiencePending(raw) {
const entry = normalizeHistoryExperienceEntry(raw);
if (!entry) return null;
return {
...entry,
status: 'pending',
similarToId: String(raw.similarToId || ''),
similarToRule: String(raw.similarToRule || ''),
similarity: Number(raw.similarity) || 0,
createdAt: entry.createdAt || Date.now()
};
}

function normalizeHistoryExperienceData(raw) {
let data = raw;
if (typeof data === 'string') { try { data = JSON.parse(data);} catch (e) { data = null;}}
if (!data || typeof data!== 'object') return { version: 1, entries: [], pending: [], rejected: []};
const entries = []; const seen = new Set();
for (const item of (Array.isArray(data.entries)? data.entries: [])) {
const e = normalizeHistoryExperienceEntry(item);
if (!e || seen.has(normalizeHistoryGlossaryText(e.rule))) continue;
seen.add(normalizeHistoryGlossaryText(e.rule)); entries.push(e);
}
const pending = []; const pseen = new Set();
for (const item of (Array.isArray(data.pending)? data.pending: [])) {
const p = normalizeHistoryExperiencePending(item);
if (!p || pseen.has(normalizeHistoryGlossaryText(p.rule)) || seen.has(normalizeHistoryGlossaryText(p.rule))) continue;
pseen.add(normalizeHistoryGlossaryText(p.rule)); pending.push(p);
}
return { version: 1, entries, pending, rejected: splitHistoryGlossaryList(data.rejected || [])};
}

function loadHistoryExperience() {
let raw = null;
try { if (typeof GM_getValue === 'function') raw = GM_getValue(HISTORY_EXPERIENCE_STORAGE_KEY, null);} catch (e) { /* ignore */}
if (raw == null) {
try { if (typeof localStorage!== 'undefined') raw = localStorage.getItem(HISTORY_EXPERIENCE_STORAGE_KEY);} catch (e) { /* ignore */}
}
if (raw == null) raw = _historyExperienceMemory;
return normalizeHistoryExperienceData(raw);
}

function saveHistoryExperience(data) {
const normalized = normalizeHistoryExperienceData(data);
const text = JSON.stringify(normalized);
_historyExperienceMemory = text;
try { if (typeof GM_setValue === 'function') GM_setValue(HISTORY_EXPERIENCE_STORAGE_KEY, text);} catch (e) { /* ignore */}
try { if (typeof localStorage!== 'undefined') localStorage.setItem(HISTORY_EXPERIENCE_STORAGE_KEY, text);} catch (e) { /* ignore */}
updateHistoryExperienceBadge(normalized);
return normalized;
}

// 文本相似度：字符 bigram 的 Jaccard 系数（去标点空白）
function historyExperienceSimilarity(a, b) {
const norm = s => normalizeHistoryGlossaryText(s).replace(/[，。；：、,.!?！？「」『』（）()]/g, '');
const grams = s => { const t = norm(s); const set = new Set(); for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2)); return set;};
const ga = grams(a), gb = grams(b);
if (!ga.size ||!gb.size) return norm(a) === norm(b) && norm(a)? 1: 0;
let inter = 0;
for (const g of ga) if (gb.has(g)) inter++;
const jaccard = inter / (ga.size + gb.size - inter);
const containment = inter / Math.min(ga.size, gb.size);
return Math.max(jaccard, containment * 0.85);
}

const HISTORY_EXPERIENCE_SIMILAR_THRESHOLD = 0.55;

function findSimilarHistoryExperience(rule, data) {
let best = null;
for (const e of (data?.entries || [])) {
const sim = historyExperienceSimilarity(rule, e.rule);
if (sim >= HISTORY_EXPERIENCE_SIMILAR_THRESHOLD && (!best || sim > best.similarity)) {
best = { entry: e, similarity: Math.round(sim * 100) / 100};
}
}
return best;
}

// 从纠错材料提炼经验候选：优先 AI 输出的「可复用经验」行；
// 无该字段时，老师纠错理由若含明确口径规则则作候选兜底。
function extractHistoryExperienceCandidatesFromCorrection(input) {
const candidates = [];
const seen = new Set();
const sourceQuestion = String(input?.question || input?.sourceQuestion || '').trim().slice(0, 120);
const defaultType = inferHistoryQuestionType(input?.question || '', input?.config);
const push = (rule, type) => {
const text = normalizeHistoryExperienceRule(rule);
const key = normalizeHistoryGlossaryText(text);
if (text.length < 6 || seen.has(key)) return;
if (/^(无|不变|暂无)/.test(text)) return;
seen.add(key);
candidates.push({ rule: text, type: normalizeHistoryExperienceType(type || defaultType), sourceQuestion, sourceKind: 'correction', createdAt: Date.now()});
};
const expText = String(input?.experienceText || '');
for (const line of expText.split(/\r?\n/)) {
const m = line.trim().match(/^\[(材料|论述|小论文|通用)\]\s*[：:、-]?\s*(.+)$/) || line.trim().match(/^(材料|论述|小论文|通用)\s*[：:、-]\s*(.+)$/);
if (m) push(m[2], m[1]);
else if (line.trim().length >= 8) push(line, defaultType);
}
if (!candidates.length) {
const reason = String(input?.teacherReason || '').trim();
if (reason.length >= 8 && /(须|才给分|不给分|最高|至多|按.+处理|不得|禁止|只.+不)/.test(reason)) {
push(reason, defaultType);
}
}
return candidates;
}

// 入待审核队列；与已有经验高度相似的标注 similarTo，提示合并而非新增。
// 返回 { added, duplicates}：duplicates 为已标注相似的待审核条目。
function queueHistoryExperienceCandidates(candidates) {
const data = loadHistoryExperience();
const rejected = new Set(data.rejected.map(normalizeHistoryGlossaryText));
const existingKeys = new Set([
...data.entries.map(e => normalizeHistoryGlossaryText(e.rule)),
...data.pending.map(p => normalizeHistoryGlossaryText(p.rule))
]);
const added = []; const duplicates = [];
for (const raw of (candidates || [])) {
const candidate = normalizeHistoryExperiencePending(raw);
if (!candidate) continue;
const key = normalizeHistoryGlossaryText(candidate.rule);
if (existingKeys.has(key) || rejected.has(key)) continue;
const similar = findSimilarHistoryExperience(candidate.rule, data);
if (similar) {
candidate.similarToId = similar.entry.id;
candidate.similarToRule = similar.entry.rule;
candidate.similarity = similar.similarity;
duplicates.push(candidate);
}
data.pending.push(candidate);
existingKeys.add(key);
added.push(candidate);
}
if (added.length) saveHistoryExperience(data);
else updateHistoryExperienceBadge(data);
return { added, duplicates};
}

function queueHistoryExperienceFromCorrection(input) {
if (input?.config &&!isHistoryMode(input.config)) return { added: [], duplicates: []};
return queueHistoryExperienceCandidates(extractHistoryExperienceCandidatesFromCorrection(input));
}

function approveHistoryExperiencePending(id, edits) {
const data = loadHistoryExperience();
const idx = data.pending.findIndex(p => p.id === id);
if (idx < 0) return null;
const pending = data.pending[idx];
const merged = normalizeHistoryExperienceEntry({...pending,...(edits || {}), enabled: true, updatedAt: Date.now()});
if (!merged) return null;
data.pending.splice(idx, 1);
merged.createdAt = merged.createdAt || Date.now();
data.entries.push(merged);
data.rejected = data.rejected.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(merged.rule));
saveHistoryExperience(data);
return merged;
}

// 合并到相似的已有经验：不新增条目，已有条目命中+1 并刷新时间
function mergeHistoryExperiencePending(id) {
const data = loadHistoryExperience();
const idx = data.pending.findIndex(p => p.id === id);
if (idx < 0) return null;
const pending = data.pending[idx];
const target = data.entries.find(e => e.id === pending.similarToId)
|| findSimilarHistoryExperience(pending.rule, data)?.entry;
if (!target) return approveHistoryExperiencePending(id);
data.pending.splice(idx, 1);
target.hits = (target.hits || 0) + 1;
target.updatedAt = Date.now();
saveHistoryExperience(data);
return target;
}

function rejectHistoryExperiencePending(id) {
const data = loadHistoryExperience();
const idx = data.pending.findIndex(p => p.id === id);
if (idx < 0) return false;
const [removed] = data.pending.splice(idx, 1);
if (!data.rejected.some(x => normalizeHistoryGlossaryText(x) === normalizeHistoryGlossaryText(removed.rule))) {
data.rejected.push(removed.rule);
}
saveHistoryExperience(data);
return true;
}

function upsertHistoryExperienceEntry(raw) {
const data = loadHistoryExperience();
const entry = normalizeHistoryExperienceEntry({...(raw || {}), updatedAt: Date.now()}, 'teacher');
if (!entry) return null;
const idx = data.entries.findIndex(e => e.id === entry.id || normalizeHistoryGlossaryText(e.rule) === normalizeHistoryGlossaryText(entry.rule));
if (idx >= 0) {
entry.id = data.entries[idx].id;
entry.createdAt = data.entries[idx].createdAt || entry.createdAt;
entry.hits = raw && raw.hits!= null? entry.hits: data.entries[idx].hits;
data.entries[idx] = entry;
} else {
if (!entry.createdAt) entry.createdAt = Date.now();
data.entries.push(entry);
}
data.pending = data.pending.filter(p => normalizeHistoryGlossaryText(p.rule)!== normalizeHistoryGlossaryText(entry.rule));
data.rejected = data.rejected.filter(x => normalizeHistoryGlossaryText(x)!== normalizeHistoryGlossaryText(entry.rule));
saveHistoryExperience(data);
return entry;
}

function deleteHistoryExperienceEntry(id) {
const data = loadHistoryExperience();
const before = data.entries.length;
data.entries = data.entries.filter(e => e.id!== id);
if (data.entries.length === before) return false;
saveHistoryExperience(data);
return true;
}

function setHistoryExperienceEntryEnabled(id, enabled) {
const data = loadHistoryExperience();
const entry = data.entries.find(e => e.id === id);
if (!entry) return false;
entry.enabled =!!enabled;
entry.updatedAt = Date.now();
saveHistoryExperience(data);
return true;
}

function exportHistoryExperienceData(data) {
const normalized = normalizeHistoryExperienceData(data || loadHistoryExperience());
return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), entries: normalized.entries, pending: normalized.pending, rejected: normalized.rejected}, null, 2);
}

function importHistoryExperienceData(input, mode) {
let parsed = input;
if (typeof parsed === 'string') parsed = JSON.parse(parsed);
if (!parsed || typeof parsed!== 'object') throw new Error('经验库 JSON 格式不正确');
const incoming = normalizeHistoryExperienceData(parsed);
if (mode === 'replace') return saveHistoryExperience(incoming);
const data = loadHistoryExperience();
for (const entry of incoming.entries) {
const idx = data.entries.findIndex(e => normalizeHistoryGlossaryText(e.rule) === normalizeHistoryGlossaryText(entry.rule));
if (idx >= 0) data.entries[idx] = {...entry, id: data.entries[idx].id};
else data.entries.push(entry);
}
const known = new Set([...data.entries,...data.pending].map(e => normalizeHistoryGlossaryText(e.rule)));
for (const p of incoming.pending) {
const key = normalizeHistoryGlossaryText(p.rule);
if (!known.has(key)) { data.pending.push(p); known.add(key);}
}
data.rejected = splitHistoryGlossaryList([...(data.rejected || []),...(incoming.rejected || [])])
.filter(x =>!known.has(normalizeHistoryGlossaryText(x)));
return saveHistoryExperience(data);
}

// 按题型筛选相关经验：本题题型 + 通用，最多10条，命中多/新近优先
function selectRelevantHistoryExperiences(questionType, data, limit) {
const store = normalizeHistoryExperienceData(data || loadHistoryExperience());
const type = normalizeHistoryExperienceType(questionType);
return store.entries
.filter(e => e.enabled && (e.type === '通用' || e.type === type))
.sort((a, b) => (b.hits - a.hits) || (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt))
.slice(0, Math.max(1, Number(limit) || 10));
}

function recordHistoryExperienceHits(entries, dedupeKey) {
if (!entries ||!entries.length) return;
if (dedupeKey && typeof dedupeKey === 'object') {
if (_historyExperienceHitSeen.has(dedupeKey)) return;
_historyExperienceHitSeen.add(dedupeKey);
}
const data = loadHistoryExperience();
const ids = new Set(entries.map(e => e.id));
let changed = false;
for (const e of data.entries) if (ids.has(e.id)) { e.hits = (e.hits || 0) + 1; changed = true;}
if (changed) saveHistoryExperience(data);
}

function buildHistoryExperiencePromptSection(config) {
if (!isHistoryMode(config)) return '';
const questionText = historyGlossaryFieldText(config?.question);
const type = inferHistoryQuestionType(questionText, config);
const entries = selectRelevantHistoryExperiences(type);
if (!entries.length) return '';
recordHistoryExperienceHits(entries, config);
return '\n\n\u3010批改经验库（老师已批准的历史批改口径经验，与本题题型相关）\u3011\n'
+ entries.map((e, i) => `${i + 1}. [${e.type}] ${e.rule}`).join('\n')
+ '\n经验使用规则：以上经验是过往试改纠错沉淀的口径补充，判分时须遵循；经验与本题评分标准/得分点清单冲突时，以本题标准为准，经验只补标准未写明的判定口径，不得据经验增删得分点或改动分值。';
}

// 拆得分点时注入的经验段（指导拆点尺度）
function buildHistoryExperienceSplitSection(questionText, config) {
const type = inferHistoryQuestionType(questionText || '', config);
const entries = selectRelevantHistoryExperiences(type);
if (!entries.length) return '';
return '\n\n\u3010批改经验库（老师已批准的口径经验，拆点时参考）\u3011\n'
+ entries.map((e, i) => `${i + 1}. [${e.type}] ${e.rule}`).join('\n')
+ '\n拆点时把相关经验落实到对应条目的必含词与给分尺度文案中；经验与参考答案冲突时以参考答案为准，不得据经验增删得分点。';
}

function updateHistoryExperienceBadge(data) {
if (typeof document === 'undefined') return;
const store = normalizeHistoryExperienceData(data || loadHistoryExperience());
const count = store.pending.length;
document.querySelectorAll('#history-experience-badge,.history-experience-badge').forEach(el => {
el.textContent = count? String(count): '';
el.style.display = count? '': 'none';
});
const btn = document.getElementById('btn-history-experience');
if (btn) btn.setAttribute('aria-label', count? `批改经验库管理，${count}条待审核`: '批改经验库管理');
}

function renderHistoryExperiencePending(container, pendingIds, options) {
if (!container) return;
const data = loadHistoryExperience();
const ids = Array.isArray(pendingIds)? new Set(pendingIds): null;
const pending = data.pending.filter(p =>!ids || ids.has(p.id));
if (!pending.length) {
container.innerHTML = options?.emptyText? `<div style="font-size:12px;color:#666;">${escapeHistoryGlossaryHtml(options.emptyText)}</div>`: '';
return;
}
container.innerHTML = `
<div style="margin-top:10px;padding:10px;border:1px solid #f2c94c;background:#fffbeb;border-radius:8px;">
<div style="font-size:13px;font-weight:700;color:#8d6e00;margin-bottom:6px;">待审核批改经验（${pending.length}条）</div>
<div style="font-size:12px;color:#666;line-height:1.6;margin-bottom:8px;">纠错沉淀的口径规则。未批准前不进正式经验库、不注入新题；批准后下一题拆点与判分自动带上。拒绝后同规则不再重复排队。</div>
<div style="max-height:240px;overflow:auto;display:flex;flex-direction:column;gap:8px;">
${pending.map(p => `
<div style="background:#fff;border:1px solid #f0e0a6;border-radius:8px;padding:8px 10px;">
<div style="display:flex;gap:8px;align-items:flex-start;justify-content:space-between;">
<div style="font-size:13px;line-height:1.6;">
<span style="background:#fef3c7;border-radius:4px;padding:0 6px;font-size:12px;">${escapeHistoryGlossaryHtml(p.type)}</span>
${escapeHistoryGlossaryHtml(p.rule)}
${p.sourceQuestion? `<div style="color:#888;font-size:12px;">来源题目：${escapeHistoryGlossaryHtml(p.sourceQuestion)}</div>`: ''}
${p.similarToRule? `<div style="color:#b45309;font-size:12px;">⚠ 与已有经验高度相似（${Math.round((p.similarity || 0) * 100)}%）：「${escapeHistoryGlossaryHtml(p.similarToRule)}」，建议合并而非新增。</div>`: ''}
</div>
<div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
${options?.onEditPending? `<button type="button" data-he-edit-pending="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:6px;cursor:pointer;">编辑审核</button>`: ''}
${p.similarToRule? `<button type="button" data-he-merge="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:none;background:#d97706;color:#fff;border-radius:6px;cursor:pointer;">合并到已有</button>`: ''}
<button type="button" data-he-approve="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:none;background:#15803d;color:#fff;border-radius:6px;cursor:pointer;">批准</button>
<button type="button" data-he-reject="${escapeHistoryGlossaryHtml(p.id)}" style="padding:5px 10px;border:1px solid #ccc;background:#fff;border-radius:6px;cursor:pointer;">拒绝</button>
</div>
</div>
</div>`).join('')}
</div>
</div>`;
const bind = (attr, fn) => container.querySelectorAll(`[data-he-${attr}]`).forEach(btn => {
btn.onclick = () => { fn(btn.getAttribute(`data-he-${attr}`)); renderHistoryExperiencePending(container, pendingIds, options); if (typeof options?.onChange === 'function') options.onChange();};
});
bind('approve', id => approveHistoryExperiencePending(id));
bind('merge', id => mergeHistoryExperiencePending(id));
bind('reject', id => rejectHistoryExperiencePending(id));
container.querySelectorAll('[data-he-edit-pending]').forEach(btn => {
btn.onclick = () => {
const p = loadHistoryExperience().pending.find(x => x.id === btn.getAttribute('data-he-edit-pending'));
if (p && typeof options?.onEditPending === 'function') options.onEditPending(p);
};
});
}

function showHistoryExperienceManager() {
if (typeof document === 'undefined') return;
document.getElementById('history-experience-manager')?.remove();
const overlay = document.createElement('div');
overlay.id = 'history-experience-manager';
overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;';
overlay.innerHTML = `
<div style="background:#fff;border-radius:12px;width:min(900px,96vw);max-height:92vh;display:flex;flex-direction:column;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.25);color:#1f2937;">
<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
<div>
<div style="font-size:17px;font-weight:700;">批改经验库管理</div>
<div style="font-size:12px;color:#666;margin-top:3px;">试改纠错沉淀的口径规则跨题复用：批准且启用的经验按题型注入新题拆点与判分；与本题标准冲突时以本题标准为准。</div>
</div>
<button id="he-close" style="border:none;background:transparent;font-size:22px;cursor:pointer;">×</button>
</div>
<div style="display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 10px;">
<input id="he-search" type="search" placeholder="搜索经验规则或来源题目" style="flex:1;min-width:220px;padding:8px 10px;border:1px solid #ddd;border-radius:8px;">
<button id="he-new" style="padding:8px 14px;border:none;background:#1d4ed8;color:#fff;border-radius:8px;cursor:pointer;">新增经验</button>
<button id="he-export" style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">导出 JSON</button>
<label style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">导入 JSON<input id="he-import" type="file" accept=".json,application/json" hidden></label>
</div>
<div id="he-status" style="font-size:12px;color:#666;min-height:18px;"></div>
<div style="overflow:auto;padding-right:4px;">
<div id="he-pending"></div>
<div id="he-editor" style="display:none;margin:12px 0;padding:12px;border:1px solid #dbeafe;background:#eff6ff;border-radius:10px;">
<div id="he-editor-title" style="font-weight:700;margin-bottom:8px;">编辑经验</div>
<input id="he-edit-id" type="hidden">
<label style="display:block;font-size:12px;">经验规则<textarea id="he-edit-rule" rows="2" style="width:100%;margin-top:4px;padding:8px;border:1px solid #ccc;border-radius:7px;line-height:1.6;"></textarea></label>
<div style="display:flex;gap:12px;align-items:center;margin-top:8px;flex-wrap:wrap;">
<label style="font-size:12px;">适用题型<select id="he-edit-type" style="margin-left:6px;padding:6px;border:1px solid #ccc;border-radius:7px;">${HISTORY_EXPERIENCE_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}</select></label>
<label style="display:flex;gap:6px;align-items:center;font-size:13px;"><input id="he-edit-enabled" type="checkbox" checked>启用并注入</label>
</div>
<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
<button id="he-edit-cancel" style="padding:7px 14px;border:1px solid #ccc;background:#fff;border-radius:7px;cursor:pointer;">取消编辑</button>
<button id="he-edit-save" style="padding:7px 14px;border:none;background:#1d4ed8;color:#fff;border-radius:7px;cursor:pointer;">保存经验</button>
</div>
</div>
<div id="he-list" style="display:flex;flex-direction:column;gap:8px;margin-top:10px;"></div>
</div>
</div>`;
document.body.appendChild(overlay);
const $ = id => overlay.querySelector('#' + id);
const statusEl = $('he-status');
let editingPendingId = '';
const setStatus = text => { statusEl.textContent = text || '';};
const openEditor = (entry, pendingId) => {
editingPendingId = pendingId || '';
$('he-editor').style.display = '';
$('he-editor-title').textContent = pendingId? '审核并编辑待审核经验': (entry?.id? '编辑经验': '新增经验');
$('he-edit-id').value = entry?.id || '';
$('he-edit-rule').value = entry?.rule || '';
$('he-edit-type').value = normalizeHistoryExperienceType(entry?.type);
$('he-edit-enabled').checked = entry?.enabled!== false;
$('he-edit-rule').focus();
};
const closeEditor = () => { editingPendingId = ''; $('he-editor').style.display = 'none';};
const render = () => {
const data = loadHistoryExperience();
updateHistoryExperienceBadge(data);
renderHistoryExperiencePending($('he-pending'), null, { onChange: render, onEditPending: p => openEditor(p, p.id)});
const query = normalizeHistoryGlossaryText($('he-search').value);
const entries = data.entries.filter(e =>!query
|| normalizeHistoryGlossaryText(e.rule + e.sourceQuestion + e.type).includes(query));
$('he-list').innerHTML = entries.length? entries.map(e => `
<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;opacity:${e.enabled? '1': '.62'};">
<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">
<div style="line-height:1.65;font-size:13px;">
<span style="background:#dbeafe;border-radius:4px;padding:0 6px;font-size:12px;">${escapeHistoryGlossaryHtml(e.type)}</span>
${escapeHistoryGlossaryHtml(e.rule)}
<div style="color:#888;font-size:12px;">命中 ${e.hits || 0} 次${e.sourceQuestion? ' · 来源题目：' + escapeHistoryGlossaryHtml(e.sourceQuestion): ''}${e.enabled? '': ' · 已停用'}</div>
</div>
<div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
<label style="font-size:12px;display:flex;gap:4px;align-items:center;"><input type="checkbox" data-he-enabled="${escapeHistoryGlossaryHtml(e.id)}" ${e.enabled? 'checked': ''}>启用</label>
<button data-he-edit="${escapeHistoryGlossaryHtml(e.id)}" style="padding:5px 10px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:6px;cursor:pointer;">编辑</button>
<button data-he-delete="${escapeHistoryGlossaryHtml(e.id)}" style="padding:5px 10px;border:1px solid #fca5a5;color:#b91c1c;background:#fef2f2;border-radius:6px;cursor:pointer;">删除</button>
</div>
</div>
</div>`).join(''): '<div style="font-size:13px;color:#666;padding:16px;text-align:center;">暂无经验。试改纠错后，AI 提炼的口径规则会进入待审核队列，批准后出现在这里。</div>';
overlay.querySelectorAll('[data-he-enabled]').forEach(el => {
el.onchange = () => { setHistoryExperienceEntryEnabled(el.getAttribute('data-he-enabled'), el.checked); render();};
});
overlay.querySelectorAll('[data-he-edit]').forEach(btn => {
btn.onclick = () => {
const entry = loadHistoryExperience().entries.find(e => e.id === btn.getAttribute('data-he-edit'));
if (entry) openEditor(entry, '');
};
});
overlay.querySelectorAll('[data-he-delete]').forEach(btn => {
btn.onclick = () => {
const entry = loadHistoryExperience().entries.find(e => e.id === btn.getAttribute('data-he-delete'));
if (entry && confirm(`删除经验「${entry.rule}」？`)) { deleteHistoryExperienceEntry(entry.id); setStatus('已删除该经验。'); render();}
};
});
setStatus(`正式经验 ${data.entries.length} 条（启用 ${data.entries.filter(e => e.enabled).length} 条），待审核 ${data.pending.length} 条。`);
};
$('he-close').onclick = () => overlay.remove();
overlay.onclick = e => { if (e.target === overlay) overlay.remove();};
$('he-search').addEventListener('input', render);
$('he-new').onclick = () => openEditor({ enabled: true, type: '通用'}, '');
$('he-edit-cancel').onclick = closeEditor;
$('he-edit-save').onclick = () => {
const rule = $('he-edit-rule').value.trim();
if (rule.length < 6) { setStatus('经验规则太短，请写清口径。'); return;}
const edits = { id: $('he-edit-id').value || undefined, rule, type: $('he-edit-type').value, enabled: $('he-edit-enabled').checked};
if (editingPendingId) approveHistoryExperiencePending(editingPendingId, edits);
else upsertHistoryExperienceEntry(edits);
closeEditor();
setStatus('已保存经验。');
render();
};
$('he-export').onclick = () => {
const blob = new Blob([exportHistoryExperienceData()], { type: 'application/json;charset=utf-8'});
const url = URL.createObjectURL(blob);
const a = document.createElement('a');
a.href = url;
a.download = 'ai-marker-history-experience.json';
a.click();
setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('he-import').addEventListener('change', async e => {
const file = e.target.files && e.target.files[0];
if (!file) return;
try {
const text = await file.text();
const replace = confirm('导入经验库：点「确定」替换当前经验库；点「取消」合并导入（同规则以导入文件为准）。');
const data = importHistoryExperienceData(text, replace? 'replace': 'merge');
setStatus(`导入完成：正式经验 ${data.entries.length} 条，待审核 ${data.pending.length} 条。`);
render();
} catch (err) {
setStatus('导入失败：' + (err?.message || err));
} finally { e.target.value = '';}
});
render();
}


// ---------- 评分提示词注入：学科背景 + 防宽泛化硬约束 ----------
function buildHistoryPromptSection(config) {
if (!isHistoryMode(config)) return '';
const maxScore = (typeof resolveMaxScore === 'function') ? resolveMaxScore(config) : (config.scoring?.maxScore || config.maxScore || 0);
const levelMode = historyGradeMode(config) === 'level';
const strictness = historyStrictness(config);
const strictnessLabel = HISTORY_STRICTNESS_LABELS[strictness];
let body = `

===== 历史学科模式（高中历史${levelMode ? '分层赋分' : '采点给分'} · ${strictnessLabel}口径）=====
【当前评分口径：${strictnessLabel}】${HISTORY_STRICTNESS_DESCS[strictness]}三档共同底线：禁止补分凑分、先逐条（或先定档）再定总分、合计校验不变。
【学科口径】
1. 史实准确、时空定位正确才给分。年代、阶段、地域错位（时空错位）的表述不给分，即使意思接近。
2. 材料题区分两类内容：「材料信息」须据材料提取并回应材料关键信息，只背课本不扣材料不得分；「所学补充」须结合所学史实，只抄材料原文不补充分。
3. 常见错因须识别并据此扣分：时空错位、史料误读（曲解材料原意）、史论脱节（有史实无论证或有论点无史实）、套话模板（万能句式无具体史实支撑）。
4. ${strictness === 'strict' ? '术语须准确：学科术语写错、用口语化表述替代术语（如把「君主专制」写成「皇帝独裁」）的，降档或不给分。'
: strictness === 'loose' ? '术语意思对即可：同义、口语化表述表达核心含义且史实方向正确的接受（如把「君主专制」写成「皇帝说了算」但意思对可给分）；术语错用、与混淆概念张冠李戴的不给分。'
: '术语以准确为先：近义表述表达核心含义可给分；口语化表述意思准确可酌情给部分分（如「皇帝独裁」至多给该点一半），术语写错、与混淆概念张冠李戴的不给分。'}`;
body += buildHistoryGlossaryPromptSection(config);
body += buildHistoryExperiencePromptSection(config);
if (levelMode) {
const levels = normalizeHistoryLevels(config, maxScore);
body += `

【分层赋分规则（小论文/评析/开放题）】
本题满分${maxScore}分，分四档：
${levels.map(l => `- ${l.name}（${l.min}–${l.max}分）：${l.desc}`).join('\n')}
1. 先定档：通读整段作答，判断档位描述是否成立，不要先想分数。定档看观点、史实、史论结合与论证的整体水平。
2. 再档内定分：在所定档位区间内取一个整数分。靠近下沿＝刚够这一档，靠近上沿＝这一档里较完整。
3. 严禁跨档取分：分数必须落在所报档位区间内，档位与分数必须自洽。
4. 不按得分点逐条累加，不拆得分点；套话万能句无具体史实支撑的，不得据此升档。
${strictness === 'strict' ? '4a. 严格口径定档：档位描述须逐项成立才可定该档，史实或论证有一项明显不达标即降一档考虑；术语口语化、孤立堆术语无论证的不得升档；档内取分偏下沿。'
: strictness === 'loose' ? '4a. 宽松口径定档：观点与史实方向正确、意思表达清楚即可按档位描述定档，同义/口语化表述不降档；介于两档之间时可就高定档并取该档下沿分；史实方向错误、错用混淆概念仍须降档。'
: '4a. 正常口径定档：档位描述大体成立即可定档，近义表述表达核心含义不降档，口语化但意思准确至多影响档内取分不单独降档；介于两档之间时取低一档上沿或高一档下沿，须在定档理由中说明。'}
5. 【评分依据】写清定档依据：引用学生原话说明观点、史实与论证达到该档的理由。`;
} else {
body += `

【防宽泛化给分硬约束（极其重要 · ${strictnessLabel}口径）】
1. 逐条得分点判定：评分标准中的每一条得分点都要单独判定，不得整段印象给分，不得「大体答到」就给分。
2. 每条必须引用学生作答原话作证据；引用不出原话的条目得0分。无证据不得给分。
${strictness === 'strict' ? `3. 标了「必含词」的条目：必含词及其同义表达一个都没出现，该条得0分；出现了也只按给分尺度档位给分，不因出现词就给满分。
4. 意思相近、提到相关词、上下文沾边，但不构成该得分点核心意思的，按未答到处理（0分或最低档），不得给「同情分」「沾边分」。`
: strictness === 'loose' ? `3. 标了「必含词」的条目：必含词、同义表达或意思等同的口语化表述任一出现且意思对，即可按给分尺度给分；一个都没出现、意思也对不上的，该条得0分。
4. 意思对即可给分：表述与得分点核心意思一致的按答到处理；只沾边但史实方向正确的给该点部分分；史实方向错误、错用混淆概念的0分。`
: `3. 标了「必含词」的条目：必含词及其同义表达一个都没出现，该条得0分；近义表述表达核心含义的可按给分尺度给分，口语化但意思准确可酌情给部分分（不超过该点一半）；出现了词也只按给分尺度档位给分，不因出现词就给满分。
4. 沾边处理：提到相关词、上下文沾到核心意思但不完整的，至多给该点一半以内；完全沾边、意思对不上的按未答到处理（0分），不得给「同情分」。`}
5. 禁止因别处答得好给本条补分；禁止合并两条或拆分一条得分点凑分；禁止把其他小题的内容挪来给分。
6. 先逐条定分，再把逐条得分相加得到总分；禁止先凭整体印象定总分再倒推各条分值。
7. 套话万能句${strictness === 'loose' ? '本身不单独给分' : '不给分'}：「有利于……」「推动了……」「促进了……」「产生了深远影响」等无具体史实、时间、人物、事件支撑的表述，不得作为任何得分点的证据${strictness === 'loose' ? '；但套话之后跟了具体史实且意思对的，按具体史实部分给分' : ''}。
8. 【评分依据】必须逐条列出，格式：序号.得分点内容(满分X分): 学生原话“…”；判定（答全/答到核心/沾边未答到）得Y分。未答到的条目写：序号.得分点内容(满分X分): 未出现对应表述；判定未答到得0分。
9. 【分数计算】写出逐条得分相加的算式，且算式结果必须与【得分】完全一致。`;
}body += `

【置信度自报（必须输出）】
在【得分】之后追加【置信度】段落，格式：
【置信度】
数值：0到1之间的小数
原因：一句话说明把握程度
涉及历史解释判断、非常规论证、跨领域综合，或缺参考答案、得分点不确定、作答字迹难辨时，数值必须低于0.7，并在原因中写清没把握在哪里。不得无依据报高置信度。

【错因诊断（必须输出，只作诊断不影响分数）】
在【置信度】之后追加【错因】段落。从以下八类中选真实存在的：${HISTORY_ERROR_TYPES.join('、')}。
每项一行，格式：错因类型（高/中）：证据（引用学生原话，或指出漏答的得分点）。
无明显错因时只写「无」。不得为了凑数编造错因，错因不得作为额外扣分理由。`;
if (levelMode) {
body += `

【定档输出（必须输出）】
在【错因】之后追加【定档】段落，格式：
【定档】
档位：水平一/水平二/水平三/水平四（四选一，与配置档位名称一致）
定档理由：引用学生原话说明为何落入该档
距上一档差什么：具体缺什么（已是最高档写「已达最高档」）`;
}
return body;
}

// ---------- AI 拆得分点 ----------
// 粒度口径（优先序）：先按参考答案自身结构拆——答案一点一条，一一对应；
// 满分÷2目标条数（8分约4条、12分约6条）只作答案无明显分点时的兜底参考，
// cap 仅用于提示/缩放合并参考，不作硬拦截（条数由答案决定）。
function splitPointsBudget(maxScore) {
const max = Number(maxScore) || 0;
const target = Math.max(1, Math.round(max / 2));
const cap = Math.max(target, Math.floor(max * 2 / 3));
return { target, cap };
}
// 结合高中历史知识拆点：只指导必含词、标注与尺度写法，不改变拆点口径
const HISTORY_SPLIT_KNOWLEDGE_RULES = `【结合高中历史知识拆点】
- 必含词优先用高中历史教材与课程标准的规范表述（如君主专制、中央集权、行省制），并配学生常见的同义说法；同义说法须与规范术语指向同一史实，不得把近义但不同的概念混作同义（如分封制与郡县制、闭关锁国与海禁不可互换）。
- 每条给分尺度中标注该点易错点：时空错位（朝代/时期/地点对不上）、概念混淆（相近制度、政策、运动混用）、史实张冠李戴（人物、事件、措施对应错误）；写明出现这类错误时该条如何处理（降档或0分，按当前口径）。
- 材料/所学标注结合设问与材料判断：设问问「据材料」且答案信息可从材料直接提取的标「材料」；须调用教材所学史实、背景或结论的标「所学」；材料与所学共同构成的，按该点主要来源标注。
- 涉及核心素养时在给分尺度中点明考查落点：唯物史观（生产力与生产关系、经济基础与上层建筑等）、时空观念（特定时空定位与阶段特征）、史料实证（据材料提取信息、辨析史料）、历史解释（因果、评价、比较的论证）、家国情怀（认同与担当须落到具体史实）；只点明落点，不另设素养分、不改变该条分值。
- 知识范围以高中历史课标与教材为准：不超纲，不引入大学史学争议观点或教材外冷僻说法作为给分依据；规范表述与参考答案原表述冲突时以参考答案为准。
- 本节只影响必含词、材料/所学标注与给分尺度写法，不改变拆点口径：仍按参考答案一点拆一条，教师可在审阅时手动新增，不得补充参考答案没有的要点。`;
function buildSplitPointsPrompt(input) {
const maxScore = Number(input.maxScore) || 0;
const strictness = normalizeHistoryStrictness(input.strictness || input.historyStrictness);
const strictnessLabel = HISTORY_STRICTNESS_LABELS[strictness];
const budget = splitPointsBudget(maxScore);
return `你是高中历史阅卷组长。请把下面的参考答案拆成逐条得分点清单，供采点给分使用。

【设问】
${input.question || '（未提供）'}

【参考答案】
${input.answer || '（未提供）'}

【本题满分】${maxScore}分
【当前评分口径】${strictnessLabel}档：${HISTORY_STRICTNESS_DESCS[strictness]}拆点条数与分值分配不受口径影响，只影响每条给分尺度文案。

${buildHistoryExperienceSplitSection(input.question || '', input.config)}

【拆点规则——按参考答案结构拆，先数答案的点再分配分值】
总预算只有${maxScore}分，一分都不能超。
1. 条数由参考答案决定，一一对应：按答案的序号（①②③/一、二、三/（1）（2））、分号、句号、层次（背景/原因/影响等分层）划分，答案里的一点拆成一条得分点。不自行细拆：不得把一条答案拆成多条；不合并：不得把答案已分开的点并成一条；不增删：不得编造答案没有的点，也不得漏掉答案的点。得分点内容尽量贴近答案原表述。
2. 分值在这些条目间分配：核心点多给、次要点少给，合计恰好=${maxScore}分。条数多于满分时允许0.5分粒度（如9条分8分：七条1分、两条0.5分）；条数远多于满分（如超过满分1.5倍）时在清单末尾另起一行提示「条数较多，建议教师合并同类点」，但仍按答案结构如实拆、不擅自合并。
3. 兜底参考：只有当参考答案是一整段、无序号无分号无明显分点时，才按目标约${budget.target}条（满分÷2，如8分约4条、12分约6条、6分约3条）拆分，每条以2分为主、核心点可3分、次要点1分，同一设问指向同一层次的合并为一条。
4. 输出前自检：条数与答案点数是否一一对应、逐条相加合计是否恰好=${maxScore}分；合计≠满分禁止输出，先调整各条分值改到合计=${maxScore}再输出。
5. 材料信息点与所学补充点分开标注：结合设问与材料判断，据材料提取才能答出的标「材料」，须结合所学史实的标「所学」；无法区分的标「所学」。
6. 参考答案表述含糊处按字面拆，不替它补充史实或结论。
7. 每条给出必含词及同义表达（2-4个，用 / 分隔）：必含词优先用教材/课标规范表述并配常见同义说法，学生写出任一即算命中该条关键词；必含词须是该条的核心术语或史实词，不要用「影响」「作用」这类空词。
8. 每条给出给分尺度三档（按${strictnessLabel}口径写）：答全（给满该条分${strictness === 'loose' ? '，意思对、同义或口语化表述表达核心含义即算答全' : strictness === 'normal' ? '，近义表述表达核心含义可算答全，口语化意思准确至多算答到核心' : '，须术语准确且史实完整，口语化表述不算答全'}）、答到核心（给该条分的一半：2分条给1分、3分条给1-2分须写明、1分条给0.5分或按整分口径给0/1须写明；合并条按答到的要点个数折算）、${strictness === 'strict' ? '沾边（0分）' : strictness === 'loose' ? '沾边（给部分分：意思方向对给该条分的一部分，史实方向错0分，须写明给几分）' : '沾边（给该条分一半以内：须沾到核心意思并写明上限，完全沾边0分）'}。尺度描述要具体到写出什么算答全、缺什么只算答到核心，并标注该点易错点（时空错位/概念混淆/史实张冠李戴）；涉及核心素养的点明考查落点。

${HISTORY_SPLIT_KNOWLEDGE_RULES}

【输出格式】严格按以下格式逐条输出，不要输出任何其他内容：
1. [材料/所学]（X分）得分点内容
必含词：词1 / 词2 / 词3
给分尺度：答全=X分（……）；答到核心=Y分（……）；${historyScaleThirdLabel(strictness)}
2. ……`;
}

// 解析拆点输出为结构化条目；解析失败返回空数组
function parseSplitPoints(text) {
const points = [];
const lines = String(text || '').split(/\r?\n/);
let cur = null;
for (const raw of lines) {
const line = raw.trim();
const head = line.match(/^\d+[.、]\s*\[(材料|所学)(·教师补充)?\]\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]\s*(.+)$/);
if (head) {
if (cur) points.push(cur);
cur = { type: head[1], teacherAdded: !!head[2], score: parseFloat(head[3]), content: head[4].trim(), keys: '', scale: ''};
continue;
}
if (!cur) continue;
const km = line.match(/^必含词[：:]\s*(.+)$/);
if (km) { cur.keys = km[1].trim(); continue;}
const sm = line.match(/^给分尺度[：:]\s*(.+)$/);
if (sm) { cur.scale = sm[1].trim(); continue;}
}
if (cur) points.push(cur);
return points;
}

// 格式化为写入「评卷标准」字段的结构化清单文本（兼容纠错增量修订）
function formatPointsRubric(points, maxScore, strictness) {
const sum = points.reduce((s, p) => s + (Number(p.score) || 0), 0);
const st = normalizeHistoryStrictness(strictness);
const head = `【得分点清单】共${points.length}条，合计${sum}分（满分${maxScore}分），${HISTORY_STRICTNESS_LABELS[st]}口径。逐条判定：每条须引用学生原话作证据，无证据0分；${st === 'strict' ? '必含词（含同义）一个未出现该条0分；沾边不给分；术语口语化不给、孤立术语不给' : st === 'loose' ? '意思对即可给分，同义/口语化表述接受，沾边给部分分；史实方向错误、错用混淆项不给' : '必含词（含同义）一个未出现该条0分，近义表达核心含义可给分、口语化意思准确可酌情给部分分；沾边给该点一半以内'}；禁止补分、合并、拆分凑分；先逐条定分再相加得总分。标「教师补充」的条目为教师手动新增，与答案原有点同等计分。`;
const body = points.map((p, i) =>
`${i + 1}. [${p.type}${p.teacherAdded ? '·教师补充' : ''}]（${p.score}分）${p.content}\n 必含词：${p.keys || '（无）'}\n 给分尺度：${p.scale || defaultHistoryScaleText(p.score, st)}`
).join('\n');
return head + '\n' + body;
}

// 从清单文本回算分值合计（教师编辑后校验用）
function sumRubricPointsText(text) {
let sum = 0, count = 0, teacherCount = 0;
for (const m of String(text || '').matchAll(/^\d+[.、]\s*\[(?:材料|所学)(·教师补充)?\]\s*[（(]\s*(\d+(?:\.\d+)?)\s*分\s*[）)]/gm)) {
sum += parseFloat(m[2]); count++;
if (m[1]) teacherCount++;
}
return { sum, count, teacherCount};
}

// 合计不合规时发回模型自动修正的提示词
function buildFixSplitPrompt(points, maxScore, strictness) {
const st = normalizeHistoryStrictness(strictness);
const sum = points.reduce((s, p) => s + (Number(p.score) || 0), 0);
const budget = splitPointsBudget(maxScore);
return `你上一版拆出的得分点清单不合格：共${points.length}条，合计${sum}分，但满分只有${maxScore}分，合计超出预算，必须重拆。

【上一版清单】
${formatPointsRubric(points, maxScore, st)}

【修正要求——预算制】
1. 答案原有点条数保持与参考答案点数一一对应：不自行细拆、不合并答案已分开的点、不漏点；只调整各条分值（核心点多给、次要点少给），把合计压到恰好${maxScore}分。条数多于满分时允许0.5分粒度。不得自行补充参考答案没有的要点。
2. 只有当上一版明显把一条答案细拆成了多条时，才把细拆的条目并回答案原点；必含词并列、给分尺度写清答到什么程度算答全/答到核心。
3. 每条仍须有必含词及同义表达、给分尺度三档（答全/答到核心/沾边），材料/所学标注不变；重拆时保留结合高中历史知识的要求：必含词用教材/课标规范表述配常见同义说法，尺度标注易错点（时空错位/概念混淆/史实张冠李戴），涉及核心素养点明考查落点，不超纲、不引入大学史学争议观点。
4. 输出前自检合计=${maxScore}分，合计≠满分禁止输出。

${HISTORY_SPLIT_KNOWLEDGE_RULES}
【输出格式】与上一版完全相同，严格逐条输出，不要输出任何其他内容：
1. [材料/所学]（X分）得分点内容
必含词：词1 / 词2 / 词3
给分尺度：答全=X分（……）；答到核心=Y分（……）；${historyScaleThirdLabel(st)}`;
}

// 一键按比例缩放到满分：等比缩放取整、余数按小数部分大小分配，保证合计=满分
function scalePointsToMax(points, maxScore, strictness) {
const st = normalizeHistoryStrictness(strictness);
const max = Number(maxScore) || 0;
if (!points.length || !max) return points;
const cap = Math.ceil(max * 1.5); // 缩放只合并远超满分的条数，正常按答案拆的条数不动
let pts = points.map(p => ({ ...p }));
// 教师主动点一键缩放时：条数超过参考上限才把最小条目并入相邻条目（内容/必含词并列）
while (pts.length > cap) {
let idx = 0;
for (let i = 1; i < pts.length; i++) if ((Number(pts[i].score) || 0) < (Number(pts[idx].score) || 0)) idx = i;
const into = idx > 0 ? idx - 1 : 1;
const a = pts[into], b = pts[idx];
a.content = a.content + '；' + b.content;
a.keys = [a.keys, b.keys].filter(Boolean).join(' / ');
a.score = (Number(a.score) || 0) + (Number(b.score) || 0);
a.scale = '';
pts.splice(idx, 1);
}
const sum = pts.reduce((s, p) => s + (Number(p.score) || 0), 0);
if (!sum) return pts;
if (Math.abs(sum - max) <= 0.01) {
return pts.map(p => ({ ...p, scale: p.scale || defaultHistoryScaleText(p.score, st) }));
}
// 条数超过满分时用0.5分粒度，否则整数分
const unit = pts.length > max ? 0.5 : 1;
const totalUnits = Math.round(max / unit);
if (pts.length > totalUnits) {
pts = pts.map((p, i) => ({ p, i })).sort((a, b) => (b.p.score - a.p.score) || (a.i - b.i))
.slice(0, totalUnits).sort((a, b) => a.i - b.i).map(x => x.p);
}
const raw = pts.map(p => (Number(p.score) || 0) / sum * totalUnits);
const units = raw.map(r => Math.max(1, Math.floor(r)));
let diff = totalUnits - units.reduce((s, u) => s + u, 0);
// 余数分配：diff>0 按小数部分从大到小补；diff<0 从小数部分最小且>1单位的条目扣
const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
let guard = 0;
while (diff !== 0 && guard++ < 10000) {
let progressed = false;
for (const o of (diff > 0 ? order : order.slice().reverse())) {
if (diff === 0) break;
if (diff > 0) { units[o.i]++; diff--; progressed = true; }
else if (units[o.i] > 1) { units[o.i]--; diff++; progressed = true; }
}
if (!progressed) break;
}
return pts.map((p, i) => {
const score = units[i] * unit;
let scale = p.scale || '';
scale = scale.replace(/答全\s*=\s*[\d.]+\s*分/, `答全=${score}分`)
.replace(/答到核心\s*=\s*[\d.]+\s*分/, `答到核心=${score / 2}分`);
return { ...p, score, scale };
});
}

// ---------- 总分校验：逐条得分之和 vs 总分 ----------
// 解析逐条「得Y分」，与总分比对；解析不到逐条时不报警（ok=null）
function validatePointSum(scoringBasis, score) {
const text = String(scoringBasis || '');
const got = [];
for (const line of text.split(/\r?\n/)) {
if (!/^\s*\d+[.、]/.test(line)) continue;
const m = line.match(/得\s*(\d+(?:\.\d+)?)\s*分/);
if (m) got.push(parseFloat(m[1]));
}
if (!got.length || score === null || score === undefined || isNaN(Number(score))) {
return { ok: null, sum: null, score: score, count: got.length};
}
const sum = got.reduce((s, x) => s + x, 0);
return { ok: Math.abs(sum - Number(score)) <= 0.01, sum, score: Number(score), count: got.length};
}

// ---------- 拆点对话框 ----------
async function showHistorySplitDialog() {
const md = window.__aiMarkdownData || {};
const question = (md.question && md.question.text) || '';
const answer = (md.answer && md.answer.text) || '';
if (!answer.trim()) { alert('请先填写参考答案，再拆得分点。'); return;}
let maxScore = 0;
try { maxScore = PresetManager.getMaxScore() || 0;} catch (e) { /* ignore */}
// 当前口径：设置面板单选（可能尚未保存）优先，其次当前方案保存值，默认正常
const strictness = normalizeHistoryStrictness(
document.querySelector('input[name="history-strictness"]:checked')?.value
|| (typeof PresetManager !== 'undefined' && PresetManager.getCurrentConfig?.()?.historyStrictness));
const strictnessLabel = HISTORY_STRICTNESS_LABELS[strictness];
if (!maxScore) {
const v = prompt('本题满分是多少分？', '8');
maxScore = parseFloat(v) || 0;
if (!maxScore) return;
}
const overlay = document.createElement('div');
overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;';
overlay.innerHTML = `<div style="background:#fff;border-radius:12px;width:min(760px,94vw);max-height:90vh;overflow:auto;display:flex;flex-direction:column;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.25);">
<div style="font-size:16px;font-weight:700;margin-bottom:6px;">AI 拆得分点（历史学科模式 · ${strictnessLabel}口径）</div>
<div style="font-size:12px;color:#666;margin-bottom:6px;">${HISTORY_STRICTNESS_DESCS[strictness]}口径在设置面板「历史学科模式」处切换并随方案保存；拆点尺度文案按当前口径生成。</div>
<div id="hs-status" style="font-size:13px;color:#666;margin-bottom:8px;">正在调用已配置模型拆点，满分 ${maxScore} 分，${strictnessLabel}口径…</div>
<textarea id="hs-text" style="flex:1;min-height:320px;width:100%;font-size:13px;line-height:1.7;padding:10px;border:1px solid #ddd;border-radius:8px;" placeholder="拆点结果将出现在这里，可直接编辑增删改"></textarea>
<div id="hs-sum" style="font-size:13px;margin:8px 0;"></div>
<div id="hs-glossary-pending"></div>
<div style="display:flex;gap:10px;justify-content:flex-end;">
<button id="hs-add" style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">新增一条</button>
<button id="hs-copy" style="padding:8px 14px;border:1px solid #1d4ed8;color:#1d4ed8;background:#eff6ff;border-radius:8px;cursor:pointer;">复制最后一条</button>
<button id="hs-scale" style="padding:8px 18px;border:1px solid #d97706;color:#d97706;background:#fffbeb;border-radius:8px;cursor:pointer;margin-right:auto;">按比例缩放到满分</button>
<button id="hs-cancel" style="padding:8px 18px;border:1px solid #ccc;background:#fff;border-radius:8px;cursor:pointer;">取消</button>
<button id="hs-apply" disabled style="padding:8px 18px;border:none;background:#1d4ed8;color:#fff;border-radius:8px;cursor:pointer;opacity:.5;">确认写入评卷标准</button>
</div></div>`;
document.body.appendChild(overlay);
const statusEl = overlay.querySelector('#hs-status');
const textEl = overlay.querySelector('#hs-text');
const sumEl = overlay.querySelector('#hs-sum');
const glossaryPendingEl = overlay.querySelector('#hs-glossary-pending');
const applyBtn = overlay.querySelector('#hs-apply');
let glossaryPendingIds = [];
const refreshGlossaryPending = (points) => {
const candidates = extractHistoryGlossaryCandidatesFromPoints(points || parseSplitPoints(textEl.value), 'split');
queueHistoryGlossaryCandidates(candidates);
const candidateTerms = new Set(candidates.map(c => normalizeHistoryGlossaryText(c.term)));
glossaryPendingIds = loadHistoryGlossary().pending
.filter(p => candidateTerms.has(normalizeHistoryGlossaryText(p.term)))
.map(p => p.id);
renderHistoryGlossaryPending(glossaryPendingEl, glossaryPendingIds);
return glossaryPendingIds.length;
};
const refreshSum = () => {
const r = sumRubricPointsText(textEl.value);
if (!r.count) { sumEl.textContent = ''; applyBtn.disabled = true; applyBtn.style.opacity = '.5'; return;}
const ok = Math.abs(r.sum - maxScore) <= 0.01;
sumEl.innerHTML = `共 ${r.count} 条${r.teacherCount ? `（含教师补充${r.teacherCount}条）` : ''}，合计 <b>${r.sum}</b> 分 / 满分 ${maxScore} 分` +
(ok? ' <span style="color:#15803d;">✓ 合计正确</span>' + (r.count > maxScore ? ' <span style="color:#d97706;">条数多于满分，可考虑合并同类点</span>' : '')
: ' <span style="color:#d97706;">⚠ 合计不等于满分，请调整分值后再确认</span>');
applyBtn.disabled =!ok;
applyBtn.style.opacity = ok? '1': '.5';
};
textEl.addEventListener('input', refreshSum);
overlay.querySelector('#hs-cancel').onclick = () => overlay.remove();
const appendPoint = (pt) => {
const pts = parseSplitPoints(textEl.value);
const n = pts.length + 1;
const block = `${n}. [${pt.type}·教师补充]（${pt.score}分）${pt.content}\n 必含词：${pt.keys || '（请填写核心词 / 同义表达）'}\n 给分尺度：${pt.scale || `答全=${pt.score}分（请填写）；答到核心=${pt.score / 2}分（请填写）；${historyScaleThirdLabel(strictness)}`}`;
textEl.value = textEl.value.replace(/\s+$/, '') + '\n' + block;
refreshSum();
const r = sumRubricPointsText(textEl.value);
statusEl.textContent = r.sum > maxScore
? `已新增教师补充条目，合计${r.sum}分超出满分${maxScore}分：请调低各条分值，或点「按比例缩放到满分」。`
: '已新增教师补充条目，请填写内容、分值、必含词与给分尺度。';
textEl.focus();
textEl.setSelectionRange(textEl.value.length - block.length, textEl.value.length);
};
overlay.querySelector('#hs-add').onclick = () => appendPoint({ type: '所学', score: 1, content: '（请填写补充的得分点内容）', keys: '', scale: '' });
overlay.querySelector('#hs-copy').onclick = () => {
const pts = parseSplitPoints(textEl.value);
if (!pts.length) { statusEl.textContent = '当前没有可复制的条目，请先拆点或点「新增一条」。'; return; }
const last = pts[pts.length - 1];
appendPoint({ type: last.type, score: last.score, content: last.content, keys: last.keys, scale: last.scale });
};
overlay.querySelector('#hs-scale').onclick = () => {
const pts = parseSplitPoints(textEl.value);
if (!pts.length) { statusEl.textContent = '当前文本未解析出得分点条目，无法缩放，请先整理成清单格式。'; return; }
const scaled = scalePointsToMax(pts, maxScore, strictness);
textEl.value = formatPointsRubric(scaled, maxScore, strictness);
statusEl.textContent = '已按比例缩放到满分' + maxScore + '分，请审阅各条分值是否合理，确认后写入。';
refreshGlossaryPending(scaled);
refreshSum();
};
applyBtn.onclick = () => {
const pendingCount = refreshGlossaryPending(parseSplitPoints(textEl.value));
window.__aiMarkdownData = window.__aiMarkdownData || {};
const old = window.__aiMarkdownData.rubric || { images: [], format: 'markdown'};
window.__aiMarkdownData.rubric = {...old, text: textEl.value.trim(), format: 'markdown'};
if (typeof renderMarkdownPreview === 'function') renderMarkdownPreview('rubric', window.__aiMarkdownData.rubric);
if (typeof markUnsavedChanges === 'function') markUnsavedChanges();
if (typeof validateRequiredFields === 'function') validateRequiredFields({ showErrors: false});
overlay.remove();
if (typeof showToast === 'function') showToast('得分点清单已写入评卷标准，记得点保存' + (pendingCount ? `；另有${pendingCount}条术语待审核，未批准前不注入判分` : ''));
};
try {
const callConfig = PresetManager.getActiveCallConfig();
const promptText = buildSplitPointsPrompt({ question, answer, maxScore, strictness, config: (typeof PresetManager !== 'undefined' && PresetManager.getCurrentConfig?.()) || { historyMode: true, historyStrictness: strictness } });
let raw = await callAI(promptText, [], callConfig, (streamed) => { textEl.value = streamed;});
let points = parseSplitPoints(raw);
// 自动修正回路：合计≠满分时把清单发回模型调整分值重拆，最多重试2次（条数由答案决定，不因条数多触发）
for (let attempt = 1; attempt <= 2 && points.length; attempt++) {
const s = points.reduce((a, p) => a + (Number(p.score) || 0), 0);
if (Math.abs(s - maxScore) <= 0.01) break;
statusEl.textContent = `拆出合计${s}分，超出满分${maxScore}分，正在自动修正（第${attempt}/2次），请稍候…`;
raw = await callAI(buildFixSplitPrompt(points, maxScore, strictness), [], callConfig, (streamed) => { textEl.value = streamed;});
const retryPoints = parseSplitPoints(raw);
if (retryPoints.length) points = retryPoints; else break;
}
if (points.length) {
textEl.value = formatPointsRubric(points, maxScore, strictness);
refreshGlossaryPending(points);
const s = points.reduce((a, p) => a + (Number(p.score) || 0), 0);
statusEl.textContent = Math.abs(s - maxScore) <= 0.01
? '拆点完成。请审阅：可直接编辑增删改条目、分值、必含词与给分尺度；点「新增一条」可手动补充答案要点（标教师补充）；合计等于满分后确认写入。'
: `自动修正后合计仍为${s}分（满分${maxScore}分）。可点「按比例缩放到满分」一键修正，或手动编辑分值后确认。`;
} else {
textEl.value = String(raw || '');
statusEl.textContent = '模型输出未按清单格式解析，已原文显示。请手动整理成「序号. [材料/所学]（X分）内容」格式后确认。';
}
} catch (e) {
statusEl.textContent = '拆点失败：' + (e && e.message? e.message: e) + '。请确认已配置模型与 API Key 后重试。';
}
refreshSum();
}

// 设置面板事件（委托，避免改动原有初始化流程）
if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
        if (e.target && e.target.id === 'btn-history-split') {
            e.preventDefault();
            showHistorySplitDialog();
        }
        if (e.target && (e.target.id === 'btn-history-glossary' || e.target.closest?.('#btn-history-glossary'))) {
            e.preventDefault();
            showHistoryGlossaryManager();
        }
        if (e.target && (e.target.id === 'btn-history-experience' || e.target.closest?.('#btn-history-experience'))) {
            e.preventDefault();
            showHistoryExperienceManager();
        }
    });
    document.addEventListener('change', (e) => {
        if (!e.target) return;
        if (e.target.id === 'history-mode-enabled' && typeof markUnsavedChanges === 'function') markUnsavedChanges();
        if (e.target.name === 'history-strictness') {
            const desc = document.getElementById('history-strictness-desc');
            if (desc) desc.textContent = HISTORY_STRICTNESS_DESCS[normalizeHistoryStrictness(e.target.value)];
            if (typeof markUnsavedChanges === 'function') markUnsavedChanges();
        }
        if (e.target.name === 'history-grade-mode') {
            const editor = document.getElementById('history-levels-editor');
            if (editor) editor.style.display = e.target.value === 'level' ? '' : 'none';
            if (typeof markUnsavedChanges === 'function') markUnsavedChanges();
            validateHistoryLevelsEditor();
        }
        if (/^history-level-/.test(e.target.id || '')) {
            if (typeof markUnsavedChanges === 'function') markUnsavedChanges();
            validateHistoryLevelsEditor();
        }
    });
}


// 设置面板档位编辑器实时校验（满分取当前方案，未知时只查相接与0起）
function validateHistoryLevelsEditor() {
const errEl = document.getElementById('history-levels-error');
if (!errEl) return true;
let maxScore = 0;
try { maxScore = PresetManager.getMaxScore() || 0; } catch (e) { /* ignore */ }
const levels = [0,1,2,3].map(i => ({
name: document.getElementById('history-level-name-' + i)?.value?.trim() || '',
min: parseFloat(document.getElementById('history-level-min-' + i)?.value),
max: parseFloat(document.getElementById('history-level-max-' + i)?.value),
desc: document.getElementById('history-level-desc-' + i)?.value?.trim() || ''
}));
const r = validateHistoryLevels(levels, maxScore);
errEl.textContent = r.ok ? '' : '⚠ ' + r.errors.join('；');
return r.ok;
}
