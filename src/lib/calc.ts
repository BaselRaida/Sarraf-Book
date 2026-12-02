// حسابات العملية والدفعة — دوال نقية بدون float، كلها مُختبَرة في calc.test.ts
import { RATE_SCALE, applyBasisPoints, convert, divRound } from './money';
import type { CommissionMode } from './types';

/** العمولة: نسبة (نقاط أساس) أو مبلغ ثابت، ولا تتجاوز المبلغ ولا تكون سالبة. */
export function commissionOf(amount: number, mode: CommissionMode, value: number): number {
  if (amount <= 0) return 0;
  const c = mode === 'percent' ? applyBasisPoints(amount, value) : value;
  return Math.max(0, Math.min(c, amount));
}

/**
 * عكس التحويل: كم يعادل مبلغ الدفعة (بعملة التحويل) من عملة رصيد الزبون.
 * convertBack(3528₪, عشريات الرصيد 2, عشريات الدفعة 2, 3.6) = 980 USDT
 */
export function convertBack(payout: number, balanceDecimals: number, payoutDecimals: number, rate: number): number {
  const num = BigInt(payout) * 10n ** BigInt(balanceDecimals) * BigInt(RATE_SCALE);
  const den = BigInt(rate) * 10n ** BigInt(payoutDecimals);
  return Number(divRound(num, den));
}

export type PayoutMode = 'full' | 'partial' | 'later';

export interface PayoutInput {
  due: number; // المبلغ المراد تسديده من رصيد الزبون (بعملة الرصيد)
  decimals: number; // عشريات عملة الرصيد
  mode: PayoutMode;
  sameCurrency: boolean;
  payoutDecimals: number;
  rate: number | null; // سعر الصرف × 1e6 (مطلوب عند اختلاف العملة)
  partialAmount: number | null; // المبلغ المحوَّل عند "جزء" (بعملة التحويل)
  fullAmount?: number | null; // عند "كامل" بعملة أخرى: المبلغ الذي حوّلته فعلاً إن كتبته بنفسك (بدل السعر)
  marketRate?: number | null;
}

export interface PayoutResult {
  payoutAmount: number; // ما خرج مني بعملة التحويل
  settled: number; // ما خُصم من رصيد الزبون
  remaining: number; // الباقي للزبون (سالب = دفعت له زيادة)
  fxProfit: number; // ربح فرق السعر بعملة التحويل
  ok: boolean; // false إن نقص سعر الصرف أو المبلغ
}

/** حساب التحويل للزبون: كامل المستحق، أو جزء منه، أو لاحقاً. */
export function calcPayout(p: PayoutInput): PayoutResult {
  if (p.mode === 'later') return { payoutAmount: 0, settled: 0, remaining: p.due, fxProfit: 0, ok: true };
  const needsRate = !p.sameCurrency;
  const typedFull = p.mode === 'full' && needsRate && p.fullAmount != null && p.fullAmount > 0;
  if (needsRate && !p.rate && !typedFull) return { payoutAmount: 0, settled: 0, remaining: p.due, fxProfit: 0, ok: false };

  let payoutAmount: number;
  let settled: number;
  if (p.mode === 'full') {
    settled = p.due;
    payoutAmount = p.sameCurrency ? p.due : typedFull ? p.fullAmount! : convert(p.due, p.decimals, p.payoutDecimals, p.rate!);
  } else {
    if (p.partialAmount == null || p.partialAmount <= 0) return { payoutAmount: 0, settled: 0, remaining: p.due, fxProfit: 0, ok: false };
    payoutAmount = p.partialAmount;
    settled = p.sameCurrency ? p.partialAmount : convertBack(p.partialAmount, p.decimals, p.payoutDecimals, p.rate!);
  }
  const fxProfit = needsRate && p.marketRate ? convert(settled, p.decimals, p.payoutDecimals, p.marketRate) - payoutAmount : 0;
  return { payoutAmount, settled, remaining: p.due - settled, fxProfit, ok: true };
}

/**
 * السعر الفعلي المستنتج من مبلغين: كم حوّلت مقابل كم.
 * deriveRate(98 USDT, 2, 4851 جنيه, 2) = 49.5 (× 1e6). يُرجع null إن كان المستحق صفراً.
 */
export function deriveRate(due: number, decimals: number, payout: number, payoutDecimals: number): number | null {
  if (due <= 0 || payout <= 0) return null;
  const num = BigInt(payout) * 10n ** BigInt(decimals) * BigInt(RATE_SCALE);
  const den = BigInt(due) * 10n ** BigInt(payoutDecimals);
  return Number(divRound(num, den));
}

