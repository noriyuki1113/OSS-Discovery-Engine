// DOMAIN REBIRTH ENGINE — pure rules (no I/O).
// Purpose: find past digital businesses (a site + often an open-source repository) whose domain has lapsed or is
// about to, and judge whether the BUSINESS can be lawfully rebuilt. It is not a used-domain search:
//  - domain, website content, source code and brand are four separate rights, judged separately;
//  - getting the domain never gives the old site's copyright or brand;
//  - backlinks / search ranking value are deliberately NOT measured or scored (no SEO use of expired domains);
//  - restoring the old service as-is, or presenting as the old operator, is never proposed.
import type { RdapSummary } from '../collectors/public-apis.ts';
import type { ArchivedPage } from '../collectors/public-apis.ts';
import type { LicenseCategory } from './license.ts';
import { registrableDomain } from './url.ts';

export const RULES_VERSION = 'domain-rebirth:v1';

export const PROHIBITED_USES = [
  '旧サービスを無断で復元すること（旧サイトの文章・画像・デザインの再掲載を含む）',
  '旧運営者・旧プロジェクトになりすますこと（旧名称・ロゴを使い、同じ運営者だと誤認させること）',
  '被リンクや検索順位の引き継ぎを目的に期限切れドメインを使うこと（転送・リンク集・中身の薄いページ）',
];

// ------------------------------------------------------------------ hosts that are platforms, not a project's own domain
const PLATFORM_DOMAINS = new Set([
  'github.com', 'github.io', 'githubusercontent.com', 'git.io', 'gitlab.com', 'gitlab.io', 'bitbucket.org', 'gitee.com', 'sourceforge.net', 'codeberg.org',
  'readthedocs.io', 'readthedocs.org', 'rtfd.io', 'gitbook.io', 'netlify.app', 'netlify.com', 'vercel.app', 'herokuapp.com', 'pages.dev', 'workers.dev',
  'web.app', 'firebaseapp.com', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com', 'surge.sh', 'glitch.me', 'repl.co', 'fly.dev', 'onrender.com',
  'npmjs.com', 'npmjs.org', 'pypi.org', 'crates.io', 'docs.rs', 'go.dev', 'rubygems.org', 'nuget.org', 'packagist.org', 'docker.com', 'hub.docker.com',
  'twitter.com', 'x.com', 'youtube.com', 'youtu.be', 'medium.com', 'dev.to', 'zhihu.com', 'csdn.net', 'juejin.cn', 'bilibili.com', 'weibo.com', 'qq.com',
  'arxiv.org', 'google.com', 'blogspot.com', 'wordpress.com', 'notion.site', 'notion.so', 'substack.com', 'discord.gg', 'discord.com', 't.me',
  'linkedin.com', 'facebook.com', 'instagram.com', 'reddit.com', 'huggingface.co', 'kaggle.com', 'microsoft.com', 'apple.com', 'bit.ly', 'goo.gl',
  'wikipedia.org', 'stackoverflow.com', 'archive.org', 'apache.org', 'mozilla.org', 'chrome.google.com', 'colab.research.google.com', 'jsdelivr.net', 'unpkg.com',
]);

/** The registrable domain of a URL, or null for platforms / unsafe input. */
export function projectDomain(url: string | null | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
  const d = registrableDomain(host);
  return PLATFORM_DOMAINS.has(d) ? null : d;
}

/** "Website: https://…", "[Homepage](https://…)", "公式サイト：https://…" in a README (labelled links only). */
export function readmeSiteUrls(readme: string | null | undefined): string[] {
  if (!readme) return [];
  const label = '(?:official\\s+(?:web)?site|website|web\\s*site|home\\s*page|project\\s+site|公式サイト|公式ウェブサイト|ホームページ|官网|官方网站)';
  const res = [
    new RegExp(`\\[\\s*${label}\\s*\\]\\(\\s*(https?://[^\\s)]+)`, 'gi'),
    new RegExp(`${label}\\s*[:：]\\s*<?\\[?[^\\]\\n]{0,80}?\\]?\\(?\\s*(https?://[^\\s)>\\]]+)`, 'gi'),
    new RegExp(`<a[^>]+href=["'](https?://[^"']+)["'][^>]*>\\s*${label}\\s*</a>`, 'gi'),
  ];
  const out = new Set<string>();
  for (const re of res) for (const m of readme.matchAll(re)) out.add(m[1]!.replace(/[.,;]+$/, ''));
  return [...out].slice(0, 5);
}

