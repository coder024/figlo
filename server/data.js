// FIGLO catalogue & content seed.
// Prices are illustrative. Items flagged `sample:true` are demo content and must be
// replaced with real data before launch (see README → "Before you go live").
const F = n => `/img/fit/f${String(n).padStart(2, '0')}.webp`;
const G = n => `/img/glam/g${n}.webp`;

const SIZES = ['XS', 'S', 'M', 'L', 'XL'];
const SHOE = ['UK 4', 'UK 5', 'UK 6', 'UK 7', 'UK 8', 'UK 9', 'UK 10'];

const products = [
  // ---------- FIT (Alo) ----------
  { id: 1, slug: 'aspire-tank', world: 'fit', brand: 'Alo', name: 'Aspire Tank', color: 'White', hex: '#f4f2ee', price: 9600, cat: 'Tops', tag: 'New', sizes: SIZES, fabric: 'sculpt',
    imgs: [F(15), F(16), F(17), F(18)], desc: 'A cropped, ribbed racerback that holds its shape from reformer class to brunch.', feel: ['Sleek feel', 'Smoothing fit', 'Sweat-wicking'], fit: 'Cropped, fitted' },
  { id: 2, slug: 'street-essential-tee', world: 'fit', brand: 'Alo', name: 'Street Essential Tee', color: 'Black', hex: '#111', price: 9600, cat: 'Tops', tag: 'Bestseller', sizes: SIZES, fabric: 'essential',
    imgs: [F(10), F(11), F(12)], desc: 'Soft cotton blend, relaxed shoulders, lightweight hand — the layer you reach for without thinking twice.', feel: ['Soft cottony feel', 'Easy fit', 'Light & breathable'], fit: 'Boxy, relaxed' },
  { id: 3, slug: 'performance-runner', world: 'fit', brand: 'Alo', name: 'Performance Runner', color: 'White', hex: '#fff', price: 17500, cat: 'Shoes', tag: 'New', sizes: SHOE, fabric: null,
    imgs: [F(1), F(2), F(3), F(0)], desc: 'Cushioned, breathable knit runner with a sculpted outsole built for daily miles.', feel: ['Cushioned', 'Breathable knit', 'Grippy outsole'], fit: 'True to size' },
  { id: 4, slug: 'court-sneaker', world: 'fit', brand: 'Alo', name: 'Court Sneaker', color: 'White / Grey', hex: '#bbb', price: 15900, cat: 'Shoes', tag: '', sizes: SHOE, fabric: null,
    imgs: [F(5), F(4)], desc: 'Clean leather court silhouette that goes from studio to street.', feel: ['Structured', 'Padded collar', 'Everyday wear'], fit: 'True to size' },
  { id: 5, slug: 'trail-sneaker', world: 'fit', brand: 'Alo', name: 'Trail Sneaker', color: 'Sand', hex: '#cdb89b', price: 18900, cat: 'Shoes', tag: 'New', sizes: SHOE, fabric: null,
    imgs: [F(8), F(9)], desc: 'Rugged lugs and a toggle-lace system for weekend trails and rocky coastlines.', feel: ['Rugged grip', 'Quick-lace', 'Supportive'], fit: 'Runs slightly large' },
  { id: 6, slug: 'fitted-zip-jacket', world: 'fit', brand: 'Alo', name: 'Fitted Zip Jacket', color: 'Ivory', hex: '#efe9df', price: 14200, cat: 'Outerwear', tag: 'Bestseller', sizes: SIZES, fabric: 'sculpt',
    imgs: [F(21), F(22), F(23), F(24), F(19), F(20), F(25), F(26)], desc: 'Contoured seams, thumbholes and a sculpting knit that moves with you.', feel: ['Buttery soft', '4-way stretch', 'Sculpting'], fit: 'Slim, contoured' },
  { id: 7, slug: 'bra-short-set', world: 'fit', brand: 'Alo', name: 'Bra & Short Set', color: 'Black', hex: '#111', price: 11800, cat: 'Sets', tag: '', sizes: SIZES, fabric: 'airlift',
    imgs: [F(6), F(7)], desc: 'Minimal scoop bra and a high-rise short in a second-skin performance fabric.', feel: ['Second-skin', 'Squat-proof', 'Quick-dry'], fit: 'Compressive' },
  { id: 8, slug: 'fleece-sweatpant', world: 'fit', brand: 'Alo', name: 'Fleece Sweatpant', color: 'Forest', hex: '#1f4a45', price: 12400, cat: 'Bottoms', tag: 'New', sizes: SIZES, fabric: 'fleece',
    imgs: [F(28), F(29), F(31), F(30)], desc: 'Ultra-soft brushed fleece with a drawcord waist and patch logo. Recovery-day uniform.', feel: ['Ultra-soft fleece', 'Cozy fit', 'Warm'], fit: 'Relaxed, cuffed' },
  { id: 9, slug: 'lounge-jogger', world: 'fit', brand: 'Alo', name: 'Lounge Jogger', color: 'Black', hex: '#111', price: 11000, cat: 'Bottoms', tag: '', sizes: SIZES, fabric: 'heather',
    imgs: [F(13)], desc: 'Interior drawcord, relaxed leg, cozy French terry.', feel: ['French terry', 'Relaxed', 'Soft'], fit: 'Relaxed' },
  { id: 10, slug: 'training-set-lavender', world: 'fit', brand: 'Alo', name: 'Training Set', color: 'Lavender', hex: '#b9a3c6', price: 13600, cat: 'Sets', tag: '', sizes: SIZES, fabric: 'sculpt',
    imgs: [F(32)], desc: 'Cropped half-zip and high-rise legging for cold-morning runs.', feel: ['Brushed inside', '4-way stretch', 'Warm'], fit: 'Fitted' },
  { id: 11, slug: 'sculpt-bra', world: 'fit', brand: 'Alo', name: 'Sculpt Bra', color: 'Black', hex: '#111', price: 6900, cat: 'Tops', tag: '', sizes: SIZES, fabric: 'airlift',
    imgs: [F(33), F(27)], desc: 'A supportive triangle bra with logo detail. Medium support.', feel: ['Supportive', 'Smoothing', 'Sweat-wicking'], fit: 'True to size' },
  // ---------- GLOW (Pat McGrath Labs) ----------
  { id: 21, slug: 'mothership-xii-palette', world: 'glow', brand: 'Pat McGrath Labs', name: 'Mothership XII Eyeshadow Palette', color: '10 shades', hex: '#7c5cff', price: 14500, cat: 'Eyes', tag: 'New launch', sizes: null,
    imgs: [G(5)], desc: 'Ten couture eyeshadows — mattes, metallics and duochromes — in collectible packaging.', feel: ['Buildable', 'Duochrome', 'Long-wear'], fit: null },
  { id: 22, slug: 'skin-fetish-foundation', world: 'glow', brand: 'Pat McGrath Labs', name: 'Skin Fetish Sublime Perfection Foundation', color: '36 shades', hex: '#e9cfb3', price: 6200, cat: 'Face', tag: 'Bestseller', sizes: ['Light', 'Medium', 'Tan', 'Deep'],
    imgs: [G(0)], desc: 'Second-skin, medium-buildable coverage with a soft, luminous finish.', feel: ['Luminous', 'Buildable', 'Sweat-resistant'], fit: null },
  { id: 23, slug: 'divine-skin-essence', world: 'glow', brand: 'Pat McGrath Labs', name: 'Divine Skin: Rose 001 Essence', color: '100 ml', hex: '#f6c6d4', price: 6900, cat: 'Skin', tag: '', sizes: null,
    imgs: [G(1)], desc: 'A hydrating rose essence — the post-workout reset before makeup.', feel: ['Hydrating', 'Calming', 'Prep step'], fit: null },
  { id: 24, slug: 'lip-duo-divine-rose', world: 'glow', brand: 'Pat McGrath Labs', name: 'Lip Duo — Divine Rose', color: 'Divine Rose', hex: '#c27b7f', price: 4400, cat: 'Lips', tag: '', sizes: null,
    imgs: [G(3)], desc: 'Matching liner and lipstick, shown here on light, medium and deep skin tones.', feel: ['Satin finish', 'Precise liner', 'Comfort wear'], fit: null },
  { id: 25, slug: 'gloss-duo', world: 'glow', brand: 'Pat McGrath Labs', name: 'Holiday Gloss Duo', color: 'Duo', hex: '#e8c28a', price: 4800, cat: 'Lips', tag: 'Limited', sizes: null,
    imgs: [G(2)], desc: 'Two high-shine glosses in a gilded holiday pouch.', feel: ['High shine', 'Non-sticky', 'Giftable'], fit: null },
  { id: 26, slug: 'lust-gloss-kit', world: 'glow', brand: 'Pat McGrath Labs', name: 'Heavenly Gloss Kit', color: '4 glosses', hex: '#f1a7b8', price: 7800, cat: 'Lips', tag: '', sizes: null,
    imgs: [G(4)], desc: 'Four sheer-to-glossy shades from nude to gold-flecked.', feel: ['Glassy', 'Sheer-to-medium', 'Cushiony'], fit: null },
  { id: 27, slug: 'divine-skin-ritual-kit', world: 'glow', brand: 'Pat McGrath Labs', name: 'Divine Skin Ritual Kit', color: 'Kit', hex: '#f3d9e0', price: 9900, cat: 'Skin', tag: 'Gift set', sizes: null,
    imgs: [G(6)], desc: 'Essence, serum and cream — the full prep ritual in one set.', feel: ['Glow prep', 'Travel-size', 'Gift-ready'], fit: null },
];

