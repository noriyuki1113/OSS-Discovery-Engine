// WEB OPPORTUNITY ATLAS dashboard (vanilla TS, no innerHTML with data: all text goes through textContent).
type Row = Record<string, unknown>;
type Child = Node | string | number | null | undefined | false | Child[];

const main = document.getElementById('main') as HTMLElement;

// ---------------------------------------------------------------- DOM helpers
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(add);
  return el;
}
function render(...c: Child[]) {
  const tmp = h('div', {}, ...c);
  main.replaceChildren(...Array.from(tmp.childNodes));
}
const safeUrl = (u: unknown): string | null => {
  if (typeof u !== 'string') return null;
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
  } catch {
    return null;
  }
};
const ext = (u: unknown, label?: string) => {
  const s = safeUrl(u);
  return s ? h('a', { href: s, target: '_blank', rel: 'noopener noreferrer nofollow' }, label ?? s) : h('span', { class: 'muted' }, label ?? '—');
};
const link = (href: string, ...c: Child[]) => h('a', { href, 'data-link': true }, ...c);
const str = (v: unknown) => (v == null || v === '' ? '—' : String(v));
const parseArr = (v: unknown): string[] => {
  try {
    const a: unknown = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
};
function toast(msg: string) {
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

// ---------------------------------------------------------------- API
async function api<T = Row>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-atlas-csrf': '1' }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!r.ok) throw new Error(data.message ?? data.error ?? `HTTP ${r.status}`);
  return data;
}

// ---------------------------------------------------------------- labels
const TYPE_JA: Record<string, string> = { website: 'Webサイト', business: '事業事例', repository: 'リポジトリ', domain: 'ドメイン', dataset: 'データ/API', acquisition: '取得・譲渡候補' };
const BAND_JA: Record<string, string> = { top: '最優先調査', focus: '重点調査', candidate: '検討候補', watch: '経過観察', low: '低優先度', held: '評価保留' };
const EC_JA: Record<string, string> = { high: '証拠:高', medium: '証拠:中', low: '証拠:低', insufficient: '証拠不足' };
const GATE_JA: Record<string, string> = { pass: 'ゲート通過', fail: 'ゲート不通過', unknown: 'ゲート未確認', 'n/a': '対象外' };
const OSS_JA: Record<string, string> = { ACTIVE: '活発', STABLE_COMPLETE: '安定・完成', LOW_ACTIVITY: '低活動', DORMANT: '休眠', ABANDONED: '放置', ARCHIVED: 'アーカイブ', SUCCESSOR_EXISTS: '後継あり', MAINTAINER_WANTED: 'メンテナー募集', RIGHTS_UNCLEAR: '権利不明確', SECURITY_RISK: 'セキュリティ' };
const CLAIM_JA: Record<string, string> = { measured: '実測', verified: '検証済み', reported_by_operator: '運営者の自己申告', third_party_estimate: '第三者推定', unverified: '未確認' };
const gateClass = (g: unknown) => (g === 'pass' ? 'good' : g === 'fail' ? 'bad' : 'warn');
const ecClass = (e: unknown) => (e === 'high' ? 'good' : e === 'medium' ? '' : 'warn');

function scoreBox(r: Row) {
  const band = String(r.band ?? 'held');
  const has = r.score != null;
  return h('div', { class: `score ${band}`, 'aria-label': has ? `スコア ${r.score}点` : `評価保留（実測 ${r.measured ?? 0}点）` }, has ? String(r.score) : '保留', h('small', {}, has ? BAND_JA[band] ?? band : `実測${r.measured ?? '–'}`));
}

// ---------------------------------------------------------------- compare selection
const CMP_KEY = 'atlas.compare';
const getCompare = (): string[] => parseArr(localStorage.getItem(CMP_KEY));
function toggleCompare(id: string, on: boolean) {
  const s = new Set(getCompare());
  if (on) {
    if (s.size >= 4) return toast('比較は最大4件までです');
    s.add(id);
  } else s.delete(id);
  localStorage.setItem(CMP_KEY, JSON.stringify([...s]));
  renderCompareBar();
}
function renderCompareBar() {
  document.querySelector('.compare-bar')?.remove();
  const ids = getCompare();
  if (!ids.length || location.pathname === '/compare') return;
  document.body.append(h('div', { class: 'compare-bar', role: 'region', 'aria-label': '比較' }, h('span', {}, `比較: ${ids.length}件`), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { localStorage.removeItem(CMP_KEY); renderCompareBar(); } }, 'クリア'), link('/compare', h('span', { class: 'btn primary' }, '比較する')))));
}

