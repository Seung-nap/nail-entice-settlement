// 계좌 거래내역 → 지출 분류 테스트. 전부 지어낸 거래다(실제 거래내역을 여기 넣지 말 것).
// 실행: README '검증' 참고. 첫 인자로 폴더를 주면 은행별 모양의 시험 파일도 만들어 준다.
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { applyImport, parseTables, pdfToTables, planImport, PdfItem, Table } from '../src/lib/statement';
import { emptyData } from '../src/lib/model';
import { newFixed } from '../src/lib/fixed';

let bad = 0;
const chk = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); if (!ok) bad++; };

// [날짜, 시각, 적요, 내용, 출금, 입금]
type R = [string, string, string, string, number, number];
export const TX: R[] = [
  ['2026.10.01', '09:10:11', '자동이체', '상가월세 10월', 800000, 0],
  ['2026.10.02', '10:20:00', '체크카드', '네일몰 온라인', 152300, 0],
  ['2026.10.02', '12:31:20', '체크카드', '메가엠지씨커피 합정', 4500, 0],
  ['2026.10.02', '12:31:20', '체크카드', '메가엠지씨커피 합정', 4500, 0],
  ['2026.10.05', '08:00:00', '타행이체', '카드매출 입금', 0, 1250000],
  ['2026.10.06', '11:00:00', '공과금', '한국전력공사', 87650, 0],
  ['2026.10.07', '14:00:00', '인터넷', '홍길순', 300000, 0],
  ['2026.10.08', '00:10:00', '대체', '신한카드', 642000, 0],
  ['2026.10.10', '15:00:00', '체크카드', '쿠팡', 23900, 0],
  ['2026.10.12', '16:00:00', '체크카드', '다이소 서교점', 12000, 0],
  ['2026.10.13', '09:00:00', 'CMS', '국민건강보험공단', 132400, 0],
  ['2026.10.15', '18:00:00', 'ATM', 'ATM출금', 100000, 0],
  ['2026.10.20', '13:00:00', '모바일', '김사장', 500000, 0],
  ['2026.10.25', '19:00:00', '체크카드', 'FACEBK ADS', 55000, 0],
  ['2026.10.28', '10:00:00', '이체', '주식회사 비즈하우스', 33000, 0],
];
const START = 3000000;
let b = START; const BAL = TX.map((r) => (b += r[5] - r[4]));
const OUT = TX.filter((r) => r[4]).reduce((a, r) => a + r[4], 0);
const c = (n: number) => n.toLocaleString('en-US');

// A. 출금·입금 열이 나뉜 모양, 위에 계좌 정보, 최신순
const A: Table = [['거래내역조회'], ['예금주', '김사장', '조회기간', '2026.10.01 ~ 2026.10.31'], [],
  ['No', '거래일시', '적요', '보낸분/받는분', '송금메모', '출금액(원)', '입금액(원)', '잔액(원)', '거래점'],
  ...TX.map((r, i) => [TX.length - i, `${r[0]} ${r[1]}`, r[2], r[3], '', r[4] || 0, r[5] || 0, BAL[i], '강남'] as Table[number]).reverse(), ['', '합계', '', '', '', OUT, 1250000, '', '']];
// B. 부호 있는 거래금액 하나 + 거래구분
const B: Table = [['고객명 김사장님'], ['거래일시', '구분', '거래금액', '거래 후 잔액', '거래구분', '내용', '메모'],
  ...TX.map((r, i) => [`${r[0]} ${r[1]}`, r[4] ? '출금' : '입금', c(r[5] - r[4]), c(BAL[i]), r[2], r[3], ''] as Table[number])];
// C. 날짜·시간이 따로, 날짜는 8자리 숫자, 부호·구분 없음 → 잔액으로 입출금 판단
const C: Table = [['거래일자', '거래시간', '적요', '기재내용', '거래금액', '잔액'],
  ...TX.map((r, i) => [Number(r[0].replace(/\./g, '')), r[1], r[2], r[3], r[4] || r[5], BAL[i]] as Table[number])];
// D. 카드사 이용내역 — 취소 줄 포함
const D: Table = [['이용일', '이용가맹점명', '이용금액', '승인상태'], ['2026-10-02', '네일몰', '152,300', '승인'], ['2026-10-03', '이케아 고양점', '89,000', '승인'], ['2026-10-04', '이케아 고양점', '-89,000', '취소'], ['2026-10-05', '스타벅스', '6,500', '승인']];