// Fabric comparison (Alo-style "Compare fabrics")
const fabrics = [
  { key: 'essential', name: 'Essential', look: 'Soft and naturally worn-in', feel: ['Soft cottony feel', 'Easy fit', 'Light & breathable'], fit: 'Boxy, relaxed' },
  { key: 'sculpt', name: 'Sculpt', look: 'Smooth and sleek', feel: ['Buttery soft', '4-way stretch', 'Sweat-wicking'], fit: 'Slim, contoured' },
  { key: 'fleece', name: 'Fleece', look: 'Brushed and cozy', feel: ['Ultra-soft', 'Cozy fit', 'Warm'], fit: 'Relaxed, cuffed' },
  { key: 'airlift', name: 'Airlift', look: 'Performance-ready', feel: ['Second-skin', 'Smoothing fit', 'Quick-dry'], fit: 'Compressive' },
  { key: 'heather', name: 'Heather', look: 'Classic and casual', feel: ['French terry', 'Relaxed', 'Breathable'], fit: 'Easy, straight' },
];

// Shop the look — hotspots are % positions on the image
const looks = [
  { id: 1, img: F(16), handle: 'Studio to street', spots: [{ x: 50, y: 34, p: 1 }] },
  { id: 2, img: F(7), handle: 'Shoreline session', spots: [{ x: 52, y: 38, p: 7 }, { x: 47, y: 56, p: 7 }] },
  { id: 3, img: F(30), handle: 'Recovery Sunday', spots: [{ x: 47, y: 70, p: 8 }] },
  { id: 4, img: F(0), handle: 'Off-duty', spots: [{ x: 40, y: 82, p: 3 }] },
  { id: 5, img: F(9), handle: 'Coastal trail', spots: [{ x: 55, y: 85, p: 5 }] },
  { id: 6, img: F(24), handle: 'Ivory edit', spots: [{ x: 52, y: 40, p: 6 }] },
  { id: 7, img: F(12), handle: 'Weekend uniform', spots: [{ x: 50, y: 42, p: 2 }] },
  { id: 8, img: F(32), handle: 'Cold-morning run', spots: [{ x: 50, y: 40, p: 10 }] },
];

