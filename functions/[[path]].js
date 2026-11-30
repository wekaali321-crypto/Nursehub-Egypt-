import { normalizePlan, diagnosisHtml } from './_lib/careplans.js';
import { TRUST_PAGES, NO_CONTENT_RE } from './_lib/trustPages.js';
import { internalRows, isD1QuotaError } from './_lib/sb.js';
import { ROUTE_PATTERNS } from './_lib/routes.js';
// Server-side SEO injection (Cloudflare Pages Function).
// The site is a single-page app: without JavaScript a crawler only sees the splash screen.
// For content routes we take the static index.html and inject the real page text, title,
// description, canonical and structured data into it. The React app replaces #root on mount,
// so visitors see no difference; crawlers (Google, AdSense review) get the full content.
// Only routes listed in public/_routes.json reach this function.

const SITE_NAME = 'NurseHub Egypt';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const strip = (h) => String(h ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

// remove scripts/handlers and the image-slot tokens used by the guides
function cleanHtml(html) {
  return String(html ?? '')
    .replace(/\[\[slot:[^\]]*\]\]/g, '')
    .replace(/<(script|style|iframe|object|embed)[\s\S]*?<\/\1>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
    .replace(/javascript:/gi, '');
}
const clean = cleanHtml;

const SECTION_ORDER = ['overview', 'causes', 'signs', 'tests', 'treatment', 'nursing', 'redflags', 'teaching'];
const SECTION_TITLE = {
  overview: 'ما هو المرض؟', causes: 'الأسباب', signs: 'الأعراض والعلامات', tests: 'الفحوصات',
  treatment: 'العلاج', nursing: 'دور التمريض', redflags: 'علامات الخطر', teaching: 'تثقيف المريض',
};

const HOME_LINKS = [
  ['/diseases', 'الأمراض للتمريض', 'أكثر من 330 مرضاً: الأعراض والعلاج ودور الممرض خطوة بخطوة'],
  ['/cases', 'الحالات السريرية', 'حالات تفاعلية في الطب الباطني والطوارئ وأمراض القلب'],
  ['/drugs', 'الأدوية', 'دليل الأدوية والجرعات وأدوية الطوارئ والعناية المركزة'],
  ['/drugs/prescriptions', 'الروشتات', 'نماذج روشتات شائعة حسب الحالة'],
  ['/er-reception', 'الاستقبال والطوارئ', 'مرجع الفرز والجروح والحالات الطبية والجراحية الحادة'],
  ['/pediatrics', 'قسم الأطفال', 'تمريض الأطفال ورعاية المواليد'],
  ['/obgyn', 'النساء والتوليد', 'الحمل والولادة وأمراض النساء'],
  ['/operating-room', 'قسم العمليات', 'التعقيم والتخدير والرعاية قبل وبعد العملية'],
  ['/section/surgical-dressings', 'الغيارات الجراحية', 'غيار القدم السكري وقرح الفراش وتفريغ الخراج'],
  ['/section/lab-reference', 'التحاليل ودلالاتها', 'القيم الطبيعية وتحضير المريض وجمع العينات'],
  ['/section/poisoning', 'السموم', 'التعامل مع حالات التسمم الشائعة'],
  ['/first-aid', 'الإسعافات الأولية', 'الإنعاش والنزيف والحروق والإصابات'],
  ['/ecg', 'مكتبة ECG', 'تعلّم قراءة رسم القلب'],
  ['/icu-nursing', 'العناية المركزة', 'تمريض العناية المركزة'],
  ['/fundamentals', 'أسس التمريض', 'مهارات وإجراءات التمريض الأساسية'],
  ['/pharmacology', 'الفارماكولوجي', 'علم الأدوية للتمريض'],
  ['/courses', 'الكورسات', 'كورسات تعليمية منظمة'],
  ['/quizzes', 'الاختبارات', 'اختبارات وأسئلة مراجعة'],
];

async function getJSON(env, request, path) {
  try {
    const r = await env.ASSETS.fetch(new URL(path, request.url));
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

// guide id -> 'diseases' | 'guide' (the section that owns it), from the static guide index; cached per isolate for 10 min
let basesCache = null;
async function guideBases(env, request) {
  if (basesCache && Date.now() - basesCache.at < 600000) return basesCache.map;
  const idx = await getJSON(env, request, '/diseases/index.json');
  const map = new Map((idx?.items || []).map((i) => [i.id, !i.target || i.target === 'diseases' ? 'diseases' : 'guide']));
  if (map.size) basesCache = { at: Date.now(), map };
  return map;
}
async function guideBase(env, request, id) {
  return (await guideBases(env, request)).get(id) || null;
}

async function sb(env, table, query) {
  if (env.DB) return internalRows(env, table, query);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

function list(items) {
  return `<ul>${items.map(([href, title, d]) => `<li><a href="${esc(href)}">${esc(title)}</a>${d ? ' — ' + esc(d) : ''}</li>`).join('')}</ul>`;
}

// Department hubs and their topic pages (/<dept> and /<dept>/<id>): Arabic + English names and the words people search with.
const DEPTS = {
  'icu-nursing': ['icu_topics', 'تمريض العناية المركزة', 'ICU Nursing', 'شرح تمريض العناية المركزة للممرضين: أجهزة التنفس الصناعي، رسم القلب، الشاشات، الأدوية والإجراءات خطوة بخطوة.'],
  dialysis: ['dialysis_topics', 'تمريض الغسيل الكلوي', 'Dialysis Nursing', 'تمريض الغسيل الكلوي: الفيستيولا والقسطرة، ماكينة الغسيل، مضاعفات الجلسة، الوزن الجاف وحسابات Kt/V.'],
  radiology: ['radiology_topics', 'الأشعة للتمريض', 'Radiology for Nurses', 'قراءة أشعة الصدر والمقطعية للممرضين: الانصباب، الاسترواح، تضخم القلب، الهاونسفيلد والسلامة من الإشعاع.'],
  nicu: ['nicu_topics', 'تمريض الحضّانات', 'NICU Nursing', 'تمريض حديثي الولادة والحضّانات: الإنعاش، أبجار، الصفراء، التغذية، الحرارة والقسطرة السرية.'],
  pharmacology: ['pharmacology_topics', 'الفارماكولوجي للتمريض', 'Pharmacology for Nurses', 'علم الأدوية للممرضين: طرق الإعطاء، حساب الجرعات، المضادات الحيوية، أدوية الضغط والقلب ومدرات البول.'],
  terminology: ['terminology_topics', 'المصطلحات الطبية', 'Medical Terminology', 'المصطلحات الطبية والاختصارات للتمريض بالعربي والإنجليزي، مع بطاقات مذاكرة.'],
  'first-aid': ['first_aid_topics', 'الإسعافات الأولية', 'First Aid', 'الإسعافات الأولية: الإنعاش القلبي الرئوي، الاختناق، النزيف، الحروق، الكسور والصدمة.'],
  'er-reception': ['er_reception_topics', 'الاستقبال والطوارئ', 'Emergency Department Nursing', 'تمريض الاستقبال والطوارئ: الفرز، الجروح والخياطة، المحاليل، الطوارئ الباطنة والجراحية.'],
  pediatrics: ['pediatric_topics', 'تمريض الأطفال', 'Pediatric Nursing', 'تمريض الأطفال: النمو والتطور، العلامات الحيوية حسب السن، أمراض القلب والجهاز الهضمي، جرعات الأطفال.'],
  anatomy: ['anatomy_topics', 'التشريح للتمريض', 'Anatomy for Nurses', 'التشريح ووظائف الأعضاء للممرضين برسومات توضيحية: القلب، الرئة، الكلى، الجهاز العصبي ومواضع الحقن.'],
  fundamentals: ['fundamentals_topics', 'أساسيات التمريض', 'Fundamentals of Nursing', 'أساسيات التمريض: العملية التمريضية، العلامات الحيوية، الحقن والكانيولا، مكافحة العدوى ومهارات التمريض.'],
  'operating-room': ['operating_room_topics', 'تمريض العمليات', 'Operating Room Nursing', 'تمريض غرفة العمليات: التعقيم، الأدوات والإبر، أوضاع المريض، التخدير وقائمة السلامة الجراحية.'],
  obgyn: ['obgyn_topics', 'تمريض النساء والتوليد', 'Obstetric & Gynecologic Nursing', 'تمريض النساء والتوليد: متابعة الحمل، مراحل الولادة، مراقبة نبض الجنين، النزيف ورعاية ما بعد الولادة.'],
};
// Pages without their own data lookup: title + description + a short intro for crawlers.
const STATIC_PAGES = {
  '/shift': ['وضع الشيفت — أدوات الممرض السريعة', 'أدوات سريعة للشيفت تعمل بدون إنترنت: الأدوية، توافق المحاليل، الأدوية عالية الخطورة، الأدوية المتشابهة وحاسبات الجرعات.'],
  '/cards': ['بطاقات مذاكرة التمريض', 'بطاقات مذاكرة بالتكرار المتباعد: المصطلحات الطبية والاختصارات والأدوية والأسماء المتشابهة.'],
  '/tests/licensure': ['امتحانات التمريض — ترخيص وسفر', 'بنك أسئلة وامتحانات للتمريض: امتحانات الترخيص والسفر (البرومترك، الهيئة السعودية، DHA، MOH) مع محاكي امتحان.'],
  '/travel-questions': ['أسئلة امتحانات السفر للتمريض', 'أسئلة امتحانات سفر التمريض للخليج: البرومترك والهيئة السعودية وDHA وMOH مع الإجابات.'],
  '/interview-questions': ['أسئلة مقابلات التمريض', 'أسئلة مقابلات العمل للممرضين وإجاباتها النموذجية بالعربي والإنجليزي.'],
  '/tools': ['حاسبات وأدوات التمريض', 'حاسبات التمريض: الجرعات، معدل التنقيط، مؤشر كتلة الجسم، السوائل وأدوات سريرية أخرى.'],
  '/drugs': ['دليل الأدوية للتمريض', 'دليل أدوية للممرضين: الجرعات، دواعي الاستعمال، الأعراض الجانبية، الاعتبارات التمريضية، التداخلات والأدوية عالية الخطورة.'],
  '/drugs/high-alert-ref': ['الأدوية عالية الخطورة', 'قائمة الأدوية عالية الخطورة (High Alert Medications) واستراتيجيات السلامة للتمريض.'],
  '/drugs/lasa': ['الأدوية المتشابهة في الاسم والشكل (LASA)', 'أدوية متشابهة في الاسم أو الشكل وكيف يتجنب الممرض الخطأ في إعطائها.'],
  '/drugs/iv-compatibility': ['توافق المحاليل والأدوية الوريدية', 'جدول توافق الأدوية الوريدية مع المحاليل لتمريض العناية والطوارئ.'],
  '/drugs/er-medications': ['أدوية الطوارئ', 'أدوية الاستقبال والطوارئ: الجرعات وطريقة الإعطاء والتمريض.'],
  '/drugs/icu-medications': ['أدوية العناية المركزة', 'أدوية العناية المركزة والمحاليل المستمرة: الجرعات والتخفيف والمراقبة.'],
  '/drugs/peds-medications': ['أدوية الأطفال وجرعاتها', 'جرعات أدوية الأطفال بالوزن وملاحظات التمريض.'],
  '/drugs/pregnancy-lactation': ['الأدوية أثناء الحمل والرضاعة', 'سلامة الأدوية أثناء الحمل والرضاعة للتمريض.'],
  '/drugs/prescriptions': ['روشتات شائعة حسب الحالة', 'نماذج روشتات شائعة للحالات اليومية في الاستقبال والعيادات.'],
  '/drugs/antidotes': ['الترياقات (Antidotes) للتمريض', 'جدول الترياقات: السموم والأدوية الشائعة وترياق كل منها مع ملاحظات التمريض في الطوارئ.'],
  '/drugs/classifications': ['تصنيفات الأدوية للتمريض', 'تصنيفات الأدوية الأساسية: وصف كل مجموعة وأمثلة عليها لمذاكرة الفارماكولوجي.'],
  '/drugs/interactions': ['التداخلات الدوائية المهمة', 'أهم التداخلات بين الأدوية ودرجة خطورتها وكيف يتعامل معها الممرض.'],
  '/drugs/suffixes': ['لواحق أسماء الأدوية', 'كيف تعرف مجموعة الدواء من آخر اسمه: لواحق أسماء الأدوية وأمثلتها.'],
  '/drugs/otc-guide': ['دليل الحالات البسيطة بدون روشتة (OTC)', 'الحالات البسيطة الشائعة: الأعراض وعلامات الخطر والعلاج بدون روشتة ونصائح المريض.'],
  '/drugs/cardiac': ['أدوية القلب للتمريض', 'مجموعات أدوية القلب وأمثلتها: خافضات الضغط ومضادات اضطراب النظم ومضادات التجلط وغيرها.'],
  '/drugs/organ-dose': ['تعديل جرعات الأدوية حسب الكلى والكبد', 'تعديل جرعات الأدوية في القصور الكلوي والكبدي والأدوية الممنوعة والمتابعة المطلوبة.'],
  '/drugs/safety-center': ['مركز سلامة الأدوية', 'مرجع سلامة الأدوية للتمريض: الأدوية عالية الخطورة والمتشابهة والتوافق الوريدي والترياقات.'],
  '/drugs/applied-pharm': ['الفارماكولوجي التطبيقي', 'الفارماكولوجي التطبيقي للتمريض: موضوعات وأسئلة وخطط علاج للحالات الشائعة.'],
  '/drugs/mnemonics': ['طرق حفظ الفارماكولوجي', 'اختصارات وطرق سهلة لحفظ الأدوية ومجموعاتها وآثارها الجانبية.'],
  '/drugs/facts': ['حقائق صيدلانية للتمريض', 'معلومات صيدلانية قصيرة ومهمة للممرض مرتبة حسب الفصول.'],
  '/ecg': ['تعلم رسم القلب ECG', 'مكتبة رسم القلب للممرضين: قراءة الـ ECG واضطرابات النظم خطوة بخطوة.'],
};
// Data rows for the drug reference hubs (same tables the app reads). Each returns HTML or '' when the table is empty.
const rowsOf = async (env, table, q) => (await sb(env, table, q)) || [];
const tableHtml = (head, rows) => (rows.length ? `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(clip(strip(c ?? ''), 220))}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '');
const DRUG_HUBS = [['/drugs/high-alert-ref', 'الأدوية عالية الخطورة'], ['/drugs/lasa', 'الأدوية المتشابهة (LASA)'], ['/drugs/iv-compatibility', 'توافق المحاليل الوريدية'], ['/drugs/interactions', 'التداخلات الدوائية'], ['/drugs/antidotes', 'الترياقات'], ['/drugs/organ-dose', 'تعديل الجرعات حسب الكلى والكبد'], ['/drugs/pregnancy-lactation', 'الأدوية في الحمل والرضاعة'], ['/drugs/er-medications', 'أدوية الطوارئ'], ['/drugs/icu-medications', 'أدوية العناية المركزة'], ['/drugs/peds-medications', 'أدوية الأطفال'], ['/drugs/classifications', 'تصنيفات الأدوية'], ['/drugs/suffixes', 'لواحق أسماء الأدوية'], ['/drugs/cardiac', 'أدوية القلب'], ['/drugs/otc-guide', 'أدوية بدون روشتة'], ['/drugs/prescriptions', 'الروشتات'], ['/drugs/applied-pharm', 'الفارماكولوجي التطبيقي'], ['/drugs/mnemonics', 'طرق حفظ الفارماكولوجي'], ['/drugs/facts', 'حقائق صيدلانية'], ['/drugs/all', 'كل الأدوية']];
const hubLinks = (skip) => list(DRUG_HUBS.filter(([h]) => h !== skip).map(([h, t]) => [h, t, '']));
const medList = (seg, table) => async (env) => list((await rowsOf(env, table, 'select=id,drug_name,drug_class&order=order_num.asc&limit=300')).map((r) => [`/drugs/${seg}/${r.id}`, strip(r.drug_name || r.id), strip(r.drug_class || '')]));
const HUB_DATA = {
  '/drugs': async () => `<h2>مراجع الأدوية</h2>${hubLinks('/drugs')}`,
  '/drugs/safety-center': async () => `<h2>مراجع سلامة الدواء</h2>${hubLinks('/drugs/safety-center')}`,
  '/shift': async () => `<h2>أدوات الشيفت</h2><p>بحث سريع عن الأدوية، حاسبات الجرعات ومعدل التنقيط، توافق المحاليل، الأدوية عالية الخطورة والمتشابهة، وتعمل بدون إنترنت بعد أول فتح.</p>${hubLinks('/shift')}`,
  '/drugs/antidotes': async (env) => tableHtml(['السم / الدواء', 'الترياق', 'ملاحظات'], (await rowsOf(env, 'drug_antidotes', 'select=toxin,antidotes,notes&limit=300')).map((r) => [r.toxin, r.antidotes, r.notes])),
  '/drugs/classifications': async (env) => tableHtml(['المجموعة', 'الوصف', 'أمثلة'], (await rowsOf(env, 'drug_classifications', 'select=name,description,examples&limit=300')).map((r) => [r.name, r.description, r.examples])),
  '/drugs/interactions': async (env) => tableHtml(['الخطورة', 'التداخل', 'التصرف'], (await rowsOf(env, 'drug_interactions', 'select=severity,description,management&limit=300')).map((r) => [r.severity, r.description, r.management])),
  '/drugs/suffixes': async (env) => tableHtml(['اللاحقة', 'المجموعة', 'أمثلة'], (await rowsOf(env, 'drug_suffixes', 'select=suffix,class_name,examples&limit=300')).map((r) => [r.suffix, r.class_name, r.examples])),
  '/drugs/cardiac': async (env) => tableHtml(['المجموعة', 'أمثلة'], (await rowsOf(env, 'cardiac_med_groups', 'select=name,examples&limit=300')).map((r) => [r.name, r.examples])),
  '/drugs/otc-guide': async (env) => list((await rowsOf(env, 'otc_conditions', 'select=id,name_ar,name_en,summary&order=order_num.asc&limit=300')).map((r) => [`/drugs/otc-guide/${r.id}`, r.name_ar + (r.name_en ? ` (${r.name_en})` : ''), clip(strip(r.summary || ''), 160)])),
  '/drugs/organ-dose': async (env) => tableHtml(['الدواء', 'النوع', 'النقطة الأساسية'], (await rowsOf(env, 'organ_dose_adjustments', 'select=drug_name,adjustment_type,key_point&order=order_num.asc&limit=300')).map((r) => [r.drug_name, r.adjustment_type === 'hepatic' ? 'الكبد' : r.adjustment_type === 'renal' ? 'الكلى' : r.adjustment_type, r.key_point])),
  '/drugs/applied-pharm': async (env) => { const t = [...new Set((await rowsOf(env, 'applied_pharm_items', 'select=topic&order=order_num.asc&limit=1000')).map((r) => strip(r.topic)).filter(Boolean))]; return t.length ? `<h2>الموضوعات</h2><ul>${t.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''; },
  '/drugs/mnemonics': async (env) => tableHtml(['الاختصار', 'المعنى'], (await rowsOf(env, 'pharm_mnemonics', 'select=title,lines&limit=300')).map((r) => [r.title, r.lines])),
  '/drugs/facts': async (env) => `<ul>${(await rowsOf(env, 'pharmacy_facts', 'select=content&order=number.asc&limit=120')).map((r) => `<li>${esc(clip(strip(r.content), 220))}</li>`).join('')}</ul>`,
  '/drugs/high-alert-ref': async (env) => tableHtml(['الفئة', 'الأدوية', 'استراتيجية السلامة'], (await rowsOf(env, 'high_alert_ref', 'select=category_ar,drugs,safety_strategy&order=order_num.asc&limit=300')).map((r) => [r.category_ar, listText(r.drugs) || r.drugs, r.safety_strategy])),
  '/drugs/lasa': async (env) => tableHtml(['الدواء الأول', 'الدواء الثاني', 'ملاحظات'], (await rowsOf(env, 'lasa_pairs', 'select=drug_a,drug_b,notes&order=order_num.asc&limit=300')).map((r) => [r.drug_a, r.drug_b, r.notes])),
  '/drugs/iv-compatibility': async (env) => tableHtml(['الدواء', 'مع', 'التوافق', 'التصرف'], (await rowsOf(env, 'iv_compatibility', 'select=drug_a,drug_b,status,nursing_action&order=order_num.asc&limit=300')).map((r) => [r.drug_a, r.drug_b, r.status, r.nursing_action])),
  '/drugs/pregnancy-lactation': async (env) => tableHtml(['الدواء', 'الحمل', 'الرضاعة', 'النقطة الأساسية'], (await rowsOf(env, 'pregnancy_lactation_safety', 'select=drug_name,pregnancy_category,lactation_safety,key_point&order=order_num.asc&limit=300')).map((r) => [r.drug_name, r.pregnancy_category, r.lactation_safety, r.key_point])),
  '/drugs/er-medications': medList('er-medications', 'er_medications'),
  '/drugs/icu-medications': medList('icu-medications', 'icu_medications'),
  '/drugs/peds-medications': medList('peds-medications', 'peds_medications'),
  '/drugs/prescriptions': async (env) => list((await rowsOf(env, 'rx_prescriptions', 'select=id,condition_ar,condition_en,category&order=order_num.asc&limit=300')).map((r) => [`/drugs/prescriptions/${r.id}`, `روشتة ${strip(r.condition_ar || r.condition_en || r.id)}`, strip(r.category || '')])),
};

const textBlock = (t) => String(t ?? '').split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => `<p>${esc(l.replace(/\*\*/g, ''))}</p>`).join('');
const parseSections = (v) => { try { return Array.isArray(v) ? v : JSON.parse(v || '[]'); } catch { return []; } };

// Extra nursing notes for short reference pages (public/extra/<kind>.json); the app shows the same block (ExtraNotes)
const extraCache = {};
async function extraHtml(env, request, kind, id) {
  if (!id) return '';
  const now = Date.now();
  if (!extraCache[kind] || now - extraCache[kind].at > 600000) {
    const data = await getJSON(env, request, `/extra/${kind}.json`);
    if (!data) return ''; // not cached: a failed read must not hide the notes for 10 minutes
    extraCache[kind] = { at: now, data };
  }
  const x = extraCache[kind].data[id];
  if (!x) return '';
  const ul = (h, a) => (a && a.length ? `<h3>${h}</h3><ul>${a.map((v) => `<li>${esc(v)}</li>`).join('')}</ul>` : '');
  return `<section><h2>شرح تمريضي مبسّط</h2>${x.o ? `<p>${esc(x.o)}</p>` : ''}${ul('دور الممرض', x.n)}${ul('تثقيف المريض', x.t)}</section>`;
}

// English version of a drug page (the app shows it in English mode), so the crawler sees the full bilingual page
function enDrug(d) {
  const f = [['Class', d.drug_class_en], ['Dose', d.dose_en], ['Indications', d.indications_en], ['Side effects', d.side_effects_en], ['Nursing considerations', d.nursing_considerations_en], ['Contraindications', d.contraindications_en]].filter(([, v]) => v && strip(v));
  return f.length ? `<section lang="en" dir="ltr"><h2>${esc(d.name)} — nursing drug guide</h2>${f.map(([h, v]) => `<h3>${h}</h3><p>${esc(strip(v))}</p>`).join('')}</section>` : '';
}

// Some conditions have two prescriptions (e.g. rx15 and rxc81 for bilharziasis); naming the first drug keeps the titles unique.
function rxName(r) {
  const first = parseSections(r.items).map((x) => x && x.drug_name).find(Boolean);
  return `روشتة ${r.condition_ar || r.condition_en || ''}${first ? ` — ${String(first).trim()}` : ''}`.trim();
}

// /drugs/<list>/<id> medication detail pages (ER / ICU / pediatrics), one table each
const MED_LISTS = {
  'er-medications': ['er_medications', 'أدوية الطوارئ'],
  'icu-medications': ['icu_medications', 'أدوية العناية المركزة'],
  'peds-medications': ['peds_medications', 'أدوية الأطفال'],
};
const MED_RE = /^\/drugs\/(er-medications|icu-medications|peds-medications)\/([^/]+)$/;

// Other detail pages that crawlers used to receive with the home page's title / description and no canonical.
// Each: path pattern → table, columns, how to name / describe it, and which text blocks form the page body.
const asList = (v) => {
  if (Array.isArray(v)) return v;
  try { const j = JSON.parse(v); return Array.isArray(j) ? j : []; } catch { return []; }
};
const listText = (v) => asList(v).map((x) => (typeof x === 'string' ? x : x?.text || [x?.drug_name, x?.dose].filter(Boolean).join(' — '))).filter(Boolean).join('\n') || (typeof v === 'string' && !v.trim().startsWith('[') ? v : '');
const DETAIL_PAGES = [
  { re: /^\/drugs\/otc-guide\/([^/]+)$/, table: 'otc_conditions', select: 'id,name_ar,name_en,summary,symptoms,key_questions,red_flags,treatment,patient_advice,summary_en,symptoms_en,red_flags_en,treatment_en,patient_advice_en',
    hub: ['/drugs/otc-guide', 'دليل الحالات البسيطة بدون روشتة'], name: (r) => r.name_ar, en: (r) => r.name_en, desc: (r) => r.summary,
    blocks: (r) => [['الأعراض', r.symptoms], ['أسئلة مهمة للمريض', r.key_questions], ['علامات الخطر', r.red_flags], ['العلاج', r.treatment], ['نصائح للمريض', r.patient_advice],
      ['Summary', r.summary_en], ['Symptoms', r.symptoms_en], ['Red flags', r.red_flags_en], ['Treatment', r.treatment_en], ['Patient advice', r.patient_advice_en]] },
  { re: /^\/drugs\/protocols\/([^/]+)$/, table: 'clinical_protocols', select: 'id,name_ar,name_en,summary,guideline_source,red_flags',
    hub: ['/drugs', 'دليل الأدوية'], name: (r) => r.name_ar, en: (r) => r.name_en, desc: (r) => r.summary,
    blocks: (r) => [['المرجع', r.guideline_source], ['علامات الخطر', listText(r.red_flags)]] },
  { re: /^\/drugs\/prescriptions\/([^/]+)$/, table: 'rx_prescriptions', select: 'id,condition_ar,condition_en,items,items_en,clinical_note,clinical_note_en',
    hub: ['/drugs/prescriptions', 'روشتات شائعة حسب الحالة'], name: (r) => rxName(r), en: (r) => r.condition_en,
    desc: (r) => `روشتة شائعة لـ ${r.condition_ar || r.condition_en}: ${listText(r.items).split('\n').slice(0, 4).join('، ')}`,
    extra: (env, r, request) => extraHtml(env, request, 'rx', r.id),
    blocks: (r) => [['الأدوية', listText(r.items)], ['ملاحظة', r.clinical_note], [`Prescription (English)${r.condition_en ? ' — ' + r.condition_en : ''}`, listText(r.items_en)], ['Note', r.clinical_note_en]] },
  { re: /^\/courses\/([^/]+)$/, table: 'courses', select: 'id,title_ar,title_en,description_ar',
    hub: ['/courses', 'الكورسات'], name: (r) => r.title_ar, en: (r) => r.title_en, desc: (r) => r.description_ar, blocks: () => [],
    // the course page lists its chapters in the app; without them the crawler saw only one sentence
    extra: async (env, r) => { const ch = (await sb(env, 'course_chapters', `select=id,title_ar,title_en&course_id=eq.${encodeURIComponent(r.id)}&order=order_num.asc&limit=200`)) || []; return ch.length ? `<h2>فصول الكورس</h2>${list(ch.map((c) => [`/courses/${r.id}/chapter/${c.id}`, c.title_ar, c.title_en || '']))}` : ''; } },
  { re: /^\/courses\/([^/]+)\/chapter\/([^/]+)$/, table: 'course_chapters', select: 'id,course_id,title_ar,title_en,content_ar', twoKeys: true,
    hub: ['/courses', 'الكورسات'], name: (r) => r.title_ar, en: (r) => r.title_en, desc: (r) => strip(r.content_ar),
    blocks: (r) => [['', clip(strip(r.content_ar), 6000)]] },
];
const detailQuery = (d, m, cols) => {
  const id = dec(m[d.twoKeys ? 2 : 1]);
  if (!SAFE_ID.test(id) || (d.twoKeys && !SAFE_ID.test(dec(m[1])))) return null;
  return `select=${cols}&id=eq.${encodeURIComponent(id)}${d.twoKeys ? `&course_id=eq.${encodeURIComponent(dec(m[1]))}` : ''}&limit=1`;
};

// -> { title, description, body, type } or null (let the SPA render as usual)
async function pageFor(path, env, request) {
  const p = path.replace(/\/+$/, '') || '/';
  let m;
  if (p === '/') {
    return {
      title: `${SITE_NAME} | منصة تعليم التمريض`,
      description: 'منصة عربية متخصصة في تعليم التمريض: الأمراض والحالات السريرية والأدوية والمهارات والطوارئ والتحاليل، بشرح مبسّط موجّه للممرض.',
      body: `<h1>${SITE_NAME} — منصة تعليم التمريض</h1><p>منصة عربية لتعليم التمريض: شرح الأمراض بأسلوب مبسّط يوضّح للممرض ما هو المرض وكيف يتعرف عليه وكيف يتعامل معه، مع حالات سريرية تفاعلية وأدلة للأدوية والطوارئ والمهارات والتحاليل.</p>${list(HOME_LINKS)}`,
      type: 'WebSite',
    };
  }
  if (p === '/diseases' || (m = /^\/section\/([a-z0-9-]+)$/.exec(p))) {
    const idx = await getJSON(env, request, '/diseases/index.json');
    if (!idx) return null;
    const slug = m ? m[1] : 'diseases';
    const sec = slug === 'diseases' ? { ar: 'الأمراض للتمريض' } : idx.sections?.[slug];
    if (!sec) return null;
    const items = (idx.items || []).filter((i) => (i.target || 'diseases') === slug);
    return {
      title: `${sec.ar} | ${SITE_NAME}`,
      description: clip(`${sec.ar}: ${items.slice(0, 8).map((i) => i.title.ar).join('، ')} وغيرها — شرح تمريضي مبسّط.`, 300),
      body: `<h1>${esc(sec.ar)}</h1>${list(items.map((i) => [slug === 'diseases' ? `/diseases/${i.id}` : `/guide/${i.id}`, i.title.ar, i.teaser?.ar || '']))}`,
      type: 'CollectionPage',
    };
  }
  if ((m = /^\/(?:diseases|guide)\/(dis-\d{3,4})$/.exec(p))) {
    const d = await getJSON(env, request, `/diseases/items/${m[1]}.json`);
    if (!d) return null;
    const bases = await guideBases(env, request);
    // links between guides inside the text point at the canonical form, so crawlers do not discover the duplicate URL
    const clean = (html) => cleanHtml(html).replace(/href="\/(?:diseases|guide)\/(dis-\d{3,4})/g, (_, id) => `href="/${bases.get(id) || 'diseases'}/${id}`);
    const secs = SECTION_ORDER.filter((k) => d.sections?.[k]?.ar);
    const body =
      `<article><h1>${esc(d.title.ar)}</h1>${d.title.en ? `<p lang="en">${esc(d.title.en)}</p>` : ''}<p>${esc(d.teaser?.ar || '')}</p>` +
      secs.map((k) => `<section><h2>${esc(d.labels?.[k]?.t || SECTION_TITLE[k])}</h2>${clean(d.sections[k].ar)}</section>`).join('') +
      (d.keyPoints?.ar?.length ? `<section><h2>نقاط مهمة</h2><ul>${d.keyPoints.ar.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></section>` : '') +
      '</article>';
    const desc = clip(strip(d.teaser?.ar || '') || strip(d.sections?.overview?.ar || ''), 300);
    return { title: `${d.title.ar} — شرح تمريضي | ${SITE_NAME}`, description: desc, body, type: 'MedicalWebPage' };
  }
  if (p === '/cases') {
    const idx = await getJSON(env, request, '/clinical-cases/index.json');
    if (!idx) return null;
    return {
      title: `الحالات السريرية | ${SITE_NAME}`,
      description: 'حالات سريرية تفاعلية من الطب الباطني والطوارئ وأمراض القلب: اقرأ القصة، افحص، حلّل ثم اكشف التشخيص.',
      body: `<h1>الحالات السريرية</h1>${list((idx.cases || []).map((c) => [`/cases/${c.id}`, c.title.ar, c.teaser?.ar || '']))}`,
      type: 'CollectionPage',
    };
  }
  if ((m = /^\/cases\/(case-\d{3})$/.exec(p))) {
    const c = await getJSON(env, request, `/clinical-cases/cases/${m[1]}.json`);
    if (!c) return null;
    const part = (t, h) => (h?.ar ? `<section><h2>${t}</h2>${clean(h.ar)}</section>` : '');
    const body = `<article><h1>${esc(c.title.ar)}</h1><p>${esc(c.teaser?.ar || '')}</p>${part('القصة', c.story)}${part('الفحص', c.exam)}${part('الفحوصات', c.investigations)}${part('التشخيص', c.diagnosis)}${part('الشرح', c.answer)}</article>`;
    return { title: `${c.title.ar} — حالة سريرية | ${SITE_NAME}`, description: clip(strip(c.teaser?.ar || c.story?.ar || ''), 300), body, type: 'Article' };
  }
  if (p === '/care-plans') {
    const idx = await getJSON(env, request, '/careplans/index.json');
    if (!idx) return null;
    return {
      title: `خطط الرعاية التمريضية جاهزة | ${SITE_NAME}`,
      description: 'خطط رعاية تمريضية جاهزة بالعربي والإنجليزي لأشهر الأمراض: خطة الطلاب (Assessment، Nursing Diagnosis، Goals، Interventions & Rationale، Evaluation) وخطة المستشفى.',
      body: `<h1>خطط الرعاية التمريضية</h1><h2>ابدأ هنا</h2>${list([['/care-plans/guide/care-plan', 'دليل كتابة خطة الرعاية التمريضية', 'Nursing Care Plan Guide'], ['/care-plans/guide/nursing-diagnosis', 'دليل التشخيص التمريضي', 'Nursing Diagnosis Guide'], ['/care-plans/guide/nursing-process', 'دليل العملية التمريضية', 'Nursing Process Guide']])}${list((idx.plans || []).map((c) => [`/care-plans/${c.id}`, c.title.ar, c.summary?.ar || '']))}${list((idx.plans || []).flatMap((c) => (c.diagnoses || []).slice(1).map((d) => [`/care-plans/${c.id}/${d.id}`, `${d.title.ar} — ${c.title.ar}`, d.title.en])))}`,
      type: 'CollectionPage',
    };
  }
  if ((m = /^\/care-plans\/guide\/([a-z0-9-]+)$/.exec(p))) {
    const g = await getJSON(env, request, `/careplans/guides/${m[1]}.json`);
    if (!g) return null;
    const sec = (x) => {
      const paras = (x.paragraphs?.ar || []).map((t) => `<p>${esc(t)}</p>`).join('');
      const bullets = x.bullets?.ar?.length ? `<ul>${x.bullets.ar.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : '';
      const table = x.table ? `<table><tr>${x.table.head.map((h) => `<th>${esc(h.ar)}</th>`).join('')}</tr>${x.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c.ar)}</td>`).join('')}</tr>`).join('')}</table>` : '';
      const ex = x.example?.ar ? `<p><strong>مثال:</strong> ${esc(x.example.ar)}</p>` : '';
      return `<section><h2>${esc(x.heading.ar)}</h2>${paras}${bullets}${table}${ex}</section>`;
    };
    return {
      title: `${g.title.ar} (${g.title.en}) | ${SITE_NAME}`,
      description: clip(strip(g.summary?.ar || ''), 300),
      body: `<article><h1>${esc(g.title.ar)}</h1><p>${esc(g.summary?.ar || '')}</p>${(g.sections || []).map(sec).join('')}</article>`,
      type: 'Article',
    };
  }
  if ((m = /^\/care-plans\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/.exec(p))) {
    const raw = await getJSON(env, request, `/careplans/plans/${m[1]}.json`);
    if (!raw) return null;
    const c = normalizePlan(raw);
    const d = m[2] ? c.diagnoses.find((x) => x.id === m[2]) : c.diagnoses[0];
    if (!d) return null;
    const links = `<nav><h2>التشخيصات التمريضية</h2>${list(c.diagnoses.map((x, i) => [i ? `/care-plans/${c.id}/${x.id}` : `/care-plans/${c.id}`, x.title.ar, x.title.en]))}</nav>`;
    return {
      title: `${d.title.ar} — خطة رعاية تمريضية ${c.title.ar} (${d.title.en} Nursing Care Plan) | ${SITE_NAME}`,
      // the NANDA definition alone repeats across plans ("anxiety" in 20 plans): name the diagnosis and the plan first
      description: clip(`${d.title.ar} في خطة رعاية ${c.title.ar}: ${strip((d.definition || d.statement)?.ar || c.summary?.ar || '')}`, 300),
      body: diagnosisHtml(c, d, esc) + links,
      type: 'MedicalWebPage',
    };
  }
  if ((m = /^\/article\/([^/]+)$/.exec(p))) {
    const slug = dec(m[1]).replace(/[^\w\u0600-\u06FF-]/g, '');
    const r = await sb(env, 'articles', `select=title,excerpt,content,meta_title,meta_description,cover&slug=eq.${encodeURIComponent(slug)}&status=eq.published&limit=1`);
    const a = r?.[0];
    if (!a) return null;
    return {
      title: `${a.meta_title || a.title} | ${SITE_NAME}`,
      description: clip(a.meta_description || strip(a.excerpt) || strip(a.content), 300),
      body: `<article><h1>${esc(a.title)}</h1>${clean(a.content)}</article>`,
      type: 'Article',
      image: a.cover || null,
    };
  }
  if ((m = /^\/drug\/([^/]+)$/.exec(p))) {
    const slug = dec(m[1]).replace(/[^\w\u0600-\u06FF-]/g, '');
    const r = await sb(env, 'drugs', `select=name,generic_name,drug_class,category,dose,indications,side_effects,nursing_considerations,contraindications,storage,drug_class_en,category_en,dose_en,indications_en,side_effects_en,nursing_considerations_en,contraindications_en&slug=eq.${encodeURIComponent(slug)}&limit=1`);
    const d = r?.[0];
    if (!d) return null;
    const row = (t, v) => (v ? `<section><h2>${t}</h2><p>${esc(strip(v))}</p></section>` : '');
    return {
      title: `${d.name}${d.generic_name ? ` (${d.generic_name})` : ''} — الجرعة والتمريض | ${SITE_NAME}`,
      description: clip(`${d.name}: ${strip(d.indications || d.drug_class || '')}`, 300),
      body: `<article><h1>${esc(d.name)}</h1>${d.generic_name ? `<p>${esc(d.generic_name)}${d.drug_class ? ' — ' + esc(d.drug_class) : ''}</p>` : ''}${row('الجرعة', d.dose)}${row('دواعي الاستعمال', d.indications)}${row('الأعراض الجانبية', d.side_effects)}${row('الاعتبارات التمريضية', d.nursing_considerations)}${row('موانع الاستعمال', d.contraindications)}${row('التخزين', d.storage)}${d.category ? `<p>القسم: ${esc(d.category)}</p>` : ''}${await extraHtml(env, request, 'drug', slug)}${enDrug(d)}</article>`,
      type: 'Article',
    };
  }
  if ((m = /^\/([a-z-]+)$/.exec(p)) && DEPTS[m[1]]) {
    const [table, ar, en, desc] = DEPTS[m[1]];
    const rows = await sb(env, table, 'select=id,title_ar,title_en,summary_ar&order=order_num.asc');
    if (!rows) return null;
    return {
      title: `${ar} (${en}) — شرح مبسّط للممرضين | ${SITE_NAME}`,
      description: desc,
      body: `<h1>${esc(ar)} — ${esc(en)}</h1><p>${esc(desc)}</p>${list(rows.map((r) => [`/${m[1]}/${r.id}`, r.title_ar + (r.title_en ? ` (${r.title_en})` : ''), r.summary_ar || '']))}`,
      type: 'CollectionPage',
      crumbs: [['الرئيسية', '/'], [ar, `/${m[1]}`]],
    };
  }
  if ((m = /^\/([a-z-]+)\/([^/]+)$/.exec(p)) && DEPTS[m[1]]) {
    const id = dec(m[2]);
    if (!SAFE_ID.test(id)) return null;
    const [table, ar, en] = DEPTS[m[1]];
    const r = (await sb(env, table, `select=id,title_ar,title_en,summary_ar,summary_en,sections&id=eq.${encodeURIComponent(id)}&limit=1`))?.[0];
    if (!r) return null;
    const secs = parseSections(r.sections);
    const body = `<article><h1>${esc(r.title_ar)}</h1>${r.title_en ? `<p lang="en">${esc(r.title_en)}</p>` : ''}<p>${esc(r.summary_ar || '')}</p>` +
      secs.map((x) => `<section>${x.heading_ar ? `<h2>${esc(x.heading_ar)}</h2>` : ''}${textBlock(x.body_ar)}</section>`).join('') +
      `<p><a href="/${m[1]}">${esc(ar)}</a></p></article>`;
    return {
      title: `${r.title_ar}${r.title_en ? ` (${r.title_en})` : ''} | ${ar} | ${SITE_NAME}`,
      description: clip(strip(r.summary_ar || '') || strip(secs[0]?.body_ar || ''), 300),
      body, type: 'MedicalWebPage',
      crumbs: [['الرئيسية', '/'], [ar, `/${m[1]}`], [r.title_ar, `/${m[1]}/${r.id}`]],
    };
  }
  if ((m = MED_RE.exec(p))) {
    // without this, crawlers got the home page's title / description and no canonical on hundreds of medication pages
    // → Search Console reported them as duplicates / "crawled, not indexed"
    const id = dec(m[2]);
    if (!SAFE_ID.test(id)) return null;
    const [table, listName] = MED_LISTS[m[1]];
    const r = (await sb(env, table, `select=id,drug_name,drug_name_en,drug_class,concentration,uses,contraindications,side_effects,warnings,preparation,dose_calculation,storage_notes,nursing_considerations,drug_class_en,uses_en,side_effects_en,warnings_en,nursing_considerations_en&id=eq.${encodeURIComponent(id)}&limit=1`))?.[0];
    if (!r) return null;
    const name = strip(r.drug_name || r.drug_name_en || id);
    const block = (h, t) => (t ? `<h2>${h}</h2>${textBlock(t)}` : '');
    return {
      title: `${clip(name, 70)} | ${listName} | ${SITE_NAME}`,
      description: clip(`${name}: ${strip([r.drug_class, r.uses].filter(Boolean).join(' — ')) || 'الجرعة وطريقة الإعطاء والاعتبارات التمريضية.'}`, 300),
      body: `<article><h1>${esc(name)}</h1>${r.drug_name_en && r.drug_name_en !== r.drug_name ? `<p lang="en">${esc(r.drug_name_en)}</p>` : ''}` +
        (r.drug_class ? `<p>${esc(r.drug_class)}</p>` : '') + (r.concentration ? `<p>${esc(r.concentration)}</p>` : '') +
        block('دواعي الاستعمال', r.uses) + block('طريقة التحضير والإعطاء', listText(r.preparation)) + block('حساب الجرعة', listText(r.dose_calculation)) +
        block('موانع الاستعمال', r.contraindications) + block('الأعراض الجانبية', r.side_effects) + block('تحذيرات', r.warnings) +
        block('الاعتبارات التمريضية', r.nursing_considerations) + block('الحفظ', r.storage_notes) +
        ([r.drug_class_en, r.uses_en, r.side_effects_en, r.warnings_en, r.nursing_considerations_en].some(Boolean)
          ? `<section lang="en" dir="ltr"><h2>${esc(strip(r.drug_name_en || name))} — English</h2>${[['Class', r.drug_class_en], ['Uses', r.uses_en], ['Side effects', r.side_effects_en], ['Warnings', r.warnings_en], ['Nursing considerations', r.nursing_considerations_en]].filter(([, v]) => v).map(([h, v]) => `<h3>${h}</h3>${textBlock(v)}`).join('')}</section>` : '') +
        (await extraHtml(env, request, 'med', r.id)) + `<p><a href="/drugs/${m[1]}">${esc(listName)}</a></p></article>`,
      type: 'MedicalWebPage',
      crumbs: [['الرئيسية', '/'], ['الأدوية', '/drugs'], [listName, `/drugs/${m[1]}`], [name, p]],
    };
  }
  for (const d of DETAIL_PAGES) {
    if (!(m = d.re.exec(p))) continue;
    const q = detailQuery(d, m, d.select);
    if (!q) return null;
    const r = (await sb(env, d.table, q))?.[0];
    if (!r) return null;
    const name = strip(d.name(r) || r.id);
    const en = d.en(r) && d.en(r) !== d.name(r) ? strip(d.en(r)) : '';
    let blocks = d.blocks(r).filter(([, t]) => t).map(([h, t]) => `${h ? `<h2>${esc(h)}</h2>` : ''}${textBlock(t)}`).join('');
    if (d.extra) { try { blocks += await d.extra(env, r, request); } catch { /* optional */ } }
    return {
      title: `${clip(name, 70)}${en ? ` (${clip(en, 40)})` : ''} | ${d.hub[1]} | ${SITE_NAME}`,
      description: clip(strip(d.desc(r) || '') || `${name} — ${d.hub[1]}`, 300),
      body: `<article><h1>${esc(name)}</h1>${en ? `<p lang="en">${esc(en)}</p>` : ''}${d.desc(r) ? `<p>${esc(clip(strip(d.desc(r)), 600))}</p>` : ''}${blocks}<p><a href="${d.hub[0]}">${esc(d.hub[1])}</a></p></article>`,
      type: 'MedicalWebPage',
      crumbs: [['الرئيسية', '/'], [d.hub[1], d.hub[0]], [name, p]],
    };
  }
  if (TRUST_PAGES[p]) {
    const t = TRUST_PAGES[p];
    return { title: `${t.title} | ${SITE_NAME}`, description: t.description, body: t.body + list(HOME_LINKS), type: 'WebPage', crumbs: [['الرئيسية', '/'], [t.title, p]] };
  }
  if (p === '/courses') {
    const rows = (await sb(env, 'courses', 'select=id,title_ar,description_ar&order=order_num.asc&limit=200')) || [];
    if (!rows.length) return null;
    return { title: `الكورسات التعليمية للتمريض | ${SITE_NAME}`, description: clip(`كورسات تمريض منظمة بالفصول والأسئلة: ${rows.slice(0, 8).map((r) => r.title_ar).join('، ')}.`, 300), body: `<h1>الكورسات</h1>${list(rows.map((r) => [`/courses/${r.id}`, r.title_ar, clip(strip(r.description_ar || ''), 200)]))}`, type: 'CollectionPage' };
  }
  if ((m = /^\/category\/([a-z0-9-]+)$/.exec(p))) {
    const rows = (await sb(env, 'articles', `select=slug,title,excerpt&category=eq.${encodeURIComponent(m[1])}&status=eq.published&order=publish_date.desc&limit=200`)) || [];
    if (!rows.length) return null;
    const name = { articles: 'المقالات', summaries: 'الملخصات', skills: 'المهارات التمريضية', careplans: 'خطط الرعاية', drugs: 'الأدوية', books: 'الكتب', 'infection-control': 'مكافحة العدوى' }[m[1]] || 'المقالات';
    return { title: `${name} | ${SITE_NAME}`, description: clip(`${name}: ${rows.slice(0, 6).map((r) => r.title).join('، ')}.`, 300), body: `<h1>${esc(name)}</h1>${list(rows.map((r) => [`/article/${r.slug}`, r.title, clip(strip(r.excerpt || ''), 200)]))}`, type: 'CollectionPage' };
  }
  if (p === '/store') {
    const rows = (await sb(env, 'products', 'select=id,title,description,type&limit=100')) || [];
    return { title: `متجر NurseHub — كتب وملفات وكورسات تمريض | ${SITE_NAME}`, description: 'كتب وملخصات وملفات مذاكرة وكورسات تمريض بأسعار رمزية، تُسلَّم إلكترونيًا بعد تأكيد الدفع.', body: `<h1>المتجر</h1><p>كتب وملخصات وملفات مذاكرة وكورسات تمريض بأسعار رمزية، تُسلَّم إلكترونيًا بعد تأكيد الدفع. لأي مشكلة في طلب تواصل معنا خلال 7 أيام من الشراء.</p>${list(rows.map((r) => [`/product/${r.id}`, r.title, clip(strip(r.description || ''), 200)]))}${list(HOME_LINKS)}`, type: 'CollectionPage' };
  }
  if (p === '/drugs/all') {
    const rows = (await sb(env, 'drugs', 'select=slug,name,generic_name,drug_class&order=name.asc&limit=1500')) || [];
    if (!rows.length) return null;
    return { title: `كل الأدوية — دليل الأدوية للتمريض | ${SITE_NAME}`, description: clip(`دليل ${rows.length} دواء للممرضين بالجرعات والاعتبارات التمريضية: ${rows.slice(0, 10).map((r) => r.name).join('، ')}.`, 300), body: `<h1>كل الأدوية</h1>${list(rows.filter((r) => r.slug).map((r) => [`/drug/${r.slug}`, r.name, [r.generic_name, r.drug_class].filter(Boolean).join(' — ')]))}`, type: 'CollectionPage' };
  }
  if (p === '/quizzes') {
    return { title: `اختبارات التمريض التدريبية | ${SITE_NAME}`, description: 'اختبارات تدريبية في التمريض بأسئلة اختيار من متعدد وشرح الإجابة: الأساسيات، الأدوية، الطوارئ، العناية المركزة والتخصصات.', body: `<h1>الاختبارات التدريبية</h1><p>اختبارات تدريبية في التمريض بأسئلة اختيار من متعدد وشرح لكل إجابة، مع تحليل نقاط الضعف ومراجعة الأخطاء. تشمل الأساسيات والأدوية والطوارئ والعناية المركزة والتخصصات، بالإضافة لامتحانات الترخيص والسفر.</p>${list(HOME_LINKS)}`, type: 'WebPage' };
  }
  if (STATIC_PAGES[p]) {
    const [t, d] = STATIC_PAGES[p];
    // the page's own data (what the app lists there), so hubs are not near-identical copies of each other
    let own = '';
    try { own = HUB_DATA[p] ? await HUB_DATA[p](env) : ''; } catch { own = ''; }
    return { title: `${t} | ${SITE_NAME}`, description: d, body: `<h1>${esc(t)}</h1><p>${esc(d)}</p>${own}<h2>أقسام الموقع</h2>${list(HOME_LINKS)}`, type: own ? 'CollectionPage' : 'WebPage' };
  }
  return null;
}

const LEGACY_STORAGE = /^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\//;
// absolute https URL usable by Facebook/WhatsApp/Twitter crawlers (old Supabase storage links now live on this domain)
function absImage(img, origin) {
  if (!img || typeof img !== 'string' || img.startsWith('data:')) return null;
  if (img.startsWith('/')) return origin + img;
  if (LEGACY_STORAGE.test(img)) return img.replace(LEGACY_STORAGE, origin + '/storage/v1/');
  return /^https:\/\//.test(img) ? img : null;
}

function inject(html, page, url) {
  const canonical = `${url.origin.replace('https://nursehub-egypt.pages.dev', 'https://nursehubegypt.com')}${url.pathname.replace(/\/+$/, '') || '/'}`;
  const t = esc(page.title);
  const d = esc(page.description);
  let out = html;
  out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${t}</title>`);
  const siteOrigin = 'https://nursehubegypt.com';
  const img = absImage(page.image, siteOrigin);
  const pairs = [
    [/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, esc(canonical)],
    [/(<meta\s+name="description"\s+content=")[^"]*(")/i, d],
    [/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, t],
    [/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, d],
    [/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, t],
    [/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, d],
  ];
  if (img) {
    pairs.push([/(<meta\s+property="og:image"\s+content=")[^"]*(")/i, esc(img)], [/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/i, esc(img)]);
  }
  if (page.type === 'Article' || page.type === 'MedicalWebPage') pairs.push([/(<meta\s+property="og:type"\s+content=")[^"]*(")/i, 'article']);
  for (const [re, val] of pairs) out = out.replace(re, (_m, a, c) => `${a}${val}${c}`);
  const ld = { '@context': 'https://schema.org', '@type': page.type, name: page.title, description: page.description, url: canonical, inLanguage: 'ar', publisher: { '@type': 'Organization', name: SITE_NAME } };
  if (img) ld.image = img;
  let head = `<link rel="canonical" href="${esc(canonical)}" /><script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
  if (page.crumbs) {
    const bc = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: page.crumbs.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: siteOrigin + path })) };
    head += `<script type="application/ld+json">${JSON.stringify(bc).replace(/</g, '\\u003c')}</script>`;
  }
  // The bundle is inlined into index.html and may itself contain "</head>" / "<body" inside strings, so anchor on the
  // last root tag and the closest </head> before it. String slicing also avoids "$&" expansion in the page text.
  const rootTag = '<div id="root">';
  const rootIdx = out.lastIndexOf(rootTag);
  const headEnd = rootIdx < 0 ? -1 : out.lastIndexOf('</head>', rootIdx);
  if (headEnd < 0 || rootIdx < 0) return html;
  const seo = `<div id="seo-static" dir="rtl" lang="ar" style="position:absolute;left:-99999px;top:0;width:1px;height:1px;overflow:hidden">${page.body}</div>`;
  out = out.slice(0, headEnd) + head + out.slice(headEnd, rootIdx + rootTag.length) + seo + out.slice(rootIdx + rootTag.length);
  return out;
}