const shape = (t: Table[]) => { const s = parseTables(t); return [s.txs.length, s.txs.reduce((a, x) => a + x.amount, 0), s.deposits, s.balanceBad, s.from, s.to]; };
const want = [14, OUT, 1, 0, '2026-10-01', '2026-10-28'];
chk('A 출금/입금 열', shape([A]), want);
chk('B 부호 금액', shape([B]), want);
chk('C 잔액으로 판단', shape([C]), want);
chk('D 카드 취소 제외', parseTables([D]).txs.map((t) => t.payee + t.amount), ['네일몰152300', '스타벅스6500']);

// E. PDF 글자 조각: 가운데 정렬 머리글, 오른쪽 정렬 금액, 날짜·시각 두 줄, 긴 이름 줄바꿈, 두 쪽
const W = (s: string) => [...s].reduce((a, ch) => a + (/[가-힣]/.test(ch) ? 9 : 5), 0);
const X = { date: 70, brief: 150, who: 250, out: 360, in: 440, bal: 530 };
const mk = (rows: number[], head: boolean): PdfItem[] => {
  const it: PdfItem[] = []; const put = (s: string, x: number, y: number, al: 'c' | 'r' | 'l' = 'c') => { const w = W(s); it.push({ s, w, h: 9, y, x: al === 'c' ? x - w / 2 : al === 'r' ? x - w : x }); };
  if (head) { put('거래내역 확인서', 300, 40); put('예금주 : 김사장', 60, 60, 'l'); put('조회기간 2026.10.01 ~ 2026.10.31', 60, 74, 'l'); }
  put('거래일시', X.date, 100); put('적요', X.brief, 100); put('받는분/보낸분', X.who, 100); put('출금액', X.out, 100); put('입금액', X.in, 100); put('거래후', X.bal, 94); put('잔액', X.bal, 106);
  rows.forEach((i, k) => { const r = TX[i], y = 130 + k * 32;
    put(r[0], X.date, y - 5); put(r[1], X.date, y + 6); put(r[2], X.brief, y);
    const [n1, ...n2] = r[3].split(' '); if (n2.length) { put(n1, X.who, y - 5); put(n2.join(' '), X.who, y + 6); } else put(n1, X.who, y);
    put(c(r[4]), X.out + 35, y, 'r'); put(c(r[5]), X.in + 35, y, 'r'); put(c(BAL[i]), X.bal + 35, y, 'r'); });
  put('- 1 / 2 -', 300, 780); return it;
};
const E = pdfToTables([mk([0, 1, 2, 3, 4, 5, 6, 7], true), mk([8, 9, 10, 11, 12, 13, 14], false)]);
chk('E PDF 두 쪽', shape(E), want);
chk('E PDF 줄바꿈 이름', parseTables(E).txs[1].payee, '네일몰 온라인');
// F. 머리글을 못 알아보는 PDF
const F = pdfToTables([TX.flatMap((r, i) => [r[0], r[3], c(r[4] || r[5]), c(BAL[i])].map((s, k) => ({ s, x: 50 + k * 120, y: 50 + i * 20, w: W(s), h: 9 })))]);
chk('F 머리글 없는 PDF', shape(F).slice(1, 4), [OUT, 1, 0]);
chk('F 방향 모르는 첫 줄은 확인 요청', planImport(parseTables(F), emptyData()).filter((p) => p.unclear).map((p) => [p.payee, p.on, p.section]), [['상가월세 10월', false, 'check']]);

// 분류
const data = emptyData();
const st = parseTables([A]); let plans = planImport(st, data);
const by = (s: string) => plans.find((p) => p.payee.includes(s))!;
const cat = (s: string) => { const p = by(s); return `${p.item}/${p.on ? 'on' : 'off'}/${p.section}`; };
for (const [s, w] of [['상가월세', '월세/on/auto'], ['네일몰', '젤·컬러/on/auto'], ['메가', '커피·간식/on/auto'], ['한국전력', '전기세/on/auto'], ['홍길순', '기타/off/check'], ['신한카드', '기타/off/check'], ['쿠팡', '기타/on/check'], ['다이소', '청소용품/on/auto'], ['건강보험', '4대보험/on/auto'], ['ATM', '기타/off/check'], ['김사장', '기타/off/check'], ['FACEBK', '인스타 광고/on/auto'], ['비즈하우스', '명함·쿠폰 인쇄/on/auto']]) chk(`분류 ${s}`, cat(s), w);
chk('내 계좌 이체', by('김사장').why, '내 계좌로 옮긴 돈 같아요');
chk('결제수단', [by('네일몰').method, by('상가월세').method, by('건강보험').method, by('홍길순').method], ['카드', '자동이체', '자동이체', '계좌이체']);

