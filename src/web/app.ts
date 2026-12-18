import { RIGHT_KIND_JA, RIGHT_STATUS_JA, USE_MODE_JA } from '../core/rights.ts';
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
  labelStackTables(tmp);
  main.replaceChildren(...Array.from(tmp.childNodes));
}
/** table.stack becomes one card per row on phones (CSS); each cell carries its column name for that layout. */
function labelStackTables(root: ParentNode) {
  root.querySelectorAll('table.stack').forEach((t) => {
    const heads = Array.from(t.querySelectorAll('thead th')).map((th) => th.textContent ?? '');
    t.querySelectorAll('tbody tr').forEach((tr) => Array.from(tr.children).forEach((td, i) => td.setAttribute('data-label', heads[i] ?? '')));
  });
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
/**
 * In-page two-step confirmation, replacing window.confirm(): native confirm dialogs are
 * auto-cancelled by some embedded browsers, which left actions behind them (e.g. the manual
 * run dispatch) unreachable there. The first click arms the button and swaps its label; a
 * second click within a few seconds runs the action, otherwise the button resets.
 */
function twoStep(el: HTMLElement, armedLabel: string, action: () => void | Promise<void>): void {
  if (el.dataset.armed) { delete el.dataset.armed; void action(); return; }
  el.dataset.armed = '1';
  const original = el.textContent;
  el.textContent = armedLabel;
  setTimeout(() => {
    if (el.isConnected && el.dataset.armed) { delete el.dataset.armed; el.textContent = original; }
  }, 6000);
}

// ---------------------------------------------------------------- API
/** Cloudflare Access session expired: the API answers with a redirect to the login page (or 401/403). */
class AuthExpiredError extends Error {}
class OfflineError extends Error {}

async function api<T = Row>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    // redirect:'manual' -> an Access login redirect shows up as an opaque redirect instead of a CORS failure
    r = await fetch(path, body === undefined ? { headers: { accept: 'application/json' }, redirect: 'manual' } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-atlas-csrf': '1' }, body: JSON.stringify(body), redirect: 'manual' });
  } catch (e) {
    throw navigator.onLine ? e : new OfflineError('オフラインです');
  }
  if (r.type === 'opaqueredirect' || r.status === 0) throw new AuthExpiredError('ログインの有効期限が切れました');
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if ((r.status === 401 || r.status === 403) && data.error !== 'csrf') throw new AuthExpiredError('ログインの有効期限が切れました');
  if (!r.ok) throw new Error(data.message ?? data.error ?? `HTTP ${r.status}`);
  return data;
}

// ---------------------------------------------------------------- PWA: banner, badge, last visit
const bannerEl = document.getElementById('banner') as HTMLElement | null;
function banner(msg: string | null, action?: { label: string; run: () => void }, warn = false) {
  if (!bannerEl) return;
  if (!msg) { bannerEl.hidden = true; bannerEl.replaceChildren(); return; }
  bannerEl.className = `banner${warn ? ' warn' : ''}`;
  bannerEl.replaceChildren(h('span', {}, msg), action ? h('button', { type: 'button', class: 'primary', onclick: action.run }, action.label) : '');
  bannerEl.hidden = false;
}
const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
/** app icon badge = approvals waiting for the owner (supported on installed PWAs, incl. iOS 16.4+) */
function setBadge(n: number) {
  if (n > 0) nav.setAppBadge?.(n).catch(() => {});
  else nav.clearAppBadge?.().catch(() => {});
}
const VISIT_KEY = 'atlas.lastVisit';
/** previous visit time, read once per page load (so the "new since" figure is stable while browsing) */
const previousVisit = (() => {
  const v = localStorage.getItem(VISIT_KEY);
  return v && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v : null;
})();
localStorage.setItem(VISIT_KEY, new Date().toISOString());