// ---------------------------------------------------------------- asset list item
function assetItem(r: Row) {
  const id = String(r.id);
  const chips: Child[] = [
    h('span', { class: 'chip' }, TYPE_JA[String(r.asset_type)] ?? String(r.asset_type)),
    r.evidence_confidence ? h('span', { class: `chip ${ecClass(r.evidence_confidence)}` }, EC_JA[String(r.evidence_confidence)] ?? String(r.evidence_confidence)) : null,
    r.gate_status ? h('span', { class: `chip ${gateClass(r.gate_status)}` }, GATE_JA[String(r.gate_status)] ?? String(r.gate_status)) : null,
    r.asset_type === 'repository' && r.current_state ? h('span', { class: 'chip' }, OSS_JA[String(r.current_state)] ?? String(r.current_state)) : null,
    r.stars != null ? h('span', { class: 'chip' }, `★${Number(r.stars).toLocaleString()}`) : null,
    r.license_spdx ? h('span', { class: 'chip' }, String(r.license_spdx)) : null,
    r.favorite ? h('span', { class: 'chip good' }, '保存済み') : null,
    r.status && !['DISCOVERED', 'EVALUATED'].includes(String(r.status)) ? h('span', { class: 'chip' }, String(r.status)) : null,
  ];
  const cb = h('input', { type: 'checkbox', 'aria-label': `${r.name} を比較に追加` }) as HTMLInputElement;
  cb.checked = getCompare().includes(id);
  cb.addEventListener('change', () => toggleCompare(id, cb.checked));
  return h('li', { class: 'card item' },
    h('div', {}, link(`/asset/${id}`, h('span', { class: 'title' }, str(r.name))), r.summary ? h('div', { class: 'sub' }, String(r.summary).slice(0, 180)) : null, h('div', { class: 'chips' }, chips)),
    h('div', { style: 'display:flex;flex-direction:column;align-items:center;gap:4px' }, scoreBox(r), h('label', { class: 'check' }, cb)),
  );
}

// ---------------------------------------------------------------- list page (search / filter / sort / export)
interface ListCfg { title: string; lead: string; type?: string; preset?: Record<string, string>; states?: string[] }
async function listPage(cfg: ListCfg) {
  const params = new URLSearchParams(location.search);
  const q = h('input', { type: 'search', placeholder: '名前・概要・URLで検索', 'aria-label': '検索', value: params.get('q') ?? '' }) as HTMLInputElement;
  const sort = h('select', { 'aria-label': '並び替え' }, ...[['score', 'スコア順'], ['measured', '実測点順'], ['recent', '新着順'], ['name', '名前順'], ...(cfg.type === 'repository' ? [['stars', 'スター順']] : [])].map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const band = h('select', { 'aria-label': '評価区分' }, h('option', { value: '' }, '全区分'), ...Object.entries(BAND_JA).map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const gate = h('select', { 'aria-label': 'ハードゲート' }, h('option', { value: '' }, '全ゲート'), h('option', { value: 'pass' }, '通過'), h('option', { value: 'unknown' }, '未確認あり'), h('option', { value: 'fail' }, '不通過')) as HTMLSelectElement;
  const state = cfg.states ? (h('select', { 'aria-label': '状態' }, h('option', { value: '' }, '全状態'), ...cfg.states.map((s) => h('option', { value: s }, OSS_JA[s] ?? s))) as HTMLSelectElement) : null;
  const fav = h('button', { type: 'button', 'aria-pressed': 'false' }, '★ 保存のみ');
  sort.value = params.get('sort') ?? 'score';
  band.value = params.get('band') ?? '';
  gate.value = params.get('gate') ?? '';
  const listEl = h('ul', { class: 'list' });
  const countEl = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const more = h('button', { type: 'button' }, 'さらに表示');
  let offset = 0;
  const load = async (reset: boolean) => {
    if (reset) { offset = 0; listEl.replaceChildren(); }
    const sp = new URLSearchParams({ ...(cfg.preset ?? {}), sort: sort.value, limit: '30', offset: String(offset) });
    if (cfg.type) sp.set('type', cfg.type);
    if (q.value.trim()) sp.set('q', q.value.trim());
    if (band.value) sp.set('band', band.value);
    if (gate.value) sp.set('gate', gate.value);
    if (state?.value) sp.set('state', state.value);
    if (fav.getAttribute('aria-pressed') === 'true') sp.set('favorite', '1');
    const d = await api<{ total: number; items: Row[] }>(`/api/assets?${sp}`);
    d.items.forEach((r) => listEl.append(assetItem(r)));
    offset += d.items.length;
    countEl.textContent = `${d.total}件中 ${offset}件を表示`;
    more.hidden = offset >= d.total;
    if (!d.total) listEl.append(h('li', { class: 'card muted' }, '該当する候補はありません（件数は水増ししません）。'));
  };
  let timer = 0;
  q.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => load(true), 250); });
  [sort, band, gate, state].forEach((s) => s?.addEventListener('change', () => load(true)));
  fav.addEventListener('click', () => { fav.setAttribute('aria-pressed', fav.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); load(true); });
  more.addEventListener('click', () => load(false));
  const exp = cfg.type ? `?type=${cfg.type}` : '';
  render(
    h('h1', {}, cfg.title), h('p', { class: 'lead' }, cfg.lead),
    h('div', { class: 'toolbar' }, q, sort, band, gate, state ?? '', fav),
    h('div', { class: 'actions', style: 'margin-bottom:8px' }, h('a', { class: 'btn', href: `/api/export.json${exp}`, download: true }, 'JSON出力'), h('a', { class: 'btn', href: `/api/export.csv${exp}`, download: true }, 'CSV出力')),
    countEl, listEl, h('div', { class: 'pad', style: 'text-align:center' }, more),
  );
  await load(true);
}

