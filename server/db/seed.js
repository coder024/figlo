// Seeds brands, catalogue, stock, coupons and sample reviews from server/data.js.
// Insert-only: anything you change later in the admin panel (price, stock, active flag) is never overwritten.
'use strict';
const D = require('../data');
const config = require('../config');
const { tx, pool } = require('./index');
const log = require('../lib/log');

const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const WEIGHT = { Shoes: 900, Outerwear: 700, Sets: 500, Bottoms: 350, Tops: 250, Eyes: 250, Face: 200, Skin: 250, Lips: 120 };

async function seed() {
  return tx(async t => {
    const brands = new Map();
    const brandDefs = [...new Map(D.products.map(p => [p.brand, p.world])).entries()].map(([name, world]) => ({ name, world }));
    brandDefs.push({ name: 'FIGLO', world: 'figlo' });
    for (const b of brandDefs) {
      await t.q(`INSERT INTO brands (name, slug, world, pickup_location) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO NOTHING`,
        [b.name, slugify(b.name), b.world, config.shiprocket.defaultPickup]);
      brands.set(b.name, (await t.one('SELECT id FROM brands WHERE name=$1', [b.name])).id);
    }

    const catalogue = [
      ...D.products.map(p => ({
        id: p.id, slug: p.slug, kind: 'product', world: p.world, brand: p.brand, name: p.name, category: p.cat, color: p.color, hex: p.hex,
        price: p.price, tag: p.tag || null, fabric: p.fabric || null, imgs: p.imgs, description: p.desc || '', feel: p.feel || [], fit: p.fit || null,
        sizes: p.sizes, returnable: p.world === 'fit', weight: WEIGHT[p.cat] || 400, track: true, meta: {},
      })),
      ...D.services.map(s => ({
        id: s.id, slug: 'svc-' + s.id + '-' + slugify(s.name), kind: 'service', world: ['glam', 'pageant'].includes(s.kind) ? 'glow' : 'fit', brand: 'FIGLO',
        name: s.name, category: s.kind, price: s.price, imgs: [], description: s.desc || '', feel: [], sizes: null, returnable: false, weight: 1, track: false, meta: { kind: s.kind },
      })),
      ...D.events.map(e => ({
        id: e.id, slug: 'evt-' + e.id + '-' + slugify(e.name), kind: 'event', world: 'fit', brand: 'FIGLO', name: e.name, category: e.kind,
        price: e.price, imgs: [], description: '', feel: [], sizes: null, returnable: false, weight: 1, track: false, meta: { city: e.city, date: e.date },
      })),
    ];

    let created = 0;
    for (const p of catalogue) {
      const ins = await t.q(
        `INSERT INTO products (id, slug, kind, world, brand_id, name, category, color, hex, price_paise, tag, fabric, imgs, description, feel, fit, meta, returnable)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (id) DO NOTHING`,
        [p.id, p.slug, p.kind, p.world, brands.get(p.brand), p.name, p.category || '', p.color || null, p.hex || null, Math.round(p.price * 100),
          p.tag || null, p.fabric || null, JSON.stringify(p.imgs), p.description, JSON.stringify(p.feel), p.fit || null, JSON.stringify(p.meta), p.returnable]);
      created += ins.rowCount;
      const sizes = p.sizes && p.sizes.length ? p.sizes : [null];
      for (const [i, size] of sizes.entries()) {
        const sku = `FG-${p.id}${size ? '-' + size.replace(/\s+/g, '') : ''}`;
        const v = await t.one(
          `INSERT INTO variants (product_id, sku, size, weight_grams, track_inventory, sort) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (sku) DO NOTHING RETURNING id`, [p.id, sku, size, p.weight, p.track, i]);
        if (v) {
          const stock = p.track ? config.commerce.seedStock : 0;
          await t.q('INSERT INTO inventory (variant_id, on_hand) VALUES ($1,$2)', [v.id, stock]);
          if (stock) await t.q(`INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, actor) VALUES ($1,$2,'SEED','seed')`, [v.id, stock]);
        }
      }
    }

    for (const [code, c] of Object.entries(D.coupons)) {
      await t.q(`INSERT INTO coupons (code, type, value, min_paise, world, student, label) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (code) DO NOTHING`,
        [code, c.type, c.value || 0, Math.round((c.min || 0) * 100), c.world || null, !!c.student, c.label]);
    }

    for (const r of D.reviews) {
      await t.q(`INSERT INTO reviews (id, product_id, name, rating, title, body, tags, fit, sample, up, down, created_at, verified)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9,$10,$11,FALSE) ON CONFLICT (id) DO NOTHING`,
        ['s' + r.id, r.pid, r.name, r.rating, r.title, r.body, JSON.stringify(r.tags), r.fit, r.up, r.down, r.at]);
    }
    if (created) log.info('seed_created_products', { created });
    return created;
  });
}

module.exports = { seed };

if (require.main === module) {
  const { migrate } = require('./migrate');
  migrate().then(seed).then(() => pool.end()).catch(err => { log.error('seed_failed', { err }); process.exit(1); });
}
