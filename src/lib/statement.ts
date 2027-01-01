// 계좌 거래내역(은행 엑셀·PDF) → 지출 자동 분류. 파일 읽기는 statementFile.ts, 여기는 순수 계산만.
import { AppData, Entry, EXPENSE_GROUPS, uid } from './model';
import { allEntries, ymOf } from './fixed';
import { pad, serialToIso } from './data';

export type Cell = string | number | null | undefined;
export type Table = Cell[][];
export interface PdfItem { s: string; x: number; y: number; w: number; h: number; }

/** 계좌에서 나간 돈 1건 */
export interface Tx { key: string; date: string; time: string; payee: string; note: string; amount: number; method: string; unclear?: boolean; /* 입금인지 출금인지 파일로 알 수 없음 */ }
export interface Statement {
  txs: Tx[];
  from: string; to: string;
  deposits: number; depositSum: number;    // 입금은 매출과 겹치므로 넣지 않고 건수만 알려준다
  balanceOk: number; balanceBad: number;   // 잔액으로 검산한 줄 수
  owner: string;
}

const norm = (v: Cell) => String(v ?? '').replace(/\s+/g, '').replace(/\((원|KRW|₩)\)|\[원\]/gi, '');
type Col = 'date' | 'time' | 'out' | 'in' | 'amt' | 'bal' | 'type' | 'status' | 'payee' | 'brief' | 'memo';
const HEAD: [Col, RegExp][] = [
  ['date', /^(거래|이용|승인|매출|사용|입출금|처리)?(일시|일자|날짜|년월일)$|^(거래|이용|승인|사용|매출)일$/],
  ['time', /^(거래|이용|승인|사용)?(시간|시각)$/],
  ['out', /^(출금|찾으신|지급|보낸|보내신|나간|인출)(하신)?(금액|액)?$/],
  ['in', /^(입금|맡기신|받은|받으신|들어온)(하신)?(금액|액)?$/],
  ['bal', /^(거래후|통장|현재|이체후)?(잔액|잔고)$|^(거래후|남은)(금액|잔액)$/],
  ['amt', /^(거래|이용|승인|사용|결제|매출|국내이용|입출금|입\/출금|국내)?금액$|^입출금액$/],
  ['type', /^(거래|입출금|입출|이용|입금\/출금)?(구분|유형|종류|형태|수단)$|^입금\/출금$/],
  ['status', /^(승인|처리|거래|매입)?(상태|결과)$|^취소(여부|구분)$/],
  ['payee', /^(이용|사용)?(하신)?가맹점(명)?$|^(이용|사용)(처|하신곳)$|^거래처(명)?$|받는(분|사람|이)|수취인|^상대(방|계좌예금주명?|계좌주명?|예금주)|^예금주명?$|^(거래|기재|상세)?내용$|^(거래)?기록사항$|통장표시|^내통장표시내용$/],
  ['brief', /^(거래)?적요$/],
  ['memo', /메모$|^비고$/],
];
const headOf = (v: Cell): Col | null => { const t = norm(v); if (!t || t.length > 14) return null; return HEAD.find(([, re]) => re.test(t))?.[0] ?? null; };
const isHeader = (cols: (Col | null)[]) => cols.includes('date') && (cols.includes('out') || cols.includes('amt'));

