'use strict';
/* FIGLO back office — orders, dispatch, returns, refunds, stock, catalogue, coupons, messages, jobs, webhooks, audit, users, brands. */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const dt = d => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
const view = $('#view');
let ME = null, MODE = 'MANUAL';

async function api(p, body) {
  const r = await fetch('/api/admin' + p, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; throw e; }
  return j;
}
let tt; function toast(m, err) { const t = $('#toast'); t.textContent = m; t.className = 'toast on' + (err ? ' err' : ''); clearTimeout(tt); tt = setTimeout(() => (t.className = 'toast'), 3500); }
const run = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, true); throw e; } };
function modal(html, onSubmit) {
  $('#modalBox').innerHTML = html; $('#modal').classList.add('on');
  const f = $('#modalBox form');
  if (f && onSubmit) f.onsubmit = async e => { e.preventDefault(); const b = $('button[type=submit],button:not([type])', f); b && (b.disabled = true); try { await onSubmit(Object.fromEntries(new FormData(f)), f); closeModal(); } catch (er) { toast(er.message, true); b && (b.disabled = false); } };
}
const closeModal = () => $('#modal').classList.remove('on');
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal' || e.target.dataset.close !== undefined) closeModal(); });

const TONE = { CONFIRMED: 'ok', DELIVERED: 'ok', PROCESSED: 'ok', REFUNDED: 'ok', SENT: 'ok', READ: 'ok', DONE: 'ok', CAPTURED: 'ok', QC_PASSED: 'ok', PROCESSING: 'info', SHIPPED: 'info', PARTIALLY_SHIPPED: 'info', APPROVED: 'info', PICKUP_SCHEDULED: 'info', PICKED_UP: 'info', IN_TRANSIT: 'info', OUT_FOR_DELIVERY: 'info', AWB_ASSIGNED: 'info', RECEIVED: 'info', INITIATED: 'info', PENDING_PAYMENT: 'warn', REQUESTED: 'warn', PENDING: 'warn', QUEUED: 'warn', UNDELIVERED: 'warn', RTO_INITIATED: 'warn', CREATED: 'warn', RTO: 'err', CANCELLED: 'err', EXPIRED: 'err', FAILED: 'err', DEAD: 'err', REJECTED: 'err', QC_FAILED: 'err', LOST: 'err', RTO_DELIVERED: 'err' };
const pill = s => `<span class="pill ${TONE[s] || ''}">${esc(String(s || '').replace(/_/g, ' ').toLowerCase())}</span>`;

const MENU = [
  ['Overview'], ['/admin', 'Dashboard', 'STAFF', 'dash'],
  ['Commerce'], ['/admin/orders', 'Orders', 'STAFF', 'orders'], ['/admin/returns', 'Returns', 'STAFF', 'returns'], ['/admin/inventory', 'Inventory', 'STAFF', 'inventory'], ['/admin/products', 'Products', 'STAFF', 'products'], ['/admin/coupons', 'Coupons', 'OPS', 'coupons'], ['/admin/tickets', 'Grievances & data', 'OPS', 'tickets'],
  ['Reliability'], ['/admin/messages', 'Messages', 'OPS', 'messages'], ['/admin/jobs', 'Jobs & retries', 'OPS', 'jobs'], ['/admin/webhooks', 'Webhooks', 'OPS', 'webhooks'], ['/admin/audit', 'Audit log', 'ADMIN', 'audit'],
  ['Team'], ['/admin/users', 'Users & roles', 'ADMIN', 'users'], ['/admin/brands', 'Brands', 'STAFF', 'brands'],
];
const allowed = lvl => lvl === 'STAFF' || (lvl === 'OPS' && ['ADMIN', 'OPS'].includes(ME.role)) || (lvl === 'ADMIN' && ME.role === 'ADMIN');
function menu(path, counts = {}) {
  $('#menu').innerHTML = MENU.map(m => m.length === 1 ? `<div class="sec">${m[0]}</div>` : allowed(m[2]) ? `<a href="${m[0]}" class="${path === m[0] || (m[0] !== '/admin' && path.startsWith(m[0])) ? 'on' : ''}">${m[1]}${counts[m[3]] ? `<span class="n">${counts[m[3]]}</span>` : ''}</a>` : '').join('');
}

/* ---------- views ---------- */
async function vDash() {
  const d = await api('/dashboard');
  menu('/admin', { orders: d.toDispatch, returns: d.returnsToAction, jobs: d.deadJobs, messages: d.failedMessages24h, tickets: d.openTickets });
  const max = Math.max(1, ...d.series.map(s => s.gmv));
  const kpi = (label, val, href, alert) => `<div class="kpi ${alert ? 'alert' : ''}"><a href="${href || '#'}"><span>${label}</span><b>${val}</b></a></div>`;
  view.innerHTML = `${(d.warnings || []).map(w => `<div class="warnbox">⚠ ${esc(w)}</div>`).join('')}
  <div class="grid kpis" style="margin:8px 0 18px">${kpi('Orders today', d.today.orders, '/admin/orders')}${kpi('Sales today', inr(d.today.gmv))}${kpi('Sales · 7 days', inr(d.week.gmv))}${kpi('To dispatch', d.toDispatch, '/admin/orders?status=ACTION', d.toDispatch > 0)}
   ${kpi('SLA breached', d.slaBreached, '/admin/orders?status=SLA', d.slaBreached > 0)}${kpi('Returns to action', d.returnsToAction, '/admin/returns', d.returnsToAction > 0)}${kpi('Low stock', d.lowStock, '/admin/inventory?low=1', d.lowStock > 0)}
   ${d.integrations ? kpi('Dead jobs', d.deadJobs, '/admin/jobs', d.deadJobs > 0) + kpi('Failed messages 24h', d.failedMessages24h, '/admin/messages', d.failedMessages24h > 0) + kpi('Open refunds', d.refundsOpen) + kpi('Webhook failures 24h', d.webhookFailures24h, '/admin/webhooks', d.webhookFailures24h > 0) + kpi('Open grievances / data requests', d.openTickets + (d.overdueTickets ? ` · ${d.overdueTickets} overdue` : ''), '/admin/tickets', d.overdueTickets > 0) : ''}</div>
  <div class="two"><div class="card"><h3>Sales · last 14 days</h3><div class="spark">${d.series.map(s => `<div style="height:${Math.round(s.gmv / max * 100)}%" data-t="${s.day}: ${inr(s.gmv)} · ${s.orders} orders"></div>`).join('')}</div><div class="bar small muted" style="justify-content:space-between;margin-top:6px"><span>${d.series[0].day}</span><span>${d.series[d.series.length - 1].day}</span></div></div>
  ${d.integrations ? `<div class="card"><h3>Integrations</h3><div class="chips">${Object.entries(d.integrations).map(([k, v]) => `<span class="pill ${v ? 'ok' : 'err'}">${v ? '✓' : '✗'} ${k}</span>`).join('')}</div>
   <h3 style="margin-top:18px">API (last 5 min)</h3><p class="small">${d.health.requests5m} requests · p95 ${d.health.p95} ms · ${d.health.errors5xx5m} errors</p>
   <h3 style="margin-top:18px">Scheduled tasks</h3><table>${Object.entries(d.tasks || {}).map(([k, t]) => `<tr><td>${k}</td><td>${t.ok ? pill('DONE') : pill('FAILED')}</td><td class="small muted">${dt(t.at)} · ${t.ms}ms</td>${ME.role === 'ADMIN' ? `<td><button class="btn sm ghost" data-task="${k}">Run</button></td>` : ''}</tr>`).join('') || '<tr><td class="muted">Tasks start a few seconds after boot.</td></tr>'}</table></div>` : ''}</div>`;
  $$('[data-task]').forEach(b => b.onclick = () => run(() => api(`/tasks/${b.dataset.task}/run`, {}), 'Task ran').then(vDash));
}

