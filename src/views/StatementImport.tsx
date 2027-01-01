import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store';
import { Icon } from '../components/Icons';
import { Modal } from '../components/ui';
import { EXPENSE_GROUPS } from '../lib/model';
import { payeeKey, Plan, planImport, Statement } from '../lib/statement';
import { PasswordNeeded, readStatement } from '../lib/statementFile';

const SECTIONS: { id: Plan['section']; t: string; d: string }[] = [
  { id: 'check', t: '확인해 주세요', d: '분류를 고르면 다음부터는 알아서 그렇게 넣어요' },
  { id: 'auto', t: '자동으로 분류했어요', d: '틀린 곳이 있으면 분류만 바꿔주세요' },
  { id: 'dup', t: '이미 기입된 것 같아요', d: '두 번 들어가지 않게 빼두었어요' },
];
const md = (iso: string) => `${Number(iso.slice(5, 7))}.${iso.slice(8)}`;
const won = (n: number) => `${n.toLocaleString()}원`;

/** 계좌 거래내역 → 읽기(비밀번호) → 분류 확인 → 한 번에 기입 */
export default function StatementImport({ file, onClose, onDone }: { file: File; onClose: () => void; onDone: () => void }) {
  const { data, commitStatement } = useApp();
  const [st, setSt] = useState<Statement | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [err, setErr] = useState('');
  const [ask, setAsk] = useState<'' | 'first' | 'wrong'>('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [touched, setTouched] = useState<Record<string, string>>({});

  const read = async (password?: string) => {
    setBusy(true); setErr('');
    try { const s = await readStatement(file, password); setSt(s); setPlans(planImport(s, data)); setAsk(''); }
    catch (e: any) { if (e instanceof PasswordNeeded) setAsk(e.wrong ? 'wrong' : 'first'); else setErr(e?.message ?? '파일을 읽지 못했어요'); }
    setBusy(false);
  };
  useEffect(() => { read(); }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  // 같은 곳에서 나간 돈은 한 줄로 묶는다
  const groups = useMemo(() => {
    const mp = new Map<string, { id: string; key: string; section: Plan['section']; rows: Plan[] }>();
    for (const p of plans) { const key = payeeKey(p.payee), id = `${p.section}:${key}`; const g = mp.get(id) ?? { id, key, section: p.section, rows: [] }; g.rows.push(p); mp.set(id, g); }
    const sum = (r: Plan[]) => r.reduce((a, p) => a + p.amount, 0);
    return [...mp.values()].map((g) => ({ ...g, sum: sum(g.rows) })).sort((a, b) => b.sum - a.sum);
  }, [plans]);

  const on = plans.filter((p) => p.on), onSum = on.reduce((a, p) => a + p.amount, 0), total = plans.reduce((a, p) => a + p.amount, 0);
  const setCat = (g: (typeof groups)[number], v: string) => {
    const [group, item] = v.split('|'), ids = new Set(g.rows.map((r) => r.key));
    setPlans((ps) => ps.map((p) => (ids.has(p.key) ? { ...p, group, item, on: p.section === 'dup' ? p.on : true, sure: true } : p)));
    setTouched((t) => ({ ...t, [g.key]: v }));
  };
  const toggle = (keys: string[], v: boolean) => { const s = new Set(keys); setPlans((ps) => ps.map((p) => (s.has(p.key) ? { ...p, on: v } : p))); };
  const toggleGroup = (g: (typeof groups)[number], v: boolean) => {
    toggle(g.rows.map((r) => r.key), v);
    if (g.section !== 'dup') setTouched((t) => ({ ...t, [g.key]: v ? `${g.rows[0].group}|${g.rows[0].item}` : '-' }));
  };

  if (!st) return (
    <Modal open onClose={onClose}>
      <h2>{ask ? '비밀번호가 걸린 파일이에요' : err ? '거래내역을 읽지 못했어요' : '거래내역을 읽고 있어요'}</h2>
      <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>{file.name}</div>
      {ask && (
        <form onSubmit={(e) => { e.preventDefault(); if (pw) read(pw); }}>
          <p>은행 파일은 보통 <b>생년월일 6자리</b>나 사업자번호가 비밀번호예요. 비밀번호는 저장하지 않아요.</p>
          <input autoFocus className="inp" type="password" aria-label="파일 비밀번호" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="파일 비밀번호" style={{ width: '100%' }} />
          {ask === 'wrong' && <div style={{ color: 'var(--neg)', fontSize: 14, marginTop: 8 }} role="alert">비밀번호가 맞지 않아요. 다시 확인해주세요.</div>}
          <div className="modal-actions"><button type="button" className="btn ghost" onClick={onClose}>취소</button><button className="btn primary" disabled={!pw || busy}>{busy ? '여는 중…' : '열기'}</button></div>
        </form>
      )}
      {err && <><p role="alert">{err}</p><div className="modal-actions"><button className="btn primary" onClick={onClose}>닫기</button></div></>}
    </Modal>
  );

  return (
    <Modal open wide onClose={() => { /* 고르던 내용이 사라지지 않게 버튼으로만 닫는다 */ }}>
      <div className="stmt-head">
        <h2>{st.from.slice(2).replace(/-/g, '.')} ~ {st.to.slice(2).replace(/-/g, '.')} 출금 {plans.length}건, {won(total)}</h2>
        <div className="muted" style={{ fontSize: 14, marginTop: 6 }}>
          {file.name}{st.deposits > 0 && ` · 입금 ${st.deposits}건(${won(st.depositSum)})은 매출과 겹칠 수 있어 넣지 않아요`}
        </div>
        {st.balanceBad > 0 && <div className="warn-box" style={{ marginTop: 12 }}>잔액과 맞지 않는 줄이 {st.balanceBad}개 있어요. 빠지거나 잘못 읽은 거래가 없는지 원본과 비교해주세요. 엑셀 파일로 올리면 더 정확해요.</div>}
      </div>
      <div className="stmt-body">
        {SECTIONS.map((s) => {
          const gs = groups.filter((g) => g.section === s.id); if (!gs.length) return null;
          return (
            <section key={s.id}>
              <div className="stmt-sec">{s.t}<span>{gs.reduce((a, g) => a + g.rows.length, 0)}건 · {s.d}</span></div>
              {gs.map((g) => {
                const r = g.rows[0], n = g.rows.filter((x) => x.on).length, all = n === g.rows.length;
                return (
                  <React.Fragment key={g.id}>
                    <div className={`stmt-row ${n ? '' : 'off'}`}>
                      <input type="checkbox" className="chk" aria-label={`${r.payee} 넣기`} checked={all} ref={(el) => { if (el) el.indeterminate = n > 0 && !all; }} onChange={(e) => toggleGroup(g, e.target.checked)} />
                      <div className="who"><b title={r.payee}>{r.payee}</b><span>{g.rows.length > 1 ? `${g.rows.length}건` : md(r.date)}{r.why && !(touched[g.key] && g.section === 'check') ? ` · ${r.why}` : ''}</span></div>
                      <select className={`mini ${r.sure ? '' : 'unset'}`} aria-label={`${r.payee} 분류`} value={r.sure ? `${r.group}|${r.item}` : r.item === '기타' ? '' : `${r.group}|${r.item}`} onChange={(e) => e.target.value && setCat(g, e.target.value)}>
                        {!r.sure && r.item === '기타' && <option value="">{r.on ? '기타 (분류 고르기)' : '분류 고르기'}</option>}
                        {EXPENSE_GROUPS.map((x) => <optgroup key={x.name} label={x.name}>{x.items.map((it) => <option key={it} value={`${x.name}|${it}`}>{it}</option>)}</optgroup>)}
                      </select>
                      <div className="sum num">{g.sum.toLocaleString()}</div>
                      {g.rows.length > 1 ? <button className="icon-btn" aria-label={`${r.payee} 거래 펼치기`} aria-expanded={!!open[g.id]} onClick={() => setOpen((o) => ({ ...o, [g.id]: !o[g.id] }))}><Icon name={open[g.id] ? 'chevronDown' : 'chevron'} size={15} /></button> : <span />}
                    </div>
                    {open[g.id] && g.rows.map((x) => (
                      <label key={x.key} className="stmt-tx">
                        <input type="checkbox" className="chk" checked={x.on} onChange={(e) => toggle([x.key], e.target.checked)} />
                        <span className="num">{md(x.date)} {x.time}</span><span className="muted">{x.section === 'dup' ? x.why : x.note || x.method}</span><span className="sum num">{x.amount.toLocaleString()}</span><span />
                      </label>
                    ))}
                  </React.Fragment>
                );
              })}
            </section>
          );
        })}
        {!plans.length && <p>이 파일에는 출금 내역이 없어요.</p>}
      </div>
      <div className="stmt-foot">
        <div style={{ flex: 1 }}><b className="num">{on.length}건 · {won(onSum)}</b>{total > onSum && <span className="muted num" style={{ fontSize: 13 }}> · {won(total - onSum)}은 빼고</span>}</div>
        <button className="btn ghost" onClick={onClose}>취소</button>
        <button className="btn primary" disabled={!on.length || busy} onClick={async () => { setBusy(true); await commitStatement(plans, touched); onDone(); }}><Icon name="check" size={16} stroke={2.2} />지출에 기입하기</button>
      </div>
    </Modal>
  );
}