const MONEY = /^[-−–+△▲]?\s*[₩\\]?\s*[-−]?\d{1,3}(,\d{3})+(\.\d+)?원?$|^[-−–+△▲]?[₩\\]?\d+(\.\d+)?원?$/;
export function money(v: Cell): number | null {
  if (typeof v === 'number') return v;
  const t = norm(v); if (!t || t === '-' || !MONEY.test(t)) return null;
  const n = Number(t.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? (/[-−–△▲]/.test(t) ? -n : n) : null;
}
const DATE = /(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})|(?:^|\D)(20\d{2})(\d{2})(\d{2})(?!\d)|(?:^|[^\d.])(\d{2})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/;
const DATE_MD = /^\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})일?(?!\d)/;
const TIME = /(\d{1,2}):(\d{2})(?::\d{2})?/;
function dateOf(v: Cell, year: number): { iso: string; time: string } | null {
  if (typeof v === 'number') {
    if (v > 30000 && v < 80000) { const m = Math.round((v % 1) * 1440); return { iso: serialToIso(Math.floor(v)), time: m ? `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}` : '' }; }
    v = String(v);
  }
  const t = String(v ?? ''); const m = t.match(DATE);
  let y = 0, mo = 0, d = 0;
  if (m) [y, mo, d] = m[1] ? [+m[1], +m[2], +m[3]] : m[4] ? [+m[4], +m[5], +m[6]] : [2000 + +m[7], +m[8], +m[9]];
  else { const s = t.match(DATE_MD); if (!s) return null; [y, mo, d] = [year, +s[1], +s[2]]; }
  if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate()) return null;
  const tm = t.match(TIME);
  return { iso: `${y}-${pad(mo)}-${pad(d)}`, time: tm ? `${pad(+tm[1])}:${tm[2]}` : '' };
}

// ───────── PDF 글자 조각 → 표 ─────────
interface Tok { s: string; x0: number; x1: number; y: number; h: number; }
function toLines(items: PdfItem[]): Tok[][] {
  const its = items.filter((i) => i.s.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: PdfItem[][] = [];
  for (const it of its) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].y - it.y) < Math.max(2, Math.min(last[0].h, it.h) * .45)) last.push(it); else rows.push([it]);
  }
  return rows.map((r) => {
    const out: Tok[] = [];
    for (const it of r.sort((a, b) => a.x - b.x)) {
      const p = out[out.length - 1], gap = p ? it.x - p.x1 : 0;
      if (p && gap < it.h * .55) { p.s += (gap > it.h * .18 ? ' ' : '') + it.s.trim(); p.x1 = Math.max(p.x1, it.x + it.w); }
      else out.push({ s: it.s.trim(), x0: it.x, x1: it.x + it.w, y: it.y, h: it.h });
    }
    return out;
  });
}
const gapOf = (t: Tok, c: Tok) => Math.max(0, t.x0 - c.x1, c.x0 - t.x1);
const mid = (t: Tok) => (t.x0 + t.x1) / 2;
function nearest(t: Tok, cols: number[], heads: Tok[]) {
  return cols.reduce((best, c) => {
    const a = gapOf(t, heads[c]), b = gapOf(t, heads[best]);
    return a < b - .5 || (Math.abs(a - b) <= .5 && Math.abs(mid(t) - mid(heads[c])) < Math.abs(mid(t) - mid(heads[best]))) ? c : best;
  }, cols[0]);
}
export function pdfToTables(pages: PdfItem[][]): Table[] {
  const tables: Table[] = []; const loose: Table = [];
  let heads: Tok[] = [], kinds: (Col | null)[] = [];
  for (const items of pages) {
    const lines = toLines(items);
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
      // 머리글이 두 줄로 나뉜 은행도 있어 바로 위·아래 줄의 글자까지 같은 칸으로 묶는다
      const own = lines[i].map((t) => ({ ...t, own: t.s }));
      const ys = lines[i][0].y, hh = lines[i][0].h;
      const near = lines.filter((l, k) => k !== i && Math.abs(l[0].y - ys) < hh * 1.9).flat().filter((t) => !/\d/.test(t.s));
      const cols = own.map((c) => { const over = near.filter((t) => gapOf(t, c) === 0); return { ...c, s: [...over.filter((t) => t.y < c.y).map((t) => t.s), c.s, ...over.filter((t) => t.y > c.y).map((t) => t.s)].join('') }; });
      for (const t of near) if (headOf(t.s) && cols.every((c) => gapOf(t, c) > 0)) cols.push({ ...t, own: t.s });
      const ks = cols.map((c) => headOf(c.s) ?? headOf(c.own));
      if (isHeader(ks)) { heads = cols; kinds = ks; start = i + 1; break; }
    }
    if (!heads.length) { for (const l of lines) loose.push(l.map((t) => t.s)); continue; }
    const body = lines.slice(start);
    const all = heads.map((_, i) => i);
    const numCols = all.filter((i) => ['out', 'in', 'amt', 'bal'].includes(kinds[i]!));
    const txtCols = all.filter((i) => !['out', 'in', 'amt', 'bal', 'date', 'time'].includes(kinds[i]!));
    const dc = kinds.indexOf('date');
    const placed = body.map((l) => l.map((t) => {
      const s = norm(t.s);
      if (/^[-−+]?[₩\\]?\d{1,3}(,\d{3})+원?$/.test(s)) return { t, c: nearest(t, numCols, heads) };
      if (MONEY.test(s) || TIME.test(s) || (DATE.test(t.s) && gapOf(t, heads[dc]) < t.h * 4)) return { t, c: nearest(t, all, heads) };
      return { t, c: txtCols.length ? nearest(t, txtCols, heads) : dc };
    }));
    const isAnchor = (l: { t: Tok; c: number }[]) => l.some((p) => p.c === dc && (DATE.test(p.t.s) || DATE_MD.test(p.t.s)));
    const anchors = placed.filter((l) => l.length && isAnchor(l));
    const rows = anchors.map((a) => ({ y: a[0].t.y, cells: heads.map(() => [] as Tok[]) }));
    for (const l of placed) for (const p of l) {
      let bi = -1, bd = Infinity;
      rows.forEach((r, i) => { const d = Math.abs(r.y - p.t.y); if (d < bd) { bd = d; bi = i; } });
      if (bi >= 0 && bd < p.t.h * 2.4) rows[bi].cells[p.c].push(p.t);
    }
    tables.push([heads.map((h, i) => (headOf(h.s) === kinds[i] ? h.s : (h as Tok & { own: string }).own)), ...rows.map((r) => r.cells.map((c) => c.sort((a, b) => a.y - b.y || a.x0 - b.x0).map((t) => t.s).join(' ')))]);
    if (start) loose.push(...lines.slice(0, start - 1).map((l) => l.map((t) => t.s)));
  }
  return tables.length ? [...(loose.length ? [loose] : []), ...tables] : [loose];
}