// ------------------------------------------------------------------ registration state (RDAP)
export type AvailabilityState = 'available_maybe' | 'pending_delete' | 'redemption' | 'expired_grace' | 'expiring_soon' | 'registered' | 'restricted' | 'unknown';
export const AVAILABILITY_JA: Record<AvailabilityState, string> = {
  available_maybe: '取得可能の可能性',
  pending_delete: '削除待ち',
  redemption: '請戻し期間',
  expired_grace: '期限切れ（猶予期間）',
  expiring_soon: '期限間近',
  registered: '登録中',
  restricted: '照会制限',
  unknown: '未確認',
};
/** states worth watching daily and notifying about */
export const WATCH_STATES = new Set<AvailabilityState>(['available_maybe', 'pending_delete', 'redemption', 'expired_grace', 'expiring_soon']);

export interface Availability { state: AvailabilityState; reason: string }

export function classifyAvailability(r: RdapSummary | null, opts: { tldHasRdap: boolean | null; restricted?: boolean }, now = new Date()): Availability {
  if (opts.restricted) return { state: 'restricted', reason: '登録機関が RDAP 照会を制限しているため、登録状態を確認できない' };
  if (!r) return { state: 'unknown', reason: 'RDAP 照会に失敗した（次回再確認）' };
  if (!r.registered) {
    return opts.tldHasRdap
      ? { state: 'available_maybe', reason: 'RDAP に登録情報がない（このTLDはRDAP対応）。未登録の可能性が高いが、予約語・プレミアム価格の場合があるためレジストラで要確認' }
      : { state: 'unknown', reason: 'このTLDは RDAP に対応していない、または対応状況を確認できないため、登録状態は未確認' };
  }
  const st = r.status.map((s) => s.toLowerCase());
  if (st.some((s) => s.includes('pending delete'))) return { state: 'pending_delete', reason: 'RDAP の状態が「pending delete」（削除待ち）。削除後に一般登録できる可能性がある' };
  if (st.some((s) => s.includes('redemption period') || s.includes('pending restore'))) return { state: 'redemption', reason: 'RDAP の状態が「redemption period」（元の登録者が請け戻せる期間）' };
  const exp = r.expiresAt ? Date.parse(r.expiresAt) : NaN;
  if (Number.isFinite(exp) && exp < now.getTime()) return { state: 'expired_grace', reason: `有効期限 ${r.expiresAt!.slice(0, 10)} を過ぎているが登録は残っている（更新猶予期間の可能性）` };
  if (Number.isFinite(exp) && exp - now.getTime() < 45 * 86_400_000) return { state: 'expiring_soon', reason: `有効期限 ${r.expiresAt!.slice(0, 10)} まで45日未満（更新される可能性も高い）` };
  return { state: 'registered', reason: `登録中${r.expiresAt ? `（有効期限 ${r.expiresAt.slice(0, 10)}）` : ''}` };
}

// ------------------------------------------------------------------ spam / parking / repurposing history (Wayback)
export type SpamStatus = 'clean' | 'suspicious' | 'spam' | 'unknown';
export const SPAM_JA: Record<SpamStatus, string> = { clean: '問題なし', suspicious: '要注意', spam: 'スパム履歴あり', unknown: '未確認' };
export interface SpamFinding { timestamp: string; archiveUrl: string; kind: 'spam' | 'parked' | 'repurposed'; detail: string }
export interface SpamResult { status: SpamStatus; checked: number; findings: SpamFinding[] }

const SPAM_TERMS = /\b(online casino|casino bonus|sports betting|sportsbook|poker online|slot gacor|judi online|togel|viagra|cialis|levitra|online pharmacy|payday loans?|replica (?:watches|handbags)|essay writing service|porn|xxx videos|escort service|cbd gummies|bitcoin doubler)\b|オンラインカジノ|カジノボーナス|出会い系|アダルト動画|バイナリーオプション|闇金|博彩|赌场|娱乐城|澳门|彩票平台|色情/i;
const PARKED = /\b(this domain (?:name )?(?:is|may be) for sale|buy this domain|domain (?:is )?for sale|parked (?:free|domain)|domain parking|sedo(?:parking)?\.com|dan\.com|afternic|hugedomains|undeveloped\.com|this domain has expired)\b|このドメインは(?:販売|売却)|ドメインパーキング/i;

