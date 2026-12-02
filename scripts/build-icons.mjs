// يولّد أيقونات التطبيق من الشعار (نسخة عريضة واضحة في الأحجام الصغيرة).
// التشغيل: node scripts/build-icons.mjs
// نفس تصميم الشعار الأصلي (ورقة نقدية + عملة ذهبية على الأخضر #14503B)
// لكن بأشكال أكبر وخطوط أعرض، دون التفاصيل الدقيقة التي تختفي عند 48px.
import { Resvg } from '@resvg/resvg-js';
import { writeFileSync } from 'node:fs';

const V = 'v3'; // غيّر الإصدار عند تعديل الأيقونة حتى تتحدث على الأجهزة المثبَّتة
const out = (name) => new URL(`../public/${name}`, import.meta.url);

/** المحتوى (الورقة والعملة) داخل مساحة 240×240 */
const art = `
  <g transform="rotate(-10 108 104)">
    <rect x="22" y="50" width="172" height="108" rx="16" fill="#F3F0E4"/>
    <rect x="34" y="62" width="148" height="84" rx="9" fill="none" stroke="#8FB5A2" stroke-width="5"/>
    <circle cx="108" cy="104" r="23" fill="none" stroke="#14503B" stroke-width="8"/>
    <circle cx="56" cy="80" r="7" fill="#14503B"/>
  </g>
  <circle cx="166" cy="164" r="54" fill="#D4AF37" stroke="#14503B" stroke-width="8"/>
  <circle cx="166" cy="164" r="34" fill="none" stroke="#A9871F" stroke-width="7"/>
  <path d="M148 157 A20 20 0 0 1 173 145" fill="none" stroke="#F7E7A8" stroke-width="7" stroke-linecap="round"/>
`;

// «any»: مربع بزوايا دائرية (لابتوب، متصفح، آيفون)
const anySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
  <rect width="240" height="240" rx="54" fill="#14503B"/>
  ${art}
</svg>`;

// «maskable»: خلفية كاملة، والمحتوى داخل المنطقة الآمنة (أندرويد يقصّها دائرة أو شكلاً آخر)
const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
  <rect width="240" height="240" fill="#14503B"/>
  <g transform="translate(26 26) scale(0.78)">${art}</g>
</svg>`;

// آيفون يضيف زواياه بنفسه ولا يقبل الشفافية: خلفية كاملة بلا زوايا
const appleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240">
  <rect width="240" height="240" fill="#14503B"/>
  <g transform="translate(12 12) scale(0.9)">${art}</g>
</svg>`;

const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

writeFileSync(out(`icon-${V}.svg`), anySvg);
writeFileSync(out(`icon-maskable-${V}.svg`), maskSvg);
writeFileSync(out(`icon-192-${V}.png`), png(anySvg, 192));
writeFileSync(out(`icon-512-${V}.png`), png(anySvg, 512));
writeFileSync(out(`icon-maskable-192-${V}.png`), png(maskSvg, 192));
writeFileSync(out(`icon-maskable-512-${V}.png`), png(maskSvg, 512));
writeFileSync(out(`apple-touch-icon-${V}.png`), png(appleSvg, 180));
writeFileSync(out('favicon-32.png'), png(anySvg, 32));
writeFileSync(out('favicon-48.png'), png(anySvg, 48));
console.log('icons written:', V);

// favicon.ico: صور PNG مضمّنة (16، 32، 48) — صيغة يقبلها ويندوز وكل المتصفحات
const sizes = [16, 32, 48];
const imgs = sizes.map((s) => png(anySvg, s));
const header = Buffer.alloc(6 + 16 * imgs.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(imgs.length, 4);
let offset = header.length;
imgs.forEach((img, i) => {
  const e = 6 + i * 16;
  header.writeUInt8(sizes[i], e);
  header.writeUInt8(sizes[i], e + 1);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(img.length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += img.length;
});
writeFileSync(out('favicon.ico'), Buffer.concat([header, ...imgs]));
console.log('favicon.ico written');