// 기입 → 같은 파일 다시 올리기 → 아무것도 두 번 안 들어간다
const nOn = plans.filter((p) => p.on).length;
applyImport(data, plans, { 홍길순: '인건비|급여', 쿠팡: '재료비|리무버·소모품', 신한카드: '-' });
chk('기입 건수(같은 커피 2잔 포함)', data.entries.length, nOn);
plans = planImport(parseTables([A]), data);
chk('다시 올려도 0건 중복', plans.filter((p) => p.on && data.entries.some((e) => e.bank?.key === p.key)).length, 0);
chk('분류 기억', [cat('홍길순'), by('신한카드').why], ['급여/on/auto', '지난번에 뺀 곳이에요']);
// 같은 기간을 다른 모양(열 구성이 다른 파일)으로 올려도 이미 넣은 건 중복으로 잡는다
plans = planImport(parseTables([D]), data);
chk('다른 파일의 같은 거래', by('네일몰').section, 'dup');
// 직접 기입·고정비와 겹치면 뺀다
const d2 = emptyData();
d2.fixed.push(newFixed({ group: '임대·관리', item: '월세', title: '', method: '자동이체', day: 25, from: 202609, memo: '', amount: 790000 }));
d2.entries.push({ id: 'x', date: '2026-10-07', kind: '지출', group: '공과금', item: '전기세', title: '', amount: 87650, method: '카드', recurring: false, memo: '' });
plans = planImport(st, d2);
chk('고정비와 겹침', [by('상가월세').section, by('상가월세').on], ['dup', false]);
chk('직접 기입과 겹침', by('한국전력').section, 'dup');

// 시험 파일 만들기
const dir = process.argv[2];
if (dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wb = (t: Table) => { const w = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(w, XLSX.utils.aoa_to_sheet(t as any), '거래내역'); return w; };
  fs.writeFileSync(`${dir}/a_kb.xlsx`, XLSX.write(wb(A), { type: 'buffer', bookType: 'xlsx' }));
  fs.writeFileSync(`${dir}/c_old.xls`, XLSX.write(wb(C), { type: 'buffer', bookType: 'biff8' }));
  const html = `<html><head><meta charset="utf-8"></head><body><table>${B.map((r) => `<tr>${r.map((x) => `<td>${x ?? ''}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
  fs.writeFileSync(`${dir}/b_web.xls`, html);
  fs.writeFileSync(`${dir}/b_utf8.csv`, B.map((r) => r.map((x) => `"${x ?? ''}"`).join(',')).join('\r\n'));
  const tr = (r: R, i: number) => `<tr><td>${r[0]}<br>${r[1]}</td><td>${r[2]}</td><td>${r[3]}</td><td class=r>${c(r[4])}</td><td class=r>${c(r[5])}</td><td class=r>${c(BAL[i])}</td></tr>`;
  fs.writeFileSync(`${dir}/e_print.html`, `<html><meta charset=utf-8><style>body{font:11px 'Malgun Gothic'}table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:5px;text-align:center}.r{text-align:right}tr{break-inside:avoid}td:nth-child(3){width:70px}tbody tr{height:90px}</style><h2>거래내역 확인서</h2><p>예금주 : 김사장 &nbsp; 조회기간 2026.10.01 ~ 2026.10.31</p><table><thead><tr><th>거래일시</th><th>적요</th><th>받는분/보낸분</th><th>출금액</th><th>입금액</th><th>거래후<br>잔액</th></tr></thead><tbody>${TX.map(tr).join('')}</tbody></table></html>`);
  fs.writeFileSync(`${dir}/rows.json`, JSON.stringify({ rows: TX.map((r, i) => [r[0], r[2], r[3], c(r[4]), c(r[5]), c(BAL[i])]), out: OUT }));
}
console.log(bad ? `${bad}개 실패` : '모두 통과'); process.exitCode = bad ? 1 : 0;