const words = (s: string | null) => new Set((s ?? '').toLowerCase().split(/[^a-z0-9぀-ヿ一-鿿]+/).filter((w) => w.length >= 3));

/** pages: yearly archived pages, oldest first. originalNames: project / site names known from ATLAS. */
export function spamCheck(pages: ArchivedPage[], originalNames: string[]): SpamResult {
  const usable = pages.filter((p) => p.title || p.text);
  if (!usable.length) return { status: 'unknown', checked: 0, findings: [] };
  const findings: SpamFinding[] = [];
  for (const p of usable) {
    const head = `${p.title ?? ''} ${p.description ?? ''}`;
    const inHead = SPAM_TERMS.exec(head)?.[0];
    const inText = [...new Set([...p.text.matchAll(new RegExp(SPAM_TERMS.source, 'gi'))].map((x) => x[0].toLowerCase()))];
    const hit = inHead ?? (inText.length >= 2 ? inText.join(', ') : null); // body text needs two different terms
    if (hit) findings.push({ timestamp: p.timestamp, archiveUrl: p.archiveUrl, kind: 'spam', detail: `スパム・不適切な語: ${hit.slice(0, 80)}` });
    else if (PARKED.test(`${head} ${p.text.slice(0, 1500)}`)) findings.push({ timestamp: p.timestamp, archiveUrl: p.archiveUrl, kind: 'parked', detail: '売り物・パーキングページ' });
  }
  // repurposing: the latest page shares no title words with the early pages or the project name, and is not parked
  const early = usable.slice(0, Math.max(1, Math.ceil(usable.length / 2)));
  const base = new Set([...early.flatMap((p) => [...words(p.title)]), ...originalNames.flatMap((n) => [...words(n)])]);
  const last = usable.at(-1)!;
  const lastWords = words(last.title);
  const langChanged = !!(early[0]?.lang && last.lang && early[0].lang.slice(0, 2).toLowerCase() !== last.lang.slice(0, 2).toLowerCase());
  if (usable.length >= 2 && lastWords.size && base.size && ![...lastWords].some((w) => base.has(w)) && !findings.some((f) => f.timestamp === last.timestamp)) {
    findings.push({ timestamp: last.timestamp, archiveUrl: last.archiveUrl, kind: 'repurposed', detail: `内容が別物に変わった可能性（最新の題名: ${(last.title ?? '').slice(0, 60)}${langChanged ? `、言語 ${early[0]!.lang}→${last.lang}` : ''}）` });
  }
  const status: SpamStatus = findings.some((f) => f.kind === 'spam') ? 'spam' : findings.length ? 'suspicious' : 'clean';
  return { status, checked: usable.length, findings };
}

// ------------------------------------------------------------------ four separate rights
export type RightStatus = 'ok' | 'conditional' | 'blocked' | 'unknown';
export const RIGHT_STATUS_JA: Record<RightStatus, string> = { ok: '利用可', conditional: '条件付き', blocked: '不可', unknown: '未確認' };
export interface RightAssessment { key: 'domain' | 'content' | 'code' | 'brand'; label: string; status: RightStatus; summary: string; holder: string; checks: string[] }

export interface RightsFacts {
  domain: string;
  availability: AvailabilityState;
  repo: { fullName: string; owner: string | null; licenseCategory: LicenseCategory | null; spdx: string | null } | null;
  names: string[];
}

