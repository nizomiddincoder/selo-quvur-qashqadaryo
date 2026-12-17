/* QUVUR ishlab chiqarish moduli — sahifalar (Selo dizayn tokenlari). API: /api/quvur/* (CSRF main.js orqali avtomatik). */
(() => {
  'use strict';
  const root = document.getElementById('qv');
  const TAB = window.QUVUR_TAB;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ').replace('-', '−');
  const money = (n) => fmt(n) + " so'm";
  const qty = (n) => { const v = Math.round((Number(n) || 0) * 1000) / 1000; const [i, f] = String(Math.abs(v)).split('.'); return (v < 0 ? '−' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (f ? ',' + f : ''); };
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tashkent' });
  const month = () => today().slice(0, 7);
  const PM = { cash: 'Naqd', card: 'Karta', transfer: "O'tkazma" };
  const TYPE = { DEALER: 'Diler', RETAIL: 'Chakana' };
  const toast = (m, ok) => (typeof showToast === 'function' ? showToast(m, ok ? 'success' : 'error') : alert(m));

  async function api(method, url, body) {
    const r = await fetch('/api/quvur' + url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.message || d.error || 'Xato ' + r.status); e.details = d.details; e.status = r.status; throw e; }
    return d;
  }
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };
  const download = (path, name) => { const a = document.createElement('a'); a.href = '/api/quvur' + path; a.download = name; document.body.appendChild(a); a.click(); a.remove(); };

  /* ---- umumiy bloklar ---- */
  const head = (t, sub, acts) => `<div class="qv-head"><div><h1>${t}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="qv-acts">${acts || ''}</div></div>`;
  const kpi = (l, v, cls) => `<div class="qv-kpi ${cls || ''}"><small>${l}</small><b>${v}</b></div>`;
  const tag = (t, c) => `<span class="qv-tag ${c || ''}">${esc(t)}</span>`;
  const btn = (act, id, label, cls, extra) => `<button class="qv-btn sm ${cls || ''}" data-act="${act}" data-id="${id}"${extra || ''}>${label}</button>`;
  function table(cols, rows, empty) {
    if (!rows.length) return `<div class="qv-card qv-mut">${empty || "Ma'lumot yo'q"}</div>`;
    return `<div class="qv-tw"><table><thead><tr>${cols.map((c) => `<th class="${c.r ? 'r' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr class="${r._off ? 'off' : ''}">${cols.map((c) => `<td class="${c.r ? 'r' : ''}">${c.f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  const sec = (t) => `<h3 style="margin:18px 0 8px;font-size:15px;color:var(--text-primary)">${t}</h3>`;

  let modalEl = null;
  function modal(html, wide) {
    closeModal();
    modalEl = document.createElement('div');
    modalEl.className = 'qv-bg qv';
    modalEl.innerHTML = `<div class="qv-md${wide ? ' wide' : ''}" role="dialog">${html}</div>`;
    modalEl.addEventListener('mousedown', (e) => { if (e.target === modalEl) closeModal(); });
    document.body.appendChild(modalEl);
    return modalEl;
  }
  const closeModal = () => { if (modalEl) { modalEl.remove(); modalEl = null; } };
  const ask = (title, text) => new Promise((res) => {
    const m = modal(`<h3>${esc(title)}</h3><p class="qv-mut">${esc(text || '')}</p><div class="qv-acts" style="justify-content:flex-end;margin-top:14px"><button class="qv-btn" id="aNo">Bekor qilish</button><button class="qv-btn pri" id="aYes">Ha</button></div>`);
    $('#aNo', m).onclick = () => { closeModal(); res(false); }; $('#aYes', m).onclick = () => { closeModal(); res(true); };
  });

  // Forma modali: fields [{name,label,type,opts,req,ph,step,def,list,full}]
  function formModal(title, fields, values, onSave, o = {}) {
    const f = (x) => {
      const v = values && values[x.name] != null ? values[x.name] : (x.def != null ? x.def : '');
      let inp;
      if (x.type === 'select') inp = `<select class="qv-in" name="${x.name}">${x.opts.map((p) => `<option value="${esc(p[0])}"${String(p[0]) === String(v) ? ' selected' : ''}>${esc(p[1])}</option>`).join('')}</select>`;
      else if (x.type === 'textarea') inp = `<textarea class="qv-in" name="${x.name}" rows="3">${esc(v)}</textarea>`;
      else inp = `<input class="qv-in" name="${x.name}" type="${x.type || 'text'}" value="${esc(v)}"${x.step ? ` step="${x.step}"` : ''}${x.list ? ` list="${x.list}"` : ''}${x.ph ? ` placeholder="${esc(x.ph)}"` : ''}${x.req ? ' required' : ''}>`;
      return `<div${x.full ? ' style="grid-column:1/-1"' : ''}><label>${x.label}</label>${inp}</div>`;
    };
    const m = modal(`<h3>${title}</h3><form id="fmForm" autocomplete="off"><div class="qv-grid2">${fields.map(f).join('')}</div>${o.extra || ''}<div class="qv-acts" style="justify-content:flex-end;margin-top:16px"><button type="button" class="qv-btn" id="fmCancel">Bekor qilish</button><button class="qv-btn pri" id="fmSave">${o.okText || 'Saqlash'}</button></div></form>`, !!o.wide);
    $('#fmCancel', m).onclick = closeModal;
    const form = $('#fmForm', m);
    form.onsubmit = async (e) => {
      e.preventDefault();
      $('#fmSave', m).disabled = true;
      try { await onSave(Object.fromEntries(new FormData(form).entries()), form); closeModal(); render(); }
      catch (err) { toast(err.message); $('#fmSave', m).disabled = false; }
    };
    const first = $('input,select', form); if (first) first.focus();
    return form;
  }
  const hub = (el, map) => { el.onclick = guard(async (e) => { const b = e.target.closest('[data-act]'); if (!b) return; const fn = map[b.dataset.act]; if (fn) await fn(b.dataset.id ? Number(b.dataset.id) : null, b); }); };

  /* ======================= SAVDO ======================= */
  async function tabSavdo() {
    const from = root.dataset.f || month() + '-01', to = root.dataset.t || today();
    const [rows, dash] = await Promise.all([api('GET', `/sales?from=${from}&to=${to}&limit=300`), api('GET', '/dashboard')]);
    root.innerHTML = head('Savdo', 'Savdo bir marta kiritiladi — qoldiq, qarz, kassa, foyda va analitika avtomatik yangilanadi',
      `<input class="qv-in" type="date" id="sF" value="${from}" style="width:auto"><input class="qv-in" type="date" id="sT" value="${to}" style="width:auto"><button class="qv-btn" id="sGo">Ko'rsatish</button><button class="qv-btn pri" data-act="newSale">+ Yangi savdo</button>`) +
      `<div class="qv-kpis">${kpi('Bugun: savdo', money(dash.today.sales))}${kpi('Bugun: sof foyda', money(dash.today.netProfit), dash.today.netProfit < 0 ? 'bad' : 'ok')}${kpi('Oy: sof foyda', money(dash.month.netProfit), dash.month.netProfit < 0 ? 'bad' : 'ok')}${kpi('Umumiy qarz', money(dash.debt.total))}${kpi("Muddati o'tgan", money(dash.debt.overdueTotal), dash.debt.overdueTotal ? 'bad' : '')}${kpi('Ombor qiymati', money(dash.stockValue))}</div>` +
      (dash.lowStock.length ? `<div class="qv-card"><h3>⚠️ Minimal qoldiqdan kam</h3>${dash.lowStock.map((r) => `<div class="qv-row"><span>${esc(r.name)}</span><b style="color:#EF4444">${qty(r.stock)} ${esc(r.unit)} <span class="qv-mut">(min ${qty(r.minStock)})</span></b></div>`).join('')}</div>` : '') +
      table([{ h: '№', f: (r) => r.id }, { h: 'Sana', f: (r) => r.date }, { h: 'Klient', f: (r) => esc(r.client || '') }, { h: 'Mahsulot', f: (r) => esc(r.items.join(', ')) },
        { h: 'Summa', r: 1, f: (r) => fmt(r.total) }, { h: "To'langan", r: 1, f: (r) => fmt(r.paid) }, { h: 'Qarz', r: 1, f: (r) => (r.debt ? `<b style="color:#EF4444">${fmt(r.debt)}</b>` : '0') },
        { h: 'Tannarx', r: 1, f: (r) => fmt(r.cost) }, { h: 'Foyda', r: 1, f: (r) => `<b style="color:${r.profit < 0 ? '#EF4444' : '#10B981'}">${fmt(r.profit)}</b>` },
        { h: 'Holat', f: (r) => (r.status === 'won' ? tag('sotilgan', 'ok') : tag('bekor', 'bad')) }, { h: '', f: (r) => (r.status === 'won' ? btn('cancel', r.id, 'Bekor qilish', 'bad') : '') }].map((c) => c), rows.map((r) => ({ ...r, _off: r.status !== 'won' })), "Bu davrda savdo yo'q");
    $('#sGo').onclick = () => { root.dataset.f = $('#sF').value; root.dataset.t = $('#sT').value; render(); };
    hub(root, { newSale: () => newSale(), cancel: async (id) => { if (await ask('Savdo bekor qilinsinmi?', "Qoldiq qaytariladi, to'langan pul qaytarilgan deb yoziladi, nasiya yopiladi.")) { await api('POST', `/sales/${id}/cancel`, { reason: 'admin' }); toast('Savdo bekor qilindi', true); render(); } } });
  }

  async function newSale() {
    const [{ products }, clients] = await Promise.all([api('GET', '/products?kind=FINISHED'), api('GET', '/clients')]);
    if (!products.length) return toast("Avval Ombor bo'limida quvur turini qo'shing", false);
    const prodOpt = products.map((p) => `<option value="${p.id}">${esc(p.name)} (qoldiq ${qty(p.stock)})</option>`).join('');
    const line = () => `<div class="qv-line" data-l="item"><select class="qv-in" name="productId">${prodOpt}</select><input class="qv-in" name="qty" type="number" step="any" min="0" placeholder="Miqdor"><input class="qv-in" name="price" type="number" step="any" min="0" placeholder="Narx"><button type="button" class="qv-btn sm" data-rm>✕</button></div>`;
    const m = modal(`<h3>Yangi savdo</h3><form id="saleForm"><div class="qv-grid2"><div><label>Klient</label><select class="qv-in" name="clientId">${clients.map((c) => `<option value="${c.id}">${esc(c.name)} — ${TYPE[c.clientType]}${c.totalDebt ? ` (qarz ${fmt(c.totalDebt)})` : ''}</option>`).join('')}</select></div>
      <div><label>Sana</label><input class="qv-in" type="date" name="date" value="${today()}"></div></div>
      <button type="button" class="qv-btn sm" id="newClient" style="margin-top:8px">+ Yangi klient</button>
      <label>Mahsulotlar</label><div id="items">${line()}</div><button type="button" class="qv-btn sm" id="addItem">+ mahsulot</button>
      <label>To'lov (hozir to'lanadigan qismi). Qolgani nasiya bo'ladi</label><div id="pays"><div class="qv-line p" data-l="pay"><select class="qv-in" name="method"><option value="cash">Naqd</option><option value="card">Karta</option><option value="transfer">O'tkazma</option></select><input class="qv-in" name="amount" type="number" step="1" min="0" placeholder="Summa"><button type="button" class="qv-btn sm" data-rm>✕</button></div></div><button type="button" class="qv-btn sm" id="addPay">+ to'lov</button>
      <div class="qv-grid2"><div><label>Nasiya to'lov sanasi (bitta sana)</label><input class="qv-in" type="date" name="dueDate"></div><div><label>Yoki oyma-oy grafik</label><select class="qv-in" name="parts"><option value="1">Bitta sana</option>${[2, 3, 4, 5, 6, 9, 12].map((n) => `<option value="${n}">${n} oyga bo'lib</option>`).join('')}</select></div></div>
      <label>Izoh</label><input class="qv-in" name="note"><div class="qv-card" id="sum" style="margin-top:12px"></div>
      <div class="qv-acts" style="justify-content:flex-end;margin-top:12px"><button type="button" class="qv-btn" id="cancelS">Bekor qilish</button><button class="qv-btn pri" id="saveS">Saqlash</button></div></form>`, true);
    const form = $('#saleForm', m);
    const read = () => ({
      clientId: form.clientId.value, date: form.date.value, note: form.note.value,
      items: $$('[data-l=item]', form).map((l) => ({ productId: $('[name=productId]', l).value, qty: $('[name=qty]', l).value, price: $('[name=price]', l).value })).filter((i) => i.qty),
      payments: $$('[data-l=pay]', form).map((l) => ({ method: $('[name=method]', l).value, amount: $('[name=amount]', l).value })).filter((p) => Number(p.amount) > 0),
    });
    const recalc = () => { const d = read(); const total = d.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0); const paid = d.payments.reduce((s, p) => s + Number(p.amount), 0); $('#sum', m).innerHTML = `Jami: <b>${money(total)}</b> · To'langan: <b>${money(paid)}</b> · Nasiya: <b style="color:${total - paid > 0 ? '#EF4444' : 'inherit'}">${money(total - paid)}</b>`; return { total, paid }; };
    const requote = async (l) => { const q = await api('GET', `/quote?clientId=${form.clientId.value}&productId=${$('[name=productId]', l).value}`).catch(() => ({ price: null })); $('[name=price]', l).value = q.price ?? ''; recalc(); };
    const requoteAll = () => $$('[data-l=item]', form).forEach(requote);
    form.addEventListener('input', recalc);
    form.addEventListener('change', (e) => { if (e.target.name === 'clientId') requoteAll(); else if (e.target.name === 'productId') requote(e.target.closest('[data-l]')); else recalc(); });
    form.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) { e.target.closest('[data-l]').remove(); recalc(); } });
    $('#addItem', m).onclick = () => { $('#items', m).insertAdjacentHTML('beforeend', line()); requote($('#items', m).lastElementChild); };
    $('#addPay', m).onclick = () => $('#pays', m).insertAdjacentHTML('beforeend', `<div class="qv-line p" data-l="pay"><select class="qv-in" name="method"><option value="cash">Naqd</option><option value="card">Karta</option><option value="transfer">O'tkazma</option></select><input class="qv-in" name="amount" type="number" step="1" min="0" placeholder="Summa"><button type="button" class="qv-btn sm" data-rm>✕</button></div>`);
    $('#cancelS', m).onclick = closeModal;
    $('#newClient', m).onclick = () => { closeModal(); newClient(() => newSale()); };
    $('#saveS', m).onclick = guard(async () => {
      const d = read(); const { total, paid } = recalc();
      const debt = total - paid;
      d.dueDate = form.dueDate.value || undefined;
      const parts = Number(form.parts.value);
      if (debt > 0 && parts > 1) {
        const first = d.dueDate || new Date(Date.now() + 15 * 864e5).toLocaleDateString('sv-SE');
        const per = Math.floor(debt / parts);
        d.schedule = Array.from({ length: parts }, (_, i) => { const dt = new Date(first + 'T00:00:00'); const day = dt.getDate(); dt.setDate(1); dt.setMonth(dt.getMonth() + i); dt.setDate(Math.min(day, new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate())); return { dueDate: dt.toLocaleDateString('sv-SE'), amount: i === parts - 1 ? debt - per * (parts - 1) : per }; });
      }
      try { await api('POST', '/sales', d); }
      catch (e) {
        if (e.details && e.details.code === 'CREDIT_LIMIT' && await ask('Qarz limiti oshadi', e.message + '. Baribir saqlansinmi?')) await api('POST', '/sales', { ...d, confirmOverLimit: true });
        else throw e;
      }
      closeModal(); toast('Savdo saqlandi', true); render();
    });
    recalc(); requoteAll();
  }

  function newClient(then) {
    formModal('Yangi klient', [{ name: 'name', label: 'Ismi / nomi', req: 1 }, { name: 'phone', label: 'Telefon (SMS uchun)', ph: '90 123 45 67' }, { name: 'clientType', label: 'Turi', type: 'select', opts: [['DEALER', 'Diler'], ['RETAIL', 'Chakana']] },
      { name: 'creditLimit', label: "Qarz limiti (ixtiyoriy)", type: 'number', step: '1' }, { name: 'openingDebt', label: "Boshlang'ich qarz", type: 'number', step: '1' }, { name: 'openingDebtDue', label: "Boshlang'ich qarz muddati", type: 'date' }],
      {}, async (v) => { await api('POST', '/clients', v); toast("Klient qo'shildi", true); if (then) setTimeout(then, 50); });
  }

  /* ======================= OMBOR ======================= */
  async function tabOmbor() {
    const d = await api('GET', '/products');
    const fin = d.products.filter((p) => p.kind === 'FINISHED'), raw = d.products.filter((p) => p.kind === 'RAW');
    const cols = (kind) => [
      { h: 'Nomi', f: (r) => `<b>${esc(r.name)}</b>` + (r.diameterMm ? ` <span class="qv-mut">Ø${r.diameterMm}×${r.wallMm ?? ''} ${esc(r.pressureClass || '')}</span>` : '') },
      { h: 'Qoldiq', r: 1, f: (r) => `<b style="color:${r.minStock > 0 && r.stock <= r.minStock ? '#EF4444' : 'inherit'}">${qty(r.stock)} ${esc(r.unit)}</b>` }, { h: 'Minimal', r: 1, f: (r) => qty(r.minStock) },
      { h: "O'rtacha tannarx", r: 1, f: (r) => fmt(r.avgCost) },
      ...(kind === 'FINISHED' ? [{ h: 'Chakana', r: 1, f: (r) => fmt(r.retailPrice) }, { h: 'Diler', r: 1, f: (r) => (r.dealerPrice != null ? fmt(r.dealerPrice) : '—') }] : []),
      { h: 'Summa', r: 1, f: (r) => fmt(r.stock * r.avgCost) },
      { h: '', f: (r) => (kind === 'FINISHED' ? btn('recipe', r.id, 'Retsept' + (r.hasRecipe ? '' : ' ⚠️'), r.hasRecipe ? '' : 'bad') + ' ' : '') + btn('adjust', r.id, 'Qoldiq') + ' ' + btn('edit', r.id, 'Tahrir') + ' ' + btn('del', r.id, "O'chirish", 'bad') }];
    root.innerHTML = head('Ombor', 'Xomashyo ombori va tayyor mahsulot ombori', `<button class="qv-btn" id="wX">Excel</button><button class="qv-btn" data-act="addRaw">+ Xomashyo</button><button class="qv-btn pri" data-act="addFin">+ Quvur turi</button>`) +
      `<div class="qv-kpis">${kpi('Ombor umumiy qiymati', money(d.totalValue))}${kpi('Quvur turlari', fin.length)}${kpi('Xomashyolar', raw.length)}</div>` +
      sec('Tayyor mahsulot ombori') + table(cols('FINISHED'), fin, "Quvur turlari yo'q") + sec('Xomashyo ombori') + table(cols('RAW'), raw, "Xomashyo yo'q");
    $('#wX').onclick = () => download('/reports/export/stock', 'ombor.xlsx');
    const by = (id) => d.products.find((p) => p.id === id);
    const pf = (kind, p) => formModal((p ? 'Tahrirlash: ' : 'Yangi ') + (kind === 'RAW' ? 'xomashyo' : 'quvur turi'), [
      { name: 'name', label: 'Nomi', req: 1, full: kind === 'RAW' }, { name: 'unit', label: 'Birlik', def: kind === 'RAW' ? 'kg' : 'metr' },
      ...(kind === 'FINISHED' ? [{ name: 'diameterMm', label: 'Diametr (mm)', type: 'number', step: 'any' }, { name: 'wallMm', label: 'Devor qalinligi (mm)', type: 'number', step: 'any' }, { name: 'pressureClass', label: 'Bosim klassi (PN)' },
        { name: 'retailPrice', label: 'Chakana narx', type: 'number', step: '1', req: 1 }, { name: 'dealerPrice', label: 'Diler narx', type: 'number', step: '1' }] : []),
      { name: 'minStock', label: 'Minimal qoldiq', type: 'number', step: 'any' }], p || {},
      async (v) => { await api(p ? 'PUT' : 'POST', p ? `/products/${p.id}` : '/products', { ...v, kind }); toast('Saqlandi', true); });
    hub(root, {
      addRaw: () => pf('RAW'), addFin: () => pf('FINISHED'), edit: (id) => pf(by(id).kind, by(id)),
      del: async (id) => { if (await ask("O'chirilsinmi?", by(id).name)) { await api('DELETE', `/products/${id}`); render(); } },
      adjust: (id) => { const p = by(id); formModal("Qoldiqni to'g'rilash: " + p.name, [{ name: 'qty', label: `Haqiqiy qoldiq (${p.unit})`, type: 'number', step: 'any', req: 1, def: p.stock }, { name: 'unitCost', label: "O'rtacha tannarx (ixtiyoriy)", type: 'number', step: 'any', def: p.avgCost || '' }, { name: 'note', label: 'Sabab' }], {}, async (v) => { await api('POST', `/products/${id}/adjust`, v); toast("Qoldiq to'g'rilandi", true); }); },
      recipe: (id) => recipeModal(by(id), raw),
    });
  }

  async function recipeModal(p, raw) {
    if (!raw.length) return toast("Avval xomashyo qo'shing", false);
    const rec = await api('GET', `/recipes/${p.id}`);
    const line = (l) => `<div class="qv-line p rl"><select class="qv-in" name="raw">${raw.map((r) => `<option value="${r.id}"${l && l.rawId === r.id ? ' selected' : ''}>${esc(r.name)} (${esc(r.unit)})</option>`).join('')}</select><input class="qv-in" name="qpu" type="number" step="any" min="0" placeholder="1 birlikka miqdor" value="${l ? l.qtyPerUnit : ''}"><button type="button" class="qv-btn sm" data-rm>✕</button></div>`;
    const m = modal(`<h3>Retsept: ${esc(p.name)}</h3><p class="qv-mut">1 ${esc(p.unit)} tayyor mahsulotga qancha xomashyo ketadi</p><div id="recL">${(rec && rec.lines.length ? rec.lines : [null]).map(line).join('')}</div><button type="button" class="qv-btn sm" id="recAdd">+ xomashyo</button><div class="qv-acts" style="justify-content:flex-end;margin-top:14px"><button class="qv-btn" id="recC">Bekor qilish</button><button class="qv-btn pri" id="recS">Saqlash</button></div>`);
    $('#recC', m).onclick = closeModal;
    $('#recAdd', m).onclick = () => $('#recL', m).insertAdjacentHTML('beforeend', line(null));
    $('#recL', m).onclick = (e) => { const b = e.target.closest('[data-rm]'); if (b) b.closest('.rl').remove(); };
    $('#recS', m).onclick = guard(async () => {
      const lines = $$('.rl', m).map((l) => ({ rawId: Number($('[name=raw]', l).value), qtyPerUnit: $('[name=qpu]', l).value })).filter((l) => l.qtyPerUnit !== '');
      await api('PUT', `/recipes/${p.id}`, { lines }); closeModal(); toast('Retsept saqlandi', true); render();
    });
  }

  /* ======================= KIRIM ======================= */
  async function tabKirim() {
    const rows = await api('GET', '/receipts?limit=300');
    root.innerHTML = head('Xomashyo kirimi', "Har kirimning narxi alohida; o'rtacha vaznli tannarx avtomatik hisoblanadi", '<button class="qv-btn pri" data-act="add">+ Yangi kirim</button>') +
      table([{ h: 'Sana', f: (r) => r.date }, { h: 'Xomashyo', f: (r) => `<b>${esc(r.product)}</b>` }, { h: "Ta'minotchi", f: (r) => esc(r.supplier || '') }, { h: 'Miqdor', r: 1, f: (r) => qty(r.qty) + ' ' + esc(r.unit) }, { h: 'Narx', r: 1, f: (r) => fmt(r.unitPrice) }, { h: 'Summa', r: 1, f: (r) => `<b>${fmt(r.total)}</b>` }, { h: '', f: (r) => btn('del', r.id, 'Bekor qilish', 'bad') }], rows, 'Kirim yo\'q');
    hub(root, {
      add: async () => {
        const [{ products }, sups] = await Promise.all([api('GET', '/products?kind=RAW'), api('GET', '/suppliers')]);
        if (!products.length) return toast("Avval Ombor bo'limida xomashyo qo'shing", false);
        formModal('Xomashyo kirimi', [{ name: 'productId', label: 'Xomashyo', type: 'select', opts: products.map((p) => [p.id, `${p.name} (${p.unit})`]) }, { name: 'supplierName', label: "Ta'minotchi", list: 'supL' }, { name: 'qty', label: 'Miqdor', type: 'number', step: 'any', req: 1 }, { name: 'unitPrice', label: "Narx (1 birlik, so'm)", type: 'number', step: 'any', req: 1 }, { name: 'date', label: 'Sana', type: 'date', def: today() }, { name: 'note', label: 'Izoh' }], {},
          async (v) => { await api('POST', '/receipts', v); toast('Kirim qayd etildi', true); }, { extra: `<datalist id="supL">${sups.map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist>` });
      },
      del: async (id) => { if (await ask('Kirim bekor qilinsinmi?', 'Qoldiq kamayadi.')) { await api('DELETE', `/receipts/${id}`); render(); } },
    });
  }

  /* ======================= ISHLAB CHIQARISH ======================= */
  async function tabIshlab() {
    const rows = await api('GET', '/production?limit=300');
    root.innerHTML = head('Ishlab chiqarish', "Retsept bo'yicha xomashyo chiqadi, tayyor mahsulot omborga kiradi, partiya tannarxi saqlanadi", '<button class="qv-btn pri" data-act="add">+ Yangi hujjat</button>') +
      table([{ h: '№', f: (r) => r.id }, { h: 'Sana', f: (r) => r.date }, { h: 'Mahsulot', f: (r) => `<b>${esc(r.product)}</b>` }, { h: 'Miqdor', r: 1, f: (r) => qty(r.qty) + ' ' + esc(r.unit) }, { h: 'Brak %', r: 1, f: (r) => r.scrapPercent },
        { h: 'Xomashyo sarfi', f: (r) => `<span class="qv-mut">${r.items.map((i) => esc(i.name) + ': ' + qty(i.qty)).join('<br>')}</span>` }, { h: 'Xomashyo summasi', r: 1, f: (r) => fmt(r.rawCost) }, { h: "Qo'shimcha", r: 1, f: (r) => fmt(r.extraCost) },
        { h: 'Partiya tannarxi', r: 1, f: (r) => fmt(r.totalCost) }, { h: '1 birlik tannarxi', r: 1, f: (r) => `<b>${fmt(r.unitCost)}</b>` }, { h: '', f: (r) => btn('del', r.id, 'Bekor qilish', 'bad') }], rows, 'Hujjat yo\'q');
    hub(root, {
      add: async () => {
        const st = await api('GET', '/products');
        const fin = st.products.filter((p) => p.kind === 'FINISHED');
        if (!fin.length) return toast("Avval Ombor bo'limida quvur turini qo'shing", false);
        const form = formModal('Ishlab chiqarish hujjati', [{ name: 'productId', label: 'Quvur turi', type: 'select', opts: fin.map((p) => [p.id, p.name]) }, { name: 'qty', label: 'Ishlab chiqarilgan (yaroqli) miqdor', type: 'number', step: 'any', req: 1 }, { name: 'scrapPercent', label: 'Brak / chiqindi %', type: 'number', step: 'any', def: 0 }, { name: 'extraCost', label: "Qo'shimcha xarajat (elektr, ish haqi) — jami", type: 'number', step: 'any', def: 0 }, { name: 'date', label: 'Sana', type: 'date', def: today() }, { name: 'note', label: 'Izoh' }], {},
          async (v) => { await api('POST', '/production', v); toast('Ishlab chiqarildi', true); }, { wide: true, extra: '<div class="qv-card" id="prPrev" style="margin-top:12px"></div>' });
        const cache = {};
        const prev = guard(async () => {
          const pid = Number(form.productId.value), n = Number(form.qty.value) || 0, scrap = Number(form.scrapPercent.value) || 0, extra = Number(form.extraCost.value) || 0;
          if (!(pid in cache)) cache[pid] = await api('GET', `/recipes/${pid}`);
          const rec = cache[pid], box = $('#prPrev');
          if (!rec || !rec.lines.length) { box.innerHTML = '<span style="color:#EF4444">Bu quvur uchun retsept kiritilmagan (Ombor → Retsept)</span>'; return; }
          let cost = 0;
          const rows = rec.lines.map((l) => { const need = l.qtyPerUnit * n * (1 + scrap / 100); const r = st.products.find((x) => x.id === l.rawId); cost += need * (r ? r.avgCost : 0); return `<div class="qv-row"><span>${esc(l.raw.name)}</span><span style="color:${r && need > r.stock ? '#EF4444' : 'inherit'}">${qty(need)} ${esc(l.raw.unit)} <span class="qv-mut">(qoldiq ${qty(r ? r.stock : 0)})</span></span></div>`; });
          box.innerHTML = `<b>Xomashyo sarfi (taxminiy)</b>${rows.join('')}<div class="qv-row"><b>Taxminiy 1 birlik tannarxi</b><b>${n > 0 ? fmt((cost + extra) / n) : '—'} so'm</b></div>`;
        });
        form.addEventListener('input', prev); form.addEventListener('change', prev); prev();
      },
      del: async (id) => { if (await ask('Hujjat bekor qilinsinmi?', "Xomashyo qaytariladi, tayyor mahsulot ombordan chiqariladi.")) { await api('DELETE', `/production/${id}`); render(); } },
    });
  }

  /* ======================= QARZDORLAR ======================= */
  async function tabQarz() {
    const d = await api('GET', '/debtors');
    const cols = (w) => [{ h: 'Klient', f: (r) => `<b>${esc(r.name)}</b><div class="qv-mut">${esc(r.phone || '')}</div>` }, { h: 'Jami qarz', r: 1, f: (r) => fmt(r.debt) }, ...(w === 'all' ? [] : [{ h: w === 'today' ? 'Bugun' : "Muddati o'tgan", r: 1, f: (r) => `<b style="color:${w === 'today' ? 'inherit' : '#EF4444'}">${fmt(w === 'today' ? r.dueToday : r.overdue)}</b>` }]), { h: 'Eng yaqin muddat', f: (r) => r.nextDue || '' }, { h: '', f: (r) => btn('pay', r.clientId, "To'lov") + ' ' + btn('card', r.clientId, 'Karta') }];
    root.innerHTML = head('Qarzdorlar', 'Nasiya muddatlari va umumiy qarz', '<button class="qv-btn" data-act="sms">SMS yuborish (hozir)</button><button class="qv-btn" data-act="digest">Dayjest</button><button class="qv-btn" data-act="newClient">+ Klient</button><button class="qv-btn" id="dX">Excel</button>') +
      `<div class="qv-kpis">${kpi('Umumiy qarz', money(d.total))}${kpi("Muddati o'tgan", money(d.overdueTotal), d.overdueTotal ? 'bad' : '')}${kpi("Bugun to'lashi kerak", money(d.todayTotal))}</div>` +
      sec("Muddati o'tganlar") + table(cols('over'), d.overdue, "Muddati o'tgan qarz yo'q ✅") + sec("Bugun to'lashi kerak") + table(cols('today'), d.dueToday, "Bugun to'lov yo'q") + sec('Barcha qarzdorlar') + table(cols('all'), d.all, "Qarzdor yo'q");
    $('#dX').onclick = () => download('/reports/export/debtors', 'qarzdorlar.xlsx');
    hub(root, {
      pay: (id) => payForm(id), card: (id) => clientCard(id), newClient: () => newClient(() => render()),
      sms: async () => { const r = await api('POST', '/settings/run-sms'); toast(r.skipped ? "Avtomatik SMS Sozlamalarda o'chirilgan" : `Yuborildi: ${r.sent}, xato: ${r.failed}`, !r.skipped); },
      digest: async () => { const r = await api('POST', '/settings/run-digest'); toast(`Dayjest ${r.sent} ta qabul qiluvchiga yuborildi`, true); },
    });
  }
  async function payForm(clientId, then) {
    const c = await api('GET', `/clients/${clientId}/card`);
    if (c.debtTotal <= 0) return toast("Bu klientning qarzi yo'q", false);
    formModal(`To'lov qabul qilish — ${esc(c.name)}`, [{ name: 'amount', label: `Summa (qarz: ${fmt(c.debtTotal)})`, type: 'number', step: '1', req: 1, def: c.debtTotal }, { name: 'method', label: "To'lov turi", type: 'select', opts: Object.entries(PM) }, { name: 'date', label: 'Sana', type: 'date', def: today() }, { name: 'note', label: 'Izoh' }], {},
      async (v) => { await api('POST', '/payments', { ...v, clientId }); toast("To'lov qabul qilindi", true); if (then) then(); });
  }
  async function clientCard(id) {
    const [c, prods] = await Promise.all([api('GET', `/clients/${id}/card`), api('GET', '/products?kind=FINISHED')]);
    const priceOf = (pid) => (c.prices.find((p) => p.productId === pid) || {}).price;
    const m = modal(`<h3>${esc(c.name)} ${tag(TYPE[c.clientType], c.clientType === 'DEALER' ? 'ok' : '')}</h3><div class="qv-mut">${esc(c.phone || "telefon yo'q")}</div>
      <div class="qv-kpis" style="margin-top:10px">${kpi('Qarz', money(c.debtTotal), c.debtTotal ? 'bad' : '')}${kpi('Qarz limiti', c.creditLimit != null ? money(c.creditLimit) : 'cheklanmagan')}</div>
      <div class="qv-acts" style="margin:12px 0"><button class="qv-btn pri" id="ccPay">To'lov qabul qilish</button><button class="qv-btn" id="ccEdit">Tur va limit</button><button class="qv-btn" id="ccClose">Yopish</button></div>
      ${sec('Nasiya grafigi')}${table([{ h: 'Muddat', f: (r) => r.dueDate + ` <span class="qv-mut">savdo №${r.dealId}</span>` }, { h: 'Summa', r: 1, f: (r) => fmt(r.amount) }, { h: "To'langan", r: 1, f: (r) => fmt(r.paid) }, { h: 'Qoldi', r: 1, f: (r) => fmt(r.remaining) }, { h: '', f: (r) => (r.remaining <= 0.5 ? tag('yopilgan', 'ok') : r.dueDate < today() ? tag("muddati o'tgan", 'bad') : '') }], c.schedule, "Nasiya grafigi yo'q")}
      ${c.debtTotal > 0 && c.debt > 0 ? `<div class="qv-mut" style="margin-top:6px">Shundan boshlang'ich (qo'lda kiritilgan) qarz: ${money(c.debt)}${c.debtDate ? ', muddat ' + c.debtDate.slice(0, 10) : ''}</div>` : ''}
      ${sec('Individual narxlar (diler uchun)')}<div class="qv-mut" style="margin-bottom:6px">Bo'sh qoldirilsa — diler/chakana narx ro'yxati qo'llanadi</div>
      ${table([{ h: 'Mahsulot', f: (p) => esc(p.name) }, { h: 'Diler narx', r: 1, f: (p) => fmt(p.dealerPrice != null ? p.dealerPrice : p.retailPrice) }, { h: 'Individual narx', r: 1, f: (p) => `<input class="qv-in" style="width:130px;text-align:right" type="number" min="0" data-pid="${p.id}" value="${priceOf(p.id) != null ? priceOf(p.id) : ''}">` }], prods.products, "Mahsulot yo'q")}
      ${sec("To'lovlar")}${table([{ h: 'Sana', f: (r) => r.date }, { h: 'Summa', r: 1, f: (r) => fmt(r.amount) }, { h: 'Turi', f: (r) => PM[r.method] || '' }, { h: 'Izoh', f: (r) => esc(r.note || '') }], c.payments, "To'lov yo'q")}
      ${sec('SMS')}${table([{ h: 'Vaqt', f: (r) => String(r.createdAt).replace('T', ' ').slice(0, 16) }, { h: 'Holat', f: (r) => (r.status === 'sent' ? tag('yuborildi', 'ok') : tag('xato', 'bad')) }, { h: 'Matn', f: (r) => esc(r.error || r.text) }], c.sms, 'SMS yuborilmagan')}`, true);
    $('#ccClose', m).onclick = () => { closeModal(); render(); };
    $('#ccPay', m).onclick = () => { closeModal(); payForm(id, () => { render(); }); };
    $('#ccEdit', m).onclick = () => { closeModal(); formModal('Tur va qarz limiti', [{ name: 'clientType', label: 'Klient turi', type: 'select', opts: [['DEALER', 'Diler'], ['RETAIL', 'Chakana']] }, { name: 'creditLimit', label: "Qarz limiti (bo'sh = cheklanmagan)", type: 'number', step: '1' }], c, async (v) => { await api('PUT', `/clients/${id}/profile`, v); toast('Saqlandi', true); }); };
    $$('input[data-pid]', m).forEach((i) => { i.onchange = guard(async () => { await api('PUT', `/clients/${id}/prices`, { productId: Number(i.dataset.pid), price: i.value }); toast('Individual narx saqlandi', true); }); });
  }

  /* ======================= XARAJAT ======================= */
  async function tabXarajat() {
    const m = root.dataset.m || month();
    const from = m + '-01', to = new Date(+m.slice(0, 4), +m.slice(5, 7), 0).toLocaleDateString('sv-SE');
    const [rows, cats] = await Promise.all([api('GET', `/expenses?from=${from}&to=${to}`), api('GET', '/expense-categories')]);
    const by = {}; rows.forEach((r) => { by[r.category] = (by[r.category] || 0) + r.amount; });
    root.innerHTML = head('Xarajatlar', "Sof foyda hisobotiga ta'sir qiladi", `<input class="qv-in" type="month" id="eM" value="${m}" style="width:auto"><button class="qv-btn" data-act="cat">+ Kategoriya</button><button class="qv-btn pri" data-act="add">+ Xarajat</button>`) +
      `<div class="qv-kpis">${kpi('Oy xarajati', money(rows.reduce((s, r) => s + r.amount, 0)))}${Object.entries(by).map(([k, v]) => kpi(esc(k), money(v))).join('')}</div>` +
      table([{ h: 'Sana', f: (r) => r.date }, { h: 'Kategoriya', f: (r) => tag(r.category) }, { h: 'Summa', r: 1, f: (r) => `<b>${fmt(r.amount)}</b>` }, { h: 'Izoh', f: (r) => esc(r.note || '') }], rows, "Bu oyda xarajat yo'q");
    $('#eM').onchange = (e) => { root.dataset.m = e.target.value; render(); };
    hub(root, {
      cat: () => formModal('Yangi kategoriya', [{ name: 'name', label: 'Nomi', req: 1, full: 1 }], {}, async (v) => { await api('POST', '/expense-categories', v); toast("Kategoriya qo'shildi", true); }),
      add: () => formModal('Yangi xarajat', [{ name: 'categoryId', label: 'Kategoriya', type: 'select', opts: cats.map((c) => [c.id, c.name]) }, { name: 'amount', label: "Summa (so'm)", type: 'number', step: '1', req: 1 }, { name: 'date', label: 'Sana', type: 'date', def: today() }, { name: 'note', label: 'Izoh' }], {}, async (v) => { await api('POST', '/expenses', v); toast('Xarajat qayd etildi', true); }),
    });
  }

  /* ======================= HISOBOT ======================= */
  async function tabHisobot() {
    const from = root.dataset.rf || month() + '-01', to = root.dataset.rt || today(), group = root.dataset.rg || 'day';
    const qs = `from=${from}&to=${to}&group=${group}`;
    const [s, rk, st] = await Promise.all([api('GET', `/reports/summary?${qs}`), api('GET', `/reports/ranking?${qs}`), api('GET', '/reports/stock')]);
    const t = s.totals;
    const rc = [{ h: 'Nomi', f: (r) => esc(r.name) }, { h: 'Savdo', r: 1, f: (r) => fmt(r.sales) }, { h: 'Foyda', r: 1, f: (r) => `<b style="color:${r.profit < 0 ? '#EF4444' : '#10B981'}">${fmt(r.profit)}</b>` }];
    root.innerHTML = head('Hisobotlar', 'Savdo, tannarx, xarajat va sof foyda', '<button class="qv-btn" id="rX1">Excel: davr</button><button class="qv-btn" id="rX2">Excel: reyting</button>') +
      `<div class="qv-card"><div class="qv-acts"><label style="margin:0">Dan <input class="qv-in" type="date" id="rF" value="${from}" style="width:auto"></label><label style="margin:0">Gacha <input class="qv-in" type="date" id="rT" value="${to}" style="width:auto"></label><select class="qv-in" id="rG" style="width:auto"><option value="day"${group === 'day' ? ' selected' : ''}>Kun</option><option value="week"${group === 'week' ? ' selected' : ''}>Hafta</option><option value="month"${group === 'month' ? ' selected' : ''}>Oy</option></select><button class="qv-btn pri" id="rGo">Ko'rsatish</button></div></div>` +
      `<div class="qv-kpis">${kpi('Savdo', money(t.sales))}${kpi('Tannarx', money(t.cost))}${kpi('Yalpi foyda', money(t.grossProfit))}${kpi('Xarajatlar', money(t.expenses))}${kpi('Sof foyda', money(t.netProfit), t.netProfit < 0 ? 'bad' : 'ok')}${kpi('Kelgan pul', money(t.received))}${Object.entries(s.byMethod).map(([k, v]) => kpi(PM[k] || k, money(v))).join('')}</div>` +
      sec("Davrlar bo'yicha") + table([{ h: 'Davr', f: (r) => r.period }, { h: 'Savdo', r: 1, f: (r) => fmt(r.sales) }, { h: 'Tannarx', r: 1, f: (r) => fmt(r.cost) }, { h: 'Yalpi foyda', r: 1, f: (r) => fmt(r.grossProfit) }, { h: 'Xarajat', r: 1, f: (r) => fmt(r.expenses) }, { h: 'Sof foyda', r: 1, f: (r) => `<b style="color:${r.netProfit < 0 ? '#EF4444' : '#10B981'}">${fmt(r.netProfit)}</b>` }], s.series, "Bu davrda ma'lumot yo'q") +
      sec('Xarajatlar kategoriya bo\'yicha') + table([{ h: 'Kategoriya', f: (r) => esc(r.name) }, { h: 'Summa', r: 1, f: (r) => fmt(r.amount) }], s.expensesByCategory, "Xarajat yo'q") +
      `<div class="qv-grid2" style="align-items:start"><div>${sec('Eng foydali klientlar')}${table(rc, rk.topCustomers)}</div><div>${sec('Eng foydasiz klientlar')}${table(rc, rk.worstCustomers)}</div><div>${sec('Eng foydali mahsulotlar')}${table(rc, rk.topProducts)}</div><div>${sec('Eng foydasiz mahsulotlar')}${table(rc, rk.worstProducts)}</div></div>` +
      sec("Ombor qoldig'i (miqdor va summa)") + table([{ h: 'Nomi', f: (r) => esc(r.name) }, { h: 'Ombor', f: (r) => esc(r.warehouse) }, { h: 'Qoldiq', r: 1, f: (r) => qty(r.stock) + ' ' + esc(r.unit) }, { h: 'Tannarx', r: 1, f: (r) => fmt(r.avgCost) }, { h: 'Summa', r: 1, f: (r) => fmt(r.value) }], st.rows) + `<div class="qv-kpis" style="margin-top:10px">${kpi('Ombor umumiy qiymati', money(st.totalValue))}</div>`;
    $('#rGo').onclick = () => { Object.assign(root.dataset, { rf: $('#rF').value, rt: $('#rT').value, rg: $('#rG').value }); render(); };
    $('#rX1').onclick = () => download('/reports/export/summary?' + qs, 'hisobot-davr.xlsx');
    $('#rX2').onclick = () => download('/reports/export/ranking?' + qs, 'hisobot-reyting.xlsx');
  }

  /* ======================= XODIMLAR ======================= */
  async function tabXodim() {
    const emps = await api('GET', '/employees');
    const fields = [{ name: 'name', label: 'Ismi', req: 1 }, { name: 'phone', label: 'Telefon' }];
    root.innerHTML = head('Xodimlar (Telegram bot)', 'Xodimlar tizimga kirmaydi: botda «Keldim» / «Ketdim» tugmalarini bosadi. Davomat hisoboti «Davomat» sahifasida', '<a class="qv-btn" href="/attendance">Davomat hisoboti</a><button class="qv-btn pri" data-act="add">+ Xodim</button>') +
      table([{ h: 'Ismi', f: (r) => `<b>${esc(r.name)}</b>` }, { h: 'Telefon', f: (r) => esc(r.phone || '') }, { h: 'Telegram', f: (r) => (r.linked ? tag('ulangan', 'ok') : tag('kod: ' + r.linkCode, 'warn')) }, { h: '', f: (r) => btn('edit', r.id, 'Tahrir') + ' ' + btn('del', r.id, "O'chirish", 'bad') }], emps, "Xodim yo'q") +
      '<div class="qv-card qv-mut">Xodim botga <b>/start KOD</b> yuboradi (kod yuqoridagi jadvalda). Ish boshlanish vaqti va kechikish chegarasi: Davomat sahifasi → sozlamalar. Lokatsiya tekshiruvi: Quvur sozlamalari.</div>';
    hub(root, {
      add: () => formModal('Yangi xodim', fields, {}, async (v) => { await api('POST', '/employees', v); toast("Xodim qo'shildi", true); }),
      edit: (id) => formModal('Xodimni tahrirlash', fields, emps.find((e) => e.id === id), async (v) => { await api('PUT', `/employees/${id}`, v); toast('Saqlandi', true); }),
      del: async (id) => { if (await ask("Xodim o'chirilsinmi?", 'Davomat tarixi saqlanadi.')) { await api('DELETE', `/employees/${id}`); render(); } },
    });
  }

  /* ======================= IMPORT ======================= */
  function tabImport() {
    const kinds = [['raw', 'Xomashyolar'], ['products', 'Tayyor mahsulotlar (quvurlar)'], ['customers', "Klientlar (boshlang'ich qarz bilan)"], ['stock', 'Ombor qoldiqlari']];
    root.innerHTML = head('Excel import', "Tayyor shablonni yuklab oling, to'ldiring va yuklang. Tartib: avval xomashyo va mahsulotlar, keyin qoldiqlar va klientlar.") +
      '<div class="qv-card qv-mut">Birorta qatorda xato bo\'lsa, hech narsa import qilinmaydi — xato qator raqami bilan ko\'rsatiladi.</div>' +
      kinds.map(([k, t]) => `<div class="qv-card"><div class="qv-head"><h3 style="margin:0">${t}</h3><button class="qv-btn" data-tpl="${k}">Shablon</button></div><div class="qv-acts" style="margin-top:10px"><input class="qv-in" type="file" accept=".xlsx" data-file="${k}" style="flex:1"><button class="qv-btn pri" data-go="${k}">Import qilish</button></div><div id="imp-${k}"></div></div>`).join('');
    root.onclick = guard(async (e) => {
      const tpl = e.target.closest('[data-tpl]');
      if (tpl) return download(`/import/${tpl.dataset.tpl}/template`, `shablon-${tpl.dataset.tpl}.xlsx`);
      const go = e.target.closest('[data-go]'); if (!go) return;
      const k = go.dataset.go, file = $(`[data-file="${k}"]`).files[0], out = $('#imp-' + k);
      if (!file) return toast('Fayl tanlang');
      go.disabled = true;
      try {
        const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
        const d = await fetch('/api/quvur/import/' + k, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fileB64: b64 }) }).then((r) => r.json());
        if (d.ok) out.innerHTML = `<div class="qv-card" style="color:#10B981;margin-top:10px">✅ ${d.imported} ta qator import qilindi</div>`;
        else if (d.errors) out.innerHTML = `<div class="qv-err"><b>Xatolar (hech narsa import qilinmadi):</b>${d.errors.map((x) => `<div>${x.row}-qator: ${esc(x.message)}</div>`).join('')}</div>`;
        else out.innerHTML = `<div class="qv-err">${esc(d.message || 'Xatolik')}</div>`;
      } finally { go.disabled = false; }
    });
  }

  /* ======================= SOZLAMALAR ======================= */
  const SET = [
    ['SMS: muddati o\'tgan nasiya (Eskiz.uz kalitlari: Sozlamalar → Integratsiyalar)', [['sms_enabled', 'Avtomatik SMS yoqilgan', 'bool'], ['sms_days_after', "To'lov sanasidan necha kun keyin", 'number'], ['sms_send_time', 'Yuborish vaqti', 'time'], ['default_credit_days', 'Nasiya muddati (kun, standart)', 'number'], ['company_name', 'Kompaniya nomi (SMS matnida)'], ['sms_template', 'SMS matni: {ism} {summa} {sana} {kompaniya}', 'area']]],
    ['Telegram dayjest', [['digest_time', 'Muddati o\'tgan qarzlar dayjesti vaqti', 'time']]],
    ['Davomat (lokatsiya tekshiruvi)', [['geo_enabled', 'Lokatsiya tekshiruvi', 'bool'], ['geo_lat', 'Ish joyi kenglik (lat)'], ['geo_lng', 'Ish joyi uzunlik (lng)'], ['geo_radius_m', 'Radius (metr)', 'number']]],
    ['Umumiy', [['sale_unit', "Sotuv birligi (metr / kg / o'ram)"]]],
  ];
  async function tabSozlama() {
    const [{ settings: s, events }, recips] = await Promise.all([api('GET', '/settings'), api('GET', '/recipients')]);
    const fld = (k, l, ty) => {
      const v = s[k] ?? '';
      if (ty === 'bool') return `<div><label>${l}</label><select class="qv-in" name="${k}"><option value="true"${v === 'true' ? ' selected' : ''}>Ha</option><option value="false"${v !== 'true' ? ' selected' : ''}>Yo'q</option></select></div>`;
      if (ty === 'area') return `<div style="grid-column:1/-1"><label>${l}</label><textarea class="qv-in" name="${k}" rows="3">${esc(v)}</textarea></div>`;
      return `<div><label>${l}</label><input class="qv-in" name="${k}" type="${ty === 'time' ? 'time' : ty === 'number' ? 'number' : 'text'}" value="${esc(v)}"></div>`;
    };
    root.innerHTML = head('Quvur sozlamalari', "Mijozdan aniqlanadigan qiymatlar shu yerda — kodga yozilmaydi") +
      `<form id="sForm">${SET.map(([t, fs]) => `<div class="qv-card" style="margin-bottom:12px"><h3>${t}</h3><div class="qv-grid2">${fs.map(([k, l, ty]) => fld(k, l, ty)).join('')}</div></div>`).join('')}<button class="qv-btn pri">Sozlamalarni saqlash</button></form>` +
      '<div class="qv-acts" style="margin:14px 0"><button class="qv-btn" data-act="sms">Muddati o\'tganlarga SMS (hozir)</button><button class="qv-btn" data-act="digest">Dayjestni yuborish</button><button class="qv-btn" data-act="tg">Telegramni tekshirish</button></div>' +
      `<div class="qv-card"><div class="qv-head"><div><h3 style="margin:0">Telegram qabul qiluvchilar</h3><div class="qv-mut">Kim qaysi xabarni oladi. Chat ID: botga /id yuboring. Bot tokeni: Sozlamalar → Integratsiyalar → Telegram</div></div><button class="qv-btn" data-act="addRec">+ Qo'shish</button></div>` +
      table([{ h: 'Nomi', f: (r) => `<b>${esc(r.name)}</b>` }, { h: 'Chat ID', f: (r) => esc(r.chatId) }, { h: 'Rol', f: (r) => (r.role === 'ACCOUNTANT' ? 'Buxgalter' : 'Admin') }, { h: 'Xabarlar', f: (r) => r.events.split(',').filter(Boolean).map((e) => tag(events[e] || e)).join(' ') }, { h: '', f: (r) => btn('editRec', r.id, 'Tahrir') + ' ' + btn('delRec', r.id, "O'chirish", 'bad') }], recips, "Qabul qiluvchi yo'q") + '</div>';
    $('#sForm').onsubmit = guard(async (e) => { e.preventDefault(); await api('PUT', '/settings', Object.fromEntries(new FormData(e.target).entries())); toast('Sozlamalar saqlandi', true); });
    const recForm = (rec) => {
      const have = (rec ? rec.events : 'PAYMENT,LOW_STOCK,OVERDUE_DIGEST').split(',');
      formModal(rec ? 'Qabul qiluvchini tahrirlash' : 'Yangi qabul qiluvchi', [{ name: 'name', label: 'Nomi (masalan: Buxgalter)', req: 1 }, { name: 'chatId', label: 'Telegram chat ID', req: 1 }, { name: 'role', label: 'Rol', type: 'select', opts: [['ADMIN', 'Admin'], ['ACCOUNTANT', 'Buxgalter']] }], rec || {},
        async (v) => { v.events = $$('[name=ev]:checked', modalEl).map((x) => x.value); await api(rec ? 'PUT' : 'POST', rec ? `/recipients/${rec.id}` : '/recipients', v); toast('Saqlandi', true); },
        { extra: '<label>Qaysi xabarlarni olsin</label>' + Object.entries(events).map(([k, l]) => `<div style="margin:6px 0"><label style="display:flex;gap:8px;align-items:center;margin:0"><input type="checkbox" name="ev" value="${k}"${have.includes(k) ? ' checked' : ''} style="width:auto"> ${esc(l)}</label></div>`).join('') });
    };
    hub(root, {
      sms: async () => { const r = await api('POST', '/settings/run-sms'); toast(r.skipped ? "Avtomatik SMS o'chirilgan" : `Yuborildi: ${r.sent}, xato: ${r.failed}`, !r.skipped); },
      digest: async () => { const r = await api('POST', '/settings/run-digest'); toast(`Dayjest ${r.sent} ta qabul qiluvchiga yuborildi`, true); },
      tg: async () => { const r = await api('POST', '/settings/test-telegram'); toast(`${r.sent} ta qabul qiluvchiga yuborildi`, true); },
      addRec: () => recForm(null), editRec: (id) => recForm(recips.find((r) => r.id === id)),
      delRec: async (id) => { if (await ask("Qabul qiluvchi o'chirilsinmi?")) { await api('DELETE', `/recipients/${id}`); render(); } },
    });
  }

  const TABS = { savdo: tabSavdo, ombor: tabOmbor, kirim: tabKirim, ishlab: tabIshlab, qarz: tabQarz, xarajat: tabXarajat, hisobot: tabHisobot, xodim: tabXodim, import: tabImport, sozlama: tabSozlama };
  async function render() {
    root.onclick = null;
    try { await (TABS[TAB] || tabSavdo)(); } catch (e) { root.innerHTML = `<div class="qv-err">${esc(e.message)}</div>`; }
  }
  render();
})();