// ───────── 표 → 거래 ─────────
interface Raw { date: string; time: string; out: number; in: number; sign: 0 | 1 | -1; abs: number; bal: number | null; payee: string; note: string; }
const TYPEISH = /^(체크|체크카드|카드|타행이체|당행이체|인터넷|모바일|스마트폰|전자금융|이체|자동이체|CMS|지로|펌뱅킹|오픈뱅킹|대체|ATM|CD|FB이체|공과금|BZ뱅크|E-?뱅킹)[가-힣]*$/i;

export function parseTables(tables: Table[]): Statement {
  const flat = tables.flatMap((t) => t.slice(0, 40)).map((r) => r.map((c) => String(c ?? '')).join(' ')).join('\n');
  const year = Number(flat.match(/(20\d{2})\s*[-./년]/)?.[1]) || new Date().getFullYear();
  const owner = flat.match(/(?:예금주명?|고객명|성\s*명|계좌주)\s*[:：]?\s*([가-힣]{2,5})(?:\s|님|$)/)?.[1] ?? '';
  const raws: Raw[] = []; let card = false;
  for (const t of tables) {
    const hi = t.findIndex((r) => isHeader(r.map(headOf)));
    if (hi < 0) continue;
    const ks = t[hi].map(headOf), at = (k: Col) => ks.indexOf(k), many = (k: Col) => ks.flatMap((x, i) => (x === k ? [i] : []));
    const isCard = at('bal') < 0 && at('out') < 0 && at('in') < 0 && t[hi].some((h) => /가맹점|이용처|사용처|이용금액|승인금액/.test(norm(h)));
    card = card || isCard;
    for (const r of t.slice(hi + 1)) {
      const d = dateOf(r[at('date')], year); if (!d) continue;
      const g = (k: Col) => (at(k) < 0 ? null : r[at(k)]);
      const txt = (is: number[]) => is.map((i) => String(r[i] ?? '').replace(/\s+/g, ' ').trim()).filter((s) => s && s !== '-');
      const payees = txt(many('payee')), brief = txt(many('brief')), memo = txt(many('memo')), type = txt([...many('type'), ...many('status')]);
      const cand = [...payees, ...brief, ...memo];
      const payee = cand.find((s) => !TYPEISH.test(s)) ?? cand[0] ?? type[0] ?? '';
      const note = [...new Set([...type, ...cand])].filter((s) => s !== payee).join(' ');
      let out = Math.abs(money(g('out')) ?? 0), inn = Math.abs(money(g('in')) ?? 0), sign: Raw['sign'] = 0, abs = 0;
      const a = money(g('amt'));
      if (!out && !inn && a != null) {
        abs = Math.abs(a);
        const ty = type.join(' ');
        if (isCard) { sign = a < 0 || /취소|거절/.test(ty) ? 1 : -1; }
        else if (a < 0) sign = -1;
        else if (/출금|지급|결제|찾/.test(ty)) sign = -1;
        else if (/입금|받/.test(ty)) sign = 1;
      } else { sign = out ? -1 : 1; abs = out || inn; }
      if (!abs) continue;
      const tm = d.time || String(g('time') ?? '').match(TIME)?.[0].slice(0, 5) || '';
      raws.push({ date: d.iso, time: tm, out, in: inn, sign, abs, bal: money(g('bal')), payee, note });
    }
  }
  if (!raws.length) for (const r of tables.flat()) {          // 머리글을 못 찾은 PDF: '날짜 … 금액 잔액' 줄
    const s = r.map((c) => String(c ?? '')).join(' ');
    const d = DATE.test(s) ? dateOf(s, year) : null; const ns = r.filter((c) => /,\d{3}/.test(String(c)) && money(c) != null);
    if (!d || ns.length < 2) continue;
    const a = money(ns[ns.length - 2])!, bal = money(ns[ns.length - 1])!;
    const text = r.filter((c) => !ns.includes(c) && !DATE.test(String(c)) && !TIME.test(String(c))).map(String);
    raws.push({ date: d.iso, time: d.time, out: 0, in: 0, sign: a < 0 ? -1 : 0, abs: Math.abs(a), bal, payee: text.find((x) => !TYPEISH.test(x)) ?? text[0] ?? '', note: text.join(' ') });
  }
  if (!raws.length) throw new Error('거래내역 표를 찾지 못했어요. 은행 앱·홈페이지에서 내려받은 거래내역 파일인지 확인해주세요 (거래일 · 출금액/거래금액 열이 필요해요).');

  // 잔액 검산: 앞뒤 잔액 차이가 입·출금과 맞는지. 방향을 모르는 줄은 잔액으로 정한다.
  const step = (i: number, j: number) => (raws[j]?.bal != null && raws[i].bal != null ? raws[i].bal! - raws[j].bal! : null);
  const fit = (off: number) => raws.filter((r, i) => { const s = step(i, i + off); return s != null && Math.abs(Math.abs(s) - r.abs) < 1; }).length;
  const off = fit(-1) >= fit(1) ? -1 : 1;
  let balanceOk = 0, balanceBad = 0;
  raws.forEach((r, i) => {
    const s = step(i, i + off);
    if (s == null) return;
    if (Math.abs(Math.abs(s) - r.abs) < 1) { r.sign = s < 0 ? -1 : 1; balanceOk++; } else balanceBad++;
  });
  if (raws.every((r) => r.sign === 0)) throw new Error('입금과 출금을 구분할 수 없는 파일이에요. 출금액·입금액이 나뉜 거래내역으로 다시 받아주세요.');
  // 비교할 앞 잔액이 없는 첫 줄 등: 적요로 짐작하고, 그래도 모르면 버리지 않고 '확인해 주세요'로 보여준다
  const unclear = new Set(raws.filter((r) => r.sign === 0 && !/체크|자동|CMS|지로|공과금|ATM|출금/i.test(r.note)));
  raws.forEach((r) => { if (r.sign === 0) r.sign = -1; });
  // 카드 이용내역: 취소 줄은 같은 가맹점·금액의 승인 줄과 함께 지운다
  if (card) for (const c of raws.filter((r) => r.sign === 1)) { const o = raws.find((r) => r.sign === -1 && r.abs === c.abs && payeeKey(r.payee) === payeeKey(c.payee)); if (o) o.abs = 0; }

  const seen = new Map<string, number>();
  const txs = raws.filter((r) => r.sign === -1 && r.abs).map((r): Tx => {
    const base = `${r.date}|${r.time}|${r.abs}|${r.bal ?? ''}|${payeeKey(r.payee)}`; const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    return { key: `${base}#${n}`, date: r.date, time: r.time, payee: r.payee || '(내용 없음)', note: r.note, amount: r.abs, method: methodOf(r, card), ...(unclear.has(r) ? { unclear: true } : {}) };
  });
  const ins = card ? [] : raws.filter((r) => r.sign === 1), ds = raws.map((r) => r.date).sort();
  return { txs, from: ds[0], to: ds[ds.length - 1], deposits: ins.length, depositSum: ins.reduce((a, r) => a + r.abs, 0), balanceOk, balanceBad, owner };
}
function methodOf(r: Raw, card: boolean) {
  const s = `${r.note} ${r.payee}`;
  if (card || /체크|카드|승인/.test(r.note)) return '카드';
  if (/자동|CMS|지로|공과금|펌뱅킹/i.test(s)) return '자동이체';
  if (/네이버페이|카카오페이|토스페이|간편결제|PAYCO/i.test(s)) return '간편결제';
  if (/ATM|현금/i.test(s)) return '현금';
  return '계좌이체';
}