// Sample reviews (demo only — marked sample:true and labelled on the site)
const TAGS = ['Fit', 'Comfort', 'Material', 'Quality', 'Softness', 'Size', 'Durability', 'Color'];
const RV = [
  ['Ananya', 5, 'Love it!', 'Great quality, very soft and the colour is beautiful.', ['Quality', 'Softness', 'Color'], .5, '5\'4"', 'Athletic'],
  ['Rohan', 5, 'My go-to', 'Wore it to the gym and out after — still looked sharp.', ['Comfort', 'Quality'], .55, '5\'11"', 'Average'],
  ['Meera', 4, 'Runs a touch small', 'Gorgeous fabric, size up if you are between sizes.', ['Fit', 'Size', 'Material'], .25, '5\'6"', 'Curvy'],
  ['Kabir', 4, 'Comfortable', 'Super comfortable for long days. Washes well.', ['Comfort', 'Durability'], .5, '6\'0"', 'Athletic'],
  ['Ishita', 5, 'Worth it', 'Holds shape after many washes. Premium feel.', ['Durability', 'Quality', 'Material'], .5, '5\'3"', 'Petite'],
  ['Aarav', 3, 'Good, not great', 'Nice material but the fit was looser than expected.', ['Fit', 'Material'], .8, '5\'9"', 'Slim'],
];
const reviews = [];
products.forEach(p => RV.forEach((r, i) => { if ((p.id + i) % 5 === 4) return;
  reviews.push({ id: reviews.length + 1, pid: p.id, sample: true, name: r[0], rating: r[1], title: r[2], body: r[3], tags: r[4], fit: r[5], height: r[6], body_type: r[7], up: (p.id * 3 + i) % 9, down: i % 2, at: `2026-${String(1 + ((p.id + i) % 11)).padStart(2, '0')}-1${i}` }); }));

