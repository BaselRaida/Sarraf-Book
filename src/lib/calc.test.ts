import { describe, expect, it } from 'vitest';
import { calcDeal, calcPayout, commissionOf, convertBack, cutProfit, deriveRate, feeOf, isForeign } from './calc';

describe('commissionOf', () => {
  it('نسبة مئوية', () => {
    expect(commissionOf(100000, 'percent', 200)).toBe(2000); // 2% من 1000 = 20
    expect(commissionOf(33333, 'percent', 150)).toBe(500); // 1.5% من 333.33 = 4.99995 → 5.00
  });
  it('مبلغ ثابت', () => {
    expect(commissionOf(100000, 'fixed', 1500)).toBe(1500);
  });
  it('لا تتجاوز المبلغ ولا تكون سالبة', () => {
    expect(commissionOf(1000, 'fixed', 5000)).toBe(1000);
    expect(commissionOf(0, 'percent', 200)).toBe(0);
    expect(commissionOf(1000, 'fixed', -5)).toBe(0);
  });
});

describe('convertBack', () => {
  it('يعكس التحويل', () => {
    expect(convertBack(352800, 2, 2, 3_600_000)).toBe(98000); // 3528₪ ÷ 3.6 = 980
    expect(convertBack(51500, 3, 2, 5_150_000)).toBe(100000); // 515₪ ÷ 5.15 = 100.000 د.أ
    expect(convertBack(100000, 2, 2, 3_333_333)).toBe(30000); // 1000 ÷ 3.333333 = 300.00003 → 300.00
  });
});

describe('calcPayout', () => {
  const base = { due: 98000, decimals: 2, payoutDecimals: 2, rate: null, partialAmount: null, marketRate: null } as const;

  it('المثال: 1000 USDT − 2% → 980 تُحوَّل شيكل بسعر 3.6 = 3528', () => {
    const r = calcPayout({ ...base, mode: 'full', sameCurrency: false, rate: 3_600_000 });
    expect(r).toEqual({ payoutAmount: 352800, settled: 98000, remaining: 0, fxProfit: 0, ok: true });
  });
  it('كامل بنفس العملة', () => {
    expect(calcPayout({ ...base, mode: 'full', sameCurrency: true })).toMatchObject({ payoutAmount: 98000, settled: 98000, remaining: 0 });
  });
  it('جزء بنفس العملة يترك الباقي للزبون', () => {
    expect(calcPayout({ ...base, mode: 'partial', sameCurrency: true, partialAmount: 50000 })).toMatchObject({ payoutAmount: 50000, settled: 50000, remaining: 48000 });
  });
  it('جزء بعملة أخرى', () => {
    // حوّلت 1800₪ بسعر 3.6 = 500 USDT من رصيده، يبقى 480
    expect(calcPayout({ ...base, mode: 'partial', sameCurrency: false, rate: 3_600_000, partialAmount: 180000 })).toMatchObject({ payoutAmount: 180000, settled: 50000, remaining: 48000 });
  });
  it('دفع زيادة يجعل الباقي سالباً', () => {
    expect(calcPayout({ ...base, mode: 'partial', sameCurrency: true, partialAmount: 100000 }).remaining).toBe(-2000);
  });
  it('لاحقاً = لا شيء يخرج والمستحق كله باقٍ', () => {
    expect(calcPayout({ ...base, mode: 'later', sameCurrency: false })).toEqual({ payoutAmount: 0, settled: 0, remaining: 98000, fxProfit: 0, ok: true });
  });
  it('ربح فرق السعر مع سعر السوق', () => {
    // أعطيته 3.55 والسوق 3.60: 980×3.60 = 3528 − 980×3.55 = 3479 → ربح 49₪
    const r = calcPayout({ ...base, mode: 'full', sameCurrency: false, rate: 3_550_000, marketRate: 3_600_000 });
    expect(r.payoutAmount).toBe(347900);
    expect(r.fxProfit).toBe(4900);
  });
  it('غير صالح بدون سعر أو مبلغ', () => {
    expect(calcPayout({ ...base, mode: 'full', sameCurrency: false }).ok).toBe(false);
    expect(calcPayout({ ...base, mode: 'partial', sameCurrency: true }).ok).toBe(false);
  });
});

describe('كتابة المبلغ المحوَّل مباشرة', () => {
  it('كامل بعملة أخرى مع مبلغ مكتوب: لا يحتاج سعراً، ويُسدِّد المستحق كاملاً', () => {
    // وصلني 100 USDT − 2% = 98، حوّلت 4,851 جنيه فودافون كاش
    const r = calcPayout({ due: 9800, decimals: 2, mode: 'full', sameCurrency: false, payoutDecimals: 2, rate: null, partialAmount: null, fullAmount: 485100 });
    expect(r).toEqual({ payoutAmount: 485100, settled: 9800, remaining: 0, fxProfit: 0, ok: true });
  });
  it('المبلغ المكتوب يتقدّم على السعر', () => {
    const r = calcPayout({ due: 9800, decimals: 2, mode: 'full', sameCurrency: false, payoutDecimals: 2, rate: 50_000_000, partialAmount: null, fullAmount: 485100 });
    expect(r.payoutAmount).toBe(485100);
  });
  it('ربح فرق السعر مع المبلغ المكتوب وسعر السوق', () => {
    // السوق 50: 98 × 50 = 4,900 − 4,851 = 49 جنيه ربح
    const r = calcPayout({ due: 9800, decimals: 2, mode: 'full', sameCurrency: false, payoutDecimals: 2, rate: null, partialAmount: null, fullAmount: 485100, marketRate: 50_000_000 });
    expect(r.fxProfit).toBe(4900);
  });
  it('deriveRate', () => {
    expect(deriveRate(9800, 2, 485100, 2)).toBe(49_500_000); // 49.5
    expect(deriveRate(98000, 2, 352800, 2)).toBe(3_600_000); // 3.6
    expect(deriveRate(100000, 3, 51500, 2)).toBe(5_150_000); // دينار → شيكل 5.15
    expect(deriveRate(0, 2, 100, 2)).toBeNull();
  });
});