// ───────── 자동 분류 ─────────
export const payeeKey = (s: string) => s.toLowerCase().replace(/주식회사|\(주\)|㈜|\(유\)|유한회사/g, '').replace(/[\s\-_.,*·/()[\]]/g, '').replace(/\d{3,}$/, '') || '(없음)';

/** 확인 없이는 넣지 않는 출금 — 지출이 아니거나 두 번 잡힐 수 있는 것 */
const HOLD: [RegExp, string][] = [
  [/(신한|삼성|현대|국민|KB|롯데|하나|우리|BC|비씨|NH|농협|씨티|카카오뱅크)\s*(신용)?카드(대금|결제|출금|\(주\)|㈜|주식회사|\s|$)|카드대금|신용카드결제|카드결제대금/i, '카드 대금 — 카드로 쓴 지출을 따로 적었다면 두 번 들어가요'],
  [/적금|예금|저축|펀드|증권|투자|청약|주식(?!회사)|업비트|빗썸|코인원/, '저축·투자 — 쓴 돈이 아니라 옮긴 돈이에요'],
  [/대출\s*(원금|상환)|원금\s*상환|원리금/, '대출 원금은 지출이 아니에요 (이자만 지출)'],
  [/ATM|현금\s*(인출|출금|지급)|CD\s*(출금|인출)|창구\s*출금/i, '현금 인출 — 어디에 쓴 돈인지 골라주세요'],
  [/(카카오페이|토스|네이버페이|페이코|머니)\s*(머니|포인트)?\s*충전/, '페이 충전 — 어디에 쓴 돈인지 골라주세요'],
];
/** 위에서부터 먼저 맞는 것으로 분류. ?로 끝나는 항목은 '분류 확인' 표시 */
const RULES: [RegExp, string, string][] = [
  [/월세|임대료|임차료|임대차/, '임대·관리', '월세'],
  [/관리비|관리사무소|관리단|빌딩관리/, '임대·관리', '관리비'],
  [/한국전력|한전|전기\s*(요금|세|료)|KEPCO/i, '공과금', '전기세'],
  [/상수도|상하수도|수도\s*(요금|세|료|사업)|아리수|수도$/, '공과금', '수도세'],
  [/도시가스|가스\s*(요금|비|료|공사)|삼천리|예스코|코원에너지|대성에너지|해양에너지|경동도시/, '공과금', '가스비'],
  [/SKT|SK텔레콤|에스케이텔레콤|휴대폰|핸드폰|알뜰폰|이동통신|모바일\s*요금|통신\s*요금/i, '공과금', '휴대폰 요금'],
  [/SK브로드밴드|에스케이브로드|브로드밴드|인터넷\s*(요금|료)|LG\s*U|LG유플러스|엘지유플러스|케이티(?!엑스)|^KT(?![GX&])|KT\s*(통신|요금|인터넷)/i, '공과금', '인터넷·통신비'],
  [/국민연금|건강보험|고용보험|산재보험|근로복지|4대\s*보험|사회보험/, '인건비', '4대보험'],
  [/퇴직금|퇴직연금/, '인건비', '퇴직금 적립'],
  [/급여|월급|알바|아르바이트|주급|인건비/, '인건비', '급여'],
  [/외주|프리랜서/, '인건비', '외주 인력'],
  [/부가(가치)?세/, '세금·보험·금융', '부가가치세'],
  [/종합소득세|종소세|소득세/, '세금·보험·금융', '종합소득세'],
  [/세무사|세무회계|세무법인|회계법인|기장료|삼쩜삼|자비스앤빌런즈/, '세금·보험·금융', '세무 기장료'],
  [/대출\s*이자|이자\s*(납입|출금|상환)|대출이자/, '세금·보험·금융', '대출 이자'],
  [/국세|세무서|홈택스|지방세|위택스|이택스|재산세|주민세/, '세금·보험·금융', '부가가치세?'],
  [/화재|손해보험|해상보험|배상책임|손보/, '세금·보험·금융', '화재·배상보험'],
  [/생명보험|생명|보험/, '세금·보험·금융', '화재·배상보험?'],
  [/수수료/, '세금·보험·금융', '은행 수수료'],
  [/공비서|헤렌|콜라보살롱|핸드\s*SOS|핸드에스오에스|뷰티샵\s*포스|예약\s*(프로그램|관리)|네이버\s*예약|카카오헤어샵|포스\s*(이용|사용)료/i, '구독·프로그램', '예약·POS 프로그램'],
  [/어도비|ADOBE|캔바|CANVA|미리캔버스|미리디|CAPCUT|캡컷|OPENAI|CHATGPT|CLAUDE|ANTHROPIC|MIDJOURNEY/i, '구독·프로그램', '디자인·편집 앱'],
  [/멜론|지니뮤직|스포티파이|SPOTIFY|유튜브|YOUTUBE|벅스|플로\s*뮤직|브랜드라디오|매장음악/i, '구독·프로그램', '매장 음악'],
  [/ICLOUD|APPLE\.?COM|애플코리아|GOOGLE|구글|드롭박스|DROPBOX|마이박스/i, '구독·프로그램', '클라우드·저장공간'],
  [/NICE\s*정보|나이스\s*정보|나이스페이|KICC|한국정보통신|KSNET|케이에스넷|스마트로|토스플레이스|페이히어|KIS정보|단말기|밴\s*수수료/i, '구독·프로그램', '카드단말기·VAN'],
  [/FACEBK|FACEBOOK|페이스북|META\s*(PLATFORMS|ADS)?|인스타/i, '마케팅·광고', '인스타 광고'],
  [/네이버\s*(검색)?\s*광고|플레이스\s*광고|NAVER\s*AD|당근\s*(비즈|광고)|카카오\s*(모먼트|광고)|광고/i, '마케팅·광고', '네이버 플레이스 광고'],
  [/체험단|협찬|레뷰|리뷰노트/, '마케팅·광고', '체험단·협찬'],
  [/비즈하우스|명함|성원애드|레드프린팅|와우프레스|오프린트미|인쇄|프린팅|현수막|간판/, '마케팅·광고', '명함·쿠폰 인쇄'],
  [/파츠|스톤|스와로브|글리터/, '재료비', '파츠·스톤·글리터'],
  [/네일\s*팁|인조\s*팁|연장\s*(팁|재료)/, '재료비', '팁·연장재료'],
  [/리무버|아세톤/, '재료비', '리무버·소모품'],
  [/네일|NAIL|젤\s*(컬러|폴리시|네일)|아이스젤|다이아미|DIAMI|데싱디바|글루가|뷰티\s*재료|미용\s*재료|코스메틱|반짝이네/i, '재료비', '젤·컬러'],
  [/소독|살균|알코올|알콜/, '위생·소모품', '소독·살균용품'],
  [/장갑|마스크/, '위생·소모품', '장갑·마스크'],
  [/세탁|크린토피아|런드리|워시|타월|수건/, '위생·소모품', '타월·세탁'],
  [/물티슈|휴지|유한킴벌리/, '위생·소모품', '휴지·물티슈'],
  [/다이소|청소|생활용품/, '위생·소모품', '청소용품'],
  [/집진|필터/, '장비·유지보수', '집진기·필터'],
  [/네일\s*드릴|UV\s*램프|LED\s*램프/i, '장비·유지보수', '램프·드릴 구입'],
  [/인테리어|철물|페인트|도배|조명|설비|누수/, '장비·유지보수', '인테리어 보수'],
  [/이케아|IKEA|한샘|오늘의집|버킷플레이스|가구/i, '장비·유지보수', '가구·집기'],
  [/서비스센터|수리|A\/?S센터/i, '장비·유지보수', '장비 수리'],
  [/CJ대한통운|대한통운|한진택배|롯데택배|로젠|택배|우체국|우편|퀵서비스/, '교통·물류', '택배·배송비'],
  [/주차|파킹|PARKING/i, '교통·물류', '주차비'],
  [/주유|SK에너지|GS칼텍스|지에스칼텍스|에쓰오일|S-?OIL|오일뱅크|셀프주유|전기차\s*충전/i, '교통·물류', '주유비'],
  [/택시|카카오\s*T|카카오모빌리티|티머니|코레일|한국철도|SRT|버스|지하철|교통|하이패스|도로공사|쏘카/i, '교통·물류', '교통비'],
  [/세미나|교육|아카데미|학원|클래스\s*101|탈잉|원데이/, '교육·자기계발', '세미나·교육비'],
  [/큐넷|산업인력|자격증|자격시험|공모전|미용사중앙회/, '교육·자기계발', '자격증·공모전'],
  [/교보문고|예스24|YES24|알라딘|영풍문고|서점/i, '교육·자기계발', '도서·자료'],
  [/축의|부의|조의|화환|경조/, '기타 지출', '경조사비'],
  [/포장\s*(재|지|박스)|사은품|쇼핑백/, '고객 서비스', '포장·사은품'],
  [/스타벅스|투썸|이디야|메가\s*(엠지씨|MGC|커피)|컴포즈|빽다방|커피|카페|CAFE|COFFEE|베이커리|파리바게|뚜레쥬르|던킨|배스킨|공차|디저트|GS\s*25|지에스\s*25|^CU|씨유|세븐일레븐|이마트24|미니스톱|편의점/i, '식비·복리후생', '커피·간식'],
  [/배달의민족|배민|우아한형제|요기요|쿠팡이츠|식당|김밥|국밥|치킨|피자|분식|맥도날드|버거|롯데리아|맘스터치|서브웨이|마라탕|떡볶이|국수|칼국수|냉면|초밥|스시|돈까스|돈가스|갈비|고기|삼겹|족발|보쌈|곱창|반점|짬뽕|샐러드|도시락|밥상|푸드|본죽|순대|해장국|파스타|쌀국수/, '식비·복리후생', '식비'],
];