// Coupons — validated server-side
const coupons = {
  FIGLO10: { type: 'pct', value: 10, min: 0, label: '10% off your order' },
  FITGLOW500: { type: 'flat', value: 500, min: 5000, label: '₹500 off orders over ₹5,000' },
  GLOWUP15: { type: 'pct', value: 15, min: 0, world: 'glow', label: '15% off Glow items' },
  CAMPUS15: { type: 'pct', value: 15, min: 0, student: true, label: '15% off for students (college email required)' },
  FREESHIP: { type: 'ship', value: 0, min: 0, label: 'Free shipping' },
};
const SHIPPING = { free_over: 4999, fee: 149 };

// Services (bookable, added to bag like products)
const services = [
  { id: 101, kind: 'trainer', name: '1:1 Strength Session (60 min)', price: 2500 },
  { id: 102, kind: 'trainer', name: '4-week Transformation Plan', price: 14999 },
  { id: 103, kind: 'pageant', name: 'Crown Ready — 90-day Pageant Prep', price: 59999 },
  { id: 104, kind: 'pageant', name: 'Runway Walk & Posture (4 sessions)', price: 9999 },
  { id: 105, kind: 'glam', name: 'Event Glam — Makeup & Hair at home', price: 6999 },
  { id: 106, kind: 'glam', name: 'Bridal Trial Session', price: 4999 },
];

const trainers = [ // sample profiles — replace with real, consented trainers
  { id: 1, sample: true, name: 'Aisha R.', city: 'Mumbai', spec: 'Strength & conditioning', yrs: 9, rating: 4.9, q: 'female personal trainer gym' },
  { id: 2, sample: true, name: 'Vikram S.', city: 'Bengaluru', spec: 'Hypertrophy & physique', yrs: 12, rating: 4.8, q: 'male personal trainer weights' },
  { id: 3, sample: true, name: 'Naina K.', city: 'Delhi NCR', spec: 'Pilates & mobility', yrs: 7, rating: 4.9, q: 'pilates instructor studio' },
  { id: 4, sample: true, name: 'Dev M.', city: 'Hyderabad', spec: 'Run coaching', yrs: 10, rating: 4.7, q: 'running coach track' },
];

const mags = [ // FIGLO's own issues (covers built from our imagery)
  { id: 1, title: 'The Strength Issue', kicker: 'Lift. Recover. Repeat.', img: F(24), lines: ['12 moves for a stronger back', 'Recovery rituals that work', 'The ivory edit'] },
  { id: 2, title: 'The Glow Issue', kicker: 'Post-workout, pre-everything', img: G(5), lines: ['Sweat-proof makeup, tested', 'Shade-matching made simple', 'Holiday gloss guide'] },
  { id: 3, title: 'Pageant Season', kicker: 'Crown-ready in 90 days', img: F(25), lines: ['Walk, posture, presence', 'Stage-proof glam', 'Training like a titleholder'] },
  { id: 4, title: 'Campus Edition', kicker: 'Fit on a student budget', img: F(30), lines: ['Hostel-room workouts', 'The Campus Cup is back', 'Best gyms near campus'] },
];
const publications = [ // external — links only, no affiliation implied
  { name: 'Vogue India', url: 'https://www.vogue.in', topic: 'Fashion & red carpet' },
  { name: 'ELLE India', url: 'https://elle.in', topic: 'Style & beauty' },
  { name: 'Femina', url: 'https://www.femina.in', topic: 'Beauty & pageants' },
  { name: 'Healthline', url: 'https://www.healthline.com', topic: 'Health & fitness science' },
];