// Only crawlers / link-preview bots need the server-side SEO injection (the React app renders the same content for people).
// Skipping everyone else keeps CPU time per request tiny: the Workers free plan allows only ~10ms, and this function
// otherwise parses a large index.json and slices a ~3MB HTML file on every page view.
const BOT_RE = /bot|crawl|spider|slurp|mediapartners|adsbot|google-inspectiontool|googleother|facebookexternalhit|facebot|whatsapp|telegram|embedly|pinterest|applebot|duckduck|yandex|baidu|ahrefs|semrush|lighthouse|pagespeed|preview/i;

// ---------------------------------------------------------------------------------------------------------------
// Real HTTP 404 for URLs that are not pages. The SPA answers every path with index.html (HTTP 200), so crawlers
// (Google) treated garbage URLs like /article/lib/utils/zlib/... as real pages ("soft 404"). Those strings come from
// path-like text inside the inlined JS bundle (jszip internals) that crawlers resolve as relative links.
// A URL is real when: it matches a route of src/App.tsx (functions/_lib/routes.js, generated at build time) AND, for
// the content routes below, the item exists. Real pages keep status 200; an internal lookup failure is a 500.
// ---------------------------------------------------------------------------------------------------------------
const ROUTE_RE = new RegExp(ROUTE_PATTERNS.map((r) => r.source).join('|'));
// /<section>/<id> topic pages backed by one table each (the page looks the topic up by its id)
const TOPIC_TABLES = {
  'icu-nursing': 'icu_topics', dialysis: 'dialysis_topics', radiology: 'radiology_topics', nicu: 'nicu_topics',
  pharmacology: 'pharmacology_topics', terminology: 'terminology_topics', 'first-aid': 'first_aid_topics',
  'er-reception': 'er_reception_topics', pediatrics: 'pediatric_topics', anatomy: 'anatomy_topics',
  fundamentals: 'fundamentals_topics', 'operating-room': 'operating_room_topics', obgyn: 'obgyn_topics',
};
const SAFE_ID = /^[A-Za-z0-9_\u0600-\u06FF-]{1,120}$/;
let sectionSlugs = null; // cached per isolate
const dec = (x) => { try { return decodeURIComponent(x); } catch { return '\0'; } };