describe('الصفقة والتكاليف والربح الصافي', () => {
  const base = { recvDecimals: 2, accountDecimals: 2, convert: false, inRate: null, inFee: null, extraCost: 0 } as const;

  it('مثال ويسترن: 1000$، آخذ 10%، الوسيط 3%، رسوم البنك 2% ← صافي 52$', () => {
    const d = calcDeal({ ...base, received: 100000, pricing: 'percent', pricingValue: 1000, inFee: { mode: 'percent', value: 300 } });
    expect(d).toMatchObject({ gross: 100000, due: 90000, charged: 10000, inFee: 3000, profit: 7000, ok: true });
    const payFee = feeOf(d.due, { mode: 'percent', value: 200 }); // 2% من المحوَّل
    expect(payFee).toBe(1800);
    expect(d.profit - payFee).toBe(5200);
  });

  it('مثال المغرب: 1500 درهم، الوسيط 11.5 درهم/$، الزبون 15 درهم/$ ← ربح فرق السعر', () => {
    const d = calcDeal({ ...base, received: 150000, convert: true, inRate: 11_500_000, pricing: 'rate', pricingValue: 15_000_000 });
    expect(d.gross).toBe(13043); // 130.43$
    expect(d.due).toBe(10000); // 100$
    expect(d.charged).toBe(3043);
    expect(d.profit).toBe(3043);
  });

  it('عمولة 0% مع تكاليف = خسارة ظاهرة', () => {
    const d = calcDeal({ ...base, received: 100000, pricing: 'percent', pricingValue: 0, inFee: { mode: 'fixed', value: 500 } });
    expect(d).toMatchObject({ charged: 0, inFee: 500, profit: -500 });
  });

  it('مبلغ ثابت وتكاليف أخرى', () => {
    const d = calcDeal({ ...base, received: 50000, pricing: 'fixed', pricingValue: 2500, extraCost: 300 });
    expect(d).toMatchObject({ due: 47500, charged: 2500, profit: 2200 });
  });

  it('نسبة على مبلغ محوَّل من عملة أخرى', () => {
    // 1150 درهم بسعر وسيط 11.5 = 100$، آخذ 5%
    const d = calcDeal({ ...base, received: 115000, convert: true, inRate: 11_500_000, pricing: 'percent', pricingValue: 500 });
    expect(d).toMatchObject({ gross: 10000, due: 9500, charged: 500 });
  });

  it('غير صالح بدون مبلغ أو سعر وسيط أو سعر الزبون', () => {
    expect(calcDeal({ ...base, received: 0, pricing: 'percent', pricingValue: 100 }).ok).toBe(false);
    expect(calcDeal({ ...base, received: 1000, convert: true, pricing: 'percent', pricingValue: 100 }).ok).toBe(false);
    expect(calcDeal({ ...base, received: 1000, pricing: 'rate', pricingValue: null }).ok).toBe(false);
  });

  it('feeOf', () => {
    expect(feeOf(90000, { mode: 'percent', value: 200 })).toBe(1800);
    expect(feeOf(90000, { mode: 'fixed', value: 700 })).toBe(700);
    expect(feeOf(90000, null)).toBe(0);
    expect(feeOf(0, { mode: 'fixed', value: 700 })).toBe(700);
  });
});

describe('سعر القص', () => {
  it('isForeign: الدولار والشيكل بالعمولة، غيرهما بالقص', () => {
    expect(isForeign('USD')).toBe(false);
    expect(isForeign('ILS')).toBe(false);
    for (const c of ['EGP', 'MAD', 'JOD', 'EUR']) expect(isForeign(c)).toBe(true);
  });
  it('تحويل 100$ جنيهاً: قص الزبون 48، الوسيط 50 ← ربح 4$', () => {
    const r = calcPayout({ due: 10000, decimals: 2, mode: 'full', sameCurrency: false, payoutDecimals: 2, rate: 48_000_000, partialAmount: null });
    expect(r.payoutAmount).toBe(480000); // 4,800 ج.م
    expect(cutProfit(r.settled, 2, r.payoutAmount, 2, 50_000_000)).toBe(400);
  });
  it('استلام درهم بالقص ثم تحويل جنيه بالقص: الربحان بالدولار', () => {
    // 1300 درهم: الوسيط 11.5 ← 113.04$، الزبون 13 ← 100$ ← ربح 13.04$
    const d = calcDeal({ received: 130000, recvDecimals: 2, convert: true, accountDecimals: 2, inRate: 11_500_000, pricing: 'rate', pricingValue: 13_000_000, inFee: null, extraCost: 0 });
    expect(d).toMatchObject({ gross: 11304, due: 10000, profit: 1304 });
    const p = calcPayout({ due: d.due, decimals: 2, mode: 'full', sameCurrency: false, payoutDecimals: 2, rate: 48_000_000, partialAmount: null });
    expect(d.profit + cutProfit(p.settled, 2, p.payoutAmount, 2, 50_000_000)).toBe(1704);
  });
  it('بلا سعر وسيط لا ربح قص، وقد يكون سالباً إن أعطيت الزبون أكثر', () => {
    expect(cutProfit(10000, 2, 480000, 2, null)).toBe(0);
    expect(cutProfit(10000, 2, 520000, 2, 50_000_000)).toBe(-400);
  });
});