export interface Plan extends Tx { group: string; item: string; on: boolean; sure: boolean; why: string; section: 'check' | 'auto' | 'dup'; }

/** 받는 곳 이름만으로 분류를 고른다. 지난번에 사장님이 고친 분류(rules)가 항상 먼저. */
export function classify(tx: Pick<Tx, 'payee' | 'note'>, rules: Record<string, string>, owner = ''): Pick<Plan, 'group' | 'item' | 'on' | 'sure' | 'why'> {
  const etc = { group: '기타 지출', item: '기타' };
  const mine = rules[payeeKey(tx.payee)];
  if (mine === '-') return { ...etc, on: false, sure: false, why: '지난번에 뺀 곳이에요' };
  if (mine) { const [group, item] = mine.split('|'); return { group, item, on: true, sure: true, why: '지난번에 고른 분류' }; }
  const checkCard = /체크/.test(tx.note);
  for (const text of [tx.payee, tx.note]) {
    for (const [re, why] of HOLD) if (re.test(text) && !(checkCard && why.startsWith('카드 대금'))) return { ...etc, on: false, sure: false, why };
    if (text === tx.payee && owner && payeeKey(tx.payee) === owner) return { ...etc, on: false, sure: false, why: '내 계좌로 옮긴 돈 같아요' };
    for (const [re, group, it] of RULES) if (re.test(text)) { const unsure = it.endsWith('?'); return { group, item: unsure ? it.slice(0, -1) : it, on: true, sure: !unsure, why: unsure ? '항목이 맞는지 확인해주세요' : '' }; }
  }
  if (/^[가-힣]{2,4}(님)?$/.test(tx.payee.trim()) && !checkCard) return { ...etc, on: false, sure: false, why: '개인에게 보낸 돈 — 가게 지출이면 분류를 골라주세요' };
  return { ...etc, on: true, sure: false, why: '처음 보는 곳이에요 — 분류를 골라주세요' };
}

