'use strict';
/* FIGLO front-end — vanilla JS single-page app, no build step. */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const S = { user: null, cart: null, cfg: {}, content: null, products: null, after: null };
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const ico = (n, c = 'ico') => `<svg class="${c}"><use href="#i-${n}"/></svg>`;
const stars = (n, cls = '') => `<span class="stars ${cls}" aria-label="${n} out of 5">${[1, 2, 3, 4, 5].map(i => `<span class="${i <= Math.round(n) ? '' : 'off'}">★</span>`).join('')}</span>`;
async function api(p, body, method) {
  const r = await fetch('/api' + p, { method: method || (body ? 'POST' : 'GET'), headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong'); e.status = r.status; e.code = j.code; throw e; }
  return j;
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
const fdate = (d, t) => new Date(d).toLocaleString('en-IN', t ? { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short', year: 'numeric' });
let errSent = 0;
const reportError = (message, stack) => { if (errSent++ > 5) return; fetch('/api/client-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: String(message).slice(0, 500), stack: String(stack || '').slice(0, 4000), url: location.href }) }).catch(() => {}); };
addEventListener('error', e => reportError(e.message, e.error && e.error.stack));
addEventListener('unhandledrejection', e => { const r = e.reason || {}; if (r.status && r.status < 500) return; reportError(r.message || r, r.stack); });
let toastT; function toast(msg, link) { const t = $('#toast'); t.innerHTML = esc(msg) + (link ? ` <a href="${link[1]}">${esc(link[0])}</a>` : ''); t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3200); }
const content = async () => S.content || (S.content = await api('/content'));
const products = async () => S.products || (S.products = await api('/products'));
const byId = id => (S.products || []).find(p => p.id === +id);
const wished = id => !!(S.user && S.user.wishlist.includes(+id));

/* ---------- shared components ---------- */
function card(p) {
  const g = p.world === 'glow', r = p.rating || {};
  return `<article class="pc ${g ? 'glow' : ''} rvl" data-pid="${p.id}">
  <div class="im"><a href="/p/${p.slug}" aria-label="${esc(p.name)}" style="position:absolute;inset:0"><img src="${p.imgs[0]}" alt="${esc(p.brand + ' ' + p.name)}" loading="lazy">${p.imgs[1] && !g ? `<img class="b" src="${p.imgs[1]}" alt="" loading="lazy">` : ''}</a>
   ${p.tag ? `<span class="badge tag ${g ? 'gold' : ''}">${esc(p.tag)}</span>` : ''}
   <button class="heart ${wished(p.id) ? 'on' : ''}" data-act="wish" data-id="${p.id}" aria-label="Save to wishlist">${ico('heart')}</button>
   <button class="qa" data-act="quick" data-id="${p.id}">Quick add</button>
   ${p.sizes ? `<div class="sizes-pop"><p>Select ${g ? 'shade' : 'size'}</p><div>${p.sizes.map(s => `<button data-act="add" data-id="${p.id}" data-size="${esc(s)}" ${p.stock && p.stock[s] === 0 ? 'disabled title="Sold out"' : ''}>${esc(s)}</button>`).join('')}</div></div>` : ''}${p.soldOut ? '<span class="badge so">Sold out</span>' : ''}</div>
  <a class="meta" href="/p/${p.slug}"><div class="br">${esc(p.brand)}</div><div class="nm">${esc(p.name)}</div><div class="pr">${inr(p.price)}</div>
   <div class="sw"><span class="dot" style="background:${p.hex}"></span>${esc(p.color)}${r.count ? ` · ${stars(r.avg)} <span>(${r.count})</span>` : ''}</div></a></article>`;
}
const rail = (items, id) => `<div class="rail" id="${id}">${items.map(card).join('')}</div>`;
const railNav = id => `<div class="railnav"><button data-act="rail" data-rail="${id}" data-dir="-1" aria-label="Previous">${ico('left')}</button><button data-act="rail" data-rail="${id}" data-dir="1" aria-label="Next">${ico('right')}</button></div>`;
function looksStrip(looks, big) {
  return `<div class="looks" ${big ? 'style="grid-auto-columns:auto;grid-auto-flow:row;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));overflow:visible"' : ''}>${looks.map(l => `<div class="look rvl"><div class="im">
  <img src="${l.img}" alt="${esc(l.handle)}" loading="lazy">${l.spots.map((s, i) => `<button class="spot" style="left:${s.x}%;top:${s.y}%" data-act="spot" data-p="${s.p}" aria-label="Shop this item">+</button>`).join('')}</div><div class="h">${esc(l.handle)}</div></div>`).join('')}</div>`;
}
function fabricsBlock(fabrics, current) {
  return `<div class="fabrics">${fabrics.map(f => `<div class="fab ${f.key === current ? 'on' : ''} rvl"><img src="/img/sw/${f.key}.webp" alt="${f.name} fabric" loading="lazy"><h4>${f.name}</h4>
  <dl><dt>Look</dt><dd style="list-style:none">${esc(f.look)}</dd><dt>Feel</dt>${f.feel.map(x => `<dd>${esc(x)}</dd>`).join('')}<dt>Fit</dt><dd>${esc(f.fit)}</dd></dl></div>`).join('')}</div>`;
}
function covers(mags) {
  return `<div class="covers">${mags.map((m, i) => `<a class="cover ${m.img.includes('/glam/') ? 'glam' : ''} rvl" href="/mag#issue-${m.id}" data-act="issue" data-id="${m.id}">
   <img src="${m.img}" alt="" loading="lazy"><div class="mast">FIGLO</div><div class="iss">Issue 0${i + 1} · 2026</div>
   <div class="cl"><h4>${esc(m.title)}</h4><p>${esc(m.kicker)}</p><ul>${m.lines.map(x => `<li>— ${esc(x)}</li>`).join('')}</ul></div></a>`).join('')}</div>`;
}
function pubs(list) {
  return `<div class="pubs">${list.map(p => { const on = S.user && S.user.follows.includes(p.name); return `<div class="pub rvl"><span class="eyebrow">${esc(p.topic)}</span><b>${esc(p.name)}</b>
  <div class="row"><button class="btn sm ${on ? '' : 'outline'}" data-act="follow" data-name="${esc(p.name)}">${on ? 'Following' : 'Follow'}</button><a class="btn sm outline" href="${p.url}" target="_blank" rel="noopener">Read ↗</a></div></div>`; }).join('')}</div>
  <p class="note" style="margin-top:14px">External publications are linked for inspiration. FIGLO is not affiliated with them. Following saves them to your FIGLO account.</p>`;
}
const driftWords = (words, n = 9) => `<div class="drift" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<span style="top:${(i * 37) % 92}%;font-size:${28 + (i * 13) % 60}px;animation-duration:${38 + (i * 7) % 30}s;animation-delay:-${(i * 11) % 40}s">${words[i % words.length]}</span>`).join('')}</div>`;

/* ---------- views ---------- */
async function vHome() {
  const [ps, c] = await Promise.all([products(), content()]);
  const fit = ps.filter(p => p.world === 'fit'), glow = ps.filter(p => p.world === 'glow'), launches = ps.filter(p => /New/.test(p.tag));
  const tick = launches.concat(glow.slice(0, 2)).map(p => `<a href="/p/${p.slug}"><i>✦</i> ${p.tag && /New/.test(p.tag) ? 'New' : 'Now'} · ${esc(p.brand)} ${esc(p.name)}</a>`).join('');
  app.innerHTML = `
  <section class="hero">
    <figure><img src="/img/fit/f07.webp" alt="Training at the shoreline in the Bra & Short Set" fetchpriority="high"></figure>
    <figure><img src="/img/fit/f24.webp" alt="Fitted Zip Jacket in Ivory"></figure>
    <figure><img src="/img/glam/g4.webp" alt="Heavenly Gloss Kit"></figure>
    <div class="copy"><div class="eyebrow">Fit · Glow — India's one-stop</div>
      <h1 class="h1"><span class="rot" data-rot="Train.|Lift.|Run.|Stretch."></span><br>Then <span class="serif"><span class="rot" data-rot="glow.|shine.|gloss."></span></span></h1>
      <div class="cta"><a class="btn light" href="/shop?world=fit">Shop Fit</a><a class="btn outline" style="color:#fff" href="/glow">Shop Glow</a></div></div>
    <a class="float f1" href="/p/mothership-xii-palette">✦ New launch · <b>Mothership XII</b></a>
    <a class="float f2" href="/campus">Campus Cup 2027 · <b>Register</b></a>
    <a class="float f3" href="/p/aspire-tank">Just dropped · <b>Aspire Tank</b></a>
  </section>
  <div class="mq"><div class="tr">${tick}${tick}</div></div>

  <section class="sec"><div class="wrap">
    <div class="sec-hd"><div><div class="eyebrow">New launches</div><h2 class="h2">Fresh from the brands you love</h2></div>${railNav('r-new')}</div>
    ${rail(launches.concat(fit.filter(p => !/New/.test(p.tag))).slice(0, 10), 'r-new')}
  </div></section>

  <section class="sec tight"><div class="wrap"><div class="worlds">
    <a class="world rvl" href="/shop?world=fit"><img src="/img/fit/f25.webp" alt="" loading="lazy"><div class="in2"><div class="eyebrow" style="color:#fff">The foundation · 60%</div><h2 class="h2">FIGLO Fit</h2>
      <div class="cats"><span>Tops</span><span>Bottoms</span><span>Sets</span><span>Outerwear</span><span>Sneakers</span></div><span class="link">Shop Fit</span></div></a>
    <a class="world glowc rvl" href="/glow"><img src="/img/glam/g5.webp" alt="" loading="lazy"><div class="in2"><div class="eyebrow" style="color:var(--rose)">The finishing touch · 40%</div><h2 class="h2">FIGLO <span class="serif">Glow</span></h2>
      <div class="cats"><span>Eyes</span><span>Lips</span><span>Face</span><span>Skin prep</span><span>Event glam</span></div><span class="link">Shop Glow</span></div></a>
  </div></div></section>

  <section class="sec"><div class="wrap">
    <div class="sec-hd"><div><div class="eyebrow">Shop the look</div><h2 class="h2">Styled by you</h2><p class="lead" style="margin-top:8px">Tap the <b>+</b> to shop what you see.</p></div><a class="link" href="/look">See all looks</a></div>
    ${looksStrip(c.looks)}
  </div></section>

  <section class="sec band"><div class="wrap">
    <div class="split"><div class="callout rvl"><img src="/img/fit/f11.webp" alt="Street Essential Tee details: soft cotton blend, relaxed fit, lightweight feel" loading="lazy"></div>
      <div><div class="eyebrow">Built different</div><h2 class="h2" style="margin:10px 0 14px">Know the fabric before you buy</h2><p class="lead">Every Fit product on FIGLO lists how it looks, feels and fits, so you can choose the right fabric before you choose a size.</p>
      <div style="margin-top:26px"><a class="btn" href="/p/street-essential-tee">Shop the Essential Tee</a></div></div></div>
    <h3 class="h3 center" style="margin:clamp(50px,6vw,80px) 0 26px;letter-spacing:.14em;text-transform:uppercase;font-size:14px">Compare fabrics</h3>
    ${fabricsBlock(c.fabrics)}
  </div></section>

  <section class="sec glowsec">${driftWords(['luminous', 'divine', 'gloss', 'radiant', 'skin-first', 'couture'])}
    <div class="wrap" style="position:relative">
      <div class="sec-hd"><div><div class="eyebrow">FIGLO Glow</div><h2 class="h2">Post-workout, <span class="serif">pre-everything</span></h2><p class="lead" style="margin-top:8px">Sweat-proof base, glassy lips and couture eyes from the artists defining beauty.</p></div><a class="link" href="/glow">Enter Glow</a></div>
      ${rail(glow, 'r-glow')}
    </div></section>

  <section class="sec"><div class="wrap">
    <div class="sec-hd"><div><div class="eyebrow">FIGLO Mag</div><h2 class="h2">Read the issue. Shop the story.</h2></div><a class="link" href="/mag">All issues</a></div>
    ${covers(c.mags)}
    <h3 class="h3" style="margin-top:56px">Follow the style</h3>${pubs(c.publications)}
  </div></section>

  <section class="sec band ink"><div class="wrap"><div class="split">
    <div><div class="eyebrow">FIGLO Studio</div><h2 class="h2" style="margin:10px 0 14px">Trainers, pageant prep and event glam — booked like a product.</h2>
      <p class="lead">One-to-one strength sessions, 90-day "Crown Ready" pageant programs and at-home makeup artists. Add to bag, pay once.</p>
      <div style="display:flex;gap:12px;margin-top:26px;flex-wrap:wrap"><a class="btn light" href="/studio">Explore Studio</a><a class="btn outline" href="/studio#pageant">Pageant prep</a></div></div>
    <div class="cards3" style="grid-template-columns:1fr 1fr">${c.services.slice(0, 4).map(s => `<div class="card rvl" style="background:transparent;border-color:rgba(255,255,255,.15);color:#fff"><span class="eyebrow">${s.kind}</span><b>${esc(s.name)}</b><span class="price">${inr(s.price)}</span><button class="btn sm light" data-act="addsvc" data-id="${s.id}">Book</button></div>`).join('')}</div>
  </div></div></section>

  <section class="sec"><div class="wrap"><div class="split">
    <div><div class="eyebrow">Gym locator</div><h2 class="h2" style="margin:10px 0 14px">Every gym, studio and pool — state by state</h2><p class="lead">Ratings, directions and the activity you want: strength, swimming, dance, yoga, CrossFit.</p><div style="margin-top:24px"><a class="btn" href="/gyms">Find a gym near you</a></div></div>
    <div class="rvl" style="position:relative"><img src="/img/fit/f04.webp" alt="" loading="lazy" style="width:100%;aspect-ratio:4/3;object-fit:cover"></div></div></div></section>

  <section class="sec band"><div class="wrap">
    <div class="sec-hd"><div><div class="eyebrow">FIGLO Campus</div><h2 class="h2">Built with India's colleges</h2></div><a class="link" href="/campus">Join the Campus Cup</a></div>
    <div class="cards3">
      <div class="card rvl"><span class="eyebrow">Students</span><h3 class="h3">15% off, always</h3><p class="mut">Sign up with your college email and use <b>CAMPUS15</b> at checkout.</p></div>
      <div class="card rvl"><span class="eyebrow">Colleges</span><h3 class="h3">The Campus Cup</h3><p class="mut">An inter-college fitness challenge with sponsored prizes and a national leaderboard.</p></div>
      <div class="card rvl"><span class="eyebrow">Ambassadors</span><h3 class="h3">Lead FIGLO on campus</h3><p class="mut">Run events, earn commission and get first access to launches.</p></div>
    </div></div></section>

  <section class="sec"><div class="wrap"><div class="founder">
    <div class="mono rvl"><span>KK</span></div>
    <div><div class="eyebrow">A note from our founder</div>
      <blockquote>"I built FIGLO for the woman who leaves the gym and walks straight into her life — strong, put-together, and short on time."</blockquote>
      <p class="mut"><b style="color:var(--ink)">Khushboo Kumari</b> · Founder &amp; CEO, FIGLO</p>
      <div style="margin-top:24px"><a class="link" href="/about">Read our story</a></div></div></div></div></section>`;
  rotators();
}

async function vShop(q) {
  const ps = await products(); const world = q.get('world') || '', cat = q.get('cat') || '', sort = q.get('sort') || '', max = +q.get('max') || 0, brand = q.get('brand') || '';
  let r = ps.filter(p => (!world || p.world === world) && (!cat || p.cat === cat) && (!brand || p.brand === brand) && (!max || p.price <= max));
  if (sort === 'low') r.sort((a, b) => a.price - b.price); if (sort === 'high') r.sort((a, b) => b.price - a.price); if (sort === 'rating') r.sort((a, b) => b.rating.avg - a.rating.avg);
  const cats = [...new Set(ps.filter(p => !world || p.world === world).map(p => p.cat))], brands = [...new Set(ps.map(p => p.brand))];
  const link = (k, v) => { const n = new URLSearchParams(q); v ? n.set(k, v) : n.delete(k); if (k === 'world') n.delete('cat'); return '/shop?' + n; };
  const opt = (k, v, label, cur) => `<label><input type="radio" name="${k}" ${cur === v ? 'checked' : ''} data-act="go" data-href="${link(k, v)}"> ${label}</label>`;
  const title = world === 'glow' ? 'FIGLO Glow' : world === 'fit' ? 'FIGLO Fit' : 'Shop all';
  app.innerHTML = `<div class="wrap"><div class="phd"><div class="crumbs"><a href="/">Home</a> / Shop</div><h1 class="h1" style="font-size:clamp(32px,4vw,52px)">${title}${cat ? ` · <span class="serif">${esc(cat)}</span>` : ''}</h1></div>
  <div class="shop"><aside class="filters">
    <div><h6>World</h6>${opt('world', '', 'All', world)}${opt('world', 'fit', 'Fit', world)}${opt('world', 'glow', 'Glow', world)}</div>
    <div><h6>Category</h6>${opt('cat', '', 'All', cat)}${cats.map(c => opt('cat', c, c, cat)).join('')}</div>
    <div><h6>Brand</h6>${opt('brand', '', 'All', brand)}${brands.map(b => opt('brand', b, b, brand)).join('')}</div>
    <div><h6>Price</h6>${opt('max', '', 'Any', max ? String(max) : '')}${opt('max', '5000', 'Under ₹5,000', String(max))}${opt('max', '10000', 'Under ₹10,000', String(max))}${opt('max', '15000', 'Under ₹15,000', String(max))}</div>
  </aside><div>
    <div class="toolbar"><span class="mut">${r.length} item${r.length === 1 ? '' : 's'}</span><select class="in" style="width:auto;height:40px" data-change="sort" aria-label="Sort">
      <option value="">Featured</option><option value="low" ${sort === 'low' ? 'selected' : ''}>Price: low to high</option><option value="high" ${sort === 'high' ? 'selected' : ''}>Price: high to low</option><option value="rating" ${sort === 'rating' ? 'selected' : ''}>Top rated</option></select></div>
    ${r.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${r.map(card).join('')}</div>` : '<div class="empty">Nothing matches those filters. <a class="link" href="/shop">Clear all</a></div>'}
  </div></div></div><div class="sec tight"></div>`;
}

async function vPdp(slug) {
  const [p, c] = await Promise.all([api('/products/' + slug), content()]); await products();
  const g = p.world === 'glow', sizeLbl = g ? 'Shade' : 'Size', r = p.rating;
  document.title = `${p.name} — ${p.brand} | FIGLO`;
  app.innerHTML = `<div class="wrap"><div class="crumbs"><a href="/">Home</a> / <a href="/shop?world=${p.world}">${g ? 'Glow' : 'Fit'}</a> / <a href="/shop?world=${p.world}&cat=${encodeURIComponent(p.cat)}">${esc(p.cat)}</a> / ${esc(p.name)}</div>
  <div class="pdp">
    <div class="gal ${g ? 'glow' : ''}">${p.imgs.map((s, i) => `<figure data-act="zoom" data-src="${s}"><img src="${s}" alt="${esc(p.name)} — view ${i + 1}" ${i > 1 ? 'loading="lazy"' : ''}></figure>`).join('')}</div>
    <div class="info">
      <div><div class="eyebrow">${esc(p.brand)}${p.tag ? ` · ${esc(p.tag)}` : ''}</div><h1 style="margin-top:6px">${esc(p.name)}</h1></div>
      <div class="pp">${inr(p.price)}<small>Inclusive of all taxes</small></div>
      ${r.count ? `<a href="#reviews" style="display:flex;gap:10px;align-items:center;font-size:13px">${stars(r.avg)} <span class="mut">${r.avg} · ${r.count} reviews</span></a>` : ''}
      <div class="opt"><h6>Colour <span>${esc(p.color)}</span></h6><span class="dot" style="width:34px;height:34px;background:${p.hex};border:2px solid var(--ink);outline:3px solid var(--paper);outline-offset:-5px"></span></div>
      ${p.sizes ? `<div class="opt"><h6>${sizeLbl} ${g ? '' : '<a class="mut" href="/help#sizes" style="text-decoration:underline">Size guide</a>'}</h6><div class="sizes" id="sizes">${p.sizes.map(s => `<button data-act="size" data-size="${esc(s)}" ${p.stock[s] === 0 ? 'disabled class="out" title="Sold out"' : ''}>${esc(s)}</button>`).join('')}</div><small class="mut" id="stockNote"></small></div>` : p.soldOut ? '<p class="err">Sold out — check back soon.</p>' : (p.stock.one > 0 && p.stock.one <= 3 ? `<p class="note">Only ${p.stock.one} left</p>` : '')}
      <div class="addrow" id="addMain"><button class="btn block" data-act="addpdp" data-id="${p.id}">Add to bag</button><button class="wish ${wished(p.id) ? 'on' : ''}" data-act="wish" data-id="${p.id}" aria-label="Save">${ico('heart')}</button></div>
      <div class="perks"><div>${ico('truck')} Free shipping over ₹4,999 · Delivered in 3–6 days</div><div>${ico('return')} ${g ? 'Unopened beauty returnable within 15 days' : 'Easy 15-day returns & size exchanges'}</div><div>${ico('shield')} 100% authentic, sourced from authorised partners</div></div>
      <div class="acc">
        <details open><summary>Description</summary><div class="c">${esc(p.desc)}</div></details>
        <details><summary>Feel &amp; fit</summary><div class="c">${p.feel.map(f => `✦ ${esc(f)}`).join('<br>')}${p.fit ? `<br><br><b>Fit:</b> ${esc(p.fit)}` : ''}</div></details>
        <details><summary>Shipping &amp; returns</summary><div class="c">Free shipping over ₹4,999, otherwise ₹149. Cash on delivery coming soon. Returns are free within 15 days.</div></details>
      </div>
    </div>
  </div></div>

  <section class="sec"><div class="wrap"><div class="sec-hd"><div><div class="eyebrow">${g ? 'Complete the routine' : 'Complete the look'}</div><h2 class="h2">You may also like</h2></div>${railNav('r-rel')}</div>${rail(p.related, 'r-rel')}</div></section>
  ${!g ? `<section class="sec band"><div class="wrap"><h2 class="h2 center" style="margin-bottom:34px;text-transform:uppercase;letter-spacing:-.01em">Compare fabrics</h2>${fabricsBlock(c.fabrics, p.fabric)}</div></section>` : ''}
  <section class="sec" id="reviews"><div class="wrap" id="rvWrap"></div></section>
  ${!g ? `<section class="sec band"><div class="wrap"><div class="center" style="margin-bottom:30px"><h2 class="h2" style="text-transform:uppercase">Style inspiration</h2><p class="lead" style="margin:8px auto 0">Shop our best looks, styled by you</p></div>${looksStrip(p.looks)}</div></section>` : ''}
  <div class="sticky" id="sticky"><div class="wrap"><img src="${p.imgs[0]}" alt=""><div class="t"><b>${esc(p.name)}</b>${inr(p.price)} <small>(Inclusive of all taxes)</small></div><div class="sp"></div>
    <div class="clr">Colour: <b>${esc(p.color)}</b><span class="dot" style="background:${p.hex}"></span></div><button class="btn" data-act="addpdp" data-id="${p.id}" data-sticky="1">Add to bag</button></div></div>`;
  S.pdp = { p, size: null };
  const io = new IntersectionObserver(([e]) => $('#sticky') && $('#sticky').classList.toggle('on', !e.isIntersecting && e.boundingClientRect.top < 0));
  io.observe($('#addMain')); cleanups.push(() => io.disconnect());
  S.rv = { pid: p.id, tag: '', rating: '', q: '', sort: 'high', page: 1 }; loadReviews();
}

async function loadReviews() {
  const s = S.rv, c = await content(), qs = new URLSearchParams({ tag: s.tag, rating: s.rating, q: s.q, sort: s.sort, page: s.page });
  const d = await api(`/products/${s.pid}/reviews?${qs}`), sm = d.summary, w = $('#rvWrap'); if (!w) return;
  const pct = n => sm.count ? Math.round(n / sm.count * 100) : 0;
  w.innerHTML = `<div class="sec-hd"><div><div class="eyebrow">Reviews</div><h2 class="h2">What people say</h2></div><button class="btn outline" data-act="writerv">Write a review</button></div>
  ${sm.sample ? '<p class="demo" style="margin-bottom:20px">✦ Demo reviews shown for preview. Verified customer reviews replace these after launch.</p>' : ''}
  <div class="rv-top"><div><div class="rv-avg">${sm.avg || '–'}</div>${stars(sm.avg)}<p class="mut" style="font-size:13px;margin-top:6px">${sm.count} reviews</p></div>
    <div class="bars">${sm.dist.map((n, i) => `<div><span>${5 - i} star</span><i><b style="width:${pct(n)}%"></b></i><span>${n}</span></div>`).join('')}</div>
    <div class="fitbar"><div class="eyebrow">Size &amp; fit average</div><div class="lbl" style="margin-top:14px"><span>Runs small</span><span>True to size</span><span>Runs large</span></div><div class="tr"><i class="m"></i><b style="left:${sm.fit * 100}%"></b></div></div></div>
  <div class="rv-filters"><h3 class="h3">Filter reviews</h3>
    <input class="in" style="max-width:520px;margin-top:16px" placeholder="Search reviews" value="${esc(s.q)}" data-input="rvq" aria-label="Search reviews">
    <div class="chips">${c.tags.map(t => `<button class="chip ${s.tag === t ? 'on' : ''}" data-act="rvtag" data-tag="${t}">${t}</button>`).join('')}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div style="display:flex;gap:8px"><select class="in pill" style="width:auto;height:38px;border-radius:99px" data-change="rvrating" aria-label="Rating"><option value="">All ratings</option>${[5, 4, 3, 2, 1].map(n => `<option value="${n}" ${+s.rating === n ? 'selected' : ''}>${n} star</option>`).join('')}</select></div>
      <div style="display:flex;gap:10px;align-items:center;font-size:14px">Sort by:<select class="in" style="width:auto;height:38px;border:0;text-decoration:underline;font-weight:600;background:transparent" data-change="rvsort" aria-label="Sort reviews">
        <option value="high" ${s.sort === 'high' ? 'selected' : ''}>Highest to lowest</option><option value="low" ${s.sort === 'low' ? 'selected' : ''}>Lowest to highest</option><option value="new" ${s.sort === 'new' ? 'selected' : ''}>Most recent</option><option value="helpful" ${s.sort === 'helpful' ? 'selected' : ''}>Most helpful</option></select></div></div>
    <p class="mut" style="margin-top:16px;font-size:14px">${d.items.length ? `1–${d.items.length} of ${d.total} reviews` : 'No reviews match.'}</p></div>
  ${d.items.map(r => `<article class="rv"><div class="who">${esc(r.name)}${r.verified ? ' <span class="verified">✓ Verified buyer</span>' : ''}<small>${r.height ? `Height ${esc(r.height)} · ${esc(r.body_type)}` : ''}</small></div>
    <div>${stars(r.rating)}<h4>${esc(r.title)}</h4><p>${esc(r.body)}</p><div class="tg">${r.tags.map(t => `<span>${t}</span>`).join('')}</div>
      <div class="help">Helpful? <button data-act="vote" data-id="${r.id}" data-dir="up">${ico('up', 'ico')} ${r.up}</button><button data-act="vote" data-id="${r.id}" data-dir="down">${ico('down', 'ico')} ${r.down}</button><u data-act="report">Report</u></div></div>
    <div class="fitbar" style="margin:0"><div class="lbl"><span>Runs small</span><span>True to size</span><span>Runs large</span></div><div class="tr"><i class="m"></i><b style="left:${r.fit * 100}%;width:14px;height:14px;margin-left:-7px;top:-6px"></b></div></div></article>`).join('')}
  ${d.items.length < d.total ? `<div class="center" style="margin-top:26px"><button class="btn outline" data-act="rvmore">Load 5 more</button><p class="mut" style="font-size:13px;margin-top:10px">Viewing ${d.items.length} of ${d.total}</p></div>` : ''}`;
}

async function vLook() {
  const c = await content(); await products();
  app.innerHTML = `<section class="phd img"><img src="/img/fit/f27.webp" alt=""><div class="wrap"><div class="eyebrow" style="color:#fff">Shop the look</div><h1 class="h1">Styled by you</h1><p class="lead">Every look is shoppable. Tap the + on any piece.</p></div></section>
  <section class="sec"><div class="wrap">${looksStrip(c.looks, true)}</div></section>`;
}

async function vGlow() {
  const [ps, c] = await Promise.all([products(), content()]); const glow = ps.filter(p => p.world === 'glow');
  app.innerHTML = `<section class="sec glowsec" style="padding-top:clamp(60px,8vw,120px)">${driftWords(['luminous', 'divine', 'gloss', 'radiant', 'skin-first', 'couture', 'aliengelic', 'sublime'], 12)}
   <div class="wrap" style="position:relative"><div class="split"><div><div class="eyebrow">FIGLO Glow</div><h1 class="h1" style="margin:12px 0 18px">Beauty that <span class="serif">keeps up</span></h1>
     <p class="lead">Couture makeup, skin prep and event glam, curated for life after the workout. 40% of FIGLO, 100% of the finish.</p>
     <div style="display:flex;gap:12px;margin-top:26px;flex-wrap:wrap"><a class="btn gold" href="#shade">Find my shade</a><a class="btn outline" style="color:#fff" href="/studio#glam">Book event glam</a></div></div>
     <div class="rvl" style="background:radial-gradient(circle at 50% 40%,#fbeef2,#e8c3d0 75%)"><img src="/img/glam/g5.webp" alt="Mothership XII palette" style="width:100%;aspect-ratio:1;object-fit:contain;padding:10%;mix-blend-mode:multiply"></div></div>
   <div class="sec-hd" style="margin-top:clamp(60px,7vw,100px)"><div><div class="eyebrow">The Glow edit</div><h2 class="h2">New launches &amp; icons</h2></div></div>
   <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${glow.map(card).join('')}</div>
   <div class="shade" id="shade"><div class="rvl"><img src="/img/glam/g3.webp" alt="Divine Rose lip duo shown on light, medium and deep skin tones"></div>
     <div><div class="eyebrow">Shade finder</div><h2 class="h2" style="margin:10px 0">Find your match in 10 seconds</h2><p class="lead">Pick the tone closest to yours. We'll suggest a foundation band and the lip shades that flatter it.</p>
       <div class="tones">${[['Light', '#f1d3bd'], ['Medium', '#d6a47e'], ['Tan', '#b67b55'], ['Deep', '#6e432b']].map(([n, h]) => `<button class="tone" style="background:${h}" data-act="tone" data-tone="${n}" aria-label="${n}"><small>${n}</small></button>`).join('')}</div>
       <div class="rec" id="rec"><p class="mut">Choose a tone to see your edit.</p></div></div></div>
   <div id="mood"></div></div></section>`;
  if (S.cfg.unsplash) api('/photos?q=editorial%20makeup%20beauty%20portrait&n=6').then(ph => { if (!ph.length || !$('#mood')) return;
    $('#mood').innerHTML = `<div class="sec-hd" style="margin-top:clamp(60px,7vw,100px)"><div><div class="eyebrow">Moodboard</div><h2 class="h2">This week's glow</h2></div></div><div class="cards3" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">${ph.map(x => `<figure style="position:relative;aspect-ratio:3/4;overflow:hidden"><img src="${x.thumb}" alt="${esc(x.alt)}" loading="lazy" style="width:100%;height:100%;object-fit:cover"><figcaption class="credit">Photo by <a href="${x.link}" target="_blank" rel="noopener">${esc(x.credit)}</a> on <a href="https://unsplash.com/?utm_source=figlo&utm_medium=referral" target="_blank" rel="noopener">Unsplash</a></figcaption></figure>`).join('')}</div>`; }).catch(() => {});
}

const STATES = { 'All India': [22.5, 80, 5], 'Maharashtra': [19.4, 75.2, 7], 'Delhi': [28.61, 77.21, 11], 'Karnataka': [14.6, 76, 7], 'Telangana': [17.9, 79, 7], 'Tamil Nadu': [11.1, 78.6, 7], 'Haryana': [29, 76.1, 8], 'West Bengal': [23.6, 87.8, 7], 'Gujarat': [22.6, 71.6, 7], 'Rajasthan': [26.6, 73.8, 6], 'Kerala': [10.4, 76.4, 7], 'Uttar Pradesh': [26.9, 80.9, 7], 'Punjab': [31, 75.4, 8], 'Goa': [15.35, 74, 10], 'Madhya Pradesh': [23.5, 78, 7], 'Andhra Pradesh': [15.9, 79.7, 7] };
const OUT = [[74.5, 34.5], [77, 35.5], [79, 33], [78.5, 30.5], [81, 30], [80.5, 28.5], [84, 27.5], [88, 27], [88.5, 26.5], [89.5, 26.7], [92, 27], [96, 28.5], [97, 27], [95, 25.5], [93, 22.5], [92.5, 24], [91, 23], [89, 22], [87, 21.5], [85, 19.5], [82, 16.5], [80.3, 15], [80, 13], [79.8, 10.5], [78.2, 8.8], [77.5, 8], [76.3, 9.5], [75, 12.5], [74, 15.5], [73, 19], [72.8, 21], [70, 20.8], [69, 22.5], [70.5, 23.5], [68.2, 23.7], [70, 25], [70.5, 27.5], [72, 28.5], [73.5, 30], [74.5, 31.5], [74, 33]];
const MX = l => (l - 67) * 17, MY = a => (36 - a) * 19;
async function vGyms() {
  app.innerHTML = `<div class="wrap"><div class="phd"><div class="eyebrow">Gym locator</div><h1 class="h1" style="font-size:clamp(32px,4vw,52px);margin-top:10px">Find your gym</h1><p class="lead" style="margin-top:10px">Choose a state and activity. Ratings and reviews come from Google when live data is on.</p></div>
  <div style="display:grid;grid-template-columns:1fr 1fr 2fr;gap:10px;margin-bottom:14px" class="gctl"><select class="in" id="gs" aria-label="State">${Object.keys(STATES).map(s => `<option>${s}</option>`).join('')}</select>
   <select class="in" id="gc" aria-label="Activity"><option>Gym</option><option>Swimming pool</option><option>Dance studio</option><option>Yoga studio</option><option>Pilates studio</option><option>CrossFit</option><option>Boxing gym</option></select>
   <input class="in" id="gq" placeholder="Brand or area — Cult.fit, Bandra, Koramangala…" aria-label="Search gyms"></div>
  <p class="note" id="gsrc" style="margin-bottom:12px"></p>
  <div class="gymw"><div id="map"></div><div class="gl" id="gl"><div class="sk" style="height:90px"></div><div class="sk" style="height:90px"></div></div></div></div><div class="sec tight"></div>`;
  const G = { markers: [], items: [], map: null };
  const load = async () => {
    const st = $('#gs').value, d = await api('/gyms?' + new URLSearchParams({ state: st === 'All India' ? '' : st, cat: $('#gc').value, q: $('#gq').value }));
    G.items = d.items; $('#gsrc').innerHTML = d.live ? '✦ Live results from Google Places, sorted by rating' : '✦ Curated list. Live Google results appear when the Maps key is active';
    $('#gl').innerHTML = d.items.map((g, i) => `<div class="gy" data-act="gy" data-i="${i}"><h4>${esc(g.name)}</h4><span class="r">★ ${g.rating || '–'}</span><small>${esc(g.address || g.city + ', ' + g.state)}${g.reviews ? ` · ${g.reviews.toLocaleString('en-IN')} reviews` : ''}</small><small style="color:var(--ink)">${esc(g.tags)}</small>
      <div class="acts2"><a class="link" target="_blank" rel="noopener" href="${g.url || 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(g.name + ' ' + (g.city || ''))}">Directions</a><a class="link" href="/club">Get a FIGLO pass</a></div></div>`).join('') || '<div class="empty">No results here yet — try another activity.</div>';
    drawPins(); const v = STATES[st]; if (G.map) { G.map.panTo({ lat: v[0], lng: v[1] }); G.map.setZoom(v[2]); }
  };
  function drawPins() {
    if (G.map) { G.markers.forEach(m => m.setMap(null)); G.markers = G.items.map((g, i) => { const m = new google.maps.Marker({ position: { lat: g.lat, lng: g.lng }, map: G.map, title: g.name, icon: { path: google.maps.SymbolPath.CIRCLE, scale: 7, fillColor: '#111010', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 } }); m.addListener('click', () => pick(i)); return m; }); return; }
    const svg = $('#map svg'); if (!svg) return; $('#pins', svg).innerHTML = G.items.map((g, i) => `<g data-act="gy" data-i="${i}" style="cursor:pointer"><circle cx="${MX(g.lng)}" cy="${MY(g.lat)}" r="12" fill="#c45a7c" opacity=".18"><animate attributeName="r" values="6;16;6" dur="2.4s" repeatCount="indefinite"/></circle><circle cx="${MX(g.lng)}" cy="${MY(g.lat)}" r="5.5" fill="#111010" stroke="#fff" stroke-width="2"/></g>`).join('');
  }
  G.pick = pick; function pick(i) { $$('.gy').forEach((e, j) => e.classList.toggle('on', i === j)); const g = G.items[i]; $$('.gy')[i] && $$('.gy')[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' }); if (G.map) { G.map.panTo({ lat: g.lat, lng: g.lng }); G.map.setZoom(14); } }
  S.gyms = G;
  const svgFallback = () => { $('#map').className = 'svgmap'; $('#map').innerHTML = `<svg viewBox="0 0 520 580" role="img" aria-label="Map of India with gym locations"><path d="M${OUT.map(p => MX(p[0]) + ',' + MY(p[1])).join('L')}Z" fill="#f1ede7" stroke="#b9b2a7" stroke-width="1.2"/><g id="pins"></g></svg>`; drawPins(); };
  if (S.cfg.mapsKey) loadMaps().then(() => { const v = STATES['All India']; G.map = new google.maps.Map($('#map'), { center: { lat: v[0], lng: v[1] }, zoom: v[2], disableDefaultUI: true, zoomControl: true, styles: MAPSTYLE }); drawPins(); }).catch(svgFallback); else svgFallback();
  $('#gs').onchange = load; $('#gc').onchange = load; let t; $('#gq').oninput = () => { clearTimeout(t); t = setTimeout(load, 400); };
  load();
}
const MAPSTYLE = [{ elementType: 'geometry', stylers: [{ color: '#f1ede7' }] }, { elementType: 'labels.text.fill', stylers: [{ color: '#75706a' }] }, { elementType: 'labels.text.stroke', stylers: [{ color: '#faf8f5' }] }, { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#d9d3c9' }] }, { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] }, { featureType: 'poi', stylers: [{ visibility: 'off' }] }, { featureType: 'transit', stylers: [{ visibility: 'off' }] }, { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#b9b2a7' }] }];
let mapsP; function loadMaps() {
  return mapsP || (mapsP = new Promise((ok, no) => { if (window.google && google.maps) return ok(); window.__gm = ok; window.gm_authFailure = () => { no(new Error('auth')); toast('Google Maps key was rejected. Showing the built-in map.'); };
    const s = document.createElement('script'); s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(S.cfg.mapsKey)}&callback=__gm&v=weekly&region=IN`; s.async = true; s.onerror = no; document.head.append(s); setTimeout(() => no(new Error('timeout')), 9000); }));
}

async function vMag() {
  const c = await content();
  app.innerHTML = `<div class="wrap"><div class="phd"><div class="eyebrow">FIGLO Mag</div><h1 class="h1" style="font-size:clamp(34px,4.6vw,60px);margin-top:10px">Read the issue. <span class="serif">Shop the story.</span></h1><p class="lead" style="margin-top:12px">Our own editorial on training, beauty, pageants and campus life, with every product in the story one tap away.</p></div>
  ${covers(c.mags)}
  ${c.mags.map((m, i) => `<section class="sec tight" id="issue-${m.id}" style="border-top:1px solid var(--line);margin-top:40px"><div class="split" style="align-items:start"><div><div class="eyebrow">Issue 0${i + 1}</div><h2 class="h2" style="margin:8px 0">${esc(m.title)}</h2><p class="lead">${esc(m.kicker)}</p></div>
    <div style="display:grid;gap:14px">${m.lines.map(x => `<div class="card" style="padding:18px"><b>${esc(x)}</b><span class="mut" style="font-size:14px">Full story in the next drop. Subscribe below to get it first.</span></div>`).join('')}</div></div></section>`).join('')}
  <section class="sec"><h2 class="h2">Follow the style</h2><p class="lead" style="margin-top:8px">Save the publications you love to your FIGLO account.</p>${pubs(c.publications)}
   <div class="band" style="margin-top:40px;padding:30px"><h3 class="h3">Get FIGLO Mag in your inbox</h3><form class="coupon" data-form="newsletter" data-ref="mag" style="max-width:520px;margin-top:14px"><input class="in" type="email" name="email" placeholder="Your email" required aria-label="Email"><button class="btn">Subscribe</button></form></div></section></div>`;
}

async function vStudio() {
  const c = await content(); const svc = k => c.services.filter(s => s.kind === k);
  const svcCards = list => list.map(s => `<div class="card rvl"><b style="font-size:17px">${esc(s.name)}</b><span class="price">${inr(s.price)}</span><button class="btn sm" data-act="addsvc" data-id="${s.id}">Book now</button></div>`).join('');
  app.innerHTML = `<section class="phd img"><img src="/img/fit/f04.webp" alt=""><div class="wrap"><div class="eyebrow" style="color:#fff">FIGLO Studio</div><h1 class="h1">Train with the best. <span class="serif">Glow for the moment.</span></h1><p class="lead">Trainers, pageant coaching and event glam, booked in a tap and paid at checkout.</p></div></section>
  <section class="sec"><div class="wrap"><div class="sec-hd"><div><div class="eyebrow">Trainers</div><h2 class="h2">India's best coaches</h2></div><span class="demo">✦ Sample profiles: real coaches onboard at launch</span></div>
   <div class="cards4">${c.trainers.map(t => `<div class="card trainer rvl" data-tq="${esc(t.q)}"><div class="ph"><span class="mono">${t.name.split(' ').map(x => x[0]).join('')}</span></div><b style="font-size:17px">${esc(t.name)}</b><span class="mut" style="font-size:14px">${esc(t.spec)} · ${esc(t.city)}</span><span style="font-size:13px">★ ${t.rating} · ${t.yrs} yrs coaching</span><button class="btn sm outline" data-act="addsvc" data-id="101">Book a session</button></div>`).join('')}</div>
   <div class="cards3" style="margin-top:14px">${svcCards(svc('trainer'))}<div class="card rvl" style="background:var(--stone)"><b>Are you a celebrity or elite trainer?</b><span class="mut">Join FIGLO Pro: get bookings, sell programs and earn on every referral.</span><a class="link" href="/partners#creators">Apply to FIGLO Pro</a></div></div></div></section>
  <section class="sec band ink" id="pageant"><div class="wrap"><div class="split"><div><div class="eyebrow">Pageant prep</div><h2 class="h2" style="margin:10px 0 14px">Crown Ready — training, walk and stage glam in one program</h2>
     <p class="lead">For state and national pageants. A coach, a runway mentor and a makeup artist working to one calendar, from 90 days out to the final walk.</p>
     <div class="cards3" style="grid-template-columns:1fr 1fr;margin-top:24px">${svc('pageant').map(s => `<div class="card" style="background:transparent;border-color:rgba(255,255,255,.18);color:#fff"><b>${esc(s.name)}</b><span class="price">${inr(s.price)}</span><button class="btn sm light" data-act="addsvc" data-id="${s.id}">Book</button></div>`).join('')}</div></div>
    <form class="form" data-form="pageant" style="background:#1d1b1a;padding:30px"><h3 class="h3">Talk to a pageant coach</h3><input class="in" name="name" placeholder="Your name" required><input class="in" type="email" name="email" placeholder="Email" required><input class="in" name="org" placeholder="Pageant you're preparing for"><textarea class="in" name="msg" placeholder="Date of the event and your goals"></textarea><button class="btn gold">Request a call</button></form></div></div></section>
  <section class="sec" id="glam"><div class="wrap"><div class="split"><div class="rvl" style="background:#f3e4e7"><img src="/img/glam/g6.webp" alt="" loading="lazy" style="width:100%;aspect-ratio:1;object-fit:contain;padding:8%;mix-blend-mode:multiply"></div>
    <div><div class="eyebrow">Event &amp; celebrity-inspired glam</div><h2 class="h2" style="margin:10px 0 14px">Red-carpet looks, <span class="serif">at home</span></h2><p class="lead">Bring a reference look. Our artists recreate red-carpet and editorial styles for weddings, shoots and nights out.</p>
     <div class="cards3" style="grid-template-columns:1fr 1fr;margin-top:24px">${svcCards(svc('glam'))}</div></div></div></div></section>`;
  if (S.cfg.unsplash) $$('.trainer').forEach(el => api('/photos?n=1&q=' + encodeURIComponent(el.dataset.tq)).then(ph => { const x = ph[0]; if (!x) return; const box = $('.ph', el);
    box.insertAdjacentHTML('beforeend', `<img src="${x.thumb}" alt="${esc(x.alt)}" loading="lazy"><span class="credit">Photo: <a href="${x.link}" target="_blank" rel="noopener">${esc(x.credit)}</a> / Unsplash</span>`); }).catch(() => {}));
}

const TIERS = [['Move', 999, ['Partner-gym day passes', 'Trainer-led programs', '10% off Fit', 'Campus Cup entry'], ''], ['FIGLO+', 1499, ['Everything in Move & Glow', 'Free shipping, always', 'Priority Studio bookings', 'Early access to launches'], 'feat'], ['Glow', 799, ['Member pricing on beauty', 'Monthly shade & skin consult', 'Early access to drops', 'Event-glam credits'], '']];
async function vClub() {
  app.innerHTML = `<section class="phd img"><img src="/img/fit/f19.webp" alt=""><div class="wrap"><div class="eyebrow" style="color:#fff">FIGLO Club</div><h1 class="h1">One membership. <span class="serif">Both worlds.</span></h1><p class="lead">Gym passes, trainer programs, member pricing and first access, from ₹799 a month.</p></div></section>
  <section class="sec"><div class="wrap"><div class="tiers">${TIERS.map(([n, p, f, cls]) => `<div class="tier ${cls} rvl">${cls ? '<span class="badge gold" style="position:absolute;top:18px;right:18px">Most popular</span>' : ''}<h3>${n}</h3><div class="p">${inr(p)}<small> / month</small></div><ul>${f.map(x => `<li>${x}</li>`).join('')}</ul>
   <form class="coupon" data-form="club" data-ref="${n}"><input class="in" type="email" name="email" placeholder="Email for early access" required aria-label="Email"><button class="btn ${cls ? 'gold' : ''}">Join</button></form></div>`).join('')}</div>
   <p class="note center" style="justify-content:center;margin-top:18px">Launch pricing shown is indicative. Join the waitlist to lock founding-member rates.</p></div></section>`;
}

async function vCampus() {
  const c = await content();
  app.innerHTML = `<section class="phd img"><img src="/img/fit/f30.webp" alt=""><div class="wrap"><div class="eyebrow" style="color:#fff">FIGLO Campus</div><h1 class="h1">The Campus Cup is <span class="serif">on.</span></h1><p class="lead">Inter-college fitness challenges, student pricing and an ambassador program across India.</p></div></section>
  <section class="sec"><div class="wrap"><div class="cards3">
   <div class="card rvl"><span class="eyebrow">01 · Students</span><h3 class="h3">CAMPUS15</h3><p class="mut">15% off everything when you sign in with a college email (.ac.in, .edu, .edu.in).</p></div>
   <div class="card rvl"><span class="eyebrow">02 · Teams</span><h3 class="h3">Compete as a college</h3><p class="mut">Monthly challenges: steps, strength, run clubs and dance-offs. Points roll up to a national leaderboard.</p></div>
   <div class="card rvl"><span class="eyebrow">03 · Prizes</span><h3 class="h3">Sponsored rewards</h3><p class="mut">Gear drops, gym memberships and fest sponsorships from FIGLO's brand partners.</p></div></div></div></section>
  <section class="sec band ink"><div class="wrap"><div class="split" style="align-items:start"><div><div class="eyebrow">Leaderboard</div><h2 class="h2" style="margin:10px 0 18px">Campus Cup 2027</h2><span class="demo" style="color:#b8b2ab;border-color:#444">✦ Sample standings for preview</span>
     <div class="board" style="margin-top:20px">${c.campus.map((x, i) => `<div><b>0${i + 1}</b><span>${esc(x.college)} · ${esc(x.city)}</span><span>${x.pts.toLocaleString('en-IN')} pts</span></div>`).join('')}</div></div>
    <form class="form" id="ambassador" data-form="campus" style="background:#1d1b1a;padding:30px"><h3 class="h3">Register your college or become an ambassador</h3><input class="in" name="name" placeholder="Your name" required><input class="in" type="email" name="email" placeholder="College email" required><input class="in" name="org" placeholder="College name" required><input class="in" name="city" placeholder="City"><button class="btn gold">Register</button></form></div></div></section>`;
}

async function vPartners() {
  const pk = [['Launch Spotlight', 'Homepage hero, launch ticker, Mag feature and newsletter slot for a new product.', 'from ₹1.5L / launch'], ['Campus Cup title partner', 'Name on the national leaderboard, fest activations and student sampling across partner colleges.', 'from ₹10L / season'], ['FIGLO Mag feature', 'An editorial story with shoppable products and creator distribution.', 'from ₹75K / story'], ['Gym & studio listing', 'Featured placement in the gym locator, day-pass sales and member traffic.', 'from ₹4,999 / month']];
  app.innerHTML = `<div class="wrap"><div class="phd"><div class="eyebrow">Work with FIGLO</div><h1 class="h1" style="font-size:clamp(34px,4.6vw,60px);margin-top:10px">Reach India's <span class="serif">fit &amp; glam</span> generation</h1><p class="lead" style="margin-top:12px">FIGLO connects brands, gyms, colleges and creators with people who train hard and care how they look.</p></div>
  <div class="cards4">${[['Brands', 'Sell on FIGLO, launch drops and sponsor content.', 'brands'], ['Gyms & studios', 'List your locations, sell passes and fill classes.', 'gyms'], ['Colleges', 'Bring the Campus Cup and student pricing to your campus.', 'colleges'], ['Creators & trainers', 'Earn on referrals, sell programs and get booked.', 'creators']].map(([t, d, id]) => `<div class="card rvl" id="${id}"><h3 class="h3">${t}</h3><p class="mut">${d}</p><a class="link" href="#enquire">Enquire</a></div>`).join('')}</div>
  <section class="sec"><h2 class="h2">Sponsorship packages</h2><p class="lead" style="margin:8px 0 26px">Indicative rate card. Final pricing depends on reach and season.</p>
   <div class="cards4">${pk.map(([t, d, p]) => `<div class="card rvl" style="background:var(--stone)"><b style="font-size:17px">${t}</b><p class="mut" style="font-size:14px;flex:1">${d}</p><span style="font-weight:600">${p}</span></div>`).join('')}</div></section>
  <section class="sec tight" id="enquire"><div class="split" style="align-items:start"><div><h2 class="h2">Let's build something</h2><p class="lead" style="margin-top:10px">Tell us who you are and what you'd like to launch. The founding team replies within two working days.</p></div>
   <form class="form" data-form="partner"><div class="grid2"><input class="in" name="name" placeholder="Your name" required><input class="in" type="email" name="email" placeholder="Work email" required></div><input class="in" name="org" placeholder="Brand / gym / college / handle" required><select class="in" name="ref"><option>Brand partnership</option><option>Sponsorship</option><option>Gym or studio listing</option><option>College program</option><option>Creator / trainer</option></select><textarea class="in" name="msg" placeholder="What would you like to do together?"></textarea><button class="btn">Send enquiry</button></form></div></section></div>`;
}

async function vAbout() {
  app.innerHTML = `<section class="phd img"><img src="/img/fit/f26.webp" alt=""><div class="wrap"><div class="eyebrow" style="color:#fff">Who we are</div><h1 class="h1">Train. <span class="serif">Then glow.</span></h1><p class="lead">FIGLO is India's one-stop destination for the way people actually live: strong first, glamorous always.</p></div></section>
  <section class="sec"><div class="wrap"><div class="split" style="align-items:start"><div><div class="eyebrow">Our story</div><h2 class="h2" style="margin:10px 0">Fitness and glamour were never two separate lives</h2></div>
   <div class="lead" style="max-width:none;display:grid;gap:16px"><p>You train at 7, have a meeting at 10 and a wedding at 8. Until now that meant five apps, three stores and a lot of guesswork.</p><p>FIGLO brings the world's best activewear, sneakers and beauty together with India's gyms, trainers, makeup artists and pageant coaches, so getting stronger and looking your best happen in one place.</p><p>About 60% of FIGLO is fitness and 40% is glamour, curated and authentic, delivered across India.</p></div></div></div></section>
  <section class="sec band"><div class="wrap"><div class="founder"><div class="mono rvl"><span>KK</span></div>
   <div><div class="eyebrow">Founder &amp; CEO</div><h2 class="h2" style="margin:10px 0">Khushboo Kumari</h2>
    <blockquote>"I want every Indian woman and man to feel strong in their body and confident in their skin, without needing five apps to get there."</blockquote>
    <p class="mut">Khushboo founded FIGLO to bring fitness, beauty and the people behind them onto one trusted platform, built in India for India.</p></div></div></div></section>
  <section class="sec"><div class="wrap"><div class="eyebrow">How FIGLO helps you</div><h2 class="h2" style="margin:10px 0 30px">One platform, four ways in</h2>
   <div class="cards4">${[['If you train', 'Find gyms, book trainers, shop the gear and track Campus Cup points.', '/gyms', 'Find a gym'], ['If you glow', 'Shade-match, shop launches and book event glam at home.', '/glow', 'Enter Glow'], ['If you are a brand', 'Launch to a fit, beauty-literate audience with shoppable editorial.', '/partners', 'Partner with us'], ['If you are a college', 'Bring inter-college fitness and student pricing to campus.', '/campus', 'Join Campus']].map(([t, d, h, l]) => `<div class="card rvl"><h3 class="h3">${t}</h3><p class="mut" style="flex:1">${d}</p><a class="link" href="${h}">${l}</a></div>`).join('')}</div></div></section>
  <section class="sec band ink"><div class="wrap center"><div class="eyebrow">What we stand for</div><h2 class="h2" style="margin:10px auto 26px;max-width:800px">Authentic products. Honest reviews. Real coaches. Made in India, for India.</h2><a class="btn light" href="/shop">Start shopping</a></div></section>`;
}

async function vHelp() {
  const b = (id, t, x) => `<section id="${id}" style="padding:28px 0;border-top:1px solid var(--line)"><h2 class="h3">${t}</h2><p class="mut" style="margin-top:8px;max-width:760px">${x}</p></section>`;
  app.innerHTML = `<div class="wrap" style="max-width:900px"><div class="phd"><h1 class="h1" style="font-size:clamp(32px,4vw,48px)">Help centre</h1></div>
  ${b('shipping', 'Shipping', 'Free shipping on orders over ₹4,999; otherwise ₹149. Delivery in 3–6 working days to most PIN codes. Services and event tickets don\'t ship.')}
  ${b('returns', 'Returns, cancellations & refunds', `Cancel any order from your order page until it is picked up by the courier. Fit items can be returned within ${S.cfg.returnWindowDays || 7} days of delivery if unworn with tags: request it from your order page and we arrange a free pickup. Beauty is non-returnable for hygiene unless it arrives damaged or wrong (contact us within 48 hours). Refunds go to your original payment method and usually reach you in 5–7 working days.`)}
  ${b('tracking', 'Track an order', 'Every shipped order gets a tracking number on WhatsApp and email. <a class="link" href="/track">Track a parcel</a> or open <a class="link" href="/account?tab=orders">My orders</a>.')}
  ${b('sizes', 'Size guide', 'Fit apparel uses XS–XL. If you are between sizes, check the "Size & fit average" on each product\'s reviews. Sneakers use UK sizing.')}
  ${b('contact', 'Contact', `Email ${esc((S.cfg.support && S.cfg.support.email) || 'hello@figlo.in')}${S.cfg.support && S.cfg.support.phone ? ' · WhatsApp ' + esc(S.cfg.support.phone) : ''}. We reply within one working day.`)}
  ${b('policies', 'Policies', 'Read our <a class="link" href="/terms-and-conditions">Terms</a>, <a class="link" href="/privacy-policy">Privacy Policy</a>, <a class="link" href="/return-refund-policy">Return, Refund & Cancellation Policy</a> and <a class="link" href="/shipping-policy">Shipping & Delivery Policy</a>. Complaints: <a class="link" href="/grievance-redressal">Grievance Redressal</a>.')}
  ${'' && b('privacy-old', 'Privacy', 'We store your account, orders and preferences to run the service. Passwords are hashed and payments are processed by Razorpay. FIGLO never sees your card details. Full policy to be published before launch.')}
  ${'' && b('terms', 'Terms', 'Prices are in INR and include GST. Product images are supplied by brands. Full terms to be published before launch.')}</div><div class="sec tight"></div>`;
}

const OST = { PENDING_PAYMENT: 'Awaiting payment', EXPIRED: 'Payment not completed', CONFIRMED: 'Confirmed', PROCESSING: 'Being packed', PARTIALLY_SHIPPED: 'Partly shipped', SHIPPED: 'Shipped', DELIVERED: 'Delivered', RTO: 'Returning to seller', CANCELLED: 'Cancelled' };
const stPill = (st, txt) => `<span class="st s-${esc(st)}">${esc(txt || OST[st] || st)}</span>`;
const orderCard = o => `<a class="order oc" href="/o/${encodeURIComponent(o.number)}"><header><b>Order ${esc(o.number)}</b><span>${fdate(o.at)}</span>${stPill(o.status, o.statusText)}${o.mode === 'demo' ? '<span class="st">demo</span>' : ''}<b>${inr(o.total)}</b></header>
  <div class="oc-items">${o.lines.slice(0, 4).map(l => l.img ? `<img src="${l.img}" alt="${esc(l.name)}">` : '<span class="ph0">✦</span>').join('')}<span class="mut">${o.lines.map(l => `${l.qty} × ${esc(l.name)}${l.size ? ` (${esc(l.size)})` : ''}`).join(', ')}</span></div><span class="link">View details</span></a>`;

async function vAccount(q) {
  if (!S.user) { app.innerHTML = `<div class="wrap empty" style="padding:120px 0"><h1 class="h2">Your FIGLO account</h1><p style="margin:12px 0 24px">Sign in to see orders, track parcels, request returns and keep your wishlist.</p><button class="btn" data-act="auth">Sign in or create account</button></div>`; return; }
  const tab = q.get('tab') || 'profile', me = await api('/me'); if (!me.user) { S.user = null; setUser(); return render(); } S.user = me.user; const ps = await products();
  if (q.get('verified') === '1') toast('Email confirmed ✓'); if (q.get('verified') === '0') toast('That confirmation link is invalid or expired. Resend it below.');
  const u = S.user;
  const body = {
    profile: `<h2 class="h2">Hi, ${esc((u.name || 'there').split(' ')[0])}</h2>
      <form class="form" data-me style="max-width:460px;margin-top:22px"><label class="field">Name<input class="in" name="name" value="${esc(u.name)}" required></label>
       <label class="field">Email ${u.email ? (u.emailVerified ? '<span class="ok">✓ verified</span>' : '<span class="warn">not verified · <button type="button" class="linkbtn" data-act="resendverify">resend link</button></span>') : ''}<input class="in" name="email" type="email" value="${esc(u.email)}" ${u.email ? 'disabled' : 'placeholder="Add an email for receipts"'}></label>
       <label class="check"><input type="checkbox" name="whatsappOptIn" value="1" ${u.whatsappOptIn !== false ? 'checked' : ''}> Order updates on WhatsApp</label>
       <label class="check"><input type="checkbox" name="marketingOptIn" value="1" ${u.marketingOptIn ? 'checked' : ''}> News & offers by email (FIGLO Mag, launches)</label><button class="btn">Save</button></form>
      <div class="panel" style="max-width:460px;margin-top:26px"><h3 class="h3">Mobile number</h3>${u.phone ? `<p style="margin:8px 0">${esc(u.phone)} ${u.phoneVerified ? '<span class="ok">✓ verified</span>' : ''}</p>` : '<p class="mut" style="margin:8px 0">Add your mobile to sign in with a WhatsApp code and get delivery updates.</p>'}<div id="phoneBox"><button class="btn sm outline" data-act="linkphone">${u.phone ? 'Change number' : 'Add mobile number'}</button></div></div>
      ${S.cfg.googleClientId && !u.google ? '<div class="panel" style="max-width:460px;margin-top:16px"><h3 class="h3">Google</h3><p class="mut" style="margin:6px 0 12px">Link Google for one-tap sign in.</p><div id="gLink"></div></div>' : ''}
      ${u.hasPassword ? `<details class="panel" style="max-width:460px;margin-top:16px"><summary><b>Change password</b></summary><form class="form" id="pwForm" style="margin-top:14px"><input class="in" type="password" name="current" placeholder="Current password" autocomplete="current-password"><input class="in" type="password" name="next" placeholder="New password" autocomplete="new-password"><div class="err" id="pwErr"></div><button class="btn sm">Update password</button></form></details>` : ''}
      ${u.student ? `<p class="note" style="margin-top:16px">🎓 Student account: <b>CAMPUS15</b> works at checkout${u.emailVerified ? '' : ' once your email is confirmed'}.</p>` : ''}
      ${['ADMIN', 'OPS', 'BRAND_PARTNER'].includes(u.role) ? '<p style="margin-top:16px"><a class="btn sm" href="/admin" target="_self">Open FIGLO back office →</a></p>' : ''}
      <div class="panel" style="max-width:620px;margin-top:16px" id="privacy"><h3 class="h3">Privacy & your data</h3><p class="mut" style="margin:8px 0 0;font-size:14px">Under the DPDP Act you can ask for a summary of your data, correct it, delete your account, withdraw consent or nominate someone. See our <a class="link" href="/privacy-policy">Privacy Policy</a>.</p><div id="dpBox"><button class="btn sm outline" style="margin-top:14px" data-act="dprequest">Make a request</button></div></div>
      <div style="display:flex;gap:12px;margin-top:30px;flex-wrap:wrap"><button class="btn outline" data-act="logout">Log out</button><button class="btn outline" data-act="logoutall">Log out of all devices</button></div>`,
    orders: me.orders.length ? me.orders.map(orderCard).join('') : '<div class="empty">No orders yet. <a class="link" href="/shop">Start shopping</a></div>',
    wishlist: u.wishlist.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">${ps.filter(p => u.wishlist.includes(p.id)).map(card).join('')}</div>` : '<div class="empty">Tap the ♡ on anything you love.</div>',
    follows: u.follows.length ? `<div style="display:grid;gap:10px">${u.follows.map(f => `<div class="order" style="display:flex;justify-content:space-between;align-items:center"><b class="serif" style="font-size:22px">${esc(f)}</b><button class="btn sm outline" data-act="follow" data-name="${esc(f)}">Unfollow</button></div>`).join('')}</div>` : '<div class="empty">Follow publications in <a class="link" href="/mag">FIGLO Mag</a>.</div>',
  }[tab] || '';
  app.innerHTML = `<div class="wrap"><div class="phd"><div class="eyebrow">My account</div></div>
  <div class="acct"><nav>${[['profile', 'Profile'], ['orders', 'Orders'], ['wishlist', 'Wishlist'], ['follows', 'Following']].map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-act="go" data-href="/account?tab=${k}">${l}</button>`).join('')}</nav><div>${body}</div></div></div><div class="sec"></div>`;
  const pw = $('#pwForm'); if (pw) pw.onsubmit = async e => { e.preventDefault(); try { await api('/auth/password', Object.fromEntries(new FormData(pw))); pw.reset(); toast('Password updated ✓'); } catch (er) { $('#pwErr').textContent = er.message; } };
  if ($('#gLink')) googleButton($('#gLink'), true);
}

// One order: timeline, parcels, payment, cancel, returns, invoice.
async function vOrder(number, q) {
  if (!S.user) { app.innerHTML = `<div class="wrap empty" style="padding:120px 0"><h1 class="h2">Sign in to see order ${esc(number)}</h1><button class="btn" style="margin-top:20px" data-act="auth" data-then="${esc(location.pathname)}">Sign in</button></div>`; return; }
  const o = S.order = await api('/orders/' + encodeURIComponent(number));
  const fresh = q && q.get('new');
  const step = ['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'];
  const at = { CONFIRMED: 0, PROCESSING: 1, PARTIALLY_SHIPPED: 2, SHIPPED: 2, DELIVERED: 3 }[o.status];
  app.innerHTML = `<div class="wrap" style="max-width:980px"><div class="phd"><a class="mut" href="/account?tab=orders">← My orders</a><h1 class="h2" style="margin-top:10px">Order ${esc(o.number)}</h1><p class="mut">Placed ${fdate(o.at, true)} · ${stPill(o.status, o.statusText)}</p></div>
  ${fresh && ['CONFIRMED', 'PROCESSING'].includes(o.status) ? `<div class="card okc"><b>✓ Thank you! Your order is confirmed.</b><span class="mut">We've sent the details to ${esc(o.email || 'your email')}${o.phone ? ' and WhatsApp ' + esc(o.phone) : ''}.</span></div>` : ''}
  ${o.status === 'PENDING_PAYMENT' ? `<div class="card warnc"><b>Payment pending</b><span class="mut">${o.canPay ? `Your items are held until ${fdate(o.holdExpiresAt, true)}. Complete the payment to confirm the order.` : 'The payment window has closed.'}</span>${o.canPay ? '<button class="btn" data-act="paynow">Complete payment</button>' : ''}<div class="err" id="payErr"></div></div>` : ''}
  ${o.status === 'EXPIRED' ? '<div class="card warnc"><b>Payment was not completed</b><span class="mut">The items were released. If money was debited, it will be refunded automatically within 5–7 working days.</span></div>' : ''}
  ${at !== undefined ? `<ol class="track">${step.map((x, i) => `<li class="${i <= at ? 'done' : ''} ${i === at ? 'cur' : ''}"><span></span>${OST[x]}</li>`).join('')}</ol>` : ''}
  <div class="od"><div>
   ${o.shipments.map(sh => `<div class="panel ship"><div class="ship-hd"><div><b>${esc(sh.statusText)}</b><div class="mut" style="font-size:13px">${esc(sh.items.join(', '))}</div></div>${sh.awb ? `<div style="text-align:right;font-size:13px">${esc(sh.courier || 'Courier')}<br><a class="link" href="${sh.trackUrl}">AWB ${esc(sh.awb)}</a></div>` : ''}</div>
     ${sh.edd && sh.status !== 'DELIVERED' ? `<p class="note">Expected by ${fdate(sh.edd)}</p>` : ''}
     ${sh.events.length ? `<ul class="scans">${sh.events.slice(0, 6).map(e => `<li><b>${esc(e.raw || e.status)}</b><span class="mut">${e.location ? esc(e.location) + ' · ' : ''}${fdate(e.at, true)}</span></li>`).join('')}</ul>` : ''}</div>`).join('')}
   <div class="panel"><h3 class="h3">Items</h3>${o.lines.map(l => `<div class="line">${l.img ? `<img src="${l.img}" alt="">` : '<div class="ph0">✦</div>'}<div><h4>${esc(l.name)}</h4><small class="mut">${l.size ? esc(l.size) + ' · ' : ''}Qty ${l.qty}${l.returnedQty ? ` · ${l.returnedQty} returned` : ''}</small></div><b>${inr(l.line)}</b></div>`).join('')}
    <div class="sum" style="margin-top:12px"><div><span>Subtotal</span><span>${inr(o.subtotal)}</span></div>${o.discount ? `<div style="color:var(--ok)"><span>Discount${o.coupon ? ' (' + esc(o.coupon) + ')' : ''}</span><span>− ${inr(o.discount)}</span></div>` : ''}<div><span>Shipping</span><span>${o.shipping ? inr(o.shipping) : 'Free'}</span></div><div class="tot"><span>Total</span><span>${inr(o.total)}</span></div></div></div>
   ${o.returnRequests.length ? `<div class="panel"><h3 class="h3">Returns</h3>${o.returnRequests.map(r => `<div class="rr"><div><b>${esc(r.number)}</b> ${stPill(r.status, r.statusText)}<div class="mut" style="font-size:13px">Refund ${inr(r.refund)} · ${fdate(r.at)}${r.note ? ' · ' + esc(r.note) : ''}</div></div>${r.canCancel ? `<button class="btn sm outline" data-act="cancelreturn" data-n="${esc(r.number)}">Cancel return</button>` : ''}</div>`).join('')}</div>` : ''}
   ${o.refunds.length ? `<div class="panel"><h3 class="h3">Refunds</h3>${o.refunds.map(r => `<div class="rr"><span>${inr(r.amount)} · ${esc(r.reason)}</span>${stPill(r.status, { PENDING: 'Initiating', INITIATED: 'In progress', PROCESSED: 'Refunded', FAILED: 'Needs attention' }[r.status])}</div>`).join('')}<small class="mut">Banks usually credit refunds in 5–7 working days after "Refunded".</small></div>` : ''}
   <div id="retBox"></div>
  </div><aside>
   ${o.address && o.address.line1 ? `<div class="panel"><h3 class="h3">Delivery address</h3><p style="margin-top:8px;font-size:14px;line-height:1.6">${esc(o.address.name)}<br>${esc(o.address.line1)}${o.address.line2 ? '<br>' + esc(o.address.line2) : ''}<br>${esc(o.address.city)}, ${esc(o.address.state)} ${esc(o.address.pin)}<br>${esc(o.phone || '')}</p></div>` : ''}
   <div class="panel"><h3 class="h3">Need help?</h3><div style="display:grid;gap:10px;margin-top:12px">
    ${!['PENDING_PAYMENT', 'EXPIRED'].includes(o.status) ? `<a class="btn sm outline" href="/api/orders/${encodeURIComponent(o.number)}/invoice" target="_blank" rel="noopener">Download receipt</a>` : ''}
    ${o.returns.open ? '<button class="btn sm" data-act="startreturn">Return items</button>' : ''}
    ${o.canCancel ? '<button class="btn sm outline danger" data-act="cancelorder">Cancel order</button>' : ''}
    <a class="link" href="/help#returns">Returns & refunds policy</a><a class="link" href="/help#contact">Contact FIGLO</a></div>
    ${o.returns.open ? `<p class="mut" style="font-size:12px;margin-top:10px">Returns open until ${fdate(o.returns.windowEnds)}</p>` : ''}</div>
   <div class="panel"><h3 class="h3">Timeline</h3><ul class="tl">${o.timeline.slice().reverse().map(e => `<li><b>${esc(e.note || OST[e.status] || e.status)}</b><span class="mut">${fdate(e.at, true)}</span></li>`).join('')}</ul></div>
  </aside></div></div><div class="sec"></div>`;
}
const RETURN_REASONS = { SIZE_TOO_SMALL: 'Too small', SIZE_TOO_LARGE: 'Too large', DAMAGED: 'Arrived damaged', DEFECTIVE: 'Defective', WRONG_ITEM: 'Wrong item sent', NOT_AS_DESCRIBED: 'Not as described', CHANGED_MIND: 'Changed my mind' };
function returnForm() {
  const o = S.order, box = $('#retBox');
  box.innerHTML = `<form class="panel form" id="retForm"><h3 class="h3">Return items</h3><p class="mut" style="font-size:14px">Choose what you're sending back. We'll arrange a free pickup from your address.</p>
   ${o.returns.items.map(i => `<label class="retit"><span>${esc(i.name)}${i.size ? ' · ' + esc(i.size) : ''}</span><select class="in" name="q_${i.id}" style="width:auto">${Array.from({ length: i.max + 1 }, (_, n) => `<option value="${n}">${n ? 'Return ' + n : "Keep"}</option>`).join('')}</select></label>`).join('')}
   <select class="in" name="reason" required><option value="">Reason for return</option>${o.returns.reasons.map(r => `<option value="${r}">${RETURN_REASONS[r] || r}</option>`).join('')}</select>
   <textarea class="in" name="notes" rows="3" placeholder="Anything we should know? (optional)"></textarea><div class="err" id="retErr"></div>
   <div style="display:flex;gap:10px"><button class="btn">Request return</button><button type="button" class="btn outline" data-act="closereturn">Cancel</button></div></form>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#retForm').onsubmit = async e => {
    e.preventDefault(); const fd = new FormData(e.target);
    const items = o.returns.items.map(i => ({ id: i.id, qty: +fd.get('q_' + i.id) })).filter(i => i.qty > 0);
    if (!items.length) { $('#retErr').textContent = 'Choose at least one item'; return; }
    try { await api(`/orders/${encodeURIComponent(o.number)}/returns`, { items, reason: fd.get('reason'), notes: fd.get('notes') }); toast('Return requested ✓ We will confirm the pickup on WhatsApp.'); render(); } catch (er) { $('#retErr').textContent = er.message; }
  };
}

const legalInfo = () => S.cfg.legal || { legalName: 'Kapexis Technologies Private Limited', supportEmail: 'support@figlo.in', helloEmail: 'hello@figlo.in', partnershipsEmail: 'partnerships@figlo.in', grievanceEmail: 'grievance@figlo.in', founderEmail: 'khushboo@figlo.in', grievanceOfficer: 'Khushboo Kumari', grievanceDesignation: 'Founder, CEO & Grievance Officer', supportHours: 'Monday to Saturday, 10:00 AM – 6:00 PM IST', policyDate: '', state: 'Telangana' };
const TICKET_KINDS = { GRIEVANCE: 'Complaint about an order, product, booking or the platform', DATA_ACCESS: 'Get a summary of my personal data', DATA_CORRECTION: 'Correct my personal data', DATA_ERASURE: 'Delete my account and personal data', CONSENT_WITHDRAWAL: 'Withdraw my consent', NOMINATION: 'Nominate someone to act for me' };
function ticketForm(box, kinds) {
  const u = S.user || {};
  box.innerHTML = `<form class="panel form" id="tkForm" style="margin-top:26px"><h2 class="h3">${kinds.length > 1 ? 'Make a request' : 'Raise a complaint'}</h2>
   ${kinds.length > 1 ? `<select class="in" name="kind">${kinds.map(k => `<option value="${k}">${TICKET_KINDS[k]}</option>`).join('')}</select>` : `<input type="hidden" name="kind" value="${kinds[0]}">`}
   <div class="grid2"><input class="in" name="name" placeholder="Your name" value="${esc(u.name || '')}" required><input class="in" type="email" name="email" placeholder="Email for our reply" value="${esc(u.email || '')}" required></div>
   <div class="grid2"><input class="in" name="phone" placeholder="Mobile (optional)" value="${esc((u.phone || '').replace(/^\+91/, ''))}"><input class="in" name="order" placeholder="Order / booking number (optional)"></div>
   <input class="in" name="subject" placeholder="Subject">
   <textarea class="in" name="details" rows="5" placeholder="Tell us what happened and what you'd like us to do" required style="height:auto;padding:12px 14px"></textarea>
   <div class="err" id="tkErr" role="alert"></div><button class="btn">Submit</button></form>`;
  $('#tkForm').onsubmit = async e => {
    e.preventDefault(); const b = $('#tkForm button.btn'); b.disabled = true;
    try { const r = await api('/tickets', Object.fromEntries(new FormData(e.target))); box.innerHTML = `<div class="card okc" style="margin-top:26px"><b>✓ Ticket ${esc(r.number)} registered</b><span class="mut">We've emailed you an acknowledgement. We'll resolve it by ${fdate(r.dueAt)} at the latest.</span></div>`; }
    catch (er) { $('#tkErr').textContent = er.message; b.disabled = false; }
  };
}
async function vLegal(slug) {
  const pages = LEGAL_PAGES(legalInfo()), path = '/' + slug, p = pages[path];
  const nav = [['/terms-and-conditions', 'Terms'], ['/privacy-policy', 'Privacy'], ['/return-refund-policy', 'Returns & refunds'], ['/shipping-policy', 'Shipping'], ['/grievance-redressal', 'Grievances'], ['/contact', 'Contact']];
  app.innerHTML = `<div class="wrap lg"><div class="phd"><div class="eyebrow">${slug === 'contact' ? 'We’re here to help' : 'Legal'}</div><h1 class="h2" style="margin-top:8px">${esc(p.title)}</h1><nav class="lg-nav">${nav.map(([h, l]) => `<a href="${h}" class="${h === path ? 'on' : ''}">${l}</a>`).join('')}</nav></div>${p.html}${slug === 'contact' ? '<div id="ticketForm"></div>' : ''}</div><div class="sec"></div>`;
  if ($('#ticketForm')) ticketForm($('#ticketForm'), ['GRIEVANCE']);
}

async function vTrack(awb) {
  app.innerHTML = `<div class="wrap" style="max-width:760px"><div class="phd"><div class="eyebrow">Track a parcel</div><h1 class="h2" style="margin-top:8px">Where's my order?</h1></div>
   <form class="form" id="trForm" style="flex-direction:row;display:flex;gap:10px;max-width:520px"><input class="in" name="awb" placeholder="Tracking number (AWB)" value="${esc(awb || '')}" required><button class="btn">Track</button></form><div id="trOut" style="margin-top:28px"></div></div><div class="sec"></div>`;
  $('#trForm').onsubmit = e => { e.preventDefault(); nav('/track/' + encodeURIComponent(new FormData(e.target).get('awb').trim())); };
  if (!awb) { $('#trOut').innerHTML = `<p class="mut">You'll find the tracking number in your WhatsApp/email update or on <a class="link" href="/account?tab=orders">your order page</a>.</p>`; return; }
  try {
    const t = await api('/track/' + encodeURIComponent(awb));
    $('#trOut').innerHTML = `<div class="panel"><div class="ship-hd"><div><div class="eyebrow">${esc(t.courier || 'Courier')} · AWB ${esc(t.awb)}</div><h2 class="h3" style="margin-top:6px">${esc(t.statusText)}</h2>${t.edd && t.status !== 'DELIVERED' ? `<p class="mut">Expected by ${fdate(t.edd)}</p>` : ''}</div>${t.externalUrl ? `<a class="link" href="${esc(t.externalUrl)}" target="_blank" rel="noopener">Courier site ↗</a>` : ''}</div>
     <ul class="scans">${t.events.map(e => `<li><b>${esc(e.raw || e.status)}</b><span class="mut">${e.location ? esc(e.location) + ' · ' : ''}${fdate(e.at, true)}</span></li>`).join('') || '<li class="mut">The courier has not scanned this parcel yet.</li>'}</ul></div>`;
  } catch (er) { $('#trOut').innerHTML = `<p class="err">${esc(er.message)}</p>`; }
}

async function vCheckout() {
  await loadCart();
  if (!S.user) { app.innerHTML = `<div class="wrap empty" style="padding:120px 0"><h1 class="h2">Checkout</h1><p style="margin:12px 0 24px">Please sign in to continue. Your bag is saved and will be waiting.</p><button class="btn" data-act="auth" data-then="/checkout">Sign in to check out</button></div>`; return; }
  const t = S.cart; if (!t.lines.length) { app.innerHTML = `<div class="wrap empty" style="padding:120px 0"><h1 class="h2">Your bag is empty</h1><a class="btn" style="margin-top:24px" href="/shop">Shop now</a></div>`; return; }
  let key = uuid(); // one key per checkout attempt → double clicks / retries never create two orders
  const ships = t.lines.some(l => l.type === 'product'), a = JSON.parse(localStorage.getItem('fg_addr') || '{}'), problems = t.lines.filter(l => l.problem);
  const payLabel = S.cfg.razorpay ? `Pay ${inr(t.total)} securely` : S.cfg.demoPayments ? `Place order (${inr(t.total)}): demo mode` : 'Payments opening soon';
  app.innerHTML = `<div class="wrap"><div class="phd"><h1 class="h1" style="font-size:clamp(30px,3.6vw,46px)">Checkout</h1></div>
  <div class="co"><div class="panel"><div class="steps"><b>1 · ${ships ? 'Delivery' : 'Contact'}</b><span>2 · Payment</span></div>
    <form class="form" id="coForm"><div class="grid2"><input class="in" name="name" placeholder="Full name" value="${esc(a.name || S.user.name)}" required autocomplete="name"><input class="in" name="phone" placeholder="10-digit mobile" value="${esc(a.phone || (S.user.phone || '').replace(/^\+91/, ''))}" required inputmode="numeric" autocomplete="tel-national"></div>
     ${S.user.email ? '' : '<input class="in" type="email" name="email" placeholder="Email for your receipt" required autocomplete="email">'}
     ${ships ? `<input class="in" name="line1" placeholder="Flat, building, street, area" value="${esc(a.line1 || '')}" required autocomplete="address-line1"><input class="in" name="line2" placeholder="Landmark (optional)" value="${esc(a.line2 || '')}" autocomplete="address-line2"><div class="grid2"><input class="in" name="city" placeholder="City" value="${esc(a.city || '')}" required autocomplete="address-level2"><select class="in" name="state" required><option value="">State</option>${Object.keys(STATES).slice(1).concat(['Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Himachal Pradesh', 'Jammu & Kashmir', 'Jharkhand', 'Odisha', 'Uttarakhand']).sort().map(s => `<option ${a.state === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
     <input class="in" name="pin" placeholder="PIN code" value="${esc(a.pin || '')}" required inputmode="numeric" maxlength="6" style="max-width:200px" autocomplete="postal-code">` : ''}
     <label class="check"><input type="checkbox" name="wa" ${S.user.whatsappOptIn !== false ? 'checked' : ''}> Send order & delivery updates on WhatsApp</label>
     <label class="consent"><input type="checkbox" name="terms" required> <span>I agree to the <a href="/terms-and-conditions" target="_blank">Terms of Use</a> and <a href="/return-refund-policy" target="_blank">Return, Refund & Cancellation Policy</a>, and consent to my name, phone and address being shared with the brand and courier to deliver this order, as described in the <a href="/privacy-policy" target="_blank">Privacy Policy</a>.</span></label>
     ${problems.length ? `<div class="err">${problems.map(l => esc(l.name + (l.size ? ' (' + l.size + ')' : '') + ': ' + l.problem)).join('<br>')}. Update your bag to continue.</div>` : ''}
     <div class="err" id="coErr" role="alert"></div><button class="btn block" id="payBtn" ${problems.length || (!S.cfg.razorpay && !S.cfg.demoPayments && t.total > 0) ? 'disabled' : ''}>${t.total === 0 ? 'Confirm free booking' : payLabel}</button>
     <p class="note">${ico('shield')} ${S.cfg.razorpay ? `Payments by Razorpay: UPI, cards, netbanking and wallets. Your items are held for ${S.cfg.holdMinutes || 15} minutes while you pay.` : 'Online payments are being set up.'}</p></form></div>
   <div><h3 class="h3" style="margin-bottom:10px">Order summary</h3>${t.lines.map(l => `<div class="line">${l.img ? `<img src="${l.img}" alt="">` : `<div class="ph0">✦</div>`}<div><h4>${esc(l.name)}</h4><small class="mut">${l.size ? esc(l.size) + ' · ' : ''}Qty ${l.qty}</small>${l.problem ? `<small class="err" style="display:block">${esc(l.problem)}</small>` : ''}</div><b>${inr(l.line)}</b></div>`).join('')}
    <div class="sum" style="margin-top:16px">${summary(t)}</div></div></div></div><div class="sec"></div>`;
  const done = async number => { await loadCart(); nav('/o/' + encodeURIComponent(number) + '?new=1'); };
  const fail = (btn, msg) => { $('#coErr').textContent = msg; btn.disabled = false; btn.classList.remove('busy'); };
  $('#coForm').onsubmit = async e => {
    e.preventDefault(); const fd = new FormData(e.target), f = Object.fromEntries(fd); delete f.wa; delete f.terms; localStorage.setItem('fg_addr', JSON.stringify({ ...f, email: undefined }));
    const btn = $('#payBtn'); btn.disabled = true; btn.classList.add('busy'); $('#coErr').textContent = '';
    try {
      let r;
      try { r = await api('/checkout', { address: f, email: f.email, whatsappOptIn: fd.has('wa'), acceptTerms: fd.has('terms'), idempotencyKey: key }); }
      catch (er) { if (er.code === 'EXPIRED') { key = uuid(); r = await api('/checkout', { address: f, email: f.email, whatsappOptIn: fd.has('wa'), acceptTerms: fd.has('terms'), idempotencyKey: key }); } else throw er; }
      if (r.paid) return done(r.order.number);
      await openRazorpay(r, { onPaid: done, onFail: msg => fail(btn, msg), onClose: () => { fail(btn, ''); toast(`Payment window closed. Your items are held for ${S.cfg.holdMinutes || 15} minutes.`); } });
    } catch (er) {
      fail(btn, er.message);
      if (er.status === 401) openAuth('/checkout');
      if (['OUT_OF_STOCK', 'PRICE_CHANGED', 'UNAVAILABLE'].includes(er.code)) { await loadCart(); }
    }
  };
}
async function openRazorpay(r, { onPaid, onFail, onClose }) {
  await loadScript('https://checkout.razorpay.com/v1/checkout.js');
  const rz = new Razorpay({ key: r.key, amount: r.amount, currency: r.currency, order_id: r.rzp_order_id, name: 'FIGLO', description: 'Order ' + r.order_number, prefill: r.prefill, theme: { color: '#111010' }, retry: { enabled: true },
    handler: async resp => {
      try { const v = await api('/checkout/verify', { order_id: r.order_number, ...resp }); if (v.paid || v.pending) return onPaid(v.order.number); onFail(v.message || 'We could not confirm this payment yet.'); }
      catch (er) { onFail(er.message + ' If money was debited, your order will confirm automatically within a few minutes.'); }
    },
    modal: { ondismiss: onClose, confirm_close: true } });
  rz.on('payment.failed', resp => onFail('Payment failed: ' + ((resp.error && resp.error.description) || 'please try again')));
  rz.open();
}
const loadScript = src => new Promise((ok, no) => { if ($(`script[src="${src}"]`)) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load the payment window. Check your connection.')); document.head.append(s); });

/* ---------- bag ---------- */
const summary = t => `<div><span>Subtotal</span><span>${inr(t.subtotal)}</span></div>${t.discount ? `<div style="color:var(--ok)"><span>Discount (${esc(t.coupon.code)})</span><span>− ${inr(t.discount)}</span></div>` : ''}<div><span>Shipping</span><span>${t.shipping ? inr(t.shipping) : 'Free'}</span></div><div class="tot"><span>Total</span><span>${inr(t.total)}</span></div><small class="mut">Prices include GST</small>`;
async function loadCart() { S.cart = await api('/cart'); $('#bagn').textContent = S.cart.count; return S.cart; }
function renderBag() {
  const t = S.cart, c = S.content; $('#bagn').textContent = t.count;
  const left = t.free_over - t.subtotal; $('#shipNote').textContent = !t.lines.length ? '' : left > 0 && t.shipping ? `You're ${inr(left)} away from free shipping` : '✦ You\'ve unlocked free shipping';
  $('#shipBar').style.width = Math.min(100, t.subtotal / t.free_over * 100) + '%';
  $('#bagBody').innerHTML = t.lines.length ? t.lines.map(l => `<div class="line">${l.img ? `<a href="/p/${l.slug}" data-act="close"><img src="${l.img}" alt=""></a>` : `<div class="ph0">✦</div>`}
    <div><h4>${esc(l.name)}</h4><small class="mut">${esc(l.brand)}${l.size ? ' · ' + esc(l.size) : ''}</small><div><span class="qty"><button data-act="qty" data-type="${l.type}" data-id="${l.id}" data-size="${esc(l.size || '')}" data-d="-1" aria-label="Decrease">−</button><span>${l.qty}</span><button data-act="qty" data-type="${l.type}" data-id="${l.id}" data-size="${esc(l.size || '')}" data-d="1" aria-label="Increase">+</button></span></div>
    <button class="rm" data-act="qty" data-type="${l.type}" data-id="${l.id}" data-size="${esc(l.size || '')}" data-d="-99">Remove</button></div><b style="font-size:14px">${inr(l.line)}</b></div>`).join('')
    : `<div class="empty"><p>Your bag is empty.</p><div style="display:flex;gap:10px;justify-content:center;margin-top:18px"><a class="btn sm" href="/shop?world=fit" data-act="close">Shop Fit</a><a class="btn sm outline" href="/glow" data-act="close">Shop Glow</a></div></div>`;
  $('#bagFoot').innerHTML = t.lines.length ? `<form class="coupon" id="cpn"><input class="in" name="code" placeholder="Promo code" value="${esc(t.coupon ? t.coupon.code : '')}" aria-label="Promo code"><button class="btn">${t.coupon ? 'Update' : 'Apply'}</button></form>
    ${t.coupon ? `<div class="note" style="color:${t.coupon.ok ? 'var(--ok)' : 'var(--err)'}">${t.coupon.ok ? '✓ ' + esc(t.coupon.label) : esc(t.note)} · <button style="text-decoration:underline" data-act="nocoupon">remove</button></div>` : `<div class="codes">${(c ? c.coupons : []).slice(0, 4).map(x => `<button data-act="code" data-code="${x.code}" title="${esc(x.label)}">${x.code}</button>`).join('')}</div>`}
    <div class="sum">${summary(t)}</div><a class="btn block" href="/checkout" data-act="close">Checkout</a>` : '';
  const f = $('#cpn'); if (f) f.onsubmit = async e => { e.preventDefault(); try { S.cart = await api('/cart/coupon', { code: new FormData(f).get('code') }); renderBag(); } catch (er) { toast(er.message); } };
}
function openBag() { renderBag(); $('#drawer').classList.add('on'); $('#shade').classList.add('on'); }
function closeAll() { $('#drawer').classList.remove('on'); $('#search').classList.remove('on'); $('#modal').classList.remove('on'); $('#shade').classList.remove('on'); document.body.classList.remove('menu'); }
async function add(type, id, size) {
  try { S.cart = await api('/cart', { type, id: +id, size: size || null, delta: 1 }); openBag(); }
  catch (e) { toast(e.message); }
}

/* ---------- auth: phone OTP (WhatsApp), Google, email ---------- */
function afterAuth(r, created) {
  S.user = r.user; closeAll(); loadCart(); setUser();
  toast(created ? 'Welcome to FIGLO ✦' : `Welcome back${S.user.name ? ', ' + S.user.name.split(' ')[0] : ''}`);
  const t = S.after; S.after = null;
  if (t) return nav(t);
  if (!S.user.name) { nav('/account'); setTimeout(() => toast('Add your name to finish your profile'), 400); return; }
  render();
}
const consented = () => !!($('#consentBox') && $('#consentBox').checked);
let gsiReady;
function googleButton(el, link) {
  if (!S.cfg.googleClientId || !el) return;
  gsiReady = gsiReady || loadScript('https://accounts.google.com/gsi/client');
  gsiReady.then(() => {
    google.accounts.id.initialize({ client_id: S.cfg.googleClientId, ux_mode: 'popup', callback: async res => {
      try { const r = await api('/auth/google', { credential: res.credential, consent: consented() }); if (link) { toast('Google linked ✓'); render(); } else afterAuth(r, r.created); }
      catch (er) { const e = $('#authErr'); e ? (e.textContent = er.message) : toast(er.message); }
    } });
    google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', shape: 'pill', text: link ? 'continue_with' : 'signin_with', width: Math.min(340, el.clientWidth || 340) });
  }).catch(() => { el.innerHTML = '<small class="mut">Google sign-in is unavailable right now.</small>'; });
}
function otpForm(box, { link } = {}) {
  box.innerHTML = `<form class="form" id="otpForm" novalidate><div class="ph-in"><span>+91</span><input class="in" name="phone" inputmode="numeric" autocomplete="tel-national" placeholder="Mobile number" maxlength="12" required></div>
    <div class="err" id="authErr" role="alert"></div><button class="btn block">Send code on WhatsApp</button></form>`;
  const f = $('#otpForm', box); setTimeout(() => f.phone.focus(), 50);
  f.onsubmit = async e => {
    e.preventDefault(); const btn = $('button.btn', f); btn.disabled = true;
    try {
      const r = await api('/auth/otp/send', { phone: f.phone.value });
      box.innerHTML = `<form class="form" id="codeForm" novalidate><p class="mut" style="font-size:14px">We sent a 6-digit code to <b>${esc(r.phone)}</b> on WhatsApp.${r.devCode ? ` <span class="st">dev code ${r.devCode}</span>` : ''}</p>
        <input class="in otp" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" required>
        <div class="err" id="authErr" role="alert"></div><button class="btn block">Verify</button><button type="button" class="linkbtn" id="otpBack">Use a different number</button></form>`;
      const c = $('#codeForm', box); c.code.focus();
      $('#otpBack', box).onclick = () => otpForm(box, { link });
      c.code.oninput = () => { if (c.code.value.replace(/\D/g, '').length === 6) c.requestSubmit(); };
      c.onsubmit = async ev => {
        ev.preventDefault(); const b2 = $('button.btn', c); b2.disabled = true;
        try { const v = await api('/auth/otp/verify', { phone: r.phone, code: c.code.value, consent: consented() }); if (link) { closeAll(); toast('Mobile number verified ✓'); render(); } else afterAuth(v, v.created); }
        catch (er) { $('#authErr', c).textContent = er.message; b2.disabled = false; c.code.select(); }
      };
    } catch (er) { $('#authErr', f).textContent = er.message; btn.disabled = false; }
  };
}
function openAuth(then, tab = 'phone') {
  S.after = then === undefined ? S.after : then;
  $('#modalBox').innerHTML = `<button class="x" data-act="close" aria-label="Close">×</button><a class="logo" style="font-size:28px">f<span class="i">ı<svg class="spk"><use href="#spark"/></svg></span>glo</a>
  <p class="mut" style="margin:-4px 0 14px;font-size:14px">Sign in or create your account</p>
  <div class="tabs"><button class="${tab === 'phone' ? 'on' : ''}" data-act="atab" data-tab="phone">Mobile</button><button class="${tab === 'in' ? 'on' : ''}" data-act="atab" data-tab="in">Email</button><button class="${tab === 'up' ? 'on' : ''}" data-act="atab" data-tab="up">New account</button></div>
  <div id="authBody"></div>
  ${S.cfg.googleClientId ? '<div class="or"><span>or</span></div><div id="gBtn" class="gbtn"></div>' : ''}
  <label class="consent" style="margin-top:16px"><input type="checkbox" id="consentBox"> <span>I am 18 or older, I agree to FIGLO's <a href="/terms-and-conditions" target="_blank">Terms of Use</a> and I consent to the processing of my personal data as described in the <a href="/privacy-policy" target="_blank">Privacy Policy</a>. <span class="mut">(Needed to create an account.)</span></span></label>
  ${tab === 'up' ? '<label class="consent" style="margin-top:8px"><input type="checkbox" id="mktBox"> <span>Send me FIGLO Mag, launches and offers by email (optional)</span></label>' : ''}`;
  $('#modal').classList.add('on');
  const box = $('#authBody');
  if (tab === 'phone') otpForm(box);
  else {
    box.innerHTML = `<form class="form" id="authForm" data-mode="${tab}" novalidate>${tab === 'up' ? '<input class="in" name="name" placeholder="Full name" autocomplete="name" required>' : ''}
     <input class="in" type="email" name="email" placeholder="Email" autocomplete="email" required>
     <div class="pw"><input class="in" type="password" name="password" placeholder="Password" autocomplete="${tab === 'up' ? 'new-password' : 'current-password'}" required><button type="button" data-act="showpw">Show</button></div>
     ${tab === 'up' ? '<small class="mut">8+ characters with letters and a number. Use your college email to unlock CAMPUS15.</small>' : ''}
     <div class="err" id="authErr" role="alert"></div><button class="btn block">${tab === 'up' ? 'Create account' : 'Sign in'}</button></form>`;
    setTimeout(() => $('#authForm input').focus(), 50);
    $('#authForm').onsubmit = async e => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), btn = $('button.btn', e.target); btn.disabled = true;
      if (tab === 'up') { f.consent = consented(); f.marketing = !!($('#mktBox') && $('#mktBox').checked); if (!f.consent) { $('#authErr').textContent = 'Please tick the box below to agree to the Terms and Privacy Policy.'; btn.disabled = false; return; } }
      try { const r = await api(tab === 'up' ? '/auth/signup' : '/auth/login', f); afterAuth(r, tab === 'up'); if (tab === 'up') setTimeout(() => toast('Check your inbox to confirm your email'), 3400); }
      catch (er) { $('#authErr').textContent = er.message; btn.disabled = false; }
    };
  }
  googleButton($('#gBtn'));
}
function setUser() { $('#acctLbl').textContent = S.user ? ((S.user.name || '').split(' ')[0] || 'Account') : 'Sign in'; }
const confirmBox = (title, text) => window.confirm(title + '\n\n' + text);

/* ---------- actions (event delegation) ---------- */
const A = {
  search() { $('#search').classList.add('on'); $('#shade').classList.add('on'); setTimeout(() => $('#sq').focus(), 100); },
  account() { S.user ? nav('/account') : openAuth(); },
  'account-link'(el, e) { if (!S.user) { e.preventDefault(); openAuth('/account'); return true; } },
  auth(el) { openAuth(el.dataset.then); },
  atab(el) { openAuth(undefined, el.dataset.tab); },
  showpw(el) { const i = el.previousElementSibling; i.type = i.type === 'password' ? 'text' : 'password'; el.textContent = i.type === 'password' ? 'Show' : 'Hide'; },
  bag() { openBag(); }, close() { closeAll(); },
  menu() { document.body.classList.toggle('menu'); },
  go(el) { nav(el.dataset.href); },
  rail(el) { const r = $('#' + el.dataset.rail); r.scrollBy({ left: r.clientWidth * .8 * +el.dataset.dir, behavior: 'smooth' }); },
  quick(el) { const p = byId(el.dataset.id); if (!p.sizes) return add('product', p.id); const pop = el.parentElement.querySelector('.sizes-pop'); $$('.sizes-pop.on').forEach(x => x !== pop && x.classList.remove('on')); pop.classList.toggle('on'); },
  add(el) { el.closest('.sizes-pop') && el.closest('.sizes-pop').classList.remove('on'); add('product', el.dataset.id, el.dataset.size); },
  addsvc(el) { add('service', el.dataset.id); },
  size(el) { $$('#sizes button').forEach(b => b.classList.toggle('on', b === el)); S.pdp.size = el.dataset.size; const n = S.pdp.p.stock[el.dataset.size]; $('#stockNote') && ($('#stockNote').textContent = n > 0 && n <= 3 ? `Only ${n} left in ${el.dataset.size}` : ''); },
  addpdp(el) { const p = S.pdp.p; if (p.sizes && !S.pdp.size) { const z = $('#sizes'); if (el.dataset.sticky) window.scrollTo({ top: z.getBoundingClientRect().top + scrollY - 140, behavior: 'smooth' }); z.classList.remove('shake'); void z.offsetWidth; z.classList.add('shake'); toast(`Please choose a ${p.world === 'glow' ? 'shade' : 'size'}`); return; } add('product', p.id, S.pdp.size); },
  async wish(el) { if (!S.user) return openAuth(location.pathname + location.search); try { const r = await api('/wishlist', { id: +el.dataset.id }); S.user.wishlist = r.wishlist; const on = r.wishlist.includes(+el.dataset.id); $$(`[data-act="wish"][data-id="${el.dataset.id}"]`).forEach(b => b.classList.toggle('on', on)); toast(on ? 'Saved to your wishlist' : 'Removed from wishlist', on ? ['View', '/account?tab=wishlist'] : null); } catch (e) { toast(e.message); } },
  async follow(el) { if (!S.user) return openAuth(location.pathname); const r = await api('/follow', { name: el.dataset.name }); S.user.follows = r.follows; const on = r.follows.includes(el.dataset.name); toast(on ? `Following ${el.dataset.name}` : `Unfollowed ${el.dataset.name}`); if (location.pathname === '/account') render(); else { el.textContent = on ? 'Following' : 'Follow'; el.classList.toggle('outline', !on); } },
  async qty(el) { S.cart = await api('/cart', { type: el.dataset.type, id: +el.dataset.id, size: el.dataset.size || null, delta: +el.dataset.d }); renderBag(); },
  async code(el) { try { S.cart = await api('/cart/coupon', { code: el.dataset.code }); renderBag(); } catch (e) { toast(e.message); } },
  async nocoupon() { S.cart = await api('/cart/coupon', { code: '' }); renderBag(); },
  spot(el) {
    const p = byId(el.dataset.p); if (!p) return; $$('.spot-card').forEach(x => x.remove()); const box = el.parentElement, x = parseFloat(el.style.left), y = parseFloat(el.style.top);
    box.insertAdjacentHTML('beforeend', `<div class="spot-card" style="left:${Math.min(x, 45)}%;top:${Math.min(y + 4, 62)}%"><button class="x" data-act="unspot" aria-label="Close">×</button><img src="${p.imgs[0]}" alt=""><div><small class="mut">${esc(p.brand)}</small><div style="font-weight:500;line-height:1.3">${esc(p.name)}</div><div>${inr(p.price)}</div><a class="link" href="/p/${p.slug}" style="display:inline-block;margin-top:6px">Shop</a></div></div>`);
  },
  unspot(el) { el.parentElement.remove(); },
  tone(el) {
    $$('.tone').forEach(t => t.classList.toggle('on', t === el)); const tone = el.dataset.tone, ps = S.products.filter(p => p.world === 'glow');
    const pick = [ps.find(p => p.cat === 'Face'), ps.find(p => p.slug === (tone === 'Light' ? 'lust-gloss-kit' : tone === 'Deep' ? 'lip-duo-divine-rose' : 'gloss-duo')), ps.find(p => p.cat === 'Eyes'), ps.find(p => p.cat === 'Skin')].filter(Boolean);
    $('#rec').innerHTML = `<p style="color:var(--gold2);font-size:14px">Your ${tone} edit · foundation band: <b>${tone}</b></p>` + pick.map(p => `<a href="/p/${p.slug}"><img src="${p.imgs[0]}" alt=""><span><b style="font-weight:500">${esc(p.name)}</b><br><small style="color:#c9b3b9">${esc(p.cat)}</small></span><span>${inr(p.price)}</span></a>`).join('');
  },
  issue(el, e) { if (location.pathname === '/mag') { e.preventDefault(); const t = $('#issue-' + el.dataset.id); t && t.scrollIntoView({ behavior: 'smooth' }); return true; } },
  zoom(el) { $('#modalBox').innerHTML = `<button class="x" data-act="close">×</button><img src="${el.dataset.src}" alt="" style="width:100%;max-height:80vh;object-fit:contain">`; $('#modalBox').style.width = 'min(900px,100%)'; $('#modal').classList.add('on'); },
  gy(el) { S.gyms && S.gyms.pick(+el.dataset.i); },
  rvtag(el) { S.rv.tag = S.rv.tag === el.dataset.tag ? '' : el.dataset.tag; S.rv.page = 1; loadReviews(); },
  rvmore() { S.rv.page++; loadReviews(); },
  async vote(el) { try { await api(`/reviews/${el.dataset.id}/vote`, { dir: el.dataset.dir }); loadReviews(); } catch (e) { toast(e.message); } },
  report() { toast('Thanks. Our team will review this.'); },
  writerv() {
    if (!S.user) return openAuth(location.pathname + '#reviews'); const tags = S.content.tags;
    $('#modalBox').style.width = ''; $('#modalBox').innerHTML = `<button class="x" data-act="close">×</button><h3 class="h3">Write a review</h3><p class="mut" style="font-size:13px;margin:6px 0 18px">${esc(S.pdp.p.name)}</p>
    <form class="form" id="rvForm"><div class="starpick" id="sp">${[1, 2, 3, 4, 5].map(i => `<button type="button" data-act="star" data-v="${i}" aria-label="${i} stars">★</button>`).join('')}</div>
    <input class="in" name="title" placeholder="Headline" maxlength="80"><textarea class="in" name="body" placeholder="What did you like or dislike?" required></textarea>
    ${S.pdp.p.sizes && S.pdp.p.world === 'fit' ? `<label class="field">How does it fit?<input type="range" name="fit" min="0" max="1" step=".25" value=".5" style="accent-color:var(--ink)"><span style="display:flex;justify-content:space-between"><span>Runs small</span><span>True to size</span><span>Runs large</span></span></label>` : ''}
    <div class="chips" style="display:flex;flex-wrap:wrap;gap:6px">${tags.map(t => `<label class="chip" style="display:inline-flex;align-items:center;gap:6px;height:34px"><input type="checkbox" name="tags" value="${t}"> ${t}</label>`).join('')}</div>
    <div class="err" id="rvErr"></div><button class="btn block">Submit review</button></form>`;
    $('#modal').classList.add('on'); S.star = 0;
    $('#rvForm').onsubmit = async e => { e.preventDefault(); const fd = new FormData(e.target); try { await api(`/products/${S.pdp.p.id}/reviews`, { rating: S.star, title: fd.get('title'), body: fd.get('body'), fit: +(fd.get('fit') || .5), tags: fd.getAll('tags') }); closeAll(); toast('Thanks! Your review is live.'); S.rv.sort = 'new'; S.rv.page = 1; loadReviews(); } catch (er) { $('#rvErr').textContent = er.message; } };
  },
  star(el) { S.star = +el.dataset.v; $$('#sp button').forEach((b, i) => b.classList.toggle('on', i < S.star)); },
  async paynow(el) {
    el.disabled = true;
    try { const r = await api(`/orders/${encodeURIComponent(S.order.number)}/pay`, {}); await openRazorpay(r, { onPaid: n => nav('/o/' + encodeURIComponent(n) + '?new=1', true), onFail: m => { $('#payErr').textContent = m; el.disabled = false; }, onClose: () => { el.disabled = false; } }); }
    catch (er) { $('#payErr').textContent = er.message; el.disabled = false; }
  },
  async cancelorder(el) {
    if (!confirmBox('Cancel this order?', 'Any payment will be refunded in full to your original payment method.')) return;
    el.disabled = true;
    try { await api(`/orders/${encodeURIComponent(S.order.number)}/cancel`, {}); toast('Order cancelled. Refund initiated if you paid.'); render(); } catch (er) { toast(er.message); el.disabled = false; }
  },
  startreturn() { returnForm(); },
  dprequest() { ticketForm($('#dpBox'), ['DATA_ACCESS', 'DATA_CORRECTION', 'DATA_ERASURE', 'CONSENT_WITHDRAWAL', 'NOMINATION', 'GRIEVANCE']); },
  closereturn() { $('#retBox').innerHTML = ''; },
  async cancelreturn(el) { try { await api(`/returns/${encodeURIComponent(el.dataset.n)}/cancel`, {}); toast('Return cancelled'); render(); } catch (er) { toast(er.message); } },
  async resendverify() { try { await api('/auth/verify-email/send', {}); toast('Confirmation link sent — check your inbox'); } catch (er) { toast(er.message); } },
  linkphone() { $('#modalBox').innerHTML = '<button class="x" data-act="close" aria-label="Close">×</button><h3 class="h3" style="margin-bottom:14px">Verify your mobile</h3><div id="authBody"></div>'; $('#modal').classList.add('on'); otpForm($('#authBody'), { link: true }); },
  async logout() { await api('/auth/logout', {}); S.user = null; setUser(); await loadCart(); nav('/'); toast('You are signed out'); },
  async logoutall() { await api('/auth/logout-all', {}); S.user = null; setUser(); await loadCart(); nav('/'); toast('Signed out on all devices'); },
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'), inner = e.target.closest('a[href]');
  if (el && A[el.dataset.act] && !(inner && inner !== el && el.contains(inner))) {
    const handled = A[el.dataset.act](el, e);
    if (el.tagName !== 'A' || el.dataset.act === 'go') { if (el.type !== 'radio') e.preventDefault(); return; }
    if (handled || e.defaultPrevented) return;
  }
  if (!e.target.closest('.sizes-pop,.qa')) $$('.sizes-pop.on').forEach(x => x.classList.remove('on'));
  const a = e.target.closest('a[href]'); if (!a || e.defaultPrevented) return;
  const h = a.getAttribute('href'); if (a.target || e.metaKey || e.ctrlKey || e.shiftKey || !h.startsWith('/')) { if (h.startsWith('#')) { e.preventDefault(); const t = $(h); t && t.scrollIntoView({ behavior: 'smooth' }); } return; }
  e.preventDefault(); closeAll(); nav(h);
});
document.addEventListener('change', e => {
  const k = e.target.dataset.change; if (!k) return; const v = e.target.value;
  if (k === 'sort') { const q = new URLSearchParams(location.search); v ? q.set('sort', v) : q.delete('sort'); nav('/shop?' + q, true); }
  if (k === 'rvsort') { S.rv.sort = v; S.rv.page = 1; loadReviews(); }
  if (k === 'rvrating') { S.rv.rating = v; S.rv.page = 1; loadReviews(); }
});
let inT; document.addEventListener('input', e => { if (e.target.dataset.input === 'rvq') { clearTimeout(inT); inT = setTimeout(() => { S.rv.q = e.target.value; S.rv.page = 1; loadReviews().then(() => { const i = $('[data-input="rvq"]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); } });
document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.dataset.form) { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); if (f.dataset.ref && !d.ref) d.ref = f.dataset.ref; try { const r = await api('/forms/' + f.dataset.form, d); f.reset(); toast(r.dup ? 'You are already on the list ✓' : { newsletter: 'Welcome to the FIGLO letter ✓', club: `You're on the ${d.ref} waitlist ✓`, partner: 'Thanks. We\'ll reply within two working days ✓', campus: 'Registered! Our campus team will reach out ✓', pageant: 'A pageant coach will call you soon ✓' }[f.dataset.form]); } catch (er) { toast(er.message); } }
  if (f.hasAttribute('data-me')) { e.preventDefault(); const d = Object.fromEntries(new FormData(f)); d.whatsappOptIn = !!d.whatsappOptIn; d.marketingOptIn = !!d.marketingOptIn; if (!d.email) delete d.email; try { const r = await api('/me', d); S.user = r.user; setUser(); toast('Profile saved ✓'); render(); } catch (er) { toast(er.message); } }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
$('#sq').addEventListener('input', async e => {
  const t = e.target.value.trim().toLowerCase(), ps = await products(); if (!t) { $('#sres').innerHTML = ''; return; }
  const r = ps.filter(p => (p.name + ' ' + p.brand + ' ' + p.cat + ' ' + p.color).toLowerCase().includes(t)).slice(0, 6);
  $('#sres').innerHTML = r.length ? r.map(p => `<a href="/p/${p.slug}"><img src="${p.imgs[0]}" alt="" style="${p.world === 'glow' ? 'object-fit:contain;padding:8%;background:#f6eef0' : ''}">${esc(p.name)}<br><span class="mut">${inr(p.price)}</span></a>`).join('') : '<p class="mut">No matches. Try "sneaker", "gloss" or "set".</p>';
});

/* ---------- router ---------- */
const ROUTES = [[/^\/$/, vHome], [/^\/shop$/, vShop], [/^\/p\/([\w-]+)$/, vPdp], [/^\/look$/, vLook], [/^\/glow$/, vGlow], [/^\/gyms$/, vGyms], [/^\/mag$/, vMag], [/^\/studio$/, vStudio], [/^\/club$/, vClub], [/^\/campus$/, vCampus], [/^\/partners$/, vPartners], [/^\/about$/, vAbout], [/^\/help$/, vHelp], [/^\/account$/, vAccount], [/^\/checkout$/, vCheckout], [/^\/(?:o|account\/orders)\/([\w-]+)$/, vOrder], [/^\/track(?:\/([\w-]+))?$/, vTrack], [/^\/(privacy-policy|terms-and-conditions|return-refund-policy|shipping-policy|grievance-redressal|contact)$/, vLegal]];
const TITLES = { '/': 'FIGLO — Train. Then glow.', '/shop': 'Shop | FIGLO', '/look': 'Shop the look | FIGLO', '/glow': 'FIGLO Glow', '/gyms': 'Gym locator | FIGLO', '/mag': 'FIGLO Mag', '/studio': 'Studio: trainers, pageant prep & glam | FIGLO', '/club': 'FIGLO Club', '/campus': 'FIGLO Campus', '/partners': 'Work with FIGLO', '/about': 'About FIGLO', '/help': 'Help | FIGLO', '/account': 'My account | FIGLO', '/checkout': 'Checkout | FIGLO', '/track': 'Track your order | FIGLO', '/privacy-policy': 'Privacy Policy | FIGLO', '/terms-and-conditions': 'Terms of Use | FIGLO', '/return-refund-policy': 'Return, Refund & Cancellation Policy | FIGLO', '/shipping-policy': 'Shipping & Delivery Policy | FIGLO', '/grievance-redressal': 'Grievance Redressal | FIGLO', '/contact': 'Contact | FIGLO' };
let cleanups = [];
function nav(href, replace) { history[replace ? 'replaceState' : 'pushState']({}, '', href); render(); }
async function render() {
  cleanups.forEach(f => f()); cleanups = []; $$('.sticky').forEach(s => s.remove()); $('#modalBox').style.width = '';
  const path = location.pathname.replace(/\/+$/, '') || '/', q = new URLSearchParams(location.search);
  const r = ROUTES.find(([re]) => re.test(path)); document.title = TITLES[path] || 'FIGLO';
  $$('.nav a.top').forEach(a => a.classList.toggle('on', path === new URL(a.href).pathname && path !== '/' || (a.dataset.nav === 'fit' && q.get('world') === 'fit')));
  app.classList.remove('view'); void app.offsetWidth; app.classList.add('view');
  try { if (!r) { app.innerHTML = `<div class="wrap empty" style="padding:140px 0"><h1 class="h2">Page not found</h1><a class="btn" style="margin-top:20px" href="/">Back to FIGLO</a></div>`; } else await r[1](...(r[0].exec(path).slice(1)), q); }
  catch (e) { console.error(e); app.innerHTML = `<div class="wrap empty" style="padding:140px 0"><h1 class="h2">${e.status === 404 ? 'We couldn\'t find that' : 'Something went wrong'}</h1><p style="margin:10px 0 20px">${esc(e.message)}</p><a class="btn" href="/">Back to FIGLO</a></div>`; }
  if (location.hash) { const t = $(location.hash); if (t) setTimeout(() => t.scrollIntoView({ behavior: 'smooth' }), 80); else scrollTo(0, 0); } else scrollTo(0, 0);
  reveal();
  if (S.cfg.founderPhoto) $$('.founder .mono').forEach(m => m.insertAdjacentHTML('beforeend', '<img src="/img/founder.webp" alt="Khushboo Kumari, Founder & CEO" loading="lazy">'));
}
addEventListener('popstate', render);

/* ---------- motion ---------- */
let io; function reveal() {
  if (RM || !('IntersectionObserver' in window)) { $$('.rvl').forEach(e => e.classList.add('shown')); return; }
  io = io || new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('shown'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
  $$('.rvl:not(.shown)').forEach((e, i) => { e.style.transitionDelay = (i % 4) * 70 + 'ms'; io.observe(e); });
}
function rotators() {
  $$('.rot').forEach(el => { const w = el.dataset.rot.split('|'); el.innerHTML = w.map((x, i) => `<span class="${i ? '' : 'on'}">${x}</span>`).join(''); if (RM) return; let i = 0;
    const t = setInterval(() => { const s = $$('span', el); if (!s.length) return clearInterval(t); s[i].classList.replace('on', 'out'); const prev = s[i]; setTimeout(() => prev.classList.remove('out'), 700); i = (i + 1) % s.length; s[i].classList.add('on'); }, 2600 + (el.closest('.serif') ? 400 : 0));
    cleanups.push(() => clearInterval(t)); });
}
addEventListener('scroll', () => $('#hd').classList.toggle('scrolled', scrollY > 10), { passive: true });

/* ---------- boot ---------- */
$$('link[data-font]').forEach(l => { l.media = 'all'; });
(async () => {
  try { S.cfg = await api('/config'); } catch {}
  try { const me = await api('/me'); S.user = me.user || null; } catch {}
  if (S.cfg.legal && typeof LEGAL_FOOTER === 'function') $('#legalFoot').innerHTML = LEGAL_FOOTER(S.cfg.legal) + '<span class="ship-note">Ships across India 🇮🇳 · Prices in INR, inclusive of GST</span>';
  setUser(); loadCart().catch(() => {}); content().catch(() => {});
  render();
})();