// ═══════════ الصفقة: ما وصلني ← ما أخذته من الزبون ← تكاليفي ← ربحي الصافي ═══════════

/** رسم/تكلفة: نسبة (نقاط أساس) من أساس معيّن، أو مبلغ ثابت بعملة الحساب. */
export interface Fee {
  mode: 'percent' | 'fixed';
  value: number; // percent: نقاط أساس (3% = 300) — fixed: بأصغر وحدة
}

export function feeOf(base: number, fee: Fee | null | undefined): number {
  if (!fee || base <= 0 || fee.value <= 0) return fee?.mode === 'fixed' ? Math.max(0, fee.value) : 0;
  return fee.mode === 'percent' ? applyBasisPoints(base, fee.value) : fee.value;
}

/**
 * طريقة تسعير الزبون:
 * - percent: نسبة من المبلغ (العمولة المعتادة)
 * - fixed: مبلغ ثابت
 * - rate: سعر صرف للزبون (مثلاً 15 درهم = 1$) — الربح في فرق السعر عن سعر الوسيط
 */
export type PricingMode = 'percent' | 'fixed' | 'rate';

export interface DealInput {
  received: number; // المبلغ الذي وصلني بعملة الاستلام
  recvDecimals: number;
  convert: boolean; // هل تتحوّل عملة الاستلام إلى عملة حساب أخرى (مثلاً درهم ← دولار)
  accountDecimals: number;
  inRate: number | null; // سعر الوسيط: كم من عملة الاستلام مقابل 1 من عملة الحساب (× 1e6)
  pricing: PricingMode;
  pricingValue: number | null; // percent: نقاط أساس — fixed: مبلغ — rate: سعر الزبون × 1e6
  inFee: Fee | null; // عمولة الوسيط على الاستلام (من المبلغ بعملة الحساب)
  extraCost: number; // تكاليف أخرى ثابتة بعملة الحساب
}

export interface DealResult {
  gross: number; // ما وصلني فعلياً بعملة الحساب (قبل التكاليف)
  due: number; // المستحق للزبون بعملة الحساب
  charged: number; // ما أخذته من الزبون = gross − due
  inFee: number; // عمولة الوسيط
  extraCost: number;
  profit: number; // ربحي من الصفقة قبل رسوم التحويل = charged − inFee − extraCost (قد يكون سالباً = خسارة)
  ok: boolean;
}

export function calcDeal(d: DealInput): DealResult {
  const bad: DealResult = { gross: 0, due: 0, charged: 0, inFee: 0, extraCost: 0, profit: 0, ok: false };
  if (d.received <= 0) return bad;
  if (d.convert && !d.inRate) return bad;
  const gross = d.convert ? convertBack(d.received, d.accountDecimals, d.recvDecimals, d.inRate!) : d.received;
  let due: number;
  if (d.pricing === 'rate') {
    if (!d.pricingValue) return { ...bad, gross };
    due = convertBack(d.received, d.accountDecimals, d.recvDecimals, d.pricingValue);
  } else if (d.pricing === 'percent') {
    due = gross - applyBasisPoints(gross, Math.max(0, d.pricingValue ?? 0));
  } else {
    due = gross - Math.max(0, d.pricingValue ?? 0);
  }
  due = Math.max(0, due);
  const charged = gross - due;
  const inFee = feeOf(gross, d.inFee);
  const extraCost = Math.max(0, d.extraCost);
  return { gross, due, charged, inFee, extraCost, profit: charged - inFee - extraCost, ok: true };
}

// ═══════════ سعر القص (للعملات الأجنبية غير الدولار والشيكل) ═══════════

/** العملات «المحلية» التي نتعامل معها بالعمولة؛ غيرها (درهم، جنيه، دينار، يورو…) بسعر القص */
export const HOME_CURRENCIES = ['USD', 'ILS'];
export const isForeign = (code: string) => !HOME_CURRENCIES.includes(code);

/**
 * ربح القص عند التحويل للزبون بعملة أجنبية، محسوباً بعملة الحساب (دولار):
 * ما خُصم من رصيد الزبون − كلفة المبلغ المحوَّل عليّ بسعر الوسيط.
 * مثال: مستحق 100$، أعطيته 4,800 جنيه (قص 48)، والوسيط يعطيني 50 جنيه لكل 1$
 * ← كلفتها 96$ ← ربحي 4$.
 */
export function cutProfit(settled: number, accountDecimals: number, payoutAmount: number, payoutDecimals: number, myRate: number | null | undefined): number {
  if (!myRate || payoutAmount <= 0) return 0;
  return settled - convertBack(payoutAmount, accountDecimals, payoutDecimals, myRate);
}