const gyms = [
  ['Cult.fit Indiranagar', 'Karnataka', 'Bengaluru', 12.97, 77.64, 4.5, 'Gym · HIIT · Yoga'], ["Gold's Gym Koramangala", 'Karnataka', 'Bengaluru', 12.93, 77.62, 4.4, 'Gym · Strength'],
  ['Anytime Fitness Bandra', 'Maharashtra', 'Mumbai', 19.06, 72.83, 4.6, '24/7 Gym'], ['Cult.fit Andheri', 'Maharashtra', 'Mumbai', 19.12, 72.85, 4.4, 'Gym · Boxing · Dance'],
  ['Snap Fitness Koregaon Park', 'Maharashtra', 'Pune', 18.54, 73.89, 4.3, 'Gym · CrossFit'], ["Gold's Gym Connaught Place", 'Delhi', 'New Delhi', 28.63, 77.22, 4.3, 'Gym · Cardio'],
  ['Cult.fit Saket', 'Delhi', 'New Delhi', 28.52, 77.21, 4.5, 'Gym · Yoga · Swim'], ['Anytime Fitness Gurugram', 'Haryana', 'Gurugram', 28.46, 77.03, 4.5, '24/7 Gym'],
  ['Cult.fit Jubilee Hills', 'Telangana', 'Hyderabad', 17.43, 78.41, 4.6, 'Gym · Zumba · Boxing'], ["Gold's Gym Banjara Hills", 'Telangana', 'Hyderabad', 17.41, 78.44, 4.4, 'Gym · Strength'],
  ['Snap Fitness T Nagar', 'Tamil Nadu', 'Chennai', 13.04, 80.23, 4.2, 'Gym · Functional'], ['Cult.fit Adyar', 'Tamil Nadu', 'Chennai', 13.0, 80.25, 4.4, 'Gym · Dance'],
  ['Anytime Fitness Salt Lake', 'West Bengal', 'Kolkata', 22.58, 88.42, 4.3, '24/7 Gym'], ["Gold's Gym Satellite", 'Gujarat', 'Ahmedabad', 23.03, 72.51, 4.3, 'Gym · Swim'],
  ['Cult.fit C-Scheme', 'Rajasthan', 'Jaipur', 26.91, 75.79, 4.2, 'Gym · Yoga'], ['Snap Fitness Panampilly', 'Kerala', 'Kochi', 9.97, 76.29, 4.4, 'Gym · Zumba'],
].map((g, i) => ({ id: 'seed' + (i + 1), name: g[0], state: g[1], city: g[2], lat: g[3], lng: g[4], rating: g[5], tags: g[6] }));

const events = [
  { id: 201, name: 'Mumbai Marathon', city: 'Mumbai', date: '2027-01-17', kind: 'Marathon', price: 1500 },
  { id: 202, name: 'Figlo Campus Cup — Delhi NCR', city: 'New Delhi', date: '2027-02-07', kind: 'Inter-college challenge', price: 0 },
  { id: 203, name: 'Hyderabad Half Marathon', city: 'Hyderabad', date: '2027-02-21', kind: 'Half marathon', price: 1200 },
  { id: 204, name: 'Glow & Go Brunch Run', city: 'Bengaluru', date: '2027-03-07', kind: '5K + beauty bar', price: 999 },
];

const campus = [ // sample leaderboard
  { college: 'Sample College A', city: 'Delhi', pts: 4820 }, { college: 'Sample College B', city: 'Mumbai', pts: 4510 },
  { college: 'Sample College C', city: 'Bengaluru', pts: 4275 }, { college: 'Sample College D', city: 'Pune', pts: 3990 },
];

module.exports = { products, fabrics, looks, reviews, TAGS, coupons, SHIPPING, services, trainers, mags, publications, gyms, events, campus };