export function assessRights(f: RightsFacts): RightAssessment[] {
  const av = f.availability;
  const domain: RightAssessment = {
    key: 'domain', label: 'ドメイン', holder: '現在の登録者（RDAP では氏名が非公開のことが多い）',
    status: av === 'available_maybe' || av === 'pending_delete' ? 'conditional' : av === 'registered' || av === 'expiring_soon' ? 'blocked' : av === 'redemption' || av === 'expired_grace' ? 'conditional' : 'unknown',
    summary:
      av === 'available_maybe' ? '一般登録で取得できる可能性がある。取得（購入）はオーナー承認が必要。手に入るのはドメイン名だけ'
        : av === 'pending_delete' ? '削除後に一般登録できる可能性がある。取得予約・入札はオーナー承認が必要'
          : av === 'redemption' || av === 'expired_grace' ? '元の登録者が更新・請け戻しできる期間。取得できるとは限らない'
            : av === 'registered' || av === 'expiring_soon' ? '登録中。登録者が手放すか、本人の合意による譲渡でしか取得できない（連絡はオーナー承認が必要）'
              : '登録状態を確認できていない',
    checks: [`https://rdap.org/domain/${f.domain}`],
  };
  const content: RightAssessment = {
    key: 'content', label: 'Webサイトの内容', status: 'blocked', holder: '旧サイトの作者・運営者',
    summary: '旧サイトの文章・画像・デザインの著作権は元の作者にあり、ドメインを取得しても移らない。Wayback の保存物は利用許諾ではない。再掲載は不可（許諾を得た場合を除く）',
    checks: [`https://web.archive.org/web/*/${f.domain}`],
  };
  const lc = f.repo?.licenseCategory ?? null;
  const code: RightAssessment = !f.repo
    ? { key: 'code', label: 'ソースコード', status: 'unknown', holder: '不明', summary: '関連する公開リポジトリが見つかっていない', checks: [] }
    : {
        key: 'code', label: 'ソースコード', holder: `リポジトリ所有者（${f.repo.owner ?? f.repo.fullName.split('/')[0]}）。リポジトリの譲渡は所有者本人だけが行える`,
        status: lc === 'permissive' || lc === 'public_domain' ? 'ok' : lc === 'weak_copyleft' || lc === 'strong_copyleft' || lc === 'network_copyleft' || lc === 'multiple' ? 'conditional' : lc === 'none' || lc === 'source_available' ? 'blocked' : 'unknown',
        summary:
          lc === 'permissive' || lc === 'public_domain' ? `${f.repo.spdx ?? 'パーミッシブ'}: フォーク・改変・商用利用が可能。著作権表示とライセンス文の保持が条件`
            : lc === 'weak_copyleft' || lc === 'strong_copyleft' || lc === 'network_copyleft' ? `${f.repo.spdx ?? 'コピーレフト'}: フォーク可能。改変部分の公開義務など条件あり${lc === 'network_copyleft' ? '（ネットワーク越しの提供でもソース公開義務）' : ''}`
              : lc === 'none' ? 'ライセンスなし: 著作権はすべて作者に留保。フォーク・再配布・改変版の公開はできない'
                : lc === 'source_available' ? 'ソース公開型（非OSS）: 商用・競合用途などに制限'
                  : lc === 'multiple' ? '複数ライセンス: ディレクトリごとに条件が異なるため全文確認が必要' : 'ライセンス未判定',
        checks: [`https://github.com/${f.repo.fullName}`],
      };
  const q = encodeURIComponent(f.names[0] ?? f.domain.split('.')[0]!);
  const brand: RightAssessment = {
    key: 'brand', label: 'ブランド（名称・ロゴ）', status: 'unknown', holder: '旧プロジェクト・旧運営者（商標登録があればその権利者）',
    summary: '商標は自動では確認していない。旧名称・ロゴを使うとなりすましや混同のおそれがあるため、再生するなら新しい名称で出すことを前提にする',
    checks: [`https://branddb.wipo.int/en/quicksearch?query=${q}`, 'https://www.j-platpat.inpit.go.jp/', `https://tmsearch.uspto.gov/search/search-results?query=${q}`],
  };
  return [domain, content, code, brand];
}

// ------------------------------------------------------------------ rebirth score (separate from the main 100-point score)
export type Linkage = 'backlink' | 'homepage' | 'readme' | 'none';
export const LINKAGE_JA: Record<Linkage, string> = { backlink: '相互リンク確認済み', homepage: 'GitHubのホームページ欄', readme: 'READMEの記載', none: '関連リポジトリなし' };

export interface RebirthFacts {
  availability: AvailabilityState;
  wayback: { activeYears: number; captures: number; last: string | null } | null;
  spam: SpamStatus;
  linkage: Linkage;
  repo: { stars: number; demandRatio: number | null; downloads: number | null; licenseCategory: LicenseCategory | null; language: string | null; synergyRatio: number | null } | null;
}
export interface RebirthPart { label: string; max: number; points: number; reason: string }
export interface RebirthResult { rules: string; score: number | null; excluded: string | null; parts: RebirthPart[]; notes: string[] }