// ---------------------------------------------------------------- pages
async function dashboard() {
  const s = await api<{ counts: Row[]; bands: Row[]; gates: Row[]; ossClasses: Row[]; runs: Row[]; pendingApprovals: number; latestReport: Row | null; killSwitch: string; top: Row[] }>('/api/summary');
  const count = (t: string) => Number(s.counts.find((c) => c.asset_type === t)?.n ?? 0);
  const band = (b: string) => Number(s.bands.find((c) => c.band === b)?.n ?? 0);
  render(
    h('h1', {}, '全体状況'),
    h('p', { class: 'lead' }, 'スコアは優先順位付けの補助であり、成功確率ではありません。証拠信頼度とハードゲートを必ず併せて確認してください。'),
    s.killSwitch === 'on' ? h('div', { class: 'notice', role: 'alert' }, '停止スイッチが有効です。自動収集は停止しています（設定から解除）。') : null,
    h('div', { class: 'grid' },
      ...[['repository', 'リポジトリ', '/repositories'], ['website', 'Webサイト', '/websites'], ['dataset', 'データ/API', '/datasets'], ['acquisition', '取得・譲渡候補', '/acquisitions'], ['domain', 'ドメイン', '/domains'], ['business', '事業事例', '/businesses']].map(([t, l, href]) => link(href!, h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(count(t!))), h('div', { class: 'l' }, l)))),
      link('/approvals', h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(s.pendingApprovals)), h('div', { class: 'l' }, '承認待ち'))),
    ),
    h('h2', {}, '評価区分'),
    h('div', { class: 'card' }, h('div', { class: 'chips', style: 'display:flex;flex-wrap:wrap;gap:6px' }, ...['top', 'focus', 'candidate', 'watch', 'low', 'held'].map((b) => h('span', { class: 'chip' }, `${BAND_JA[b]} ${band(b)}`))),
      h('p', { class: 'small muted' }, 'ゲート: ', s.gates.map((g) => `${GATE_JA[String(g.gate_status)] ?? g.gate_status} ${g.n}`).join(' / '))),
    h('h2', {}, '上位候補'), h('ul', { class: 'list' }, s.top.map(assetItem)),
    h('h2', {}, 'OSS分類'), h('div', { class: 'card' }, h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px' }, s.ossClasses.map((c) => link(`/repositories?state=${c.oss_class}`, h('span', { class: 'chip' }, `${OSS_JA[String(c.oss_class)] ?? c.oss_class} ${c.n}`))))),
    h('h2', {}, '直近の収集'),
    h('div', { class: 'card table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['情報源', '開始', '状態', 'リクエスト', '取得', '新規'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, s.runs.map((r) => h('tr', {}, h('td', {}, str(r.source_id)), h('td', {}, str(r.started_at).slice(5, 16)), h('td', {}, h('span', { class: `chip ${r.status === 'ok' ? 'good' : r.status === 'failed' ? 'bad' : 'warn'}` }, str(r.status))), h('td', {}, str(r.requests)), h('td', {}, str(r.items_fetched)), h('td', {}, str(r.items_new))))))),
    s.latestReport ? h('p', {}, link('/reports', `最新レポート: ${s.latestReport.period}`)) : null,
  );
}

const ROUTES: Record<string, () => Promise<void>> = {
  '/dashboard': dashboard,
  '/radar': () => listPage({ title: '世界の注目事業', lead: '技術スカウト（新興リポジトリ）とWebサービスを横断表示。', preset: { tag: 'technology_scout' }, type: 'repository' }),
  '/websites': () => listPage({ title: '優良Webサイト', lead: '参考事例。模倣ではなく差別化要素を抽出するための調査対象です。', type: 'website' }),
  '/businesses': businessesPage,
  '/acquisitions': () => listPage({ title: 'サイト買収・事業譲渡候補', lead: '取得ルート A:正式譲渡 B:無償継承交渉 C:ドメインのみ D:独自再構築 E:対象外。外部連絡・購入は承認ゲート対象です。', type: 'acquisition' }),
  '/domains': () => listPage({ title: '中古・期限切れドメイン', lead: 'ドメインを取得しても旧サイトの著作権は移転しません。RDAP/Wayback確認は収集ジョブで実施。', type: 'domain' }),
  '/repositories': () => listPage({ title: '有望なGitHubリポジトリ', lead: 'GitHub公式APIで取得。スター数だけで評価していません。', type: 'repository', states: Object.keys(OSS_JA) }),
  '/oss-rebirth': () => listPage({ title: '休眠OSS再生候補', lead: 'Forkは開発継続の手段であり、正式譲渡とは異なります。ライセンス区分とゲートを確認してください。', type: 'repository', preset: { tag: 'oss_rebirth' }, states: Object.keys(OSS_JA) }),
  '/datasets': () => listPage({ title: 'オープンデータ・API', lead: '商用利用・再配布・帰属表示の条件を個別に確認してください。', type: 'dataset' }),
  '/portfolio': portfolioPage,
  '/evolution': evolutionPage,
  '/reports': reportsPage,
  '/approvals': approvalsPage,
  '/sources': sourcesPage,
  '/audit': auditPage,
  '/settings': settingsPage,
  '/compare': comparePage,
  '/menu': menuPage,
};

async function businessesPage() {
  const v = await api<Row[]>('/api/ventures');
  render(h('h1', {}, '新規事業候補'), h('p', { class: 'lead' }, 'VENTURE LAB の提案。根拠資産に紐付いたもののみ表示。'),
    h('ul', { class: 'list' }, v.length ? v.map((x) => h('li', { class: 'card' }, h('h3', {}, str(x.title)), h('p', { class: 'small' }, h('b', {}, '顧客: '), str(x.customer)), h('p', { class: 'small' }, h('b', {}, '課題: '), str(x.problem)), h('p', { class: 'small' }, h('b', {}, '収益: '), str(x.revenue_model)), h('p', { class: 'small' }, h('b', {}, '差別化: '), str(x.differentiation)), h('p', { class: 'small' }, h('b', {}, '需要検証: '), str(x.validation)),
      h('div', { class: 'chips' }, parseArr(x.based_on_assets).map((id) => link(`/asset/${id}`, h('span', { class: 'chip' }, `根拠 ${id}`)))))) : [h('li', { class: 'card muted' }, '提案なし')]),
    h('h2', {}, '事業モデル事例'));
  const wrap = h('div');
  main.append(wrap);
  const d = await api<{ items: Row[] }>('/api/assets?type=business&limit=100&sort=name');
  wrap.append(h('ul', { class: 'list' }, d.items.map(assetItem)));
}

async function portfolioPage() {
  const p = await api<Row[]>('/api/portfolio');
  render(h('h1', {}, '既存事業'), h('p', { class: 'lead' }, 'ATLASは既存事業を変更しません（読み取りと提案のみ）。'),
    h('ul', { class: 'list' }, p.map((x) => h('li', { class: 'card' }, h('div', { class: 'item' }, h('div', {}, h('span', { class: 'title' }, str(x.name)), h('div', { class: 'sub' }, ext(x.url, x.url ? String(x.url) : 'URL未登録'), ' ・ ', str(x.repo)), h('div', { class: 'sub' }, `確認状況: ${str(x.verified)}`)), h('div', { class: 'score' }, `P${x.priority}`, h('small', {}, `提案${x.improvements}`)))))));
}

async function evolutionPage() {
  const items = await api<Row[]>('/api/improvements');
  const groups = new Map<string, Row[]>();
  items.forEach((i) => groups.set(String(i.project_id), [...(groups.get(String(i.project_id)) ?? []), i]));
  render(h('h1', {}, '既存事業の改善提案'), h('p', { class: 'lead' }, '既存リポジトリへの実装は承認ゲート「既存事業へのコード反映」の対象です。'),
    h('div', { class: 'notice' }, '現状の課題欄が「未確認」で始まるものは、対象サイトを直接観測できていない提案です。'),
    ...[...groups.entries()].map(([pid, list]) => h('section', {}, h('h2', {}, pid.toUpperCase()), ...list.map((i) => h('details', {},
      h('summary', {}, `P${i.priority} ${str(i.title)}`),
      h('dl', { class: 'small' }, ...[['現在の課題', i.current_issue], ['競合の優れている点', i.competitor_strength], ['導入する機能', i.feature], ['差別化', i.differentiation], ['利用可能なOSS', parseArr(i.oss_candidates).join(', ')], ['必要なデータ', parseArr(i.data_needed).join(', ')], ['難易度', i.difficulty], ['推定費用', i.estimated_cost], ['期待効果', i.expected_effect], ['検証方法', i.validation]].flatMap(([k, v]) => [h('dt', { style: 'font-weight:600;margin-top:6px' }, String(k)), h('dd', { style: 'margin:0' }, str(v))])),
      h('h3', {}, 'Claude Code向け実装プロンプト'), copyable(String(i.claude_code_prompt ?? '')))))));
}

function copyable(text: string) {
  const pre = h('pre', {}, text);
  const btn = h('button', { type: 'button' }, 'コピー');
  btn.addEventListener('click', async () => { await navigator.clipboard?.writeText(text).catch(() => {}); toast('コピーしました'); });
  return h('div', {}, h('div', { class: 'actions', style: 'justify-content:flex-end' }, btn), pre);
}

/** minimal, safe markdown (headings, lists, bold, links as text). */
function md(src: string) {
  const root = h('div', { class: 'md' });
  let list: HTMLElement | null = null;
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((part) => (part.startsWith('**') && part.endsWith('**') ? h('b', {}, part.slice(2, -2)) : part));
  for (const line of src.split('\n')) {
    const hm = /^(#{1,3})\s+(.*)$/.exec(line);
    const lm = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    if (hm) { list = null; root.append(h(`h${hm[1]!.length}`, {}, inline(hm[2]!))); }
    else if (lm) { if (!list) { list = h('ul'); root.append(list); } list.append(h('li', {}, inline(lm[1]!))); }
    else if (line.trim()) { list = null; root.append(h('p', {}, inline(line.replace(/^>\s?/, '')))); }
  }
  return root;
}

async function reportsPage() {
  const r = await api<Row[]>('/api/reports');
  render(h('h1', {}, 'レポート'), h('p', { class: 'lead' }, '日次（毎朝7時JST）・週次・月次。該当が少ない日は件数を水増ししません。'),
    ...(r.length ? r.map((x, i) => h('details', { open: i === 0 }, h('summary', {}, `${x.kind === 'daily' ? '日次' : str(x.kind)} ${str(x.period)}`), md(String(x.markdown ?? '')))) : [h('p', { class: 'muted' }, 'レポートはまだありません')]));
}

async function approvalsPage() {
  const d = await api<{ items: Row[]; actions: Record<string, string> }>('/api/approvals');
  const decide = async (id: unknown, decision: string) => {
    if (!confirm(decision === 'approved' ? 'この操作を承認しますか？（承認は1回の実行にのみ有効）' : '却下しますか？')) return;
    await api(`/api/approvals/${id}`, { decision });
    toast('記録しました');
    approvalsPage();
  };
  render(h('h1', {}, '承認待ち案件'), h('p', { class: 'lead' }, '以下の操作はオーナーの明示的な承認なしに実行されません。AIは承認できません。'),
    h('details', {}, h('summary', {}, '承認ゲート対象の操作一覧'), h('ul', { class: 'small' }, Object.values(d.actions).map((a) => h('li', {}, a)))),
    h('ul', { class: 'list' }, d.items.length ? d.items.map((a) => h('li', { class: 'card' },
      h('div', { class: 'item' }, h('div', {}, h('span', { class: 'title' }, d.actions[String(a.action)] ?? str(a.action)), h('div', { class: 'sub' }, `対象: ${str(a.target)}`)), h('span', { class: `chip ${a.status === 'pending' ? 'warn' : a.status === 'approved' ? 'good' : ''}` }, str(a.status))),
      h('dl', { class: 'small' }, ...[['必要性', a.necessity], ['費用', a.cost], ['効果', a.effect], ['リスク', a.risk], ['代替案', a.alternatives]].flatMap(([k, v]) => [h('dt', { style: 'font-weight:600' }, String(k)), h('dd', { style: 'margin:0 0 4px' }, str(v))])),
      a.status === 'pending' ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => decide(a.id, 'approved') }, '承認'), h('button', { type: 'button', class: 'danger', onclick: () => decide(a.id, 'rejected') }, '却下')) : h('p', { class: 'small muted' }, `${str(a.decided_by)} ${str(a.decided_at)}`),
    )) : [h('li', { class: 'card muted' }, '承認待ちの案件はありません')]));
}