async function vOrders(q) {
  const rows = await api('/orders?' + q);
  $('#topActions').innerHTML = ['ADMIN', 'OPS'].includes(ME.role) ? `<a class="btn ghost" href="/api/admin/orders.csv">Export CSV</a>` : '';
  view.innerHTML = `<form class="bar" id="of"><input name="q" placeholder="Order no., email, phone, name" value="${esc(q.get('q') || '')}" style="width:260px">
    <select name="status"><option value="">All (except expired)</option>${['ACTION', 'SLA', 'PENDING_PAYMENT', 'CONFIRMED', 'PROCESSING', 'PARTIALLY_SHIPPED', 'SHIPPED', 'DELIVERED', 'RTO', 'CANCELLED', 'EXPIRED'].map(s => `<option ${q.get('status') === s ? 'selected' : ''} value="${s}">${{ ACTION: '⚡ Needs dispatch', SLA: '⏰ SLA breached' }[s] || s.replace(/_/g, ' ').toLowerCase()}</option>`).join('')}</select><button class="btn">Filter</button></form>
  <div class="tablewrap"><table><thead><tr><th>Order</th><th>Placed</th><th>Customer</th><th>Items</th><th>Status</th><th class="right">Total</th></tr></thead><tbody>
  ${rows.map(o => `<tr class="click" data-go="/admin/orders/${o.number}"><td><b>${esc(o.number)}</b>${o.payment_mode === 'DEMO' ? ' <span class="pill">demo</span>' : ''}</td><td>${dt(o.placed_at)}</td><td>${esc(o.customer || '')}<div class="small muted">${esc(o.city || '')}</div></td><td>${o.items}</td><td>${pill(o.status)}${o.sla_breached_at ? ' <span class="pill err">SLA</span>' : ''}</td><td class="right">${inr(o.total)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No orders match.</td></tr>'}</tbody></table></div>`;
  $('#of').onsubmit = e => { e.preventDefault(); go('/admin/orders?' + new URLSearchParams(new FormData(e.target))); };
}

const SHIP_STATES = ['PICKUP_SCHEDULED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'UNDELIVERED', 'DELIVERED', 'RTO_INITIATED', 'RTO_DELIVERED', 'LOST'];
async function vOrder(ref) {
  const d = await api('/orders/' + encodeURIComponent(ref)), o = d.order, staffOps = ['ADMIN', 'OPS'].includes(ME.role);
  $('#title').textContent = 'Order ' + o.number;
  $('#topActions').innerHTML = staffOps ? `<a class="btn ghost" href="/api/admin/orders/${o.number}/invoice" target="_blank" rel="noopener">Receipt</a>` : '';
  const canShip = ['CONFIRMED', 'PROCESSING', 'PARTIALLY_SHIPPED'].includes(o.status);
  view.innerHTML = `<div class="bar"><a href="/admin/orders" class="btn ghost sm">← Orders</a> ${pill(o.status)} ${o.sla_breached_at ? '<span class="pill err">Dispatch SLA breached</span>' : ''} <span class="muted small">Placed ${dt(o.placed_at)}${o.confirmed_at ? ' · paid ' + dt(o.confirmed_at) : ''}</span></div>
  <div class="two"><div>
   <div class="card"><h3>Dispatch <span class="muted small">${MODE === 'SHIPROCKET' ? 'Shiprocket' : 'Manual mode — enter courier & AWB'}</span></h3>
    ${d.brands.length ? d.brands.map(b => { const s = b.shipment; return `<div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin-bottom:10px"><div class="bar" style="margin:0;justify-content:space-between"><b>${esc(b.name)}</b>${s ? pill(s.status) : '<span class="pill warn">not booked</span>'}</div>
      ${s ? `<div class="kv" style="margin-top:8px"><dt>Courier</dt><dd>${esc(s.courier || '—')}</dd><dt>AWB</dt><dd class="mono">${esc(s.awb || '—')} ${s.awb ? `<a href="/track/${esc(s.awb)}" target="_blank">track ↗</a>` : ''}</dd>${s.label_url ? `<dt>Label</dt><dd><a href="${esc(s.label_url)}" target="_blank" rel="noopener">Download label ↗</a></dd>` : ''}${s.error ? `<dt>Error</dt><dd style="color:var(--err)">${esc(s.error)}</dd>` : ''}<dt>Last scan</dt><dd>${dt(s.last_event_at)}</dd></div>
        ${(s.provider === 'MANUAL' || ME.role === 'ADMIN') && !['DELIVERED', 'RTO_DELIVERED', 'CANCELLED', 'LOST'].includes(s.status) ? `<div class="bar" style="margin:10px 0 0"><select data-ship="${s.id}">${SHIP_STATES.map(x => `<option>${x}</option>`).join('')}</select><button class="btn sm" data-shipset="${s.id}">Update status</button></div>` : ''}`
      : canShip ? `<div class="bar" style="margin:10px 0 0">${MODE === 'SHIPROCKET' ? `<button class="btn sm" data-book="${b.id}">Book courier (Shiprocket)</button>` : ''}<button class="btn sm ghost" data-manual="${b.id}">Enter AWB manually</button></div>` : ''}</div>`; }).join('') : '<p class="muted">No shippable items (services/events only).</p>'}</div>
   <div class="card"><h3>Items</h3><table><tbody>${d.items.map(i => `<tr><td>${i.img ? `<img class="thumb" src="${esc(i.img)}" alt="">` : ''}</td><td><b>${esc(i.name)}</b>${i.size ? ' · ' + esc(i.size) : ''}<div class="small muted mono">${esc(i.sku)} · ${esc(i.brand)}</div></td><td>× ${i.qty}${i.returned_qty ? `<div class="small muted">${i.returned_qty} returned</div>` : ''}</td><td class="right">${inr(i.line)}${i.discount_paise ? `<div class="small muted">−${inr(i.discount_paise / 100)}</div>` : ''}</td></tr>`).join('')}</tbody></table>
    ${staffOps ? `<div class="kv" style="margin-top:12px"><dt>Subtotal</dt><dd>${inr(o.subtotal)}</dd><dt>Discount</dt><dd>${o.discount ? '−' + inr(o.discount) + (o.coupon ? ' (' + esc(o.coupon) + ')' : '') : '—'}</dd><dt>Shipping</dt><dd>${o.shipping ? inr(o.shipping) : 'Free'}</dd><dt><b>Total</b></dt><dd><b>${inr(o.total)}</b></dd></div>` : ''}</div>
   ${d.payments.length ? `<div class="card"><h3>Payments & refunds ${ME.role === 'ADMIN' ? '<button class="btn sm ghost" id="refundBtn">Issue refund</button>' : ''}</h3><table><tbody>${d.payments.map(p => `<tr><td class="mono">${esc(p.gateway_payment_id || p.gateway)}</td><td>${esc(p.method || '')}</td><td>${pill(p.status)}${p.error ? `<div class="small" style="color:var(--err)">${esc(p.error)}</div>` : ''}</td><td class="right">${inr(p.amount)}${p.refunded ? `<div class="small muted">refunded ${inr(p.refunded)}</div>` : ''}</td></tr>`).join('')}
     ${d.refunds.map(r => `<tr><td class="mono">${esc(r.gateway_refund_id || 'refund')}</td><td>${esc(r.reason)}</td><td>${pill(r.status)}${r.error ? `<div class="small" style="color:var(--err)">${esc(r.error)}</div>` : ''}</td><td class="right">−${inr(r.amount)}</td></tr>`).join('')}</tbody></table></div>` : ''}
   ${d.returns.length ? `<div class="card"><h3>Returns</h3>${d.returns.map(r => `<p><a href="/admin/returns">${esc(r.number)}</a> ${pill(r.status)} · ${esc(r.reason)} · refund ${inr(r.refund)}</p>`).join('')}</div>` : ''}
   ${d.notifications.length ? `<div class="card"><h3>Messages ${staffOps ? '<button class="btn sm ghost" id="resendBtn">Resend…</button>' : ''}</h3><table><tbody>${d.notifications.map(n => `<tr><td>${esc(n.event)}</td><td>${n.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'}</td><td>${pill(n.status)}${n.last_error ? `<div class="small" style="color:var(--err)">${esc(n.last_error)}</div>` : ''}</td><td class="small muted">${dt(n.sent_at || n.created_at)}</td></tr>`).join('')}</tbody></table></div>` : ''}
  </div><div>
   <div class="card"><h3>Customer</h3><div class="kv"><dt>Name</dt><dd>${esc(o.address.name)}</dd><dt>Phone</dt><dd>${esc(o.phone || '')}</dd>${o.email ? `<dt>Email</dt><dd>${esc(o.email)}</dd>` : ''}${o.address.line1 ? `<dt>Address</dt><dd>${esc(o.address.line1)}${o.address.line2 ? ', ' + esc(o.address.line2) : ''}<br>${esc(o.address.city)}, ${esc(o.address.state)} ${esc(o.address.pin)}</dd>` : ''}<dt>WhatsApp</dt><dd>${o.whatsapp_opt_in ? 'opted in' : 'opted out'}</dd></div></div>
   ${staffOps && ['PENDING_PAYMENT', 'CONFIRMED', 'PROCESSING', 'RTO', 'EXPIRED'].includes(o.status) ? `<div class="card"><h3>Actions</h3><button class="btn danger" id="cancelBtn">${o.status === 'RTO' ? 'Close RTO: restock + refund' : 'Cancel order + refund'}</button></div>` : ''}
   <div class="card"><h3>Timeline <button class="btn sm ghost" id="noteBtn">Add note</button></h3><ul class="tl">${d.events.slice().reverse().map(e => `<li class="${e.public ? '' : 'private'}"><b>${esc(e.note || (e.to_status || '').replace(/_/g, ' '))}</b><div class="small muted">${dt(e.created_at)} · ${esc(/^[0-9a-f-]{36}$/.test(e.actor || '') ? 'customer' : e.actor || '')}${e.public ? '' : ' · internal'}</div></li>`).join('')}</ul></div>
   ${d.audit.length ? `<details class="card"><summary><b>Audit trail (${d.audit.length})</b></summary><ul class="tl" style="margin-top:12px">${d.audit.map(a => `<li><b>${esc(a.action)}</b><div class="small muted">${dt(a.created_at)} · ${esc(a.actor_type)} ${esc(a.actor_id || '')}</div></li>`).join('')}</ul></details>` : ''}
  </div></div>`;
  const reload = () => vOrder(o.number);
  $$('[data-book]').forEach(b => b.onclick = () => run(() => api(`/orders/${o.number}/ship`, { brandId: +b.dataset.book }), 'Booking courier… refresh in a few seconds').then(() => setTimeout(reload, 2500)));
  $$('[data-manual]').forEach(b => b.onclick = () => modal(`<h2>Enter shipment for ${esc(d.brands.find(x => x.id === +b.dataset.manual).name)}</h2><form class="form"><label>Courier<input name="courier" placeholder="Delhivery, Bluedart, India Post…" required></label><label>AWB / tracking number<input name="awb" required></label><label>Tracking link (optional)<input name="trackingUrl" placeholder="https://"></label><div class="bar"><button class="btn">Save & notify later on pickup</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => api(`/orders/${o.number}/manual-shipment`, { brandId: +b.dataset.manual, ...f }).then(() => { toast('Shipment saved'); reload(); })));
  $$('[data-shipset]').forEach(b => b.onclick = () => run(() => api(`/shipments/${b.dataset.shipset}/status`, { status: $(`[data-ship="${b.dataset.shipset}"]`).value }), 'Status updated').then(reload));
  $('#cancelBtn') && ($('#cancelBtn').onclick = () => modal(`<h2>${o.status === 'RTO' ? 'Close RTO order' : 'Cancel order'} ${esc(o.number)}</h2><form class="form"><p class="muted">Stock is put back and any payment is refunded in full. The customer is notified on WhatsApp and email.</p><label>Reason<input name="reason" required placeholder="Out of stock at brand, customer request…"></label><div class="bar"><button class="btn danger">Confirm</button><button type="button" class="btn ghost" data-close>Back</button></div></form>`,
    f => api(`/orders/${o.number}/cancel`, f).then(() => { toast('Order cancelled'); reload(); })));
  $('#refundBtn') && ($('#refundBtn').onclick = () => modal(`<h2>Issue a refund</h2><form class="form"><label>Amount (₹)<input name="amount" type="number" step="0.01" min="1" required></label><label>Reason<input name="reason" required placeholder="Goodwill, damaged item, price adjustment…"></label><div class="bar"><button class="btn">Refund</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => api(`/orders/${o.number}/refund`, f).then(() => { toast('Refund initiated'); reload(); })));
  $('#noteBtn').onclick = () => modal(`<h2>Internal note</h2><form class="form"><textarea name="note" rows="4" required placeholder="Visible to staff only"></textarea><div class="bar"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`, f => api(`/orders/${o.number}/note`, f).then(reload));
  $('#resendBtn') && ($('#resendBtn').onclick = () => modal(`<h2>Resend a customer message</h2><form class="form"><select name="event">${['ORDER_CONFIRMED', 'ORDER_SHIPPED', 'OUT_FOR_DELIVERY', 'ORDER_DELIVERED', 'DELIVERY_DELAYED', 'ORDER_CANCELLED'].map(e => `<option>${e}</option>`).join('')}</select><div class="bar"><button class="btn">Send on WhatsApp + email</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => { const s = d.shipments.find(x => x.awb); return api(`/orders/${o.number}/resend`, { event: f.event, extra: s ? { awb: s.awb, courier: s.courier } : {} }).then(() => toast('Queued')); }));
}

async function vReturns(q) {
  const rows = await api('/returns?' + q), ops = ['ADMIN', 'OPS'].includes(ME.role);
  view.innerHTML = `<form class="bar" id="rf"><select name="status"><option value="">Open returns</option>${['REQUESTED', 'APPROVED', 'PICKUP_SCHEDULED', 'PICKED_UP', 'RECEIVED', 'REFUND_INITIATED', 'REFUNDED', 'REJECTED', 'QC_FAILED', 'CANCELLED'].map(s => `<option ${q.get('status') === s ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn">Filter</button></form>
  <div class="tablewrap"><table><thead><tr><th>Return</th><th>Order</th><th>Items</th><th>Reason</th><th>Refund</th><th>Status</th><th></th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><b>${esc(r.number)}</b><div class="small muted">${dt(r.created_at)}</div></td><td><a href="/admin/orders/${esc(r.order_number)}">${esc(r.order_number)}</a><div class="small muted">${esc(r.customer || '')}</div></td><td class="small">${(r.items || []).map(i => `${i.qty} × ${esc(i.name)}${i.size ? ' (' + esc(i.size) + ')' : ''}`).join('<br>')}</td><td class="small">${esc(r.reason.replace(/_/g, ' ').toLowerCase())}${r.notes ? `<div class="muted">“${esc(r.notes)}”</div>` : ''}</td><td>${inr(r.refund)}</td><td>${pill(r.status)}</td>
   <td>${ops ? { REQUESTED: `<button class="btn sm" data-ra="approve" data-id="${r.id}">Approve</button> <button class="btn sm ghost" data-ra="reject" data-id="${r.id}">Reject</button>`, APPROVED: `<button class="btn sm ghost" data-ra="picked" data-id="${r.id}">Picked up</button> <button class="btn sm ghost" data-ra="received" data-id="${r.id}">Received</button>`, PICKUP_SCHEDULED: `<button class="btn sm ghost" data-ra="received" data-id="${r.id}">Received</button>`, PICKED_UP: `<button class="btn sm" data-ra="received" data-id="${r.id}">Mark received</button>`, RECEIVED: `<button class="btn sm" data-ra="qcpass" data-id="${r.id}">QC pass → refund</button> <button class="btn sm ghost" data-ra="qcfail" data-id="${r.id}">QC fail</button>` }[r.status] || '' : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nothing waiting. 🎉</td></tr>'}</tbody></table></div>`;
  $('#rf').onsubmit = e => { e.preventDefault(); go('/admin/returns?' + new URLSearchParams(new FormData(e.target))); };
  const reload = () => vReturns(q);
  $$('[data-ra]').forEach(b => b.onclick = () => {
    const id = b.dataset.id, a = b.dataset.ra;
    if (a === 'approve') return run(() => api(`/returns/${id}/decide`, { approve: true }), 'Approved — pickup will be booked').then(reload);
    if (a === 'picked') return run(() => api(`/returns/${id}/picked-up`, {}), 'Marked picked up').then(reload);
    if (a === 'received') return run(() => api(`/returns/${id}/received`, {}), 'Marked received').then(reload);
    if (a === 'reject') return modal('<h2>Reject return</h2><form class="form"><label>Reason shown to the customer<input name="note" required placeholder="Outside return window, used item…"></label><div class="bar"><button class="btn danger">Reject</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>', f => api(`/returns/${id}/decide`, { approve: false, note: f.note }).then(reload));
    if (a === 'qcpass') return modal('<h2>QC passed</h2><form class="form"><label style="display:flex;gap:8px;align-items:center;color:var(--ink)"><input type="checkbox" name="restock" checked style="height:auto"> Put the items back into sellable stock</label><p class="muted small">The refund is sent to the original payment method automatically.</p><div class="bar"><button class="btn">Pass & refund</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>', f => api(`/returns/${id}/qc`, { pass: true, restock: !!f.restock }).then(() => { toast('Refund initiated'); reload(); }));
    if (a === 'qcfail') return modal('<h2>QC failed</h2><form class="form"><label>What did you find? (shared with the customer)<input name="note" required></label><div class="bar"><button class="btn danger">Fail QC</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>', f => api(`/returns/${id}/qc`, { pass: false, note: f.note }).then(reload));
  });
}

async function vInventory(q) {
  const rows = await api('/inventory?' + q);
  view.innerHTML = `<form class="bar" id="iF"><input name="q" placeholder="Product or SKU" value="${esc(q.get('q') || '')}"><label class="small"><input type="checkbox" name="low" value="1" ${q.get('low') ? 'checked' : ''} style="height:auto"> Low stock only</label><button class="btn">Filter</button></form>
  <div class="tablewrap"><table><thead><tr><th>Product</th><th>SKU</th><th>Size</th><th class="right">On hand</th><th class="right">Held in checkout</th><th class="right">Available</th><th>Set stock</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.brand)}${r.is_active ? '' : ' · inactive'}</div></td><td class="mono">${esc(r.sku)}</td><td>${esc(r.size || '—')}</td><td class="right">${r.on_hand}</td><td class="right muted">${r.reserved}</td><td class="right">${r.available <= r.low_stock_threshold ? `<b style="color:var(--err)">${r.available}</b>` : r.available}</td>
   <td><form class="bar" data-v="${r.variant_id}" style="margin:0;flex-wrap:nowrap"><input name="set" type="number" min="${r.reserved}" value="${r.on_hand}" style="width:80px"><button class="btn sm ghost">Save</button><button type="button" class="btn sm ghost" data-hist="${r.variant_id}">History</button></form></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No variants.</td></tr>'}</tbody></table></div>`;
  $('#iF').onsubmit = e => { e.preventDefault(); go('/admin/inventory?' + new URLSearchParams(new FormData(e.target))); };
  $$('form[data-v]').forEach(f => f.onsubmit = e => { e.preventDefault(); run(() => api('/inventory/' + f.dataset.v, { set: f.set.value, reason: 'Stock count' }), 'Stock updated').then(() => vInventory(q)); });
  $$('[data-hist]').forEach(b => b.onclick = async () => { const m = await api(`/inventory/${b.dataset.hist}/movements`); modal(`<h2>Stock history</h2><table><thead><tr><th>When</th><th>Reason</th><th>On hand</th><th>Held</th><th>Ref</th></tr></thead><tbody>${m.map(x => `<tr><td class="small">${dt(x.created_at)}</td><td>${esc(x.reason)}</td><td>${x.delta_on_hand > 0 ? '+' : ''}${x.delta_on_hand || ''}</td><td>${x.delta_reserved > 0 ? '+' : ''}${x.delta_reserved || ''}</td><td class="mono">${esc(x.ref || '')}</td></tr>`).join('')}</tbody></table><div class="bar" style="margin-top:12px"><button class="btn ghost" data-close>Close</button></div>`); });
}

async function vProducts() {
  const [rows, brands] = await Promise.all([api('/products'), api('/brands')]);
  $('#topActions').innerHTML = '<button class="btn" id="newP">+ New product</button>';
  view.innerHTML = `<div class="tablewrap"><table><thead><tr><th></th><th>Product</th><th>Kind</th><th class="right">Price</th><th class="right">MRP</th><th>Tag</th><th>GST / HSN</th><th>Returnable</th><th>Live</th><th></th></tr></thead><tbody>
  ${rows.map(p => `<tr><td>${p.imgs && p.imgs[0] ? `<img class="thumb" src="${esc(p.imgs[0])}" alt="">` : ''}</td><td><b>${esc(p.name)}</b><div class="small muted">#${p.id} · ${esc(p.brand)} · ${esc(p.category)}</div></td><td>${esc(p.kind)}</td><td class="right">${inr(p.price)}</td><td class="right muted">${p.mrp ? inr(p.mrp) : '—'}</td><td>${esc(p.tag || '')}</td><td class="small">${p.gst_rate}% ${esc(p.hsn || '')}</td><td>${p.returnable ? 'Yes' : 'No'}</td><td>${p.is_active ? pill('CONFIRMED').replace('confirmed', 'live') : pill('CANCELLED').replace('cancelled', 'hidden')}</td><td><button class="btn sm ghost" data-edit="${p.id}">Edit</button></td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-edit]').forEach(b => b.onclick = () => { const p = rows.find(x => x.id === +b.dataset.edit); modal(`<h2>Edit ${esc(p.name)}</h2><form class="form"><label>Name<input name="name" value="${esc(p.name)}"></label><div class="row"><label>Price (₹)<input name="price" type="number" step="0.01" value="${p.price}"></label><label>MRP (₹, optional)<input name="mrp" type="number" step="0.01" value="${p.mrp || ''}"></label></div><div class="row"><label>Tag<input name="tag" value="${esc(p.tag || '')}"></label><label>GST %<input name="gst_rate" type="number" value="${p.gst_rate}"></label></div><label>HSN code<input name="hsn" value="${esc(p.hsn || '')}"></label><label>Image paths (comma separated)<textarea name="imgs" rows="2">${esc((p.imgs || []).join(', '))}</textarea></label><label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="returnable" ${p.returnable ? 'checked' : ''} style="height:auto"> Returnable</label><label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="is_active" ${p.is_active ? 'checked' : ''} style="height:auto"> Live on the site</label><div class="bar"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => api('/products/' + p.id, { ...f, returnable: !!f.returnable, is_active: !!f.is_active }).then(() => { toast('Saved'); vProducts(); })); });
  $('#newP').onclick = () => modal(`<h2>New product</h2><form class="form">${ME.role === 'BRAND_PARTNER' ? '' : `<label>Brand<select name="brand_id">${brands.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select></label>`}<label>Name<input name="name" required></label><div class="row"><label>World<select name="world"><option value="fit">Fit</option><option value="glow">Glow</option></select></label><label>Category<input name="category" placeholder="Tops, Lips…"></label></div><div class="row"><label>Price (₹)<input name="price" type="number" step="0.01" required></label><label>Stock per size<input name="stock" type="number" value="10"></label></div><label>Sizes / shades (comma separated, blank = one size)<input name="sizes" placeholder="XS,S,M,L,XL"></label><div class="row"><label>Colour<input name="color"></label><label>Swatch hex<input name="hex" placeholder="#111010"></label></div><label>Image paths or https URLs (comma separated)<textarea name="imgs" rows="2" placeholder="/img/fit/f05.webp"></textarea></label><label>Description<textarea name="description" rows="3"></textarea></label><div class="row"><label>HSN<input name="hsn"></label><label>GST %<input name="gst_rate" type="number" value="18"></label></div><div class="bar"><button class="btn">Create</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => api('/products', f).then(() => { toast('Product created'); vProducts(); }));
}

async function vCoupons() {
  const rows = await api('/coupons');
  $('#topActions').innerHTML = ME.role === 'ADMIN' ? '<button class="btn" id="newC">+ New coupon</button>' : '';
  const form = c => `<h2>${c ? 'Edit ' + esc(c.code) : 'New coupon'}</h2><form class="form"><div class="row"><label>Code<input name="code" value="${esc(c ? c.code : '')}" ${c ? 'readonly' : ''} required></label><label>Type<select name="type">${['pct', 'flat', 'ship'].map(t => `<option ${c && c.type === t ? 'selected' : ''} value="${t}">${{ pct: '% off', flat: '₹ off', ship: 'Free shipping' }[t]}</option>`).join('')}</select></label></div>
   <div class="row"><label>Value<input name="value" type="number" value="${c ? c.value : 10}"></label><label>Minimum order (₹)<input name="min" type="number" value="${c ? c.min_paise / 100 : 0}"></label></div><label>Label shown to shoppers<input name="label" value="${esc(c ? c.label : '')}" required></label>
   <div class="row"><label>Only for<select name="world"><option value="">All items</option><option ${c && c.world === 'fit' ? 'selected' : ''} value="fit">Fit</option><option ${c && c.world === 'glow' ? 'selected' : ''} value="glow">Glow</option></select></label><label>Total uses (blank = unlimited)<input name="max_uses" type="number" value="${c && c.max_uses || ''}"></label></div>
   <div class="row"><label>Uses per customer<input name="per_user_limit" type="number" value="${c && c.per_user_limit || ''}"></label><label>Ends at<input name="ends_at" type="datetime-local" value="${c && c.ends_at ? c.ends_at.slice(0, 16) : ''}"></label></div>
   <label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="student" ${c && c.student ? 'checked' : ''} style="height:auto"> Students only (verified college email)</label><label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="is_public" ${!c || c.is_public ? 'checked' : ''} style="height:auto"> Show in the bag as a suggestion</label><label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="is_active" ${!c || c.is_active ? 'checked' : ''} style="height:auto"> Active</label>
   <div class="bar"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`;
  const save = f => api('/coupons', { ...f, student: !!f.student, is_public: !!f.is_public, is_active: !!f.is_active, ends_at: f.ends_at ? new Date(f.ends_at).toISOString() : null }).then(() => { toast('Coupon saved'); vCoupons(); });
  view.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Code</th><th>Offer</th><th>Min</th><th>Used</th><th>Limits</th><th>Ends</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(c => `<tr><td class="mono"><b>${esc(c.code)}</b></td><td>${esc(c.label)}</td><td>${c.min_paise ? inr(c.min_paise / 100) : '—'}</td><td>${c.used_count}</td><td class="small">${c.max_uses ? c.max_uses + ' total' : ''} ${c.per_user_limit ? c.per_user_limit + '/customer' : ''} ${c.student ? 'students' : ''} ${c.world || ''}</td><td class="small">${c.ends_at ? dt(c.ends_at) : '—'}</td><td>${c.is_active ? pill('CONFIRMED').replace('confirmed', 'active') : pill('CANCELLED').replace('cancelled', 'off')}</td><td>${ME.role === 'ADMIN' ? `<button class="btn sm ghost" data-c="${esc(c.code)}">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-c]').forEach(b => b.onclick = () => modal(form(rows.find(c => c.code === b.dataset.c)), save));
  $('#newC') && ($('#newC').onclick = () => modal(form(null), save));
}

async function vMessages(q) {
  const rows = await api('/notifications?' + q);
  view.innerHTML = `<div class="bar"><a class="btn ${q.get('all') ? 'ghost' : ''} sm" href="/admin/messages">Failed only</a><a class="btn ${q.get('all') ? '' : 'ghost'} sm" href="/admin/messages?all=1">All recent</a></div>
  <div class="tablewrap"><table><thead><tr><th>When</th><th>Order</th><th>Message</th><th>Channel</th><th>To</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(n => `<tr><td class="small">${dt(n.updated_at)}</td><td>${n.number ? `<a href="/admin/orders/${esc(n.number)}">${esc(n.number)}</a>` : '—'}</td><td>${esc(n.event)}</td><td>${n.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'}</td><td class="mono">${esc(n.recipient)}</td><td>${pill(n.status)}${n.last_error ? `<div class="small" style="color:var(--err);max-width:340px">${esc(n.last_error)}</div>` : ''}<div class="small muted">${n.attempts} attempt(s)</div></td><td>${['FAILED', 'DEAD'].includes(n.status) && n.event !== 'LOGIN_OTP' ? `<button class="btn sm ghost" data-re="${n.id}">Re-send</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No failed messages. 🎉</td></tr>'}</tbody></table></div>`;
  $$('[data-re]').forEach(b => b.onclick = () => run(() => api(`/notifications/${b.dataset.re}/replay`, {}), 'Queued again').then(() => vMessages(q)));
}
async function vJobs(q) {
  const rows = await api('/jobs?' + q), st = q.get('status') || 'DEAD';
  view.innerHTML = `<div class="bar">${['DEAD', 'QUEUED', 'RUNNING', 'DONE'].map(s => `<a class="btn sm ${s === st ? '' : 'ghost'}" href="/admin/jobs?status=${s}">${s.toLowerCase()}</a>`).join('')}</div>
  <div class="tablewrap"><table><thead><tr><th>#</th><th>Type</th><th>Attempts</th><th>Next run / updated</th><th>Last error</th><th>Payload</th><th></th></tr></thead><tbody>${rows.map(j => `<tr><td>${j.id}</td><td><b>${esc(j.type)}</b></td><td>${j.attempts}/${j.max_attempts}</td><td class="small">${dt(st === 'QUEUED' ? j.run_at : j.updated_at)}</td><td class="small" style="color:var(--err);max-width:360px">${esc(j.last_error || '')}</td><td class="mono small">${esc(JSON.stringify(j.payload)).slice(0, 120)}</td><td>${j.status === 'DEAD' ? `<button class="btn sm ghost" data-rj="${j.id}">Retry</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="7" class="empty">${st === 'DEAD' ? 'No dead jobs. Everything delivered. 🎉' : 'Nothing here.'}</td></tr>`}</tbody></table></div>`;
  $$('[data-rj]').forEach(b => b.onclick = () => run(() => api(`/jobs/${b.dataset.rj}/replay`, {}), 'Retrying').then(() => vJobs(q)));
}
async function vWebhooks(q) {
  const rows = await api('/webhooks?' + q);
  view.innerHTML = `<div class="bar"><a class="btn sm ${q.get('problems') ? 'ghost' : ''}" href="/admin/webhooks">All</a><a class="btn sm ${q.get('problems') ? '' : 'ghost'}" href="/admin/webhooks?problems=1">Problems</a></div>
  <div class="tablewrap"><table><thead><tr><th>Received</th><th>Source</th><th>Event</th><th>Signature</th><th>Status</th><th>Note</th></tr></thead><tbody>${rows.map(w => `<tr><td class="small">${dt(w.received_at)}</td><td>${esc(w.source)}</td><td>${esc(w.event_type || '')}<div class="mono small muted">${esc(w.event_id).slice(0, 48)}</div></td><td>${w.signature_ok ? pill('CONFIRMED').replace('confirmed', 'valid') : pill('FAILED').replace('failed', 'invalid')}</td><td>${pill(w.status === 'PROCESSED' ? 'DONE' : w.status)}</td><td class="small">${esc(w.error || '')}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No webhooks yet.</td></tr>'}</tbody></table></div>`;
}
async function vAudit(q) {
  const rows = await api('/audit?' + q);
  view.innerHTML = `<form class="bar" id="af"><input name="action" placeholder="Action e.g. REFUND_CREATED" value="${esc(q.get('action') || '')}"><input name="entity" placeholder="Entity id" value="${esc(q.get('entity') || '')}"><input name="actor" placeholder="Actor id" value="${esc(q.get('actor') || '')}"><button class="btn">Search</button></form>
  <div class="tablewrap"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Change</th><th>IP</th></tr></thead><tbody>${rows.map(a => `<tr><td class="small">${dt(a.created_at)}</td><td class="small">${esc(a.actor_type)}<div class="mono muted">${esc(a.actor_id || '')}</div></td><td><b>${esc(a.action)}</b></td><td class="small">${esc(a.entity_type)}<div class="mono muted">${esc(a.entity_id)}</div></td><td class="mono small" style="max-width:380px">${a.before ? esc(JSON.stringify(a.before)).slice(0, 160) + ' → ' : ''}${esc(JSON.stringify(a.after || '')).slice(0, 200)}</td><td class="mono small">${esc(a.ip || '')}</td></tr>`).join('')}</tbody></table></div>`;
  $('#af').onsubmit = e => { e.preventDefault(); go('/admin/audit?' + new URLSearchParams([...new FormData(e.target)].filter(([, v]) => v))); };
}
async function vUsers(q) {
  const [rows, brands] = await Promise.all([api('/users?' + q), api('/brands')]);
  view.innerHTML = `<form class="bar" id="uf"><input name="q" placeholder="Email, phone or name" value="${esc(q.get('q') || '')}" style="width:260px"><button class="btn">Search</button></form>
  <div class="tablewrap"><table><thead><tr><th>User</th><th>Contact</th><th>Orders</th><th>Joined</th><th>Role</th><th>Active</th></tr></thead><tbody>${rows.map(u => `<tr><td><b>${esc(u.name || '—')}</b></td><td class="small">${esc(u.email || '')}${u.email_verified ? ' ✓' : ''}<br>${esc(u.phone || '')}</td><td>${u.orders}</td><td class="small">${dt(u.created_at)}</td>
   <td><select data-role="${u.id}">${['CUSTOMER', 'BRAND_PARTNER', 'OPS', 'ADMIN'].map(r => `<option ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select> <select data-brand="${u.id}" ${u.role === 'BRAND_PARTNER' ? '' : 'hidden'}><option value="">Brand…</option>${brands.map(b => `<option value="${b.id}" ${u.brand_id === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td>
   <td><input type="checkbox" data-active="${u.id}" ${u.is_active ? 'checked' : ''} style="height:auto"></td></tr>`).join('')}</tbody></table></div><p class="small muted" style="margin-top:10px">Changing a role or deactivating signs that person out everywhere.</p>`;
  $('#uf').onsubmit = e => { e.preventDefault(); go('/admin/users?' + new URLSearchParams(new FormData(e.target))); };
  const save = id => run(() => api('/users/' + id, { role: $(`[data-role="${id}"]`).value, brand_id: $(`[data-brand="${id}"]`).value || undefined, is_active: $(`[data-active="${id}"]`).checked }), 'User updated');
  $$('[data-role]').forEach(s => s.onchange = () => { const b = $(`[data-brand="${s.dataset.role}"]`); b.hidden = s.value !== 'BRAND_PARTNER'; if (s.value !== 'BRAND_PARTNER' || b.value) save(s.dataset.role); else toast('Now choose the brand'); });
  $$('[data-brand]').forEach(s => s.onchange = () => save(s.dataset.brand));
  $$('[data-active]').forEach(s => s.onchange = () => save(s.dataset.active));
}
async function vBrands() {
  const rows = await api('/brands'), admin = ME.role === 'ADMIN';
  $('#topActions').innerHTML = admin ? '<button class="btn" id="newB">+ New brand</button>' : '';
  const form = b => `<h2>${b ? 'Edit ' + esc(b.name) : 'New brand'}</h2><form class="form"><input type="hidden" name="id" value="${b ? b.id : ''}"><label>Name<input name="name" value="${esc(b ? b.name : '')}" required></label><div class="row"><label>World<select name="world">${['fit', 'glow', 'figlo'].map(w => `<option ${b && b.world === w ? 'selected' : ''}>${w}</option>`).join('')}</select></label><label>Dispatch SLA (hours)<input name="sla_dispatch_hours" type="number" value="${b ? b.sla_dispatch_hours : 48}"></label></div><label>Shiprocket pickup location (exact nickname)<input name="pickup_location" value="${esc(b ? b.pickup_location || '' : '')}"></label><label>Ops contact email<input name="contact_email" type="email" value="${esc(b ? b.contact_email || '' : '')}"></label><label style="flex-direction:row;display:flex;gap:8px;color:var(--ink)"><input type="checkbox" name="is_active" ${!b || b.is_active ? 'checked' : ''} style="height:auto"> Active</label><div class="bar"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`;
  const save = f => api('/brands', { ...f, is_active: !!f.is_active }).then(() => { toast('Brand saved'); vBrands(); });
  view.innerHTML = `<div class="tablewrap"><table><thead><tr><th>Brand</th><th>World</th><th>Dispatch SLA</th><th>Pickup location</th><th>Contact</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(b => `<tr><td><b>${esc(b.name)}</b></td><td>${esc(b.world)}</td><td>${b.sla_dispatch_hours}h</td><td>${esc(b.pickup_location || '')}</td><td class="small">${esc(b.contact_email || '')}</td><td>${b.is_active ? pill('CONFIRMED').replace('confirmed', 'active') : pill('CANCELLED').replace('cancelled', 'paused')}</td><td>${admin ? `<button class="btn sm ghost" data-b="${b.id}">Edit</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $$('[data-b]').forEach(x => x.onclick = () => modal(form(rows.find(b => b.id === +x.dataset.b)), save));
  $('#newB') && ($('#newB').onclick = () => modal(form(null), save));
}

async function vTickets(q) {
  const rows = await api('/tickets?' + q);
  view.innerHTML = `<div class="bar"><a class="btn sm ${q.get('all') ? 'ghost' : ''}" href="/admin/tickets">Open</a><a class="btn sm ${q.get('all') ? '' : 'ghost'}" href="/admin/tickets?all=1">All</a><span class="small muted">Acknowledge within 48h (24h for data requests) · resolve within 30 days. Customers get emails automatically.</span></div>
  <div class="tablewrap"><table><thead><tr><th>Ticket</th><th>Type</th><th>From</th><th>Subject</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(t => `<tr><td><b>${esc(t.number)}</b><div class="small muted">${dt(t.created_at)}</div></td><td class="small">${esc(t.kind.replace(/_/g, ' ').toLowerCase())}</td><td class="small">${esc(t.name)}<br>${esc(t.email)}${t.phone ? '<br>' + esc(t.phone) : ''}</td>
   <td><b>${esc(t.subject)}</b>${t.order_number ? ` · <a href="/admin/orders/${esc(t.order_number)}">${esc(t.order_number)}</a>` : ''}<div class="small" style="max-width:420px;white-space:pre-wrap">${esc(t.details)}</div>${t.resolution ? `<div class="small" style="color:var(--ok);margin-top:4px">↳ ${esc(t.resolution)}</div>` : ''}</td>
   <td class="small" style="${new Date(t.due_at) < new Date() && !['RESOLVED', 'REJECTED'].includes(t.status) ? 'color:var(--err);font-weight:700' : ''}">${dt(t.due_at)}</td><td>${pill(t.status === 'OPEN' ? 'PENDING' : t.status === 'RESOLVED' ? 'DONE' : t.status)}<div class="small muted">${esc(t.status.toLowerCase().replace('_', ' '))}</div></td>
   <td>${['RESOLVED', 'REJECTED'].includes(t.status) ? '' : `<button class="btn sm ghost" data-tk="${t.id}">Update</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No open tickets. 🎉</td></tr>'}</tbody></table></div>`;
  $$('[data-tk]').forEach(b => b.onclick = () => { const t = rows.find(x => x.id === b.dataset.tk); modal(`<h2>${esc(t.number)} · ${esc(t.subject)}</h2><form class="form"><label>Status<select name="status"><option value="IN_PROGRESS">In progress</option><option value="RESOLVED">Resolved — email the customer</option><option value="REJECTED">Closed / rejected — email the customer</option></select></label><label>Resolution (sent to the customer when resolved/closed)<textarea name="resolution" rows="5">${esc(t.resolution || '')}</textarea></label><div class="bar"><button class="btn">Save</button><button type="button" class="btn ghost" data-close>Cancel</button></div></form>`,
    f => api('/tickets/' + t.id, f).then(() => { toast('Ticket updated'); vTickets(q); })); });
}

/* ---------- router ---------- */
const ROUTES = [[/^\/admin\/?$/, vDash, 'Dashboard'], [/^\/admin\/orders\/([\w-]+)$/, vOrder, 'Order'], [/^\/admin\/orders$/, vOrders, 'Orders'], [/^\/admin\/returns$/, vReturns, 'Returns'], [/^\/admin\/inventory$/, vInventory, 'Inventory'], [/^\/admin\/products$/, vProducts, 'Products'], [/^\/admin\/coupons$/, vCoupons, 'Coupons'], [/^\/admin\/messages$/, vMessages, 'Customer messages'], [/^\/admin\/jobs$/, vJobs, 'Jobs & retries'], [/^\/admin\/webhooks$/, vWebhooks, 'Webhooks'], [/^\/admin\/audit$/, vAudit, 'Audit log'], [/^\/admin\/users$/, vUsers, 'Users & roles'], [/^\/admin\/brands$/, vBrands, 'Brands'], [/^\/admin\/tickets$/, vTickets, 'Grievances & data requests']];
function go(href) { history.pushState({}, '', href); render(); }
async function render() {
  const p = location.pathname.replace(/\/+$/, '') || '/admin', q = new URLSearchParams(location.search);
  const r = ROUTES.find(([re]) => re.test(p)) || ROUTES[0];
  $('#title').textContent = r[2]; $('#topActions').innerHTML = ''; $('#side').classList.remove('on');
  if (r[1] !== vDash) menu(p);
  view.innerHTML = '<p class="muted">Loading…</p>';
  try { const m = r[0].exec(p); await (m && m[1] ? r[1](decodeURIComponent(m[1]), q) : r[1](q)); }
  catch (e) { view.innerHTML = `<div class="card"><b>${esc(e.message)}</b></div>`; if (e.status === 401) location.href = '/account'; }
}
document.addEventListener('click', e => {
  const tr = e.target.closest('tr[data-go]'); if (tr && !e.target.closest('a,button,input,select')) { go(tr.dataset.go); return; }
  const a = e.target.closest('a[href^="/admin"]'); if (a && !a.target && !e.metaKey && !e.ctrlKey) { e.preventDefault(); go(a.getAttribute('href')); }
});
addEventListener('popstate', render);
$('#burger').onclick = () => $('#side').classList.toggle('on');
addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

(async () => {
  try {
    const me = await api('/me'); ME = me.user; MODE = me.shippingMode;
    $('#me').innerHTML = `<b>${esc(ME.name || ME.email || ME.phone)}</b>${esc(ME.role.replace('_', ' ').toLowerCase())}<br><a href="/">← Back to the store</a>`;
    menu(location.pathname); render();
  } catch (e) {
    $('#menu').innerHTML = '';
    view.innerHTML = `<div class="card"><b>${e.status === 403 ? 'Your account does not have back-office access.' : 'Please sign in first.'}</b><p class="muted" style="margin-top:6px">Sign in on the store with a staff account, then come back to /admin.</p><p style="margin-top:12px"><a class="btn" href="/account">Go to sign in</a></p></div>`;
  }
})();