async function assetExists(env, request, path) {
  const r = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: 'GET' }));
  const ct = r.headers.get('content-type') || '';
  return r.ok && !ct.includes('text/html'); // SPA fallback answers missing files with index.html
}

async function rowExists(env, table, query) {
  const rows = await sb(env, table, query);
  if (rows === null) throw new Error('lookup failed');
  return rows.length > 0;
}

/** 'ok' | 'missing' — throws on an internal failure */
async function classify(path, env, request) {
  const p = path.replace(/\/+$/, '') || '/';
  if (p === '/' || p === '/sitemap.xml') return 'ok';
  if (!ROUTE_RE.test(p)) {
    // paths configured as redirects in the admin panel are served by the SPA (it performs the redirect)
    if (env.DB) {
      const r = await env.DB.prepare('SELECT 1 FROM redirects WHERE "from" = ? LIMIT 1').bind(p).first();
      if (r) return 'ok';
    }
    return 'missing';
  }
  let m;
  if ((m = /^\/(?:diseases|guide)\/([^/]+)$/.exec(p))) {
    const id = dec(m[1]);
    return SAFE_ID.test(id) && (await assetExists(env, request, `/diseases/items/${id}.json`)) ? 'ok' : 'missing';
  }
  if ((m = /^\/cases\/([^/]+)$/.exec(p))) {
    const id = dec(m[1]);
    return SAFE_ID.test(id) && (await assetExists(env, request, `/clinical-cases/cases/${id}.json`)) ? 'ok' : 'missing';
  }
  if ((m = /^\/care-plans\/guide\/([^/]+)$/.exec(p))) {
    const slug = dec(m[1]);
    return SAFE_ID.test(slug) && (await assetExists(env, request, `/careplans/guides/${slug}.json`)) ? 'ok' : 'missing';
  }
  if ((m = /^\/care-plans\/([^/]+)(?:\/([^/]+))?$/.exec(p))) {
    const id = dec(m[1]);
    if (!SAFE_ID.test(id)) return 'missing';
    if (!m[2]) return (await assetExists(env, request, `/careplans/plans/${id}.json`)) ? 'ok' : 'missing';
    const raw = await getJSON(env, request, `/careplans/plans/${id}.json`);
    return raw && normalizePlan(raw).diagnoses.some((x) => x.id === dec(m[2])) ? 'ok' : 'missing';
  }
  if ((m = /^\/section\/([^/]+)$/.exec(p))) {
    if (!sectionSlugs) {
      const idx = await getJSON(env, request, '/diseases/index.json');
      if (!idx) throw new Error('index missing');
      sectionSlugs = new Set(Object.keys(idx.sections || {}));
    }
    return sectionSlugs.has(dec(m[1])) ? 'ok' : 'missing';
  }
  if ((m = /^\/article\/([^/]+)$/.exec(p))) {
    const slug = dec(m[1]);
    if (!SAFE_ID.test(slug)) return 'missing';
    return (await rowExists(env, 'articles', `select=id&slug=eq.${encodeURIComponent(slug)}&status=eq.published&limit=1`)) ? 'ok' : 'missing';
  }
  if ((m = /^\/drug\/([^/]+)$/.exec(p))) {
    const slug = dec(m[1]);
    if (!SAFE_ID.test(slug)) return 'missing';
    return (await rowExists(env, 'drugs', `select=id&slug=eq.${encodeURIComponent(slug)}&limit=1`)) ? 'ok' : 'missing';
  }
  for (const d of DETAIL_PAGES) {
    if (!(m = d.re.exec(p))) continue;
    const q = detailQuery(d, m, 'id');
    return q && (await rowExists(env, d.table, q)) ? 'ok' : 'missing';
  }
  if ((m = MED_RE.exec(p))) {
    const id = dec(m[2]);
    if (!SAFE_ID.test(id)) return 'missing';
    return (await rowExists(env, MED_LISTS[m[1]][0], `select=id&id=eq.${encodeURIComponent(id)}&limit=1`)) ? 'ok' : 'missing';
  }
  if ((m = /^\/([a-z-]+)\/([^/]+)$/.exec(p)) && TOPIC_TABLES[m[1]]) {
    const id = dec(m[2]);
    if (!SAFE_ID.test(id)) return 'missing';
    return (await rowExists(env, TOPIC_TABLES[m[1]], `select=id&id=eq.${encodeURIComponent(id)}&limit=1`)) ? 'ok' : 'missing';
  }
  return 'ok';
}