async function sourcesPage() {
  const s = await api<Row[]>('/api/sources');
  render(h('h1', {}, '情報源管理（Source Registry）'), h('p', { class: 'lead' }, '公式API・RSS・公開データを優先。ログイン制限・CAPTCHA・レート制限は迂回しません。'),
    h('ul', { class: 'list' }, s.map((x) => h('li', { class: 'card' }, h('div', { class: 'item' }, h('div', {}, h('span', { class: 'title' }, str(x.name)), h('div', { class: 'sub' }, ext(x.base_url))), h('span', { class: `chip ${x.access_mode === 'automated' ? 'good' : x.access_mode === 'disabled' ? '' : 'warn'}` }, x.access_mode === 'automated' ? '自動' : x.access_mode === 'manual_only' ? '手動確認' : '停止中')),
      h('div', { class: 'chips', style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px' }, h('span', { class: 'chip' }, `API: ${str(x.api_available)}`), h('span', { class: 'chip' }, `認証: ${str(x.auth)}`), h('span', { class: `chip ${x.status === 'ok' ? 'good' : x.status === 'degraded' ? 'bad' : ''}` }, `状態: ${str(x.status)}`)),
      h('details', {}, h('summary', {}, '規約・制限'), h('dl', { class: 'small' }, ...[['料金', x.pricing], ['レート制限', x.rate_limit], ['商用条件', x.commercial_terms], ['保存条件', x.storage_terms], ['取得項目', parseArr(x.fields).join(', ')], ['最終確認', x.last_checked_at], ['障害', x.last_error], ['備考', x.notes]].flatMap(([k, v]) => [h('dt', { style: 'font-weight:600' }, String(k)), h('dd', { style: 'margin:0 0 4px' }, str(v))])), x.terms_url ? h('p', { class: 'small' }, ext(x.terms_url, '利用規約')) : null)))));
}

async function auditPage() {
  const d = await api<{ items: Row[]; chain: { ok: boolean; count: number; brokenAt: number | null } }>('/api/audit');
  render(h('h1', {}, '監査履歴'), h('p', { class: 'lead' }, 'ハッシュチェーンで改ざんを検出します。'),
    h('div', { class: d.chain.ok ? 'card' : 'notice' }, d.chain.ok ? `チェーン検証: 正常（${d.chain.count}件）` : `チェーン破損: #${d.chain.brokenAt}`),
    h('div', { class: 'card table-wrap', style: 'margin-top:10px' }, h('table', {}, h('thead', {}, h('tr', {}, ['日時', '実行者', '操作', '対象'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, d.items.map((a) => h('tr', {}, h('td', {}, str(a.at).replace('T', ' ').slice(0, 16)), h('td', {}, str(a.actor)), h('td', {}, str(a.action)), h('td', {}, str(a.target))))))));
}

async function settingsPage() {
  const d = await api<{ settings: Row[]; costs: Row[] }>('/api/settings');
  const get = (k: string) => String(d.settings.find((s) => s.key === k)?.value ?? '');
  const kill = get('kill_switch') === 'on';
  const budget = h('input', { type: 'number', min: '0', step: '1', value: get('budget_usd_month'), 'aria-label': '月間予算（USD）', inputmode: 'decimal' }) as HTMLInputElement;
  render(h('h1', {}, '設定・費用管理'),
    h('section', { class: 'card' }, h('h2', { style: 'margin-top:0' }, '停止スイッチ'), h('p', { class: 'small muted' }, '有効にすると全ての自動収集ジョブが開始時に停止します。'),
      h('button', { type: 'button', class: kill ? 'primary' : 'danger', onclick: async () => { if (!confirm(kill ? '停止スイッチを解除しますか？' : '全自動処理を停止しますか？')) return; await api('/api/settings', { key: 'kill_switch', value: kill ? 'off' : 'on' }); toast('更新しました'); settingsPage(); } }, kill ? '停止スイッチを解除' : '全自動処理を停止')),
    h('section', { class: 'card', style: 'margin-top:12px' }, h('h2', { style: 'margin-top:0' }, '月間予算上限（USD）'), h('p', { class: 'small muted' }, '0 = 無料枠のみ。上限を超える有料処理は実行前に拒否されます。'),
      h('div', { class: 'toolbar' }, budget, h('button', { type: 'button', onclick: async () => { await api('/api/settings', { key: 'budget_usd_month', value: budget.value || '0' }); toast('保存しました'); } }, '保存'))),
    h('h2', {}, '費用・使用量'),
    h('div', { class: 'card table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['月', 'サービス', '単位', '数量', '費用USD'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, d.costs.map((c) => h('tr', {}, h('td', {}, str(c.month)), h('td', {}, str(c.service)), h('td', {}, str(c.unit)), h('td', {}, str(c.quantity)), h('td', {}, Number(c.cost_usd ?? 0).toFixed(2))))))),
    h('h2', {}, '設定値'), h('pre', {}, d.settings.map((s) => `${s.key} = ${s.value}`).join('\n')));
}

async function comparePage() {
  const ids = getCompare();
  if (!ids.length) { render(h('h1', {}, '候補比較'), h('p', { class: 'muted' }, '一覧のチェックボックスで最大4件まで選択してください。')); return; }
  const d = await api<{ items: Array<{ asset: Row; evaluation: Row | null; evidenceCount: number }> }>(`/api/compare?ids=${ids.join(',')}`);
  const crits = (e: Row | null) => (e ? (JSON.parse(String(e.breakdown)) as { criteria: Array<{ key: string; label: string; points: number | null; max: number }> }).criteria : []);
  const keys = [...new Map(d.items.flatMap((i) => crits(i.evaluation).map((c) => [c.key, c.label] as const))).entries()];
  render(h('h1', {}, '候補比較'), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { localStorage.removeItem(CMP_KEY); comparePage(); } }, '選択をクリア')),
    h('div', { class: 'card table-wrap', style: 'margin-top:10px' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '項目'), d.items.map((i) => h('th', { scope: 'col' }, link(`/asset/${i.asset.id}`, str(i.asset.name)))))),
      h('tbody', {},
        h('tr', {}, h('th', { scope: 'row' }, '種別'), d.items.map((i) => h('td', {}, TYPE_JA[String(i.asset.asset_type)] ?? ''))),
        h('tr', {}, h('th', { scope: 'row' }, 'スコア'), d.items.map((i) => h('td', {}, i.evaluation?.score != null ? `${i.evaluation.score}` : '保留'))),
        h('tr', {}, h('th', { scope: 'row' }, '証拠信頼度'), d.items.map((i) => h('td', {}, EC_JA[String(i.evaluation?.evidence_confidence)] ?? '—'))),
        h('tr', {}, h('th', { scope: 'row' }, 'ハードゲート'), d.items.map((i) => h('td', {}, GATE_JA[String(i.evaluation?.gate_status)] ?? '—'))),
        h('tr', {}, h('th', { scope: 'row' }, '証拠件数'), d.items.map((i) => h('td', {}, String(i.evidenceCount)))),
        ...keys.map(([k, label]) => h('tr', {}, h('th', { scope: 'row' }, label), d.items.map((i) => { const c = crits(i.evaluation).find((x) => x.key === k); return h('td', {}, c ? (c.points == null ? '未確認' : `${c.points}/${c.max}`) : '—'); }))),
      ))));
}

