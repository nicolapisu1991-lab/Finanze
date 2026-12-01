// csv.js — parsing CSV/XLSX, riconoscimento formati bancari, date/importi, deduplica e riconciliazione.
'use strict';

const CSV = (() => {
  /** Decodifica i byte: UTF-8 se valido, altrimenti Windows-1252 (tipico export banche IT). */
  function decode(buffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
    } catch {
      return new TextDecoder('windows-1252').decode(buffer);
    }
  }

  function detectDelimiter(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 30);
    let best = ';', bestScore = -1;
    for (const d of [';', ',', '\t', '|']) {
      const counts = lines.map(l => splitLine(l, d).length);
      const freq = {};
      counts.forEach(c => { if (c > 1) freq[c] = (freq[c] || 0) + 1; });
      const top = Object.entries(freq).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
      const score = top ? top[1] * 100 + Number(top[0]) : 0;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }

  function splitLine(line, d) { return parse(line, d)[0] || []; }

  /** Parser RFC4180 (virgolette, "" escape, a capo dentro i campi). */
  function parse(text, d) {
    const rows = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"' && field.trim() === '') { q = true; field = ''; }
      else if (c === d) { row.push(field.trim()); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field.trim()); rows.push(row); row = []; field = '';
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field.trim()); rows.push(row); }
    return rows.filter(r => r.some(c => c !== ''));
  }

  /* ---------- XLSX (Excel) senza librerie: zip + XML ---------- */
  async function unzip(buffer) {
    const v = new DataView(buffer), u8 = new Uint8Array(buffer), files = {};
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Il file non è un .xlsx valido');
    let p = v.getUint32(eocd + 16, true);
    const n = v.getUint16(eocd + 10, true), dec = new TextDecoder();
    for (let k = 0; k < n; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) break;
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
      const nameLen = v.getUint16(p + 28, true), extra = v.getUint16(p + 30, true), comment = v.getUint16(p + 32, true);
      const local = v.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      files[name] = { method, csize, local };
      p += 46 + nameLen + extra + comment;
    }
    return async name => {
      const f = files[name]; if (!f) return null;
      const start = f.local + 30 + v.getUint16(f.local + 26, true) + v.getUint16(f.local + 28, true);
      const data = u8.subarray(start, start + f.csize);
      if (f.method === 0) return dec.decode(data);
      const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(ds).text();
    };
  }

  /** Legge tutti i fogli: [{name, rows}]. */
  async function readXlsxAll(buffer) {
    const get = await unzip(buffer);
    const xml = s => new DOMParser().parseFromString(s, 'application/xml');
    const tags = (node, t) => [...node.getElementsByTagNameNS('*', t)];
    const ss = await get('xl/sharedStrings.xml');
    const shared = ss ? tags(xml(ss), 'si').map(si => tags(si, 't').map(t => t.textContent).join('')) : [];
    let list = [{ name: 'Foglio1', path: 'xl/worksheets/sheet1.xml' }];
    const wb = await get('xl/workbook.xml'), rels = await get('xl/_rels/workbook.xml.rels');
    if (wb && rels) {
      const relEls = tags(xml(rels), 'Relationship');
      const found = tags(xml(wb), 'sheet').map(s => {
        const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        const rel = relEls.find(r => r.getAttribute('Id') === rid); if (!rel) return null;
        const t = rel.getAttribute('Target');
        return { name: s.getAttribute('name') || '', path: t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '') };
      }).filter(Boolean);
      if (found.length) list = found;
    }
    const out = [];
    for (const s of list) {
      const sheet = await get(s.path);
      if (sheet) out.push({ name: s.name, rows: sheetRows(xml(sheet), shared, tags) });
    }
    if (!out.length) throw new Error('Foglio non trovato nel file Excel');
    return out;
  }
  async function readXlsx(buffer) { return (await readXlsxAll(buffer))[0].rows; }

  function sheetRows(doc, shared, tags) {
    const colIdx = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const rows = tags(doc, 'row').map(row => {
      const out = [];
      tags(row, 'c').forEach((c, i) => {
        const t = c.getAttribute('t'), r = c.getAttribute('r');
        const vEl = tags(c, 'v')[0];
        let val = '';
        if (t === 's') val = shared[+vEl?.textContent] ?? '';
        else if (t === 'inlineStr') val = tags(c, 't').map(x => x.textContent).join('');
        else if (vEl) {
          val = vEl.textContent;
          if (t !== 'str' && t !== 'b' && t !== 'e' && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(val)) {
            // arrotonda solo il "rumore" dei float (12.300000001); lascia intatte le frazioni vere (date con ora)
            const f = parseFloat(val), num = Math.round(f * 100) / 100;
            if (Math.abs(f - num) < 1e-6) val = Number.isInteger(num) ? String(num) : num.toFixed(2);
          }
        }
        out[r ? colIdx(r) : i] = String(val).trim();
      });
      for (let i = 0; i < out.length; i++) if (out[i] == null) out[i] = '';
      return out;
    });
    return rows.filter(r => r.some(c => c !== ''));
  }

  /** Trova la riga di intestazione saltando il preambolo ("Conto n.", "Saldo al"...). */
  function detectHeaderRow(rows) {
    const width = mode(rows.map(r => r.length).filter(n => n > 1));
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const r = rows[i];
      if (r.length < width) continue;
      const textual = r.filter(c => c && !looksNumeric(c) && !parseDate(c)).length;
      if (textual >= Math.max(2, Math.ceil(r.length * 0.6))) return i;
    }
    return 0;
  }

  function mode(arr) {
    const f = {}; let best = 0, bc = 0;
    arr.forEach(x => { f[x] = (f[x] || 0) + 1; if (f[x] > bc) { bc = f[x]; best = x; } });
    return best;
  }

  const looksNumeric = s => /^[-+(]?\s*(€|eur)?\s*[\d.,'\s]+\s*(€|eur)?\)?$/i.test(s.trim());

  /** "1.234,56" | "-12,50" | "1,234.56" | "€ 10" | "(5,00)" → centesimi interi, o null. */
  function parseAmount(s) {
    if (s == null) return null;
    let t = String(s).trim().replace(/\s|€|eur/gi, '').replace(/'/g, '').replace(/−/g, '-');
    if (!t) return null;
    let neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
    if (t.endsWith('-')) { neg = true; t = t.slice(0, -1); }
    if (t.startsWith('-')) { neg = !neg; t = t.slice(1); } else if (t.startsWith('+')) t = t.slice(1);
    const lc = t.lastIndexOf(','), ld = t.lastIndexOf('.');
    if (lc > -1 && ld > -1) {
      t = lc > ld ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    } else if (lc > -1) {
      t = /,\d{1,2}$/.test(t) && t.split(',').length === 2 ? t.replace(',', '.') : t.replace(/,/g, '');
    } else if (ld > -1) {
      if (!(/\.\d{1,2}$/.test(t) && t.split('.').length === 2)) t = t.replace(/\./g, '');
    }
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    const cents = Math.round(parseFloat(t) * 100);
    return neg ? -cents : cents;
  }

  /** Restituisce 'YYYY-MM-DD' o null. Preferisce il formato europeo giorno/mese. Accetta date seriali Excel. */
  function parseDate(s) {
    if (!s) return null;
    const t = String(s).trim().split(/[ T]/)[0];
    let m, y, mo, d;
    if (/^\d{5}(\.\d+)?$/.test(t)) { // data seriale Excel
      const n = Math.floor(parseFloat(t));
      if (n < 32874 || n > 73051) return null; // 1990–2099
      return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
    }
    if ((m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) [, y, mo, d] = m;
    else if ((m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) [, d, mo, y] = m;
    else if ((m = t.match(/^(\d{4})(\d{2})(\d{2})$/))) [, y, mo, d] = m;
    else return null;
    y = +y; mo = +mo; d = +d;
    if (y < 100) y += 2000;
    if (mo > 12 && d <= 12) [mo, d] = [d, mo];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || y < 1990 || y > 2100) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  const norm = s => String(s || '').toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

  const FIELDS = ['date', 'description', 'amount', 'debit', 'credit', 'category', 'fee', 'state', 'currency', 'account'];

  /** Indovina la mappatura colonne dai nomi delle intestazioni (IT/EN, Intesa, Revolut...). */
  function guessMapping(headers, rows) {
    const h = headers.map(norm);
    const find = (...pats) => {
      for (const p of pats) { const i = h.findIndex(x => p.test(x)); if (i > -1) return i; }
      return -1;
    };
    const map = {
      date: find(/^data( |$)(contabile|operazione)?/, /data contabile/, /data operazione/, /data di inizio/, /^started date/, /^data/, /date/, /valuta/),
      description: find(/descrizione( operazione)?$/, /causale/, /descrizione/, /dettagli/, /description/, /beneficiario|esercente|merchant/, /^operazione$/, /memo|note/),
      amount: find(/^importo( eur| euro)?$/, /^importo/, /^amount/, /ammontare/),
      debit: find(/^dare$/, /addebit/, /uscit/, /debit/),
      credit: find(/^avere$/, /accredit/, /entrat/, /credit/),
      category: find(/categoria/, /category/),
      fee: find(/commission/, /^fee$/, /^fees$/),
      state: find(/^stato$/, /^state$/, /^status$/),
      currency: find(/^valuta$/, /^currency$/, /^divisa$/),
      account: find(/^conto$/, /^account$/),
    };
    if (map.amount > -1) { map.debit = -1; map.credit = -1; }
    if (map.date < 0 && rows.length) map.date = headers.findIndex((_, i) => parseDate(rows[0][i]));
    return map;
  }

  const SKIP_STATE = /revert|declin|fail|annullat|rifiutat|stornat|cancel/i;

  /** Converte righe → movimenti normalizzati {date, amount(cent), description, categoryName, accountName}. */
  function toTransactions(rows, map, opts = {}) {
    const out = [], errors = [], skipped = [];
    const col = (r, f) => (map[f] > -1 ? (r[map[f]] ?? '') : '');
    rows.forEach((r, idx) => {
      if (map.state > -1 && SKIP_STATE.test(col(r, 'state'))) { skipped.push({ line: idx + 1, reason: 'annullato/rifiutato' }); return; }
      const cur = col(r, 'currency').toUpperCase();
      if (cur && !/^(EUR|€)$/.test(cur) && /^[A-Z]{3}$/.test(cur)) { skipped.push({ line: idx + 1, reason: `valuta ${cur}` }); return; }
      const date = parseDate(col(r, 'date'));
      let amount = null;
      if (map.amount > -1) amount = parseAmount(col(r, 'amount'));
      else {
        const deb = parseAmount(col(r, 'debit')), cre = parseAmount(col(r, 'credit'));
        if (deb != null || cre != null) amount = (cre ? Math.abs(cre) : 0) - (deb ? Math.abs(deb) : 0);
      }
      if (amount != null && opts.invert) amount = -amount;
      const fee = parseAmount(col(r, 'fee'));
      if (amount != null && fee) amount -= Math.abs(fee);
      const description = col(r, 'description').replace(/\s+/g, ' ').trim();
      if (!date || amount == null || amount === 0) { errors.push({ line: idx + 1, row: r }); return; }
      out.push({ date, amount, description, categoryName: col(r, 'category'), accountName: col(r, 'account') });
    });
    return { items: out, errors, skipped };
  }

  const dedupKey = t => `${t.date}|${t.amount}|${norm(t.description).slice(0, 60)}`;
  const keysOf = t => (t.keys && t.keys.length ? t.keys : t.source === 'csv' ? [dedupKey(t)] : []);
  const dayDiff = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

  /**
   * 1) Duplicati esatti contando le occorrenze: se in archivio la chiave compare N volte,
   *    le prime N occorrenze nel file sono duplicate, le successive nuove.
   * 2) Riconciliazione: un movimento della banca che corrisponde (stesso importo, data ±window giorni)
   *    a un movimento inserito a mano o da notifica non ancora riconciliato non viene duplicato:
   *    viene segnato come "match" e collegato a quello esistente.
   */
  function markDuplicates(incoming, existing, opts = {}) {
    const windowDays = opts.windowDays ?? 3;
    const have = new Map();
    existing.forEach(t => keysOf(t).forEach(k => have.set(k, (have.get(k) || 0) + 1)));
    const seen = new Map();
    const marked = incoming.map(t => {
      const k = dedupKey(t), n = (seen.get(k) || 0) + 1;
      seen.set(k, n);
      return { ...t, key: k, duplicate: n <= (have.get(k) || 0) };
    });
    if (opts.reconcile !== false) {
      const used = new Set();
      const cands = existing.filter(t => (t.source === 'manual' || t.source === 'auto') && !t.reconciled);
      marked.forEach(t => {
        if (t.duplicate) return;
        let best = null;
        for (const c of cands) {
          if (used.has(c.id) || c.amount !== t.amount) continue;
          const dd = dayDiff(c.date, t.date);
          if (dd <= windowDays && (!best || dd < best.dd)) best = { c, dd };
        }
        if (best) { used.add(best.c.id); t.duplicate = true; t.matchId = best.c.id; }
      });
    }
    return marked;
  }

  /** Estrae importo e descrizione dal testo di una notifica bancaria (Revolut, Intesa, Google/Apple Wallet...). */
  function parseNotification(text) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    const num = '\\d{1,3}(?:[.\\s]\\d{3})*(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?';
    const re = new RegExp(`([-−+]?)\\s*(?:€|EUR)\\s*(${num})|([-−+]?)(${num})\\s*(?:€|EUR)`, 'i');
    const m = s.match(re);
    if (!m) return null;
    let amount = Math.abs(parseAmount(m[2] || m[4]) || 0);
    if (!amount) return null;
    const income = /ricevut|accredit|in entrata|rimbors|received|refund|incoming|top.?up|ricarica|bonifico da|da parte di/i.test(s);
    if ((m[1] || m[3]) === '+') amount = Math.abs(amount); else if (!income) amount = -amount;
    let after = s.slice(m.index + m[0].length).replace(/^[\s:.,-]*(?:da|presso|at|a|to|from|in|su|verso|per|for)\s+/i, '');
    after = after.split(/\s+(?:con (?:la )?carta|card|carta)\b|\s+(?:il|on|alle|del|ore)\s+\d|[!,;\n]|\.(?:\s|$)/i)[0].trim();
    let before = s.slice(0, m.index).replace(/^(?:hai pagato|pagamento( di)?|you paid|paid|spesa( di)?|addebito( di)?|acquisto( di)?|hai ricevuto|ricevuti?)\s*/i, '').replace(/[\s:-]+$/, '').trim();
    const description = (after.length >= 2 ? after : before).slice(0, 60) || s.slice(0, 60);
    return { amount, description };
  }

  const signature = headers => headers.map(norm).join('|');

  return { decode, detectDelimiter, parse, readXlsx, readXlsxAll,detectHeaderRow, parseAmount, parseDate, guessMapping,
    toTransactions, markDuplicates, dedupKey, keysOf, parseNotification, signature, norm, FIELDS };
})();

if (typeof module !== 'undefined') module.exports = CSV;