export function rebirthScore(f: RebirthFacts, now = new Date()): RebirthResult {
  const notes = ['被リンク・検索順位などのSEO価値は評価に含めていない（期限切れドメインのSEO利用は禁止）'];
  const recentlyOperating = f.availability === 'registered' && !!f.wayback?.last && now.getTime() - Date.parse(f.wayback.last) < 180 * 86_400_000;
  if (f.spam === 'spam') return { rules: RULES_VERSION, score: null, excluded: 'スパム・不適切な用途に使われた履歴があるため対象外', parts: [], notes };
  if (recentlyOperating) return { rules: RULES_VERSION, score: null, excluded: '登録中で、直近180日以内にもサイトが公開されている（運営中のため再生の対象外）', parts: [], notes };

  const parts: RebirthPart[] = [];
  const w = f.wayback;
  const r = f.repo;
  // 過去の実績 25
  const yrs = w ? Math.min(12, w.activeYears * 2) : 0;
  const caps = w ? Math.min(5, Math.round(Math.log10(Math.max(1, w.captures)) * 2.5)) : 0;
  const stars = r ? Math.min(8, Math.round(Math.log10(Math.max(1, r.stars)) * 2)) : 0;
  parts.push({ label: '過去の実績', max: 25, points: yrs + caps + stars, reason: `Wayback で公開が確認できた年数 ${w?.activeYears ?? '未確認'}・保存回数 ${w?.captures ?? '未確認'}${r ? `・関連リポジトリのスター ${r.stars}` : ''}` });
  // 現在の需要 20
  const dem = r?.demandRatio != null ? Math.round(r.demandRatio * 14) : 0;
  const dl = r?.downloads != null ? Math.min(6, Math.round(Math.log10(Math.max(1, r.downloads)) * 1.2)) : 0;
  parts.push({ label: '現在の需要', max: 20, points: dem + dl, reason: r ? `関連リポジトリの現在の需要 ${r.demandRatio != null ? `${Math.round(r.demandRatio * 100)}%` : '未確認'}${r.downloads != null ? `・月間ダウンロード ${r.downloads}` : ''}` : '関連リポジトリがなく、現在の需要を測れない' });
  // 取得可能性 20
  const avPts: Record<AvailabilityState, number> = { available_maybe: 20, pending_delete: 16, redemption: 10, expired_grace: 8, expiring_soon: 4, registered: 0, restricted: 2, unknown: 2 };
  parts.push({ label: '取得可能性', max: 20, points: avPts[f.availability], reason: AVAILABILITY_JA[f.availability] });
  // ソースコードの権利 10
  const lc = r?.licenseCategory ?? null;
  const codePts = lc === 'permissive' || lc === 'public_domain' ? 10 : lc === 'weak_copyleft' ? 8 : lc === 'strong_copyleft' || lc === 'network_copyleft' || lc === 'multiple' ? 6 : 0;
  parts.push({ label: 'ソースコードの権利', max: 10, points: codePts, reason: r ? `ライセンス区分: ${lc ?? '未判定'}` : '関連リポジトリなし' });
  // 履歴の清潔さ 10
  parts.push({ label: '履歴の清潔さ', max: 10, points: f.spam === 'clean' ? 10 : f.spam === 'suspicious' ? 3 : 4, reason: SPAM_JA[f.spam] });
  // 関連付けの確かさ 5
  parts.push({ label: 'サイトとリポジトリの関連付け', max: 5, points: { backlink: 5, homepage: 3, readme: 2, none: 0 }[f.linkage], reason: LINKAGE_JA[f.linkage] });
  // 再開発の容易さ 5
  parts.push({ label: '再開発の容易さ', max: 5, points: codePts >= 6 && r?.language ? 5 : r ? 2 : 1, reason: codePts >= 6 && r?.language ? `フォーク可能なコードあり（${r.language}）` : r ? 'コードはあるがフォークに制約、または言語不明' : 'コードがなく、新規開発が必要' });
  // 相乗効果 5
  parts.push({ label: '既存事業との相乗効果', max: 5, points: r?.synergyRatio != null ? Math.round(r.synergyRatio * 5) : 0, reason: r?.synergyRatio != null ? `関連リポジトリの相乗効果 ${Math.round(r.synergyRatio * 100)}%` : '未評価' });
  if (f.availability === 'registered') notes.push('登録中のため、取得には登録者の合意が必要');
  if (f.spam === 'unknown') notes.push('スパム履歴は未確認（Wayback の内容を未取得）');
  return { rules: RULES_VERSION, score: parts.reduce((s, p) => s + p.points, 0), excluded: null, parts, notes };
}