function menuPage() {
  const items: Array<[string, string, string]> = [['/dashboard', '全体状況', 'ダッシュボード'], ['/radar', '世界の注目事業', '技術スカウト'], ['/websites', '優良Webサイト', 'GLOBAL SCOUT'], ['/businesses', '新規事業候補', 'VENTURE LAB'], ['/acquisitions', '買収・譲渡候補', 'DIGITAL TREASURE'], ['/domains', 'ドメイン', '中古・期限切れ'], ['/repositories', 'GitHubリポジトリ', 'TECHNOLOGY SCOUT'], ['/oss-rebirth', '休眠OSS再生', 'OSS REBIRTH'], ['/datasets', 'オープンデータ', 'DATA DISCOVERY'], ['/portfolio', '既存事業', 'ポートフォリオ'], ['/evolution', '改善提案', 'BUSINESS EVOLUTION'], ['/reports', 'レポート', '日次・週次・月次'], ['/approvals', '承認待ち', '承認ゲート'], ['/sources', '情報源管理', 'Source Registry'], ['/audit', '監査履歴', 'ハッシュチェーン'], ['/settings', '設定・費用', '停止スイッチ'], ['/compare', '候補比較', '最大4件']];
  render(h('h1', {}, 'メニュー'), h('nav', { class: 'menu-grid', 'aria-label': '全ページ' }, items.map(([href, l, s]) => link(href, l, h('small', {}, s)))));
  return Promise.resolve();
}