// ---------------------------------------------------------------- labels
const TYPE_JA: Record<string, string> = { website: 'Webサイト', business: '事業事例', repository: 'リポジトリ', domain: 'ドメイン', dataset: 'データ/API', acquisition: '取得・譲渡候補' };
const BAND_JA: Record<string, string> = { top: '最優先調査', focus: '重点調査', candidate: '検討候補', watch: '経過観察', low: '低優先度', held: '評価保留' };
const EC_JA: Record<string, string> = { high: '証拠:高', medium: '証拠:中', low: '証拠:低', insufficient: '証拠不足' };
const GATE_JA: Record<string, string> = { pass: 'ゲート通過', fail: 'ゲート不通過', unknown: 'ゲート未確認', 'n/a': '対象外' };
const STATE_JA: Record<string, string> = {
  reference: '参考事例', case_study: '事業事例', for_sale: '売却中', shut_down: 'サービス終了', shutting_down: '終了予定', seeking_maintainer: '引き継ぎ先募集', active: '運営中', unknown: '不明', unverified: '未確認',
  allowed: '商用可', allowed_with_conditions: '条件付きで商用可', prohibited: '商用不可', unclear: '商用可否不明',
};
const STATUS_JA: Record<string, string> = { DISCOVERED: '発見', VERIFIED: '検証済み', EVALUATED: '評価済み', SHORTLISTED: '候補入り', ON_HOLD: '保留', REJECTED: '却下' };
const APPROVAL_JA: Record<string, string> = { none: 'なし', pending: '承認待ち', approved: '承認済み', rejected: '却下', executed: '実行済み' };
const stateJa = (v: unknown) => OSS_JA[String(v)] ?? STATE_JA[String(v)] ?? str(v);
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
  document.body.classList.toggle('has-compare-bar', !!ids.length && location.pathname !== '/compare');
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
    r.revival != null ? h('span', { class: 'chip good', title: '休眠・アーカイブ済みOSS向けの再生スコア（本スコアとは別）' }, `再生 ${r.revival}`) : r.revival_excluded ? h('span', { class: 'chip bad', title: String(r.revival_excluded) }, '再生不可') : null,
    r.stars != null ? h('span', { class: 'chip' }, `★${Number(r.stars).toLocaleString()}`) : null,
    r.license_spdx ? h('span', { class: 'chip' }, String(r.license_spdx)) : null,
    r.favorite ? h('span', { class: 'chip good' }, '保存済み') : null,
    r.status && !['DISCOVERED', 'EVALUATED'].includes(String(r.status)) ? h('span', { class: 'chip' }, STATUS_JA[String(r.status)] ?? String(r.status)) : null,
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
interface ListCfg { title: string; lead: string; type?: string; preset?: Record<string, string>; states?: string[]; sorts?: Array<[string, string]>; defaultSort?: string }
async function listPage(cfg: ListCfg) {
  const params = new URLSearchParams(location.search);
  const q = h('input', { type: 'search', placeholder: '名前・概要・URLで検索', 'aria-label': '検索', value: params.get('q') ?? '' }) as HTMLInputElement;
  const sort = h('select', { 'aria-label': '並び替え' }, ...[...(cfg.sorts ?? []), ['score', 'スコア順'], ['measured', '実測点順'], ['recent', '新着順'], ['name', '名前順'], ...(cfg.type === 'repository' ? [['stars', 'スター順']] : [])].map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const band = h('select', { 'aria-label': '評価区分' }, h('option', { value: '' }, '全区分'), ...Object.entries(BAND_JA).map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
  const gate = h('select', { 'aria-label': 'ハードゲート' }, h('option', { value: '' }, '全ゲート'), h('option', { value: 'pass' }, '通過'), h('option', { value: 'unknown' }, '未確認あり'), h('option', { value: 'fail' }, '不通過')) as HTMLSelectElement;
  const state = cfg.states ? (h('select', { 'aria-label': '状態' }, h('option', { value: '' }, '全状態'), ...cfg.states.map((s) => h('option', { value: s }, OSS_JA[s] ?? s))) as HTMLSelectElement) : null;
  const fav = h('button', { type: 'button', 'aria-pressed': 'false' }, '★ 保存のみ');
  sort.value = params.get('sort') ?? cfg.defaultSort ?? 'score';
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
const fmtTime = (v: unknown) => {
  if (typeof v !== 'string' || !v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const ago = (v: unknown) => {
  if (typeof v !== 'string') return '';
  const h = Math.round((Date.now() - Date.parse(v)) / 3600_000);
  return Number.isFinite(h) ? (h < 1 ? '（1時間以内）' : h < 48 ? `（${h}時間前）` : `（${Math.round(h / 24)}日前）`) : '';
};

interface AutomationStatus { schedule: { label: string; nextRunAt: string }; lastRunAt: string | null; stale: boolean; staleHours: number; latestEvaluationAt: string | null; latestReport: Row | null; killSwitch: string; sources: Row[]; deepDives: Row[]; dispatch: { configured: boolean; repo: string; workflow: string; lastDispatchedAt: string | null; cooldownUntil: string | null } }

function automationCard(a: AutomationStatus) {
  const queued = a.deepDives.filter((d) => d.status === 'queued').length;
  const failing = a.sources.filter((x) => x.status === 'failed').length;
  return link('/automation', h('div', { class: 'card' },
    h('dl', { class: 'kv' },
      h('dt', {}, '最終実行'), h('dd', {}, a.lastRunAt ? `${fmtTime(a.lastRunAt)} ${ago(a.lastRunAt)}` : '記録なし', a.stale ? h('span', { class: 'chip bad' }, ` ${a.staleHours}時間以上未実行`) : ''),
      h('dt', {}, '次回予定'), h('dd', {}, a.killSwitch === 'on' ? '停止スイッチ有効（実行されても即停止）' : [fmtTime(a.schedule.nextRunAt), ' ', h('span', { class: 'nowrap' }, `（${a.schedule.label.replace('（日本時間）', '・日本時間')}）`)]),
      h('dt', {}, '優先再調査'), h('dd', {}, queued ? `${queued}件 待機中` : '待機なし'),
      h('dt', {}, '取得元'), h('dd', {}, failing ? h('span', { class: 'chip warn' }, `${failing}件 失敗`) : h('span', { class: 'chip good' }, '直近は失敗なし'))),
  ));
}

async function dashboard() {
  const [s, auto] = await Promise.all([
    api<{ counts: Row[]; bands: Row[]; gates: Row[]; ossClasses: Row[]; runs: Row[]; pendingApprovals: number; latestReport: Row | null; killSwitch: string; top: Row[]; newSince: { since: string; total: number; notable: number } | null; applied?: { improvements: Row[]; ventures: number; rights: Row[] }; treasure?: { candidates: Row[]; rightsQueue: Row[]; counts: Row[] }; siteTreasure?: { candidates: Row[]; targets: number; eligible: number } }>(`/api/summary${previousVisit ? `?since=${encodeURIComponent(previousVisit)}` : ''}`),
    api<AutomationStatus>('/api/automation').catch(() => null),
  ]);
  setBadge(s.pendingApprovals);
  const count = (t: string) => Number(s.counts.find((c) => c.asset_type === t)?.n ?? 0);
  const band = (b: string) => Number(s.bands.find((c) => c.band === b)?.n ?? 0);
  // A案 (conclusion first): the top of the page answers "what should I look at today?" before any
  // aggregate numbers. Counts, bands and the main-score ranking live in folded sections below.
  const cands = s.treasure?.candidates ?? [];
  const first = cands[0];
  const firstT = first ? JSON.parse(String(first.treasure)) as Row : null;
  const statusBits: string[] = [];
  if (auto?.lastRunAt) statusBits.push(`最終実行 ${fmtTime(auto.lastRunAt)}${ago(auto.lastRunAt)}`);
  if (s.latestReport) statusBits.push(`最新レポート ${str(s.latestReport.period)}`);
  if (auto?.latestEvaluationAt) statusBits.push(`最新評価 ${fmtTime(auto.latestEvaluationAt)}`);
  const siteCands = s.siteTreasure?.candidates ?? [];
  const firstSite = siteCands[0];
  const conclusionCard = h('div', { class: 'card' },
    h('p', { class: 'small muted', style: 'margin:0' }, '今日の結論'),
    cands.length && first && firstT
      ? h('p', { style: 'margin:4px 0' }, '今日のお宝 候補 ', h('b', {}, `${cands.length}件`), ' ／ まず見るのは ', link(`/asset/${first.id}`, h('b', {}, str(first.name))), `（お宝 ${str(firstT.score)}点）`)
      : h('p', { style: 'margin:4px 0' }, h('b', {}, '今日の候補は0件です'), '。基準を満たす候補がありません（水増ししません）。'),
    siteCands.length && firstSite
      ? h('p', { style: 'margin:4px 0' }, '休眠サイトのお宝 候補 ', h('b', {}, `${siteCands.length}件`), ' ／ まず見るのは ', link(`/asset/${firstSite.id}`, h('b', {}, str(firstSite.name))), `（優先度 ${str(firstSite.priority)}）`)
      : h('p', { style: 'margin:4px 0' }, '休眠サイトのお宝 候補 ', h('b', {}, '0件'), '（基準を満たす候補なし）'),
    statusBits.length ? h('p', { class: 'small muted', style: 'margin:0' }, statusBits.join(' ・ ')) : null);
  const treasureCard = (x: Row) => {
    const t = JSON.parse(String(x.treasure)) as Row;
    const rs = t.research as unknown as { verdict: string; verdictReason: string; routes: Array<{ method: string; cost: string; approval: string }>; uses: Array<{ target: string; how: string }>; unknowns: string[] } | null;
    const dl = (rows: Array<[string, string]>) => h('dl', { class: 'small' }, ...rows.flatMap(([k, v]) => [h('dt', { style: 'font-weight:600;margin-top:6px' }, k), h('dd', { style: 'margin:0' }, str(v))]));
    return h('div', { class: 'card' },
      link(`/asset/${x.id}`, h('span', { class: 'title' }, `${str(x.name)}（お宝 ${str(t.score)}点・★${Number(x.stars ?? 0).toLocaleString()}）`)),
      h('div', { class: 'chips', style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px' },
        rs ? h('span', { class: `chip ${rs.verdict === '使える' ? 'good' : 'warn'}` }, rs.verdict) : null,
        x.oss_class ? h('span', { class: 'chip' }, OSS_JA[str(x.oss_class)] ?? str(x.oss_class)) : null),
      dl([['根拠', str(t.reason)], ['次の一手', str(t.nextStep)]]),
      h('details', {}, h('summary', {}, '調査シートと詳細'),
        dl([['権利', str(t.rights)], ['入口', str(t.entrance)], ['収益導線', str(t.revenueEvidence)], ['適合先', str(t.fit)], ['やめる条件', str(t.killCondition)], ['未計測', (t.unmeasured as string[]).join(' / ')],
          ...(rs ? [['調査シート判定', `${rs.verdict} — ${rs.verdictReason}`], ['取得ルート', rs.routes.map((r) => `${r.method}（費用: ${r.cost}／承認: ${r.approval}）`).join(' ／ ')], ['活用方法', rs.uses.map((u) => `${u.target}: ${u.how}`).join(' ／ ')], ['未確認', rs.unknowns.join(' / ')]] as Array<[string, string]> : [])])));
  };
  // site-treasure:v1 — a stopped site whose recorded demand remains. The sheet (site-treasure-research:v1)
  // is generated server-side from stored facts; the priority is an ordering key from labelled evidence
  // parts, not a success probability.
  type SiteSheet = { verdict: string; verdictReason: string; stateCheck: Array<{ label: string; value: string }>; demandEvidence: string[]; routes: Array<{ method: string; steps: string; cost: string; rightsDuty: string; approval: string }>; uses: Array<{ target: string; how: string; entrance: string; validation: string; killCondition: string }>; monetization: string; unknowns: string[]; evidence: Array<{ label: string; url: string }> };
  const siteTreasureCard = (x: Row) => {
    const sh = JSON.parse(String(x.sheet)) as SiteSheet;
    const dl = (rows: Array<[string, string]>) => h('dl', { class: 'small' }, ...rows.flatMap(([k, v]) => [h('dt', { style: 'font-weight:600;margin-top:6px' }, k), h('dd', { style: 'margin:0' }, str(v))]));
    return h('div', { class: 'card' },
      link(`/asset/${x.id}`, h('span', { class: 'title' }, `${str(x.name)}（優先度 ${str(x.priority)}）`)),
      h('div', { class: 'chips', style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:6px' },
        h('span', { class: `chip ${sh.verdict === '作り直せる' ? 'good' : sh.verdict === 'ドメイン取得を検討' || sh.verdict === '譲渡のみ意味がある' ? 'warn' : ''}` }, sh.verdict),
        h('span', { class: 'chip' }, x.origin === 'rebirth_seed' ? 'サイト再生' : '休眠サイト')),
      dl([['根拠', str(x.reason)], ['次の一手', sh.routes[0]?.method ?? '—']]),
      h('details', {}, h('summary', {}, '調査シートと詳細'),
        dl([
          ['判定', `${sh.verdict} — ${sh.verdictReason}`],
          ...sh.stateCheck.map((c) => [`状態確認: ${c.label}`, c.value] as [string, string]),
          ['需要の証拠', sh.demandEvidence.join(' ／ ')],
          ['取得ルート', sh.routes.map((r) => `${r.method}（手順: ${r.steps}／費用: ${r.cost}／権利: ${r.rightsDuty}／承認: ${r.approval}）`).join(' ／ ')],
          ['活用方法', sh.uses.map((u) => `${u.target}: ${u.how}（入口: ${u.entrance}／最小検証: ${u.validation}／やめる条件: ${u.killCondition}）`).join(' ／ ')],
          ['収益化', sh.monetization],
          ['未確認', sh.unknowns.join(' / ')],
          ...(sh.evidence.length ? [['根拠リンク', sh.evidence.map((e) => `${e.label}: ${e.url}`).join(' ／ ')]] as Array<[string, string]> : []),
        ])));
  };
  render(
    h('h1', {}, '全体状況'),
    h('p', { class: 'lead' }, 'スコアは優先順位付けの補助であり、成功確率ではありません。証拠信頼度とハードゲートを必ず併せて確認してください。'),
    s.killSwitch === 'on' ? h('div', { class: 'notice', role: 'alert' }, '停止スイッチが有効です。自動収集は停止しています（設定から解除）。') : null,
    conclusionCard,
    s.newSince ? h('div', { class: 'card' }, h('p', { style: 'margin:0' }, `前回の表示（${fmtTime(s.newSince.since)}）以降の新規発見: `, h('b', {}, `${s.newSince.total}件`), '（うち経過観察以上 ', h('b', {}, `${s.newSince.notable}件`), '） ',
      s.newSince.total ? link(`/new?since=${encodeURIComponent(s.newSince.since)}`, '一覧を見る') : '')) : null,

    h('h2', {}, '今日見る価値があるお宝（最大3件）'),
    h('p', { class: 'small muted' }, '活動が止まっているのに需要の実測が残るものだけ（treasure:v2）。過去の注目は実績として数え、権利未確認と需要未計測は上位に入れません。収益の証拠は未計測です。各候補に調査シート（使えるか・取得ルート・活用方法・未確認）を付けます。'),
    cands.length ? h('div', {}, cands.map(treasureCard))
      : h('p', { class: 'card' }, '今日は0件です。基準を満たす候補がありません（水増ししません）。'),
    s.treasure?.rightsQueue.length ? h('p', { class: 'small muted' }, '権利確認の順番（上位候補ではない）: ', s.treasure.rightsQueue.map((x) => str(x.name)).join(' → ')) : null,
    h('h2', {}, '休眠サイトのお宝（最大3件）'),
    h('p', { class: 'small muted' }, `過去に需要があったのに供給が止まったサイト（site-treasure:v1）。対象は調査済みの種データ ${s.siteTreasure?.targets ?? 0}件で、需要の証拠が記録に残るものだけを候補にします。主軸は「テーマを拾って作り直す」こと。旧サイトの文章・画像・名称は使いません。ドメイン取得と譲渡は例外で、承認制です。各候補に調査シート（状態確認・需要の証拠・取得ルート・活用方法・未確認）を付けます。`),
    siteCands.length ? h('div', {}, siteCands.map(siteTreasureCard))
      : h('p', { class: 'card' }, '今日は0件です。基準を満たす候補がありません（水増ししません）。'),
    s.applied ? h('h2', {}, '活用の成果') : null,
    s.applied ? h('div', { class: 'grid' },
      ...s.applied.improvements.map((x) => link('/evolution', h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(x.n)), h('div', { class: 'l' }, `${String(x.project_id).toUpperCase()} 改善提案`)))),
      link('/businesses', h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(s.applied.ventures)), h('div', { class: 'l' }, '新規事業候補')))) : null,
    s.applied?.rights.length ? h('p', { class: 'small muted' }, '権利台帳: ', s.applied.rights.map((r) => `${RIGHT_STATUS_JA[r.status as keyof typeof RIGHT_STATUS_JA] ?? str(r.status)} ${String(r.n)}`).join(' / ')) : null,
    auto ? h('h2', {}, '自動化') : null,
    auto ? automationCard(auto) : null,
    h('details', {}, h('summary', {}, '数字の内訳（収集件数・評価区分・OSS分類・直近の収集）'),
      h('div', { class: 'grid' },
        ...[['repository', 'リポジトリ', '/repositories'], ['website', 'Webサイト', '/websites'], ['dataset', 'データ/API', '/datasets'], ['business', '事業事例', '/businesses'], ['acquisition', '譲渡候補（低優先）', '/acquisitions'], ['domain', 'ドメイン（低優先）', '/domains']].map(([t, l, href]) => link(href!, h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(count(t!))), h('div', { class: 'l' }, l)))),
        link('/approvals', h('div', { class: 'card stat' }, h('div', { class: 'n' }, String(s.pendingApprovals)), h('div', { class: 'l' }, '承認待ち'))),
      ),
      h('h3', {}, '評価区分'),
      h('div', { class: 'card' }, h('div', { class: 'chips', style: 'display:flex;flex-wrap:wrap;gap:6px' }, ...['top', 'focus', 'candidate', 'watch', 'low', 'held'].map((b) => h('span', { class: 'chip' }, `${BAND_JA[b]} ${band(b)}`))),
        h('p', { class: 'small muted' }, 'ゲート: ', s.gates.map((g) => `${GATE_JA[String(g.gate_status)] ?? g.gate_status} ${g.n}`).join(' / '))),
      h('h3', {}, 'OSS分類'), h('div', { class: 'card' }, h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px' }, s.ossClasses.map((c) => link(`/repositories?state=${c.oss_class}`, h('span', { class: 'chip' }, `${OSS_JA[String(c.oss_class)] ?? c.oss_class} ${c.n}`))))),
      h('h3', {}, '直近の収集'),
      h('div', { class: 'card table-wrap' }, h('table', { class: 'stack' }, h('thead', {}, h('tr', {}, ['情報源', '開始', '状態', 'リクエスト', '取得', '新規'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, s.runs.map((r) => h('tr', {}, h('td', {}, str(r.source_id)), h('td', {}, fmtTime(r.started_at)), h('td', {}, h('span', { class: `chip ${r.status === 'ok' ? 'good' : r.status === 'failed' ? 'bad' : 'warn'}` }, str(r.status))), h('td', {}, str(r.requests)), h('td', {}, str(r.items_fetched)), h('td', {}, str(r.items_new)))))))),
    h('details', {}, h('summary', {}, '本スコア上位（本スコア順・お宝とは別）'),
      h('p', { class: 'small muted' }, 'こちらは本スコア順の参考一覧です。有名どころを含み、お宝（treasure:v2）の候補とは別物です。'),
      h('ul', { class: 'list' }, s.top.map(assetItem))),
    s.latestReport ? h('p', {}, link('/reports', `最新レポート: ${s.latestReport.period}`)) : null,
  );
}

const ROUTES: Record<string, () => Promise<void>> = {
  '/dashboard': dashboard,
  '/radar': () => listPage({ title: '世界の注目事業', lead: '技術スカウト（新興リポジトリ）とWebサービスを横断表示。', preset: { tag: 'technology_scout' }, type: 'repository' }),
  '/websites': () => listPage({ title: '優良Webサイト', lead: '参考事例。模倣ではなく差別化要素を抽出するための調査対象です。', type: 'website' }),
  '/businesses': businessesPage,
  '/acquisitions': () => listPage({ title: 'サイト買収・事業譲渡候補', lead: '取得ルート A:正式譲渡 B:無償継承交渉 C:ドメインのみ D:独自再構築 E:対象外。外部連絡・購入は承認ゲート対象です。', type: 'acquisition' }),
  '/domains': () => listPage({ title: '中古・期限切れドメイン', lead: 'ドメインを取得しても旧サイトの著作権は移転しません。登録状態・運営履歴・権利の判定は「ドメイン再生（DOMAIN REBIRTH）」ページで確認できます。', type: 'domain' }),
  '/repositories': () => listPage({ title: '有望なGitHubリポジトリ', lead: 'GitHub公式APIで取得。スター数だけで評価していません。', type: 'repository', states: Object.keys(OSS_JA) }),
  '/oss-rebirth': () => listPage({ title: '休眠OSS再生候補', lead: 'アーカイブ済み・6か月以上活動のない・メンテナー募集中のリポジトリを「再生スコア」順に表示します。本スコアは現在の需要を重視するため休眠OSSは低くなります。再生スコアは過去の利用実績・取り残された利用者・Fork可否・引き継ぎやすさで別に評価した推定値です。Forkは開発継続の手段であり、正式譲渡とは異なります。', type: 'repository', preset: { revival: '1' }, states: Object.keys(OSS_JA), sorts: [['revival', '再生スコア順']], defaultSort: 'revival' }),
  '/domain-rebirth': domainRebirthPage,
  '/site-rebirth': siteRebirthPage,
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
  '/automation': automationPage,
  '/candidates': () => listPage({ title: '検討候補以上', lead: '評価区分が「検討候補」以上の資産。スコアは成功確率ではありません。ゲートと証拠信頼度を併せて確認してください。', preset: { band: 'top,focus,candidate' } }),
  '/new': () => {
    const since = new URLSearchParams(location.search).get('since') ?? '';
    return listPage({ title: '新規発見', lead: `${fmtTime(since)} 以降に初めて見つかった資産（新着順）。`, preset: { since, sort: 'recent' } });
  },
};

// ---------------------------------------------------------------- push notifications
const b64ToBytes = (s: string) => {
  const t = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(t, (c) => c.charCodeAt(0));
};
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what}が${Math.round(ms / 1000)}秒以内に終わりませんでした`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
function waitActive(r: ServiceWorkerRegistration): Promise<void> {
  if (r.active) return Promise.resolve();
  const w = r.installing ?? r.waiting;
  return new Promise((resolve, reject) => {
    if (!w) { reject(new Error('インストール中の Service Worker がありません')); return; }
    w.addEventListener('statechange', () => { if (w.state === 'activated') resolve(); else if (w.state === 'redundant') reject(new Error('インストールに失敗しました')); });
  });
}
function swDiagnostics(r: ServiceWorkerRegistration | undefined): string {
  const st = (w: ServiceWorker | null | undefined) => (w ? w.state : 'なし');
  return `診断: 登録=${r ? 'あり' : 'なし'} / 有効=${st(r?.active)} / インストール中=${st(r?.installing)} / 待機中=${st(r?.waiting)} / 制御中=${navigator.serviceWorker.controller ? 'あり' : 'なし'} / 通知の許可=${'Notification' in window ? Notification.permission : '非対応'}`;
}

async function notificationSection(): Promise<HTMLElement> {
  const box = h('section', { class: 'card', 'aria-live': 'polite' });
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const isIos = /iPhone|iPad/.test(navigator.userAgent);
  if (!supported || (isIos && !standalone)) {
    box.append(h('p', { class: 'small', style: 'margin:0' }, isIos ? 'iPhone では、ホーム画面に追加したアプリ（iOS 16.4 以降）から通知を設定できます。' : 'このブラウザは Web Push 通知に対応していません。'));
    return box;
  }
  const info = await api<{ publicKey: string; devices: Array<{ id: number; label: string | null; created_at: string; last_success_at: string | null; last_error: string | null; endpoint_host: string }> }>('/api/push');
  // never wait forever: a service worker that failed to install leaves `ready` pending indefinitely
  const reg = await withTimeout(navigator.serviceWorker.getRegistration('/'), 5000, 'Service Worker の確認').catch(() => undefined);
  if (!reg?.active) {
    box.append(
      h('p', { style: 'margin-top:0' }, '通知を使うための Service Worker が有効になっていません。'),
      h('p', { class: 'small muted' }, swDiagnostics(reg)),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: async () => {
        try {
          const r = await withTimeout(navigator.serviceWorker.register('/sw.js'), 10_000, '登録');
          await withTimeout(waitActive(r), 15_000, '有効化');
          await refresh();
        } catch (e) { toast(`Service Worker を有効にできませんでした: ${String(e instanceof Error ? e.message : e)}`); await refresh(); }
      } }, '再試行')),
    );
    return box;
  }
  const current = await withTimeout(reg.pushManager.getSubscription(), 5000, '通知の登録状態の確認').catch(() => null);
  const refresh = async () => box.replaceWith(await notificationSection());
  const enable = async () => {
    try {
      const perm = await Notification.requestPermission(); // first await: must run inside the tap (iOS)
      if (perm !== 'granted') { toast('通知が許可されませんでした（端末の設定 → 通知 から変更できます）'); return; }
      const old = await withTimeout(reg.pushManager.getSubscription(), 5000, '登録状態の確認').catch(() => null);
      if (old) await old.unsubscribe();
      const sub = await withTimeout(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(info.publicKey) }), 20_000, '通知の登録');
      await api('/api/push/subscribe', sub.toJSON());
      toast('この端末で通知を受け取ります');
      await refresh();
    } catch (e) { toast(`通知を有効にできませんでした: ${String(e instanceof Error ? e.message : e)}`); }
  };
  const disable = async () => {
    try {
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      toast('この端末の通知を止めました');
      await refresh();
    } catch (e) { toast(String(e instanceof Error ? e.message : e)); }
  };
  const test = async () => {
    try {
      const r = await api<{ sent: number; failed: number; removed: number; errors: string[] }>('/api/push/test', {});
      toast(r.sent ? `テスト通知を${r.sent}台に送りました` : `送信できませんでした${r.errors[0] ? `: ${r.errors[0]}` : ''}`);
      await refresh();
    } catch (e) { toast(String(e instanceof Error ? e.message : e)); }
  };
  const on = !!current && Notification.permission === 'granted';
  box.append(
    h('p', { style: 'margin-top:0' }, '毎朝の実行後（7時前後）に、検討候補・新たな上位入り・承認待ち・取得失敗の件数を通知します。件数はすべて実測値です。'),
    h('p', { class: 'small' }, h('span', { class: `chip ${on ? 'good' : 'warn'}` }, on ? 'この端末: 通知オン' : Notification.permission === 'denied' ? 'この端末: 通知が拒否されています（端末の設定で許可）' : 'この端末: 通知オフ')),
    h('div', { class: 'actions' }, on ? h('button', { type: 'button', onclick: disable }, '通知を止める') : h('button', { type: 'button', class: 'primary', onclick: enable, disabled: Notification.permission === 'denied' }, '通知を有効にする'),
      info.devices.length ? h('button', { type: 'button', onclick: test }, 'テスト通知を送る') : null),
    info.devices.length ? h('ul', { class: 'small', style: 'margin:10px 0 0;padding-left:18px' }, info.devices.map((d) => h('li', {}, `${d.label ?? '端末'}（${d.endpoint_host}）登録 ${fmtTime(d.created_at)}`, d.last_success_at ? ` ・ 最終送信 ${fmtTime(d.last_success_at)}` : '', d.last_error ? h('span', { class: 'chip warn' }, ` 直近エラー: ${d.last_error.slice(0, 60)}`) : ''))) : h('p', { class: 'small muted', style: 'margin:10px 0 0' }, '登録された端末はありません。'),
  );
  return box;
}

async function automationPage() {
  const a = await api<AutomationStatus>('/api/automation');
  const notifyEl = h('div', {}, h('p', { class: 'card small muted' }, '通知設定を確認中…'));
  const runsEl = h('div', { class: 'card small muted' }, '実行履歴を取得中…');
  const runBtn = a.dispatch.configured
    ? h('button', { type: 'button', class: 'primary', disabled: !!a.dispatch.cooldownUntil || a.killSwitch === 'on', onclick: (ev: Event) => {
      twoStep(ev.currentTarget as HTMLElement, '本当に実行しますか？（もう一度クリックで実行）', async () => {
        try { await api('/api/automation/run', {}); toast('実行を依頼しました。数分後に履歴に表示されます'); automationPage(); } catch (e) { toast(String(e instanceof Error ? e.message : e)); }
      });
    } }, '今すぐ実行')
    : null;
  render(
    h('h1', {}, '自動化の状況'),
    h('p', { class: 'lead' }, '日次パイプライン（収集→検証→評価→レポート→ダッシュボード同期）の実行状況です。外部への連絡・購入・投稿などは自動化の対象外で、すべて承認ゲートを通ります。'),
    a.stale ? h('div', { class: 'notice', role: 'alert' }, `最終実行から${a.staleHours}時間以上経過しています。GitHub Actions の実行状況を確認してください。`) : null,
    a.killSwitch === 'on' ? h('div', { class: 'notice', role: 'alert' }, '停止スイッチが有効です。実行されても開始時に停止します。') : null,
    h('section', { class: 'card' }, h('dl', { class: 'kv' },
      h('dt', {}, 'スケジュール'), h('dd', {}, a.schedule.label),
      h('dt', {}, '次回予定'), h('dd', {}, fmtTime(a.schedule.nextRunAt)),
      h('dt', {}, '最終実行'), h('dd', {}, `${fmtTime(a.lastRunAt)} ${ago(a.lastRunAt)}`),
      h('dt', {}, '最終評価'), h('dd', {}, fmtTime(a.latestEvaluationAt)),
      h('dt', {}, '最新レポート'), h('dd', {}, a.latestReport ? link('/reports', `${str(a.latestReport.period)}（${fmtTime(a.latestReport.created_at)}）`) : '—')),
      h('div', { class: 'actions', style: 'margin-top:10px' }, runBtn ?? h('p', { class: 'small muted', style: 'margin:0' }, '「今すぐ実行」は未設定です（Workerシークレット GITHUB_DISPATCH_TOKEN を設定すると使えます。docs/OPERATIONS.md 参照）。'),
        a.dispatch.cooldownUntil ? h('span', { class: 'small muted' }, `次の手動実行は ${fmtTime(a.dispatch.cooldownUntil)} 以降`) : null)),
    h('h2', {}, '通知'), notifyEl,
    h('h2', {}, '直近のワークフロー実行'), runsEl,
    h('h2', {}, '取得元ごとの最新状況'),
    h('div', { class: 'card table-wrap' }, h('table', { class: 'stack' }, h('thead', {}, h('tr', {}, ['取得元', '開始', '状態', '取得', '新規', 'エラー'].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, a.sources.map((r) => h('tr', {}, h('td', {}, str(r.source_id)), h('td', {}, fmtTime(r.started_at)), h('td', {}, h('span', { class: `chip ${r.status === 'ok' ? 'good' : r.status === 'failed' ? 'bad' : 'warn'}` }, str(r.status))), h('td', {}, str(r.items_fetched)), h('td', {}, str(r.items_new)), h('td', { class: 'small wide' }, r.error ? String(r.error).slice(0, 160) : '')))))),
    h('h2', {}, '優先再調査キュー'),
    h('p', { class: 'small muted' }, '資産ページの「優先再調査」で登録。次回の日次実行で最優先に再取得（GitHub / Wayback / RDAP）して再評価します。'),
    a.deepDives.length ? h('ul', { class: 'list' }, a.deepDives.map((d) => h('li', { class: 'card small' },
      h('span', { class: `chip ${d.status === 'ok' ? 'good' : d.status === 'failed' ? 'bad' : 'warn'}` }, DD_JA[String(d.status)] ?? str(d.status)), ' ',
      d.asset_id ? link(`/asset/${String(d.asset_id)}`, str(d.name ?? d.asset_id)) : '—',
      h('div', { class: 'muted' }, `依頼 ${fmtTime(d.requested_at)}${d.finished_at ? ` ・ 終了 ${fmtTime(d.finished_at)}` : ''}${d.result || d.error ? ` ・ ${str(d.result ?? d.error)}` : ''}`)))) : h('p', { class: 'card small muted' }, '登録はありません。'),
  );
  notificationSection().then((el) => notifyEl.replaceChildren(el)).catch((e) => notifyEl.replaceChildren(h('p', { class: 'card small muted' }, `通知設定を読み込めませんでした: ${String(e instanceof Error ? e.message : e)}`)));
  api<{ items: Row[]; error?: string }>('/api/automation/runs').then((d) => {
    const RUN_JA: Record<string, string> = { success: '成功', failure: '失敗', cancelled: '取消', skipped: 'スキップ', in_progress: '実行中', queued: '待機中' };
    runsEl.className = 'card';
    runsEl.replaceChildren(d.items.length ? h('ul', { class: 'small runs', style: 'margin:0;padding-left:18px' }, d.items.map((w) => h('li', {}, `${fmtTime(w.created_at)} ・ ${w.event === 'schedule' ? '定時' : w.event === 'workflow_dispatch' ? '手動' : str(w.event)} ・ `,
      h('span', { class: `chip ${w.conclusion === 'success' ? 'good' : w.conclusion === 'failure' ? 'bad' : 'warn'}` }, RUN_JA[String(w.conclusion ?? w.status)] ?? str(w.conclusion ?? w.status)), ' ', ext(w.html_url, 'GitHubで開く')))) : h('span', { class: 'small muted' }, d.error ? `取得できませんでした（${d.error}）` : '履歴なし'));
  }).catch(() => { runsEl.textContent = '取得できませんでした'; });
}

async function businessesPage() {
  const v = await api<Row[]>('/api/ventures');
  const setStatus = (x: Row, status: string, label: string) => h('button', { type: 'button', onclick: async () => {
    try { await api(`/api/ventures/${Number(x.id)}`, { status }); toast(`${label}として記録しました`); businessesPage(); } catch (err) { toast(String(err)); }
  } }, label);
  const checklist = (raw: unknown) => {
    let c: Record<string, { ok: boolean | null; note: string }> = {};
    try { c = raw ? (JSON.parse(String(raw)) as typeof c) : {}; } catch { c = {}; }
    const e = Object.entries(c);
    return e.length ? h('ul', { class: 'small' }, e.map(([k, x]) => h('li', {}, h('span', { class: `chip ${x.ok === true ? 'good' : x.ok === false ? 'bad' : 'warn'}` }, x.ok === true ? '確認済み' : x.ok === false ? '不可' : '未確認'), ` ${k}: ${x.note}`))) : null;
  };
  render(h('h1', {}, '新規事業候補'),
    h('p', { class: 'lead' }, '商用利用できるオープンデータ・OSS と、研究した成功事業モデルを組み合わせた独自事業の案です。根拠資産に紐付いたもののみ表示します。'),
    h('div', { class: 'notice' }, '「下書き（未検証）」は APPLY エンジンが自動で作った叩き台です。需要・価格・競合はまだ検証していません。他社サイトの文章・デザイン・コードは複製せず、事業モデルを研究して独自に設計します。'),
    h('ul', { class: 'list' }, v.length ? v.map((x) => h('li', { class: 'card' },
      h('h3', {}, x.status === 'draft' ? h('span', { class: 'chip warn' }, '下書き（未検証）') : x.status !== 'proposed' ? h('span', { class: `chip ${x.status === 'rejected' ? 'bad' : 'good'}` }, IMP_STATUS_JA[String(x.status)] ?? str(x.status)) : null, ' ', str(x.title)),
      h('p', { class: 'small' }, h('b', {}, '顧客: '), str(x.customer)), h('p', { class: 'small' }, h('b', {}, '課題: '), str(x.problem)), h('p', { class: 'small' }, h('b', {}, '収益: '), str(x.revenue_model)), h('p', { class: 'small' }, h('b', {}, '差別化: '), str(x.differentiation)), h('p', { class: 'small' }, h('b', {}, '需要検証: '), str(x.validation)),
      x.checklist ? h('details', {}, h('summary', {}, '事業化の確認項目'), checklist(x.checklist)) : null,
      x.rights ? h('details', {}, h('summary', {}, '権利（使う資産）'), h('ul', { class: 'small' }, (() => { try { return (JSON.parse(String(x.rights)) as Row[]).map((r) => h('li', {}, link(`/asset/${r.asset}`, str(r.asset)), ` — ${USE_MODE_JA[r.useMode as keyof typeof USE_MODE_JA] ?? str(r.useMode)}${r.license ? `（${String(r.license)}）` : ''}`)); } catch { return []; } })())) : null,
      h('div', { class: 'chips' }, parseArr(x.based_on_assets).map((id) => link(`/asset/${id}`, h('span', { class: 'chip' }, `根拠 ${id}`)))),
      h('div', { class: 'actions', style: 'margin-top:8px' }, setStatus(x, 'approved', '採用'), setStatus(x, 'rejected', '見送り')))) : [h('li', { class: 'card muted' }, '提案なし')]),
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

const IMP_STATUS_JA: Record<string, string> = { proposed: '提案中', approved: '採用', rejected: '見送り', done: '完了', draft: '下書き（未検証）' };
const ledgerClass = (st: unknown) => (st === 'allowed' ? 'good' : st === 'conditional' ? 'warn' : st === 'prohibited' || st === 'unknown' ? 'bad' : '');
function rightsBlock(raw: unknown) {
  let r: { useMode?: string; records?: Row[] } | null = null;
  try { const v = raw ? (JSON.parse(String(raw)) as unknown) : null; r = Array.isArray(v) ? { records: v as Row[] } : (v as typeof r); } catch { r = null; }
  if (!r) return null;
  const records: Row[] = r.records ?? [];
  return h('div', { class: 'card small ledger' },
    r.useMode ? h('p', { style: 'margin:0 0 6px' }, h('b', {}, '利用方法: '), USE_MODE_JA[r.useMode as keyof typeof USE_MODE_JA] ?? str(r.useMode)) : null,
    h('ul', { style: 'margin:0;padding-left:18px' }, records.map((x) => h('li', {}, h('span', { class: `chip ${ledgerClass(x.status)}` }, `${RIGHT_KIND_JA[x.kind as keyof typeof RIGHT_KIND_JA] ?? str(x.kind)}: ${RIGHT_STATUS_JA[x.status as keyof typeof RIGHT_STATUS_JA] ?? str(x.status)}`), x.license ? ` ${String(x.license)}` : '', ` — ${str(x.conditions)}`,
      x.sourceUrl ?? x.source_url ? h('span', { class: 'muted' }, ' （', ext(x.sourceUrl ?? x.source_url, '出典'), `・確認 ${str(x.checkedAt ?? x.checked_at).slice(0, 10) || '未記録'}）`) : null))));
}

async function evolutionPage() {
  const items = await api<Row[]>('/api/improvements');
  const groups = new Map<string, Row[]>();
  items.forEach((i) => groups.set(String(i.project_id), [...(groups.get(String(i.project_id)) ?? []), i]));
  const setStatus = (i: Row, status: string, label: string) => h('button', { type: 'button', onclick: async () => {
    try { await api(`/api/improvements/${Number(i.id)}`, { status }); toast(`${label}として記録しました`); evolutionPage(); } catch (err) { toast(String(err)); }
  } }, label);
  const requestImpl = (i: Row, out: HTMLElement) => h('button', { type: 'button', onclick: async () => {
    try { const r = await api<{ message: string }>(`/api/improvements/${Number(i.id)}`, { action: 'request_implementation' }); out.replaceChildren(h('p', { class: 'notice', role: 'status' }, r.message)); } catch (err) { toast(String(err)); }
  } }, '実装の承認依頼');
  render(h('h1', {}, '既存事業の改善提案'),
    h('p', { class: 'lead' }, '世界の優良Web事業・OSS・オープンデータを研究し、既存事業への具体的な改善案と Claude Code 向け実装プロンプトにしたものです。'),
    h('div', { class: 'notice' }, '「自動提案」は APPLY エンジン（apply:v1）が権利台帳で利用可・条件付き・研究のみと判定した資産だけから毎日作る提案です。権利不明・利用不可の資産は使いません。期待効果は未検証の仮説、「未確認」で始まる課題は対象サイトを直接観測していないものです。採用しても ATLAS はコードを変更しません。既存リポジトリへの実装は承認ゲート「既存事業へのコード反映」の対象です。'),
    items.length ? null : h('p', { class: 'muted' }, '提案はまだありません（日次実行の APPLY ステップで作成されます）'),
    ...[...groups.entries()].map(([pid, list]) => h('section', {}, h('h2', {}, `${pid.toUpperCase()}（${list.length}件）`), ...list.map((i) => {
      const out = h('div', { 'aria-live': 'polite' });
      const auto = i.origin === 'apply:v1';
      return h('details', {},
        h('summary', {}, `P${i.priority} `, h('span', { class: `chip ${auto ? '' : 'warn'}` }, auto ? '自動提案' : '調査'), ' ', i.status !== 'proposed' ? h('span', { class: `chip ${i.status === 'rejected' ? 'bad' : 'good'}` }, IMP_STATUS_JA[String(i.status)] ?? str(i.status)) : null, ' ', str(i.title), i.apply_score != null ? h('span', { class: 'muted' }, ` ・ 適用スコア ${Number(i.apply_score)}`) : null),
        h('dl', { class: 'small' }, ...[['現在の課題', i.current_issue], ['参考にする点', i.competitor_strength], ['導入する機能', i.feature], ['差別化', i.differentiation], ['利用可能なOSS', parseArr(i.oss_candidates).join(', ')], ['必要なデータ', parseArr(i.data_needed).join(', ')], ['難易度', i.difficulty], ['推定費用', i.estimated_cost], ['期待効果', i.expected_effect], ['検証方法', i.validation]].flatMap(([k, v]) => [h('dt', { style: 'font-weight:600;margin-top:6px' }, String(k)), h('dd', { style: 'margin:0' }, str(v))])),
        parseArr(i.source_assets).length ? h('div', { class: 'chips' }, parseArr(i.source_assets).map((id) => link(`/asset/${id}`, h('span', { class: 'chip' }, `根拠 ${id}`)))) : null,
        i.rights ? h('div', {}, h('h3', {}, '権利台帳'), rightsBlock(i.rights)) : null,
        h('h3', {}, 'Claude Code向け実装プロンプト'), copyable(String(i.claude_code_prompt ?? '')),
        h('div', { class: 'actions', style: 'margin:8px 0' }, setStatus(i, 'approved', '採用'), setStatus(i, 'rejected', '見送り'), setStatus(i, 'done', '完了'), i.status !== 'proposed' ? setStatus(i, 'proposed', '提案中に戻す') : null, requestImpl(i, out)),
        out);
    }))));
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
  const decide = (ev: Event, id: unknown, decision: string) => {
    twoStep(ev.currentTarget as HTMLElement, decision === 'approved' ? '本当に承認しますか？（承認は1回の実行にのみ有効）' : '本当に却下しますか？', async () => {
      await api(`/api/approvals/${id}`, { decision });
      toast('記録しました');
      approvalsPage();
    });
  };
  render(h('h1', {}, '承認待ち案件'), h('p', { class: 'lead' }, '以下の操作はオーナーの明示的な承認なしに実行されません。AIは承認できません。'),
    h('details', {}, h('summary', {}, '承認ゲート対象の操作一覧'), h('ul', { class: 'small' }, Object.values(d.actions).map((a) => h('li', {}, a)))),
    h('ul', { class: 'list' }, d.items.length ? d.items.map((a) => h('li', { class: 'card' },
      h('div', { class: 'item' }, h('div', {}, h('span', { class: 'title' }, d.actions[String(a.action)] ?? str(a.action)), h('div', { class: 'sub' }, `対象: ${str(a.target)}`)), h('span', { class: `chip ${a.status === 'pending' ? 'warn' : a.status === 'approved' ? 'good' : ''}` }, APPROVAL_JA[String(a.status)] ?? str(a.status))),
      h('dl', { class: 'small' }, ...[['必要性', a.necessity], ['費用', a.cost], ['効果', a.effect], ['リスク', a.risk], ['代替案', a.alternatives]].flatMap(([k, v]) => [h('dt', { style: 'font-weight:600' }, String(k)), h('dd', { style: 'margin:0 0 4px' }, str(v))])),
      a.status === 'pending' ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: (ev: Event) => decide(ev, a.id, 'approved') }, '承認'), h('button', { type: 'button', class: 'danger', onclick: (ev: Event) => decide(ev, a.id, 'rejected') }, '却下')) : h('p', { class: 'small muted' }, `${str(a.decided_by)} ${str(a.decided_at)}`),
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
  render(h('h1', {}, '監査履歴'), h('p', { class: 'lead' }, 'ハッシュチェーンで改ざんを検出します。このログに記録されるのはダッシュボード上の操作（承認・却下、設定変更、手動実行の依頼など）のみです。GitHub Actions 側の実行や dispatch は記録されません（実行履歴は「自動化の状況」ページを見てください）。'),
    h('div', { class: d.chain.ok ? 'card' : 'notice' }, d.chain.ok ? `チェーン検証: 正常（${d.chain.count}件）` : `チェーン破損: #${d.chain.brokenAt}`),
    !d.items.length ? h('p', { class: 'card small muted', style: 'margin-top:10px' }, '記録はまだありません。') : h('div', { class: 'card table-wrap', style: 'margin-top:10px' }, h('table', { class: 'stack' }, h('thead', {}, h('tr', {}, ['日時', '実行者', '操作', '対象'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, d.items.map((a) => h('tr', {}, h('td', {}, fmtTime(a.at)), h('td', {}, str(a.actor)), h('td', {}, str(a.action)), h('td', {}, str(a.target))))))));
}

async function settingsPage() {
  const d = await api<{ settings: Row[]; costs: Row[] }>('/api/settings');
  const get = (k: string) => String(d.settings.find((s) => s.key === k)?.value ?? '');
  const kill = get('kill_switch') === 'on';
  const budget = h('input', { type: 'number', min: '0', step: '1', value: get('budget_usd_month') || '0', 'aria-label': '月間予算（USD）', inputmode: 'decimal' }) as HTMLInputElement;
  render(h('h1', {}, '設定・費用管理'),
    h('section', { class: 'card' }, h('h2', { style: 'margin-top:0' }, '停止スイッチ'), h('p', { class: 'small muted' }, kill ? '現在: 停止中。有効な間、全ての自動収集ジョブは開始時に停止します。' : '現在: 稼働中（停止していません）。有効にすると全ての自動収集ジョブが開始時に停止します。'),
      h('button', { type: 'button', class: kill ? 'primary' : 'danger', onclick: (ev: Event) => { twoStep(ev.currentTarget as HTMLElement, kill ? '本当に解除しますか？' : '本当に停止しますか？', async () => { await api('/api/settings', { key: 'kill_switch', value: kill ? 'off' : 'on' }); toast('更新しました'); settingsPage(); }); } }, kill ? '停止スイッチを解除' : '全自動処理を停止')),
    h('section', { class: 'card', style: 'margin-top:12px' }, h('h2', { style: 'margin-top:0' }, '月間予算上限（USD）'), h('p', { class: 'small muted' }, '0 = 無料枠のみ。上限を超える有料処理は実行前に拒否されます。'),
      h('div', { class: 'toolbar' }, budget, h('button', { type: 'button', onclick: async () => { await api('/api/settings', { key: 'budget_usd_month', value: budget.value || '0' }); toast('保存しました'); } }, '保存'))),
    h('h2', {}, '費用・使用量'),
    h('div', { class: 'card table-wrap' }, h('table', { class: 'stack' }, h('thead', {}, h('tr', {}, ['月', 'サービス', '単位', '数量', '費用USD'].map((x) => h('th', { scope: 'col' }, x)))), h('tbody', {}, d.costs.map((c) => h('tr', {}, h('td', {}, str(c.month)), h('td', {}, str(c.service)), h('td', {}, str(c.unit)), h('td', {}, str(c.quantity)), h('td', {}, Number(c.cost_usd ?? 0).toFixed(2))))))),
    d.costs.length ? null : h('p', { class: 'small muted' }, '費用・使用量の記録はまだありません（有料処理は未実行）。'),
    h('h2', {}, '設定値'), h('pre', {}, d.settings.length ? d.settings.map((s) => `${s.key} = ${s.value}`).join('\n') : 'kill_switch = off（既定値）\nbudget_usd_month = 0（既定値・無料枠のみ）'));
}

async function comparePage() {
  const ids = getCompare();
  if (!ids.length) { render(h('h1', {}, '候補比較'), h('p', { class: 'muted' }, '一覧のチェックボックスで最大4件まで選択してください。')); return; }
  const d = await api<{ items: Array<{ asset: Row; evaluation: Row | null; evidenceCount: number }> }>(`/api/compare?ids=${ids.join(',')}`);
  const crits = (e: Row | null) => (e ? (JSON.parse(String(e.breakdown)) as { criteria: Array<{ key: string; label: string; points: number | null; max: number }> }).criteria : []);
  const keys = [...new Map(d.items.flatMap((i) => crits(i.evaluation).map((c) => [c.key, c.label] as const))).entries()];
  render(h('h1', {}, '候補比較'), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => { localStorage.removeItem(CMP_KEY); comparePage(); } }, '選択をクリア')),
    h('div', { class: 'card table-wrap', style: 'margin-top:10px' }, h('table', { class: 'compare-table' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '項目'), d.items.map((i) => h('th', { scope: 'col' }, link(`/asset/${i.asset.id}`, ...str(i.asset.name).split(/(?<=\/)/).flatMap((part, n) => (n ? [h('wbr'), part] : [part]))))))),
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
  const main_: Array<[string, string, string]> = [['/dashboard', '全体状況', 'ダッシュボード'], ['/evolution', '改善提案', 'OSSALT・KATACHI ほか'], ['/businesses', '新規事業候補', 'VENTURE LAB'], ['/websites', '優良Webサイト', 'GLOBAL SCOUT'], ['/radar', '世界の注目事業', '技術スカウト'], ['/repositories', 'GitHubリポジトリ', 'TECHNOLOGY SCOUT'], ['/oss-rebirth', '休眠OSS', '活用・研究'], ['/datasets', 'オープンデータ', '商用利用可を優先'], ['/portfolio', '既存事業', 'ポートフォリオ'], ['/reports', 'レポート', '日次・週次・月次'], ['/candidates', '検討候補以上', 'CANDIDATES'], ['/compare', '候補比較', '最大4件']];
  const ops: Array<[string, string, string]> = [['/approvals', '承認待ち', '承認ゲート'], ['/automation', '自動化の状況', '日次実行・再調査'], ['/sources', '情報源管理', 'Source Registry'], ['/audit', '監査履歴', 'ハッシュチェーン'], ['/settings', '設定・費用', '停止スイッチ']];
  const low: Array<[string, string, string]> = [['/acquisitions', '買収・譲渡候補', '正式な譲渡のみ'], ['/site-rebirth', 'サイト譲渡の調査', 'FULL WEBSITE'], ['/domain-rebirth', 'ドメインの調査', 'DOMAIN'], ['/domains', 'ドメイン', '中古・期限切れ']];
  const grid = (label: string, list: Array<[string, string, string]>) => h('nav', { class: 'menu-grid', 'aria-label': label }, list.map(([href, l, s]) => link(href, l, h('small', {}, s))));
  render(h('h1', {}, 'メニュー'), grid('発掘と活用', main_), h('h2', {}, '運用'), grid('運用', ops),
    h('h2', {}, '低優先度：買収・譲渡の調査'), h('p', { class: 'small muted' }, '正式な譲渡が可能で権利関係が明確な場合のみ提案します。購入・入札・連絡・交渉はすべてオーナー承認制です。'), grid('低優先度：買収・譲渡の調査', low));
  return Promise.resolve();
}

// ---------------------------------------------------------------- passport
const DD_JA: Record<string, string> = { queued: '待機中（次回の日次実行）', ok: '完了', failed: '未完了で終了', running: '実行中' };
function deepDiveStatus(list: Row[]) {
  const d = list[0];
  if (!d) return null;
  return h('p', { class: 'small', role: 'status' }, h('span', { class: `chip ${d.status === 'ok' ? 'good' : d.status === 'failed' ? 'bad' : 'warn'}` }, `優先再調査: ${DD_JA[String(d.status)] ?? str(d.status)}`), ' ',
    h('span', { class: 'muted' }, `依頼 ${str(d.requested_at).slice(0, 16).replace('T', ' ')}${d.finished_at ? ` ・ 終了 ${str(d.finished_at).slice(0, 16).replace('T', ' ')}` : ''}`), d.result || d.error ? h('span', {}, ` ・ ${str(d.result ?? d.error)}`) : null);
}

// ---------------------------------------------------------------- passport: 技術・事業情報 (DB columns -> Japanese labels)
const DETAIL_HIDDEN = new Set(['asset_id', 'github_id', 'full_name', 'owner_type', 'enrich_mode', 'enrich_level', 'security_checked', 'oss_class', 'oss_flags']);
const DETAIL_JA: Record<string, string> = {
  html_url: 'GitHub', owner_login: '所有者', description: '説明', stars: 'スター', forks: 'Fork', watchers: 'ウォッチ', open_issues: '未解決Issue', contributors: '貢献者',
  language: '主な言語', topics: 'トピック', created_at: '作成日', pushed_at: '最終push', last_commit_at: '最終コミット', last_release_at: '最終リリース', archived: 'アーカイブ済み',
  disabled: '無効化', is_fork: 'Fork由来', homepage: 'ホームページ', license_spdx: 'ライセンス', successor: '後継の記載', maintainer_wanted: 'メンテナー募集', deprecation_notice: '非推奨の記載',
  package_usage: 'パッケージ', recent_issue_activity: '直近90日のIssue/PR更新', enriched_at: '詳細取得日',
  operator: '運営者', launched: '開始', market: '市場', category: 'カテゴリ', features: '特徴', uniqueness: '独自性', revenue_model: '収益モデル', pricing: '価格', traffic_estimate: 'アクセス推定',
  tech_stack: '技術スタック', competitors: '競合', success_factors: '成功要因', business_ideas: '事業アイデア', japan_presence: '日本での展開',
  model: 'モデル', lesson: '教訓', details: '詳細',
  domain: 'ドメイン', registrar: 'レジストラ', registered_at: '登録日', expires_at: '有効期限', rdap_status: 'RDAP状態', wayback_first: 'Wayback初回', wayback_last: 'Wayback最終', wayback_captures: 'Wayback保存数', previous_use: '過去の用途', acquisition_route: '取得ルート',
  provider: '提供者', api_url: 'API', record_count: 'レコード数', formats: '形式', has_api: 'APIあり', auth: '認証', rate_limit: 'レート制限', update_frequency: '更新頻度', license: 'ライセンス', license_url: 'ライセンス原文',
  commercial_use: '商用利用', redistribution: '再配布', attribution_required: '出典表示', cost: '費用', quality_notes: '品質メモ', synergy: '相乗効果', new_business_idea: '新規事業案',
  kind: '種類', marketplace: 'マーケットプレイス', past_operation: '過去の運営', operating_period: '運営期間', site_status: 'サイトの状態', status_source_url: '状態の出典', status_date: '状態の確認日',
  reason_stopped: '停止理由', remaining_demand: '残る需要', route_rationale: 'ルートの根拠', rights_notes: '権利メモ', asking_price: '希望価格', rebuild_idea: '再構築案', monetization_after: '取得後の収益化',
};
const DETAIL_BOOL = new Set(['archived', 'disabled', 'is_fork', 'maintainer_wanted', 'has_api', 'attribution_required']);
function detailValue(k: string, v: unknown): Child {
  const sv = String(v);
  if (DETAIL_BOOL.has(k) && (v === 0 || v === 1 || sv === '0' || sv === '1')) return sv === '1' ? 'はい' : 'いいえ';
  if (/_at$|^wayback_(first|last)$|^status_date$/.test(k) && /^\d{4}-\d{2}-\d{2}/.test(sv)) return sv.slice(0, 10);
  if (typeof v === 'number') return v.toLocaleString();
  if (/^https?:\/\//.test(sv)) return ext(v);
  if (sv.startsWith('[')) { try { const a = JSON.parse(sv) as unknown[]; if (a.every((x) => typeof x === 'string')) return a.join(', '); } catch { /* fall through */ } }
  if (k === 'successor') { try { const o = JSON.parse(sv) as { name: string; url: string | null }; return o.url ? h('span', {}, `${o.name} — `, ext(o.url)) : o.name; } catch { /* fall through */ } }
  if (sv.startsWith('[') || sv.startsWith('{')) return h('pre', { style: 'max-height:200px' }, sv);
  return sv;
}

/** 連絡文の下書き: template only, never sent. */
function outreachForm(id: string, purposes: Array<[string, string]>, out: HTMLElement) {
  const sel = h('select', { id: 'outreach-purpose' }, purposes.map(([k, label]) => h('option', { value: k }, label))) as HTMLSelectElement;
  const make = async () => {
    try {
      const r = await api<{ output: { title: string; cautions: string[]; where: string[]; letters: Array<{ lang: string; label: string; subject: string; body: string }> } }>(`/api/assets/${id}/action`, { action: 'gen_outreach', purpose: sel.value });
      const d = r.output;
      out.replaceChildren(
        h('h3', { class: 'outreach-title' }, d.title),
        h('div', { class: 'notice' }, h('b', {}, '送る前に'), h('ul', { class: 'small' }, d.cautions.map((c) => h('li', {}, c)))),
        h('div', { class: 'card small' }, h('b', {}, '送り先の候補'), h('ul', {}, d.where.map((w) => h('li', {}, w)))),
        ...d.letters.map((l) => h('section', { class: 'letter', lang: l.lang }, h('h4', {}, l.label), h('p', { class: 'small muted' }, '件名'), copyable(l.subject), h('p', { class: 'small muted' }, '本文'), copyable(l.body))),
      );
      out.querySelector('.outreach-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { toast(String(err)); }
  };
  return h('details', { class: 'card outreach' }, h('summary', {}, '連絡文の下書きを作る'),
    h('p', { class: 'small muted' }, '保存済みの事実（名前・URL・日付・スター数・ライセンス）だけを使ったテンプレートです。収集したページの文章は使いません。'),
    h('div', { class: 'actions' }, h('label', { for: 'outreach-purpose', class: 'small' }, '目的'), sel, h('button', { type: 'button', onclick: make }, '下書きを作成')));
}


// ---------------------------------------------------------------- DOMAIN REBIRTH
const AV_JA: Record<string, string> = { available_maybe: '取得可能の可能性', pending_delete: '削除待ち', redemption: '請戻し期間', expired_grace: '期限切れ（猶予期間）', expiring_soon: '期限間近', registered: '登録中', restricted: '照会制限', unknown: '未確認' };
const avClass = (a: unknown) => (a === 'available_maybe' || a === 'pending_delete' ? 'good' : a === 'registered' || a === 'restricted' ? '' : 'warn');
const SPAM_STATUS_JA: Record<string, string> = { clean: '履歴: 問題なし', suspicious: '履歴: 要注意', spam: '履歴: スパム', unknown: '履歴: 未確認' };
const spamClass = (x: unknown) => (x === 'clean' ? 'good' : x === 'spam' ? 'bad' : 'warn');
const RIGHT_JA: Record<string, string> = { ok: '利用可', conditional: '条件付き', blocked: '不可', unknown: '未確認' };
const rightClass = (x: unknown) => (x === 'ok' ? 'good' : x === 'blocked' ? 'bad' : 'warn');
const LINK_JA: Record<string, string> = { backlink: '相互リンク確認済み', homepage: 'GitHubのホームページ欄', readme: 'READMEの記載', none: '関連リポジトリなし', readme_site: 'READMEの記載', same_site: '同じサイト' };
interface Right { key: string; label: string; status: string; summary: string; holder: string; checks: string[] }
const PROHIBITED = '旧サービスの無断復元、なりすまし、検索順位操作を目的とした期限切れドメインの利用は禁止です。ドメインを取得しても、旧サイトの著作権・商標は移りません。';

async function domainRebirthPage() {
  const view = new URLSearchParams(location.search).get('view') ?? 'watch';
  const d = await api<{ view: string; total: number; items: Row[]; counts: Array<{ availability: string; n: number }> }>(`/api/domain-rebirth?view=${encodeURIComponent(view)}&limit=100`);
  const tab = (v: string, label: string) => link(`/domain-rebirth?view=${v}`, h('span', { class: `chip ${d.view === v ? 'good' : ''}`, 'aria-current': d.view === v ? 'page' : null }, label));
  render(
    h('h1', {}, 'ドメイン再生'),
    h('p', { class: 'lead' }, '休眠・アーカイブ済みリポジトリや過去のサイトが使っていたドメインを、登録状態（RDAP）・運営履歴（Wayback）・スパム履歴・権利の4区分で照合します。中古ドメイン探しではなく、過去に実績のある事業を新しい名称と独自の内容で適法に作り直すための一覧です。'),
    h('p', { class: 'notice' }, PROHIBITED, ' 購入・取得予約・入札・所有者への連絡はオーナー承認が必要で、ATLAS は自動では行いません。'),
    h('div', { class: 'chips', style: 'margin:10px 0' }, tab('watch', '取得可能性あり'), tab('all', 'すべて'), tab('excluded', '対象外')),
    h('p', { class: 'small muted' }, `${d.total}件 ・ 状態別: ${d.counts.map((c) => `${AV_JA[c.availability] ?? c.availability} ${c.n}`).join('、') || 'まだ確認していません（次回の日次実行で確認）'}`),
    d.items.length
      ? h('ul', { class: 'list' }, d.items.map((r) => {
          const rights = JSON.parse(String(r.rights ?? '[]')) as Right[];
          return h('li', { class: 'card item' },
            h('div', {},
              link(`/asset/${r.id}`, h('span', { class: 'title' }, str(r.domain))),
              r.repo ? h('div', { class: 'sub' }, `関連: ${r.repo}（${LINK_JA[String(r.linkage)] ?? ''}）`) : null,
              h('div', { class: 'chips' },
                h('span', { class: `chip ${avClass(r.availability)}` }, AV_JA[String(r.availability)] ?? str(r.availability)),
                h('span', { class: `chip ${spamClass(r.spam_status)}` }, SPAM_STATUS_JA[String(r.spam_status)] ?? ''),
                ...rights.map((x) => h('span', { class: `chip ${rightClass(x.status)}`, title: x.summary }, `${x.label.replace(/（.*/, '')}: ${RIGHT_JA[x.status] ?? x.status}`))),
              r.excluded ? h('div', { class: 'sub' }, `対象外: ${r.excluded}`) : null),
            h('div', { class: `score ${r.score == null ? 'held' : Number(r.score) >= 70 ? 'top' : Number(r.score) >= 50 ? 'candidate' : 'watch'}`, 'aria-label': r.score == null ? '再生スコアなし' : `再生スコア ${r.score}点` }, r.score == null ? '—' : String(r.score), h('small', {}, '再生')));
        }))
      : h('p', { class: 'card small muted' }, d.view === 'watch' ? '取得可能性のあるドメインはまだ見つかっていません。毎朝の実行で確認し、見つかったら通知します。' : '該当なし'),
  );
}

function rebirthSection(id: string, r: Row, links: Row[], out: HTMLElement): HTMLElement {
  const rights = JSON.parse(String(r.rights ?? '[]')) as Right[];
  const parts = JSON.parse(String(r.parts ?? '[]')) as Array<{ label: string; max: number; points: number; reason: string }>;
  const notes = JSON.parse(String(r.notes ?? '[]')) as string[];
  const cost = JSON.parse(String(r.cost ?? 'null')) as { registration: { amount: string; renewal: string; currency: string; basis: string; asOf: string } | null; registrationNote: string; rebuild: string; monetization: string[]; monetizationNote: string } | null;
  const wb = r.wayback ? (JSON.parse(String(r.wayback)) as { first: string | null; last: string | null; captures: number; activeYears: number }) : null;
  const spam = r.spam ? (JSON.parse(String(r.spam)) as { findings: Array<{ timestamp: string; archiveUrl: string; detail: string }>; pages: Array<{ timestamp: string; title: string | null; archiveUrl: string }> }) : null;
  const kind = h('select', { id: 'domain-request-kind' }, [['purchase', '購入（登録）'], ['backorder', '取得予約'], ['bid', '入札'], ['contact', '所有者・旧運営者への連絡']].map(([k, l]) => h('option', { value: k }, l))) as HTMLSelectElement;
  const run = async (body: Record<string, unknown>, title: string) => {
    try {
      const x = await api<{ output: string }>(`/api/assets/${id}/action`, body);
      out.replaceChildren(h('h3', { class: 'outreach-title' }, title), copyable(x.output));
      out.querySelector('.outreach-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { toast(String(err)); }
  };
  const year = (t: string | null | undefined) => (t ? t.slice(0, 4) : '?');
  return h('section', { class: 'rebirth' },
    h('h2', {}, 'ドメイン再生（DOMAIN REBIRTH）'),
    h('p', { class: 'notice' }, PROHIBITED),
    h('div', { class: 'card' },
      h('div', { class: 'chips' }, h('span', { class: `chip ${avClass(r.availability)}` }, AV_JA[String(r.availability)] ?? str(r.availability)), h('span', { class: `chip ${spamClass(r.spam_status)}` }, SPAM_STATUS_JA[String(r.spam_status)] ?? ''), h('span', { class: 'chip' }, LINK_JA[String(r.linkage)] ?? str(r.linkage))),
      h('p', { class: 'small' }, str(r.availability_reason), r.availability_checked_at ? h('span', { class: 'muted' }, `（${fmtTime(r.availability_checked_at)} 確認・RDAP）`) : null),
      h('p', { class: 'small' }, wb ? `運営履歴: Wayback ${year(wb.first)}年〜${year(wb.last)}年、${wb.activeYears}年分・${wb.captures}回の保存` : '運営履歴: 未確認'),
      r.score != null ? h('p', {}, h('b', {}, `再生スコア ${r.score}/100`), h('span', { class: 'small muted' }, '（本スコアとは別の推定値。成功確率ではありません）')) : r.excluded ? h('p', { class: 'small' }, h('b', {}, '対象外: '), String(r.excluded)) : null),
    links.length ? h('div', { class: 'card small' }, h('b', {}, '関連する資産'), h('ul', {}, links.map((l) => h('li', {}, link(`/asset/${l.id}`, str(l.name)), ` — ${LINK_JA[String(l.relation)] ?? str(l.relation)}`, l.verified ? h('span', { class: 'chip good' }, '相互リンク確認済み') : null)))) : null,
    h('h3', {}, '権利（個別に判断）'),
    h('ul', { class: 'list rights' }, rights.map((x) => h('li', { class: 'card small' },
      h('div', {}, h('b', {}, x.label), ' ', h('span', { class: `chip ${rightClass(x.status)}` }, RIGHT_JA[x.status] ?? x.status)),
      h('p', {}, x.summary),
      h('p', { class: 'muted' }, `譲渡できる人: ${x.holder}`),
      x.checks.length ? h('p', {}, '確認先: ', ...x.checks.flatMap((u, i) => [i ? ' ・ ' : '', ext(u, new URL(u).hostname)])) : null))),
    parts.length ? h('div', { class: 'card' }, parts.map((c) => h('div', { class: 'crit' }, h('span', {}, c.label), h('b', {}, `${c.points}/${c.max}`), h('div', { class: 'bar', role: 'img', 'aria-label': `${c.label} ${c.points}/${c.max}` }, h('i', { style: `width:${Math.round((c.points / c.max) * 100)}%` })), h('div', { class: 'why' }, c.reason)))) : null,
    notes.length ? h('ul', { class: 'small muted' }, notes.map((n) => h('li', {}, n))) : null,
    spam ? h('details', { class: 'card small' }, h('summary', {}, `スパム・転用履歴の確認（保存ページ ${spam.pages.length}件）`),
      spam.findings.length ? h('ul', {}, spam.findings.map((f) => h('li', {}, `${f.timestamp.slice(0, 4)}年: ${f.detail} `, ext(f.archiveUrl, '保存ページ')))) : h('p', {}, '問題は見つかりませんでした。'),
      h('ul', { class: 'muted' }, spam.pages.map((pg) => h('li', {}, `${pg.timestamp.slice(0, 4)}年の題名: ${pg.title ?? '（なし）'} `, ext(pg.archiveUrl, '保存ページ'))))) : null,
    cost ? h('div', { class: 'card small' }, h('b', {}, '費用と収益化（参考）'), h('ul', {},
      h('li', {}, `ドメイン登録: ${cost.registration ? `${cost.registration.amount} ${cost.registration.currency}/年・更新 ${cost.registration.renewal} ${cost.registration.currency}（${cost.registration.basis}・${cost.registration.asOf}）` : '未確認'}`),
      h('li', {}, cost.registrationNote),
      h('li', {}, `再開発: ${cost.rebuild}`),
      ...cost.monetization.map((m) => h('li', {}, `収益化の仮説: ${m}`)),
      h('li', { class: 'muted' }, cost.monetizationNote))) : null,
    h('div', { class: 'actions', style: 'margin:10px 0' },
      h('button', { type: 'button', onclick: () => run({ action: 'gen_rebirth_plan' }, '再生計画ドラフト') }, '再生計画を作る')),
    h('div', { class: 'card small' }, h('b', {}, '承認依頼を作る'), h('p', { class: 'muted' }, '依頼を作るだけで、購入・予約・入札・連絡は行いません。承認後もオーナーご自身で手続きします。'),
      h('div', { class: 'actions' }, h('label', { for: 'domain-request-kind' }, '内容'), kind, h('button', { type: 'button', onclick: () => run({ action: 'request_domain_approval', kind: kind.value }, '承認依頼') }, '承認依頼を作成'))),
  );
}

// ---------------------------------------------------------------- FULL WEBSITE REBIRTH
const SITE_STATUS_JA: Record<string, string> = { shut_down: '運営終了', shutting_down: '終了予定', stale: '更新停止', active_oss: '運営中（コードは OSS）', active: '運営中', for_sale: '売却中', seeking_successor: '後継者募集中' };
const SITE_CAT_JA: Record<string, string> = { shut_down_service: '運営終了したサービス', stale_site: '長期間更新なし', seeking_successor: '後継者募集', free_transfer: '無償譲渡希望', cheap_sale: '格安で売却中', oss_full_site: 'サイト全体がOSS', closed_site_code_on_github: 'サイト閉鎖・コードはGitHub' };
const TIER_JA: Record<string, string> = { top: '買収提案候補', deep: '詳細調査候補', low_cost: '0〜5万円', oss_full: 'サイト全体がOSS', whole_site: 'サイト全体を取得可', excluded: '対象外', all: 'すべて' };
const TIER_TARGET: Record<string, number> = { whole_site: 100, low_cost: 30, oss_full: 50, deep: 20, top: 5 };
const OFFER_JA: Record<string, string> = { free: '無償譲渡の申し出', for_sale: '売却中', seeking_maintainer: '後継者・メンテナー募集', open_source_only: 'コードのみ公開（OSS）', none: '譲渡の申し出なし', unknown: '取得経路未確認' };
const OBT_JA: Record<string, string> = { yes: '取得可', conditional: '条件付き', no: '取得不可', unknown: '未確認' };
const RES_JA: Record<string, string> = { full: '復元可能', partial: '一部', none: '復元不可', unknown: '未確認' };
const REUSE_JA: Record<string, string> = { allowed: '再利用可', permission_required: '許諾が必要', prohibited: '再利用不可', unknown: '未確認' };
const okClass = (x: string) => (x === 'yes' || x === 'full' || x === 'allowed' ? 'good' : x === 'no' || x === 'none' || x === 'prohibited' ? 'bad' : 'warn');
interface SiteComp { key: string; label: string; obtainable: string; method: string; rights: string; cost: string; restorable: string; restoreBasis: string; reuse: string; reuseTarget: boolean }
interface SiteCostJ { acquisitionJpyMin: number | null; acquisitionJpyMax: number | null; basis: string; rebuild: string; rebuildJpy: string }
const yenRange = (c: SiteCostJ | null) => (!c || c.acquisitionJpyMax == null ? '取得費用 未確認' : c.acquisitionJpyMin === c.acquisitionJpyMax ? `取得 約${c.acquisitionJpyMax.toLocaleString()}円` : `取得 約${(c.acquisitionJpyMin ?? 0).toLocaleString()}〜${c.acquisitionJpyMax.toLocaleString()}円`);
const SITE_RULE = '復元可能性（技術的に残っているか）と法的な再利用可能性（使ってよいか）は別々に判断します。権利者の許諾または適切なライセンスが確認できた資産だけを復元・再利用の対象にします。Wayback 等に保存されていても再利用の権利はありません。';

async function siteRebirthPage() {
  const sp = new URLSearchParams(location.search);
  const tier = sp.get('tier') ?? 'top';
  const d = await api<{ tier: string; total: number; items: Row[]; tierCounts: Record<string, number>; categories: Array<{ category: string; n: number }>; all: { n: number; seeds: number; excluded: number } }>(`/api/site-rebirth?tier=${encodeURIComponent(tier)}&limit=100`);
  const tab = (v: string) => link(`/site-rebirth?tier=${v}`, h('span', { class: `chip ${d.tier === v ? 'good' : ''}`, 'aria-current': d.tier === v ? 'page' : null }, `${TIER_JA[v]}${v in TIER_TARGET ? ` ${d.tierCounts[v] ?? 0}` : ''}`));
  render(
    h('h1', {}, 'サイト再生'),
    h('p', { class: 'lead' }, '過去に価値を生み出した Web 事業そのものを、権利を確認したうえで適法に継承し、現代の技術で作り直すための候補です。ドメイン・コード・記事・画像・DB・商標・運営資料・実績を、資産ごとに取得可否・方法・権利・費用で判定します。'),
    h('p', { class: 'notice' }, SITE_RULE, ' 購入・外部連絡・譲渡交渉・第三者のコード実行・復元サイトの公開は承認制で、ATLAS は自動では行いません。予算（0〜5万円）は検索条件で、購入の承認ではありません。'),
    h('div', { class: 'card small' }, h('b', {}, '目標件数に対する実数（水増しなし）'),
      h('table', { class: 'kv-table' }, h('tbody', {}, ['whole_site', 'low_cost', 'oss_full', 'deep', 'top'].map((t) => h('tr', {}, h('th', {}, TIER_JA[t]!), h('td', {}, `${d.tierCounts[t] ?? 0}件 / 目標 ${t === 'top' ? '最大' : ''}${TIER_TARGET[t]}件`))))),
      h('p', { class: 'muted' }, `登録候補 ${d.all.n}件（調査で出典を確認した候補 ${d.all.seeds ?? 0}件）・対象外 ${d.all.excluded ?? 0}件。分類: ${d.categories.map((c) => `${SITE_CAT_JA[c.category] ?? c.category} ${c.n}`).join('、') || 'なし'}`)),
    h('div', { class: 'chips', style: 'margin:10px 0' }, ...['top', 'deep', 'low_cost', 'oss_full', 'whole_site', 'all', 'excluded'].map(tab)),
    h('p', { class: 'small muted' }, `${d.total}件`),
    d.items.length
      ? h('ul', { class: 'list' }, d.items.map((r) => {
          const cost = JSON.parse(String(r.cost ?? 'null')) as SiteCostJ | null;
          const tiers = JSON.parse(String(r.tiers ?? '[]')) as string[];
          return h('li', { class: 'card item' },
            h('div', {},
              link(`/asset/${r.id}`, h('span', { class: 'title' }, str(r.name))),
              h('div', { class: 'sub' }, `${SITE_CAT_JA[String(r.category)] ?? str(r.category)} ・ ${OFFER_JA[String(r.transfer_offer)] ?? ''} ・ ${yenRange(cost)}`),
              h('div', { class: 'chips' }, ...tiers.map((t) => h('span', { class: `chip ${t === 'top' ? 'good' : ''}` }, TIER_JA[t] ?? t))),
              h('div', { class: 'sub' }, `復元: ${str(r.restorability)} ／ 権利: ${str(r.legal_reuse)}`),
              r.excluded ? h('div', { class: 'sub' }, `対象外: ${r.excluded}`) : null),
            h('div', { class: `score ${r.score == null ? 'held' : Number(r.score) >= 70 ? 'top' : Number(r.score) >= 50 ? 'candidate' : 'watch'}`, 'aria-label': r.score == null ? '再生スコアなし' : `再生スコア ${r.score}点` }, r.score == null ? '—' : String(r.score), h('small', {}, '再生')));
        }))
      : h('p', { class: 'card small muted' }, '該当なし'),
  );
}

function siteSection(id: string, s: Row, out: HTMLElement): HTMLElement {
  const comps = JSON.parse(String(s.components ?? '[]')) as SiteComp[];
  const parts = JSON.parse(String(s.parts ?? '[]')) as Array<{ label: string; max: number; points: number; reason: string }>;
  const cost = JSON.parse(String(s.cost ?? 'null')) as SiteCostJ | null;
  const tiers = JSON.parse(String(s.tiers ?? '[]')) as string[];
  const facts = JSON.parse(String(s.facts ?? '{}')) as { legalRisk?: string | null; riskNote?: string | null; pastOperation?: string; period?: string; status?: string; statusSourceUrl?: string; traction?: Array<{ metric: string; value: string; claim_type: string; source_url: string }>; notes?: string; sources?: Array<{ url: string; type: string; accessed?: string }> };
  const kind = h('select', { id: 'site-request-kind' }, [['negotiate', '譲渡交渉'], ['contact', '運営者・権利者への連絡'], ['purchase', '購入'], ['run_code', '第三者のコードの実行（隔離環境）'], ['publish', '再生したサイトの公開']].map(([k, l]) => h('option', { value: k }, l))) as HTMLSelectElement;
  const run = async (body: Record<string, unknown>, title: string) => {
    try {
      const x = await api<{ output: string }>(`/api/assets/${id}/action`, body);
      out.replaceChildren(h('h3', { class: 'outreach-title' }, title), copyable(x.output));
      out.querySelector('.outreach-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { toast(String(err)); }
  };
  return h('section', { class: 'rebirth site-rebirth' },
    h('h2', {}, 'サイト再生（FULL WEBSITE REBIRTH）'),
    h('p', { class: 'notice' }, SITE_RULE),
    h('div', { class: 'card' },
      h('div', { class: 'chips' }, h('span', { class: 'chip' }, SITE_CAT_JA[String(s.category)] ?? str(s.category)), h('span', { class: 'chip' }, OFFER_JA[String(s.transfer_offer)] ?? ''), ...tiers.map((t) => h('span', { class: `chip ${t === 'top' ? 'good' : ''}` }, TIER_JA[t] ?? t))),
      facts.legalRisk ? h('p', { class: 'small' }, h('span', { class: `chip ${facts.legalRisk === 'high' ? 'bad' : 'warn'}` }, facts.legalRisk === 'high' ? '規約・法的リスク: 高' : '規約・法的リスク: 中'), ' ', str(facts.riskNote), facts.legalRisk === 'high' ? '（詳細調査・最優先の対象外）' : '（最優先の対象外）') : null,
      h('p', { class: 'small' }, `過去の運営: ${facts.pastOperation ?? '未確認'}${facts.period ? `（${facts.period}）` : ''}`),
      h('p', { class: 'small' }, '現状: ', SITE_STATUS_JA[String(facts.status)] ?? str(facts.status), facts.statusSourceUrl ? [' — ', ext(facts.statusSourceUrl, '出典')] : null),
      h('p', { class: 'small' }, '過去実績: ', facts.traction?.length ? facts.traction.map((t, i) => [i ? ' ／ ' : '', `${t.metric} ${t.value}（${CLAIM_JA[t.claim_type] ?? t.claim_type}）`, ' ', ext(t.source_url, '出典')]) : '公開された数値なし'),
      h('p', { class: 'small' }, `${yenRange(cost)}${cost ? `（${cost.basis}）` : ''}`),
      cost ? h('p', { class: 'small' }, `再生費用（推定）: ${cost.rebuild} — ${cost.rebuildJpy}`) : null,
      h('p', { class: 'small' }, h('b', {}, '復元可能性（技術）: '), str(s.restorability)),
      h('p', { class: 'small' }, h('b', {}, '法的な再利用可能性: '), str(s.legal_reuse)),
      s.score != null ? h('p', {}, h('b', {}, `再生スコア ${s.score}/100`), h('span', { class: 'small muted' }, '（推定値。成功確率ではありません）')) : s.excluded ? h('p', { class: 'small' }, h('b', {}, '対象外: '), String(s.excluded)) : null),
    h('h3', {}, '資産ごとの判定'),
    h('div', { class: 'card' }, h('table', { class: 'stack site-comps' },
      h('thead', {}, h('tr', {}, ...['資産', '取得', '方法', '権利', '費用', '復元', '再利用'].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, comps.map((c) => h('tr', {},
        h('td', {}, c.label),
        h('td', { 'data-label': '取得' }, h('span', { class: `chip ${okClass(c.obtainable)}` }, OBT_JA[c.obtainable] ?? c.obtainable)),
        h('td', { 'data-label': '方法', class: 'small wide' }, c.method),
        h('td', { 'data-label': '権利', class: 'small wide' }, c.rights),
        h('td', { 'data-label': '費用', class: 'small' }, c.cost),
        h('td', { 'data-label': '復元', class: 'small wide' }, h('span', { class: `chip ${okClass(c.restorable)}` }, RES_JA[c.restorable] ?? c.restorable), ' ', c.restoreBasis),
        h('td', { 'data-label': '再利用' }, h('span', { class: `chip ${okClass(c.reuse)}` }, REUSE_JA[c.reuse] ?? c.reuse), c.reuseTarget ? h('span', { class: 'chip good' }, '再利用の対象') : null)))))),
    parts.length ? h('div', { class: 'card' }, parts.map((c) => h('div', { class: 'crit' }, h('span', {}, c.label), h('b', {}, `${c.points}/${c.max}`), h('div', { class: 'bar', role: 'img', 'aria-label': `${c.label} ${c.points}/${c.max}` }, h('i', { style: `width:${Math.round((c.points / c.max) * 100)}%` })), h('div', { class: 'why' }, c.reason)))) : null,
    facts.notes ? h('p', { class: 'small muted' }, `調査メモ: ${facts.notes}`) : null,
    facts.sources?.length ? h('details', { class: 'card small' }, h('summary', {}, `出典（${facts.sources.length}件）`), h('ul', {}, facts.sources.map((x) => h('li', {}, ext(x.url, x.url.replace(/^https?:\/\//, '').slice(0, 70)), ` — ${x.type}${x.accessed === 'search_snippet' ? '（検索結果の抜粋のみ・本文未確認）' : x.accessed === 'fetched' ? '（本文を確認）' : ''}`)))) : null,
    h('div', { class: 'actions', style: 'margin:10px 0' }, h('button', { type: 'button', onclick: () => run({ action: 'gen_site_plan' }, '再生計画ドラフト') }, '再生計画を作る')),
    h('div', { class: 'card small' }, h('b', {}, '承認依頼を作る'), h('p', { class: 'muted' }, '依頼を作るだけで、購入・交渉・連絡・コード実行・公開は行いません。承認後もオーナーご自身で手続きします。'),
      h('div', { class: 'actions' }, h('label', { for: 'site-request-kind' }, '内容'), kind, h('button', { type: 'button', onclick: () => run({ action: 'request_site_approval', kind: kind.value }, '承認依頼') }, '承認依頼を作成'))),
  );
}

async function passportPage(id: string) {
  const p = await api<{ asset: Row; detail: Row | null; evidence: Row[]; evaluations: Row[]; licenses: Row[]; security: Row[]; financial: Row[]; reviews: Row[]; history: Row[]; plans: Row[]; snapshots: number; deepDives?: Row[]; outreach?: Array<[string, string]>; rebirth?: Row | null; links?: Row[]; site?: Row | null; rights?: Row[]; applied?: Row[] }>(`/api/assets/${encodeURIComponent(id)}`);
  const a = p.asset;
  const e = p.evaluations[0];
  const bd = e ? (JSON.parse(String(e.breakdown)) as { criteria: Array<{ label: string; points: number | null; max: number; reason: string; basis: string }>; measuredScore: number; unmeasuredWeight: number; revival?: { score: number | null; excluded: string | null; parts: Array<{ label: string; max: number; points: number; reason: string }>; notes: string[] } }) : null;
  const rv = bd?.revival;
  const gates = e ? (JSON.parse(String(e.hard_gates)) as Array<{ gate: string; status: string; reason: string }>) : [];
  const out = h('div', { 'aria-live': 'polite' });
  const act = (action: string, label: string, extra: Record<string, unknown> = {}) => h('button', { type: 'button', onclick: async () => {
    try {
      const r = await api<{ output: unknown }>(`/api/assets/${id}/action`, { action, ...extra });
      if (r.output) out.replaceChildren(h('h3', {}, label), copyable(typeof r.output === 'string' ? r.output : JSON.stringify(r.output, null, 2)));
      else { toast(`${label}: 完了`); passportPage(id); }
    } catch (err) { toast(String(err)); }
  } }, label);
  const detail = p.detail ? Object.entries(p.detail).filter(([k, v]) => !DETAIL_HIDDEN.has(k) && v != null && v !== '' && v !== '[]') : [];
  const past = p.evidence.filter((x) => x.period === 'past');
  const cur = p.evidence.filter((x) => x.period === 'current');
  const evList = (list: Row[]) => h('ul', { class: 'small' }, list.length ? list.map((x) => h('li', {}, h('span', { class: `chip ${x.confidence === 'high' ? 'good' : x.confidence === 'low' ? 'warn' : ''}` }, `信頼度:${x.confidence}`), ' ', h('span', { class: 'chip' }, CLAIM_JA[String(x.claim_type)] ?? str(x.claim_type)), ' ', str(x.claim), x.value ? `: ${x.value}` : '', ' — ', ext(x.url, '出典'), h('span', { class: 'muted' }, ` (${str(x.retrieved_at).slice(0, 10)})`))) : [h('li', { class: 'muted' }, '未確認（証拠なし）')]);

  render(
    h('p', { class: 'small muted' }, `DIGITAL ASSET PASSPORT ・ ${str(a.id)}`),
    h('h1', {}, str(a.name)),
    h('p', { class: 'lead' }, TYPE_JA[String(a.asset_type)] ?? '', ' ・ ', ext(a.url), a.owner ? ` ・ 所有者/運営: ${a.owner}` : ''),
    h('div', { class: 'item card' }, h('div', {}, h('div', { class: 'chips' }, e ? [h('span', { class: `chip ${ecClass(e.evidence_confidence)}` }, EC_JA[String(e.evidence_confidence)] ?? ''), h('span', { class: `chip ${gateClass(e.gate_status)}` }, GATE_JA[String(e.gate_status)] ?? ''), h('span', { class: 'chip' }, `状態: ${stateJa(a.current_state)}`), h('span', { class: 'chip' }, `進行: ${STATUS_JA[String(a.status)] ?? str(a.status)}`), h('span', { class: 'chip' }, `承認: ${APPROVAL_JA[String(a.approval_state)] ?? str(a.approval_state)}`)] : h('span', { class: 'chip' }, '未評価')), a.summary ? h('p', { class: 'small' }, String(a.summary)) : null, h('p', { class: 'small muted' }, `初回発見 ${str(a.first_seen_at).slice(0, 10)} ・ 最終確認 ${str(a.last_checked_at).slice(0, 10)} ・ 原本スナップショット ${p.snapshots}件`)), e ? scoreBox({ ...e, measured: bd?.measuredScore }) : null),
    h('div', { class: 'actions', style: 'margin:12px 0' },
      act(a.favorite ? 'unfavorite' : 'favorite', a.favorite ? '保存を解除' : '保存'), act('deep_dive', '優先再調査'), act('shortlist', '候補に追加'), act('hold', '保留'), act('reject', '却下'),
      act('gen_existing_use', '既存事業への活用案'), act('gen_venture_plan', '新規事業計画'), act('gen_acquisition_plan', '取得計画'), act('gen_claude_prompt', 'Claude Code向けプロンプト'),
      h('button', { type: 'button', onclick: () => { toggleCompare(String(a.id), !getCompare().includes(String(a.id))); toast('比較リストを更新しました'); } }, '比較に追加/解除')),
    deepDiveStatus(p.deepDives ?? []),
    p.outreach?.length ? outreachForm(id, p.outreach, out) : null,
    out,
    p.rebirth ? rebirthSection(id, p.rebirth, p.links ?? [], out) : null,
    p.site ? siteSection(id, p.site, out) : null,
    !p.rebirth && p.links?.length ? h('section', {}, h('h2', {}, '関連するドメイン・サイト'), h('ul', { class: 'small' }, p.links.map((l) => h('li', {}, link(`/asset/${l.id}`, str(l.name)), ` — ${LINK_JA[String(l.relation)] ?? str(l.relation)}`, l.verified ? h('span', { class: 'chip good' }, '相互リンク確認済み') : null)))) : null,
    bd ? h('section', {}, h('h2', {}, `評価内訳（${str(e?.rubric)}・実測 ${bd.measuredScore}点・未確認配点 ${bd.unmeasuredWeight}点）`), h('p', { class: 'small muted' }, 'スコアは成功確率ではありません。「推定」は代理指標・ルールに基づく値です。'),
      h('div', { class: 'card' }, bd.criteria.map((c) => h('div', { class: 'crit' }, h('span', {}, c.label, ' ', h('span', { class: 'chip' }, c.basis === 'measured' ? '実測' : c.basis === 'heuristic' ? '推定' : '未確認')), h('b', {}, c.points == null ? '未確認' : `${c.points}/${c.max}`), h('div', { class: `bar ${c.points == null ? 'null' : ''}`, role: 'img', 'aria-label': `${c.label} ${c.points ?? 0}/${c.max}` }, h('i', { style: `width:${Math.round(((c.points ?? 0) / c.max) * 100)}%` })), h('div', { class: 'why' }, c.reason))))) : null,
    rv ? h('section', {}, h('h2', {}, rv.score == null ? '再生スコア: 対象外' : `再生スコア ${rv.score}/100（休眠・アーカイブ済みOSS向け）`),
      h('p', { class: 'small muted' }, '本スコア・評価区分とは別の推定値です。成功確率ではありません。'),
      rv.excluded ? h('p', { class: 'notice' }, rv.excluded) : h('div', { class: 'card' }, rv.parts.map((c) => h('div', { class: 'crit' }, h('span', {}, c.label), h('b', {}, `${c.points}/${c.max}`), h('div', { class: 'bar', role: 'img', 'aria-label': `${c.label} ${c.points}/${c.max}` }, h('i', { style: `width:${Math.round((c.points / c.max) * 100)}%` })), h('div', { class: 'why' }, c.reason)))),
      rv.notes.length ? h('ul', { class: 'small' }, rv.notes.map((n) => h('li', {}, n))) : null) : null,
    gates.length ? h('section', {}, h('h2', {}, 'ハードゲート'), h('ul', { class: 'list' }, gates.map((g) => h('li', { class: 'card small' }, h('span', { class: `chip ${gateClass(g.status)}` }, GATE_JA[g.status] ?? g.status), ' ', h('b', {}, g.gate), ' — ', g.reason)))) : null,
    h('section', {}, h('h2', {}, '過去実績の証拠'), evList(past), h('h2', {}, '現在の状態・需要の証拠'), evList(cur)),
    p.financial.length ? h('section', {}, h('h2', {}, '収益・規模の主張'), h('div', { class: 'notice' }, '実績値・推定値・自己申告・未確認を区別しています。自己申告は検証済みの事実ではありません。'), h('ul', { class: 'small' }, p.financial.map((f) => h('li', {}, h('span', { class: 'chip' }, CLAIM_JA[String(f.claim_type)] ?? str(f.claim_type)), ` ${str(f.metric)}: ${str(f.value)} `, f.quote ? h('q', {}, String(f.quote)) : null, ' — ', ext(f.source_url, '出典'))))) : null,
    p.rights?.length ? h('section', {}, h('h2', {}, '権利台帳'), h('p', { class: 'small muted' }, 'コード・データ・文章・画像・商標を個別に記録しています。権利不明・利用不可のものは使いません。ライセンス全文と適用範囲は下の「権利情報」で確認してください。'),
      h('ul', { class: 'list ledger' }, p.rights.map((r) => h('li', { class: 'card small' }, h('b', {}, RIGHT_KIND_JA[r.kind as keyof typeof RIGHT_KIND_JA] ?? str(r.kind)), ' ',
        h('span', { class: `chip ${ledgerClass(r.status)}` }, RIGHT_STATUS_JA[r.status as keyof typeof RIGHT_STATUS_JA] ?? str(r.status)), r.license ? ` ${String(r.license)}` : '', ` — ${str(r.conditions)}`,
        h('div', { class: 'muted' }, `範囲: ${str(r.scope)} ・ 確認 ${str(r.checked_at).slice(0, 10) || '未記録'} ・ `, r.source_url ? ext(r.source_url, '取得元') : '取得元 未記録'))))) : null,
    p.applied?.length ? h('section', {}, h('h2', {}, 'この資産を使った改善提案'), h('ul', { class: 'small' }, p.applied.map((x) => h('li', {}, link('/evolution', `${String(x.project_id).toUpperCase()}: ${str(x.title)}`), ` ・ ${IMP_STATUS_JA[String(x.status)] ?? str(x.status)}`)))) : null,
    p.licenses.length ? h('section', {}, h('h2', {}, '権利情報（ライセンス一次判定）'), ...p.licenses.map((l) => h('div', { class: 'card small' }, h('p', {}, h('span', { class: 'chip' }, str(l.detected_spdx)), ' ', h('span', { class: 'chip' }, `区分: ${str(l.license_category)}`), ' ', h('span', { class: 'chip' }, `商用: ${str(l.commercial_use)}`)), h('pre', {}, str(l.scope_note)), l.license_text ? h('details', {}, h('summary', {}, 'LICENSE全文'), h('pre', {}, String(l.license_text))) : h('p', { class: 'muted' }, 'LICENSE全文: 未取得')))) : null,
    h('section', {}, h('h2', {}, 'セキュリティ'), p.security.length ? h('ul', { class: 'small' }, p.security.map((s) => h('li', {}, h('span', { class: `chip ${s.fixed ? 'good' : 'bad'}` }, `${str(s.severity)}${s.fixed ? '・修正済' : '・未修正'}`), ` ${str(s.advisory_id)} ${str(s.summary)} `, ext(s.url, '詳細')))) : h('p', { class: 'small muted' }, a.asset_type === 'repository' ? '既知のアドバイザリなし、または未照会（未照会の場合はゲートが「未確認」）' : '対象外/未監査')),
    detail.length ? h('section', {}, h('h2', {}, '技術・事業情報'), h('div', { class: 'card table-wrap' }, h('table', { class: 'kv-table' }, h('tbody', {}, detail.map(([k, v]) => h('tr', { class: String(v).length > 22 || /^https?:|^[[{]/.test(String(v)) ? 'wide' : '' }, h('th', { scope: 'row' }, DETAIL_JA[k] ?? k), h('td', {}, detailValue(k, v)))))))) : null,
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
    if (e instanceof AuthExpiredError) render(h('h1', {}, 'ログインが必要です'), h('p', { class: 'lead' }, 'Cloudflare Access のログイン有効期限が切れました。再読み込みするとログイン画面が開きます。'), h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, '再ログイン'));
    else if (e instanceof OfflineError) render(h('h1', {}, 'オフラインです'), h('p', { class: 'lead' }, 'データは端末に保存していないため、接続が戻ってから表示します。'), h('button', { type: 'button', onclick: route }, '再試行'));
    else render(h('h1', {}, '読み込みに失敗しました'), h('p', { class: 'notice', role: 'alert' }, String(e instanceof Error ? e.message : e)), h('button', { type: 'button', onclick: route }, '再試行'));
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

// offline / back online
window.addEventListener('offline', () => banner('オフラインです。接続が戻ると最新データを表示します。', undefined, true));
window.addEventListener('online', () => { banner(null); route(); });
// re-fetch when the installed app returns to the foreground after a while (iOS keeps standalone apps suspended)
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > 10 * 60_000 && !main.querySelector('input:focus, textarea:focus')) route();
});

// service worker: a new deploy activates by itself (skipWaiting); the page reloads onto the new version unless the
// owner is typing, in which case a banner offers the reload. Only the static shell is involved (no data is cached).
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller; // first install: nothing to refresh
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (document.querySelector('input:focus, textarea:focus, select:focus')) banner('新しいバージョンに更新しました。', { label: '再読み込み', run: () => location.reload() });
    else { reloading = true; location.reload(); }
  });
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    // a worker from the earlier "wait for the owner" model may still be waiting: let it take over now
    const activate = (w: ServiceWorker | null) => w?.postMessage('skip-waiting');
    activate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') activate(w); });
    });
    // check for a new deploy when the app comes back to the foreground
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
route();