/** The SPA shell with a real status code (the React app then shows its own 404 / error page). */
async function shell(request, env, status) {
  const wantsHtml = (request.headers.get('accept') || '').includes('text/html') || (request.headers.get('accept') || '') === '';
  const headers = { 'cache-control': 'public, max-age=60', 'x-robots-tag': 'noindex' };
  if (!wantsHtml) return new Response(request.method === 'HEAD' ? null : 'Not found', { status, headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
  const res = await env.ASSETS.fetch(new Request(new URL('/', request.url), { method: 'GET' }));
  // error pages have no publisher content: no ad code on them
  const html = request.method === 'HEAD' ? null : (await res.text()).replace(/<script[^>]*adsbygoogle\.js[^>]*><\/script>/i, '');
  return new Response(html, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  // A real static file (png, jpg, json, xml, pdf...) that public/_routes.json does not exclude must still be served as is.
  // Without this, a newly added file such as /og-image.png was treated as an unknown page and answered with a 404.
  if ((request.method === 'GET' || request.method === 'HEAD') && /\.[A-Za-z0-9]{2,5}$/.test(url.pathname)) {
    const a = await env.ASSETS.fetch(request);
    if ((a.status >= 200 && a.status < 400) && !(a.headers.get('content-type') || '').includes('text/html')) return a;
    if (a.status >= 300 && a.status < 400) return a;
    return shell(request, env, 404); // unknown file (the SPA fallback would otherwise answer 200 with index.html)
  }
  // One URL per guide: every guide opened under both /diseases/<id> and /guide/<id> with the same content, and Google
  // reported them as duplicates ("Google chose a different canonical"). The index's target decides the real one
  // (target 'diseases' or none -> /diseases/<id>, any other section -> /guide/<id>); the other form answers 301.
  const disPath = /^\/(diseases|guide)\/(dis-\d{3,4})$/.exec(url.pathname);
  if (disPath && (request.method === 'GET' || request.method === 'HEAD')) {
    const want = await guideBase(env, request, disPath[2]);
    if (want && want !== disPath[1]) return Response.redirect(`${url.origin}/${want}/${disPath[2]}${url.search}`, 301);
  }
  // Send to the plan page (301): old numbered diagnosis pages (/care-plans/<id>/dx-2) that no longer exist, and the plan's
  // FIRST diagnosis, which the plan page already shows (Google reported the two URLs as duplicates and picked its own canonical).
  const planDx = /^\/care-plans\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(url.pathname);
  if (planDx && planDx[1] !== 'guide' && (request.method === 'GET' || request.method === 'HEAD')) {
    const raw = await getJSON(env, request, `/careplans/plans/${planDx[1]}.json`).catch(() => null);
    if (raw && Array.isArray(raw.diagnoses)) {
      const ids = raw.diagnoses.map((x) => x.id);
      const legacy = /^dx-\d+$/.test(planDx[2]) && !ids.includes(planDx[2]);
      if (legacy || (ids.length && planDx[2] === ids[0])) {
        return Response.redirect(`${url.origin}/care-plans/${planDx[1]}${url.search}`, 301);
      }
    }
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    let verdict;
    try {
      verdict = await classify(url.pathname, env, request);
    } catch (e) {
      // D1 daily quota exhausted: the existence check cannot run, so serve the SPA (200) and let its static fallback render the page,
      // instead of a 500 that leaves visitors on an error screen. Any other internal failure is still not a "page not found".
      const msg = String((e && e.message) || e);
      if (msg === 'lookup failed' || isD1QuotaError(msg)) verdict = 'ok';
      else return shell(request, env, 500);
    }
    if (verdict === 'missing') return shell(request, env, 404);
  }
  try {
    const accept = request.headers.get('accept') || '';
    if (request.method !== 'GET' || (!accept.includes('text/html') && !accept.includes('*/*'))) return next();
    if (!BOT_RE.test(request.headers.get('user-agent') || '')) return next();
    // Account / form screens have no publisher content: crawlers (and the AdSense reviewer) get them without ad code and noindex.
    if (NO_CONTENT_RE.test(url.pathname)) {
      const res = await env.ASSETS.fetch(new URL('/', request.url));
      const html = (await res.text()).replace(/<script[^>]*adsbygoogle\.js[^>]*><\/script>/i, '');
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-robots-tag': 'noindex' } });
    }
    // Crawlers fetch the same pages again and again: keep the rendered page at the edge for 6 h (no D1 read on a hit).
    // per deployment: the cached page embeds this deployment's index.html (asset file names), so a new deploy never serves
    // crawlers an old copy pointing at JS files that no longer exist
    const ck = new Request(`${url.origin}/__seo/${encodeURIComponent(env.CF_PAGES_COMMIT_SHA || 'dev')}${url.pathname}`);
    try { const hit = await caches.default.match(ck); if (hit) return new Response(hit.body, hit); } catch { /* no cache */ }
    const page = await pageFor(url.pathname, env, request);
    if (!page) return next();
    const res = await env.ASSETS.fetch(new URL('/', request.url));
    if (!res.ok) return next();
    const html = await res.text();
    const out = new Response(inject(html, page, url), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-seo-injected': '1' },
    });
    try { await caches.default.put(ck, new Response(out.clone().body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=21600', 'x-seo-injected': '1' } })); } catch { /* best effort */ }
    return out;
  } catch {
    return next();
  }
}