// ---------------------------------------------------------------- passport
async function passportPage(id: string) {
  const p = await api<{ asset: Row; detail: Row | null; evidence: Row[]; evaluations: Row[]; licenses: Row[]; security: Row[]; financial: Row[]; reviews: Row[]; history: Row[]; plans: Row[]; snapshots: number }>(`/api/assets/${encodeURIComponent(id)}`);
  const a = p.asset;
  const e = p.evaluations[0];
  const bd = e ? (JSON.parse(String(e.breakdown)) as { criteria: Array<{ label: string; points: number | null; max: number; reason: string; basis: string }>; measuredScore: number; unmeasuredWeight: number }) : null;
  const gates = e ? (JSON.parse(String(e.hard_gates)) as Array<{ gate: string; status: string; reason: string }>) : [];
  const out = h('div', { 'aria-live': 'polite' });
  const act = (action: string, label: string, extra: Record<string, unknown> = {}) => h('button', { type: 'button', onclick: async () => {
    try {
      const r = await api<{ output: unknown }>(`/api/assets/${id}/action`, { action, ...extra });
      if (r.output) out.replaceChildren(h('h3', {}, label), copyable(typeof r.output === 'string' ? r.output : JSON.stringify(r.output, null, 2)));
      else { toast(`${label}: 完了`); passportPage(id); }
    } catch (err) { toast(String(err)); }
  } }, label);
  const detail = p.detail ? Object.entries(p.detail).filter(([k, v]) => k !== 'asset_id' && v != null && v !== '' && v !== '[]') : [];
  const past = p.evidence.filter((x) => x.period === 'past');
  const cur = p.evidence.filter((x) => x.period === 'current');
  const evList = (list: Row[]) => h('ul', { class: 'small' }, list.length ? list.map((x) => h('li', {}, h('span', { class: `chip ${x.confidence === 'high' ? 'good' : x.confidence === 'low' ? 'warn' : ''}` }, `信頼度:${x.confidence}`), ' ', h('span', { class: 'chip' }, CLAIM_JA[String(x.claim_type)] ?? str(x.claim_type)), ' ', str(x.claim), x.value ? `: ${x.value}` : '', ' — ', ext(x.url, '出典'), h('span', { class: 'muted' }, ` (${str(x.retrieved_at).slice(0, 10)})`))) : [h('li', { class: 'muted' }, '未確認（証拠なし）')]);

  render(
    h('p', { class: 'small muted' }, `DIGITAL ASSET PASSPORT ・ ${str(a.id)}`),
    h('h1', {}, str(a.name)),
    h('p', { class: 'lead' }, TYPE_JA[String(a.asset_type)] ?? '', ' ・ ', ext(a.url), a.owner ? ` ・ 所有者/運営: ${a.owner}` : ''),
    h('div', { class: 'item card' }, h('div', {}, h('div', { class: 'chips' }, e ? [h('span', { class: `chip ${ecClass(e.evidence_confidence)}` }, EC_JA[String(e.evidence_confidence)] ?? ''), h('span', { class: `chip ${gateClass(e.gate_status)}` }, GATE_JA[String(e.gate_status)] ?? ''), h('span', { class: 'chip' }, `状態: ${str(a.current_state)}`), h('span', { class: 'chip' }, `進行: ${str(a.status)}`), h('span', { class: 'chip' }, `承認: ${str(a.approval_state)}`)] : h('span', { class: 'chip' }, '未評価')), a.summary ? h('p', { class: 'small' }, String(a.summary)) : null, h('p', { class: 'small muted' }, `初回発見 ${str(a.first_seen_at).slice(0, 10)} ・ 最終確認 ${str(a.last_checked_at).slice(0, 10)} ・ 原本スナップショット ${p.snapshots}件`)), e ? scoreBox({ ...e, measured: bd?.measuredScore }) : null),
    h('div', { class: 'actions', style: 'margin:12px 0' },
      act(a.favorite ? 'unfavorite' : 'favorite', a.favorite ? '保存を解除' : '保存'), act('deep_dive', '深掘り調査'), act('shortlist', '候補に追加'), act('hold', '保留'), act('reject', '却下'),
      act('gen_existing_use', '既存事業への活用案'), act('gen_venture_plan', '新規事業計画'), act('gen_acquisition_plan', '取得計画'), act('gen_claude_prompt', 'Claude Code向けプロンプト'),
      h('button', { type: 'button', onclick: () => { toggleCompare(String(a.id), !getCompare().includes(String(a.id))); toast('比較リストを更新しました'); } }, '比較に追加/解除')),
    out,
    bd ? h('section', {}, h('h2', {}, `評価内訳（${str(e?.rubric)}・実測 ${bd.measuredScore}点・未確認配点 ${bd.unmeasuredWeight}点）`), h('p', { class: 'small muted' }, 'スコアは成功確率ではありません。「推定」は代理指標・ルールに基づく値です。'),
      h('div', { class: 'card' }, bd.criteria.map((c) => h('div', { class: 'crit' }, h('span', {}, c.label, ' ', h('span', { class: 'chip' }, c.basis === 'measured' ? '実測' : c.basis === 'heuristic' ? '推定' : '未確認')), h('b', {}, c.points == null ? '未確認' : `${c.points}/${c.max}`), h('div', { class: `bar ${c.points == null ? 'null' : ''}`, role: 'img', 'aria-label': `${c.label} ${c.points ?? 0}/${c.max}` }, h('i', { style: `width:${Math.round(((c.points ?? 0) / c.max) * 100)}%` })), h('div', { class: 'why' }, c.reason))))) : null,
    gates.length ? h('section', {}, h('h2', {}, 'ハードゲート'), h('ul', { class: 'list' }, gates.map((g) => h('li', { class: 'card small' }, h('span', { class: `chip ${gateClass(g.status)}` }, GATE_JA[g.status] ?? g.status), ' ', h('b', {}, g.gate), ' — ', g.reason)))) : null,
    h('section', {}, h('h2', {}, '過去実績の証拠'), evList(past), h('h2', {}, '現在の状態・需要の証拠'), evList(cur)),
    p.financial.length ? h('section', {}, h('h2', {}, '収益・規模の主張'), h('div', { class: 'notice' }, '実績値・推定値・自己申告・未確認を区別しています。自己申告は検証済みの事実ではありません。'), h('ul', { class: 'small' }, p.financial.map((f) => h('li', {}, h('span', { class: 'chip' }, CLAIM_JA[String(f.claim_type)] ?? str(f.claim_type)), ` ${str(f.metric)}: ${str(f.value)} `, f.quote ? h('q', {}, String(f.quote)) : null, ' — ', ext(f.source_url, '出典'))))) : null,
    p.licenses.length ? h('section', {}, h('h2', {}, '権利情報（ライセンス一次判定）'), ...p.licenses.map((l) => h('div', { class: 'card small' }, h('p', {}, h('span', { class: 'chip' }, str(l.detected_spdx)), ' ', h('span', { class: 'chip' }, `区分: ${str(l.license_category)}`), ' ', h('span', { class: 'chip' }, `商用: ${str(l.commercial_use)}`)), h('pre', {}, str(l.scope_note)), l.license_text ? h('details', {}, h('summary', {}, 'LICENSE全文'), h('pre', {}, String(l.license_text))) : h('p', { class: 'muted' }, 'LICENSE全文: 未取得')))) : null,
    h('section', {}, h('h2', {}, 'セキュリティ'), p.security.length ? h('ul', { class: 'small' }, p.security.map((s) => h('li', {}, h('span', { class: `chip ${s.fixed ? 'good' : 'bad'}` }, `${str(s.severity)}${s.fixed ? '・修正済' : '・未修正'}`), ` ${str(s.advisory_id)} ${str(s.summary)} `, ext(s.url, '詳細')))) : h('p', { class: 'small muted' }, a.asset_type === 'repository' ? '既知のアドバイザリなし、または未照会（未照会の場合はゲートが「未確認」）' : '対象外/未監査')),
    detail.length ? h('section', {}, h('h2', {}, '技術・事業情報'), h('div', { class: 'card table-wrap' }, h('table', {}, h('tbody', {}, detail.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, /^https?:\/\//.test(String(v)) ? ext(v) : String(v).startsWith('[') || String(v).startsWith('{') ? h('pre', { style: 'max-height:200px' }, String(v)) : String(v)))))))) : null,
    p.reviews.length ? h('section', {}, h('h2', {}, 'エージェント評価（rules:v1）'), h('p', { class: 'small muted' }, '同一基盤の規則による役割分担であり、独立した外部専門家の監査ではありません。'), h('ul', { class: 'list' }, p.reviews.map((r) => h('li', { class: 'card small' }, h('b', {}, str(r.role)), ' ', h('span', { class: `chip ${r.stance === 'support' ? 'good' : r.stance === 'oppose' ? 'bad' : 'warn'}` }, str(r.stance)), h('div', {}, str(r.summary)), h('div', { class: 'muted' }, `根拠ID: ${parseArr(r.evidence_ids).join(', ') || 'なし'}`))))) : null,
    p.plans.length ? h('section', {}, h('h2', {}, '取得計画'), ...p.plans.map((pl) => h('pre', {}, `段階: ${pl.stage} / ルート: ${pl.route}\n費用: ${pl.costs}\nシナリオ: ${pl.scenarios}\nリスク: ${pl.risks}`))) : null,
    h('section', {}, h('h2', {}, '評価履歴'), h('ul', { class: 'small' }, p.evaluations.map((x) => h('li', {}, `${str(x.evaluated_at).slice(0, 16)} ・ ${x.score ?? '保留'} ・ ${BAND_JA[String(x.band)] ?? x.band} ・ ${EC_JA[String(x.evidence_confidence)] ?? ''} ・ ${str(x.evaluator)}`)))),
    p.history.length ? h('section', {}, h('h2', {}, '変更履歴'), h('ul', { class: 'small' }, p.history.map((x) => { const d = JSON.parse(String(x.raw_json)) as { kind: string; from: string | null; to: string | null }; return h('li', {}, `${str(x.captured_at).slice(0, 16)} ${d.kind}: ${d.from ?? '—'} → ${d.to ?? '—'}`); }))) : null,
  );
}

// ---------------------------------------------------------------- router
async function route() {
  const path = location.pathname === '/' ? '/dashboard' : location.pathname.replace(/\/$/, '');
  document.querySelectorAll<HTMLAnchorElement>('.tabbar a').forEach((a) => (a.getAttribute('href') === path ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  render(h('p', { class: 'muted pad' }, '読み込み中…'));
  try {
    const am = /^\/asset\/(ATL-[A-Z]{3}-[0-9A-F]{10})$/.exec(path);
    if (am) await passportPage(am[1]!);
    else if (ROUTES[path]) await ROUTES[path]!();
    else render(h('h1', {}, 'ページが見つかりません'), link('/dashboard', '全体状況へ'));
    const title = main.querySelector('h1')?.textContent;
    document.title = title ? `${title} | ATLAS` : 'WEB OPPORTUNITY ATLAS';
  } catch (e) {
    render(h('h1', {}, '読み込みに失敗しました'), h('p', { class: 'notice', role: 'alert' }, String(e instanceof Error ? e.message : e)), h('button', { type: 'button', onclick: route }, '再試行'));
  }
  renderCompareBar();
}

document.addEventListener('click', (ev) => {
  const a = (ev.target as Element).closest?.('a[data-link]') as HTMLAnchorElement | null;
  if (!a || ev.metaKey || ev.ctrlKey || a.target) return;
  ev.preventDefault();
  if (a.pathname + a.search !== location.pathname + location.search) history.pushState(null, '', a.pathname + a.search);
  window.scrollTo(0, 0);
  route().then(() => main.focus({ preventScroll: true }));
});
window.addEventListener('popstate', route);

const THEME_KEY = 'atlas.theme';
const applyTheme = (t: string | null) => (t ? document.documentElement.setAttribute('data-theme', t) : document.documentElement.removeAttribute('data-theme'));
applyTheme(localStorage.getItem(THEME_KEY));
document.getElementById('theme')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
});

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
route();
