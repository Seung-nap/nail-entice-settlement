// 거래내역 파일 읽기 — 엑셀(.xlsx/.xls/웹페이지형 .xls)·CSV·PDF, 비밀번호 걸린 파일 포함. 전부 이 컴퓨터 안에서만 처리한다.
import * as XLSX from 'xlsx';
import { parseTables, pdfToTables, PdfItem, Statement, Table } from './statement';

export class PasswordNeeded extends Error { constructor(public wrong: boolean) { super('password'); } }

const cmaps = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/{KSC,UniKS,Adobe-Korea1}*.bcmap', { query: '?inline', import: 'default' });
/** 한글 글꼴이 파일에 안 들어 있는 은행 PDF용 글자표 — 앱 안에 넣어둔 것을 쓴다 */
class CMapReaderFactory {
  async fetch({ name }: { name: string }) {
    const load = cmaps[`/node_modules/pdfjs-dist/cmaps/${name}.bcmap`];
    if (!load) throw new Error(`cmap ${name}`);
    const b64 = (await load()).split(',')[1];
    return { cMapData: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), isCompressed: true };
  }
}

async function readPdf(buf: ArrayBuffer, password?: string): Promise<Table[]> {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.mjs' as string)]);
  (globalThis as any).pdfjsWorker = worker;     // 설치된 앱(file://)에서는 워커 파일을 따로 못 띄우므로 같은 창에서 처리
  const task = pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)), password, CMapReaderFactory, cMapUrl: 'bundled/', useWorkerFetch: false, isEvalSupported: false, disableFontFace: true } as any);
  let doc;
  try { doc = await task.promise; } catch (e: any) { if (e?.name === 'PasswordException') throw new PasswordNeeded(!!password); throw new Error('PDF를 열지 못했어요. 파일이 깨지지 않았는지 확인해주세요.'); }
  const pages: PdfItem[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push(tc.items.flatMap((it: any) => {
      if (!it.str?.trim()) return [];
      const t = pdfjs.Util.transform(vp.transform, it.transform);
      return [{ s: it.str, x: t[4], y: t[5], w: it.width, h: Math.hypot(t[2], t[3]) || it.height || 9 }];
    }));
  }
  await task.destroy();
  if (!pages.some((p) => p.length)) throw new Error('사진으로 된 PDF라 글자를 읽을 수 없어요. 은행 앱·홈페이지에서 거래내역을 엑셀이나 PDF로 직접 내려받아 주세요.');
  return pdfToTables(pages);
}

const sheetsOf = (wb: XLSX.WorkBook): Table[] => wb.SheetNames.map((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) as Table);
function decodeText(u8: Uint8Array) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch { return new TextDecoder('euc-kr').decode(u8); }
}

async function readSheet(buf: ArrayBuffer, password?: string): Promise<Table[]> {
  const u8 = new Uint8Array(buf);
  const ole = u8[0] === 0xd0 && u8[1] === 0xcf, zip = u8[0] === 0x50 && u8[1] === 0x4b;
  if (!ole && !zip) return sheetsOf(XLSX.read(decodeText(u8), { type: 'string', raw: true }));
  let locked = ole && XLSX.CFB.read(u8, { type: 'array' }).FullPaths.some((p: string) => /EncryptedPackage/i.test(p));
  if (!locked) try { return sheetsOf(XLSX.read(u8, { type: 'array' })); } catch (e: any) { if (!/password|encrypt/i.test(String(e?.message))) throw new Error('엑셀 파일을 열지 못했어요. 파일이 깨지지 않았는지 확인해주세요.'); locked = true; }
  if (!password) throw new PasswordNeeded(false);
  if (!window.api) throw new Error('비밀번호가 걸린 엑셀은 설치된 프로그램에서만 열 수 있어요.');
  const open = await window.api.decryptOffice(buf, password);
  if (!open) throw new PasswordNeeded(true);
  return sheetsOf(XLSX.read(new Uint8Array(open), { type: 'array' }));
}

export async function readStatement(f: File, password?: string): Promise<Statement> {
  const buf = await f.arrayBuffer(), head = new Uint8Array(buf.slice(0, 5));
  const pdf = String.fromCharCode(...head).startsWith('%PDF');
  return parseTables(await (pdf ? readPdf(buf, password) : readSheet(buf, password)));
}