const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
/** 거래마다 분류하고, 이미 기입된 것(같은 파일 다시 올림 · 직접 기입 · 고정비)은 골라낸다 */
export function planImport(st: Statement, data: AppData): Plan[] {
  const done = new Set(data.entries.flatMap((e) => (e.bank ? [e.bank.key] : [])));
  const pool = allEntries(data).filter((e) => e.kind === '지출');
  const byBank = new Map(data.entries.flatMap((e) => (e.bank ? [[e.bank.key, e.id] as const] : [])));
  const used = new Set<string>(st.txs.flatMap((t) => byBank.get(t.key) ?? []));
  return st.txs.map((t) => {
    const c = classify(t, data.payeeRules ?? {}, st.owner);
    const dup = (why: string): Plan => ({ ...t, ...c, on: false, why, section: 'dup' });
    if (done.has(t.key)) return dup('지난번 계좌 내역에서 이미 기입했어요');
    const hit = pool.find((e) => !used.has(e.id) && (e.fixedId
      ? ymOf(e.date) === ymOf(t.date) && (e.amount === t.amount || (c.sure && c.group === e.group && c.item === e.item))
      : e.amount === t.amount && days(e.date, t.date) <= (e.bank ? 0 : 3)));
    if (hit) { used.add(hit.id); return dup(hit.fixedId ? `고정비 ‘${hit.item}’로 이미 들어가 있어요` : `${hit.date.slice(5).replace('-', '.')} ‘${hit.item}’로 이미 기입했어요`); }
    if (t.unclear) return { ...t, ...c, on: false, sure: false, why: '입금인지 출금인지 파일에 없어요 — 나간 돈이면 체크해주세요', section: 'check' };
    return { ...t, ...c, section: c.sure && c.on ? 'auto' : 'check' };
  });
}

/** 고른 거래를 데이터에 넣고, 사장님이 직접 고친 분류를 기억한다 */
export function applyImport(d: AppData, plans: Plan[], touched: Record<string, string>) {
  const batch = uid();
  for (const p of plans) if (p.on) {
    const e: Entry = { id: uid(), date: p.date, kind: '지출', group: p.group, item: p.item, title: p.payee, amount: p.amount, method: p.method, recurring: false, memo: '계좌 내역', bank: { key: p.key, batch } };
    d.entries.push(e);
  }
  d.payeeRules = { ...(d.payeeRules ?? {}), ...touched };
  return batch;
}
export const ALL_ITEMS = EXPENSE_GROUPS.flatMap((g) => g.items.map((i) => `${g.name}|${i}`));
