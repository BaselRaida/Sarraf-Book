// تجميعات: أرصدة الزبائن، الصندوق، الأرباح الصافية، والتقارير — دوال نقية مختبَرة
import type { CashMovement, CurrencyCode, Operation, Payment } from './types';

export type Amounts = Record<CurrencyCode, number>;

const add = (m: Amounts, c: CurrencyCode, v: number) => {
  if (!v) return;
  m[c] = (m[c] ?? 0) + v;
};
const live = <T extends { status: string }>(list: T[]) => list.filter((x) => x.status !== 'cancelled');

/** تكاليف العملية نفسها (عمولة الوسيط + أخرى) بعملة الحساب */
export const opCosts = (o: Operation) => (o.inFee ?? 0) + (o.extraCost ?? 0);
/** ربح العملية قبل رسوم التحويل = ما أخذته من الزبون − تكاليفها (السجلات القديمة: = العمولة) */
export const opProfit = (o: Operation) => o.profit ?? o.commission - opCosts(o);

/** رصيد كل زبون لكل عملة = مجموع المستحق له − ما سُدِّد. موجب = له عندي. */
export function customerBalances(ops: Operation[], payments: Payment[]): Map<string, Amounts> {
  const out = new Map<string, Amounts>();
  const get = (id: string) => {
    let m = out.get(id);
    if (!m) out.set(id, (m = {}));
    return m;
  };
  for (const o of live(ops)) {
    const m = get(o.customerId);
    m[o.currency] = (m[o.currency] ?? 0) + o.due;
  }
  for (const p of live(payments)) {
    const m = get(p.customerId);
    m[p.currency] = (m[p.currency] ?? 0) - p.settled;
  }
  return out;
}

/** مجموع المستحقات لكل الزبائن (ما عليّ تحويله) — الأرصدة الموجبة فقط. */
export function totalOwed(balances: Map<string, Amounts>): Amounts {
  const t: Amounts = {};
  for (const m of balances.values()) for (const [c, v] of Object.entries(m)) if (v > 0) add(t, c, v);
  return t;
}

/**
 * رصيد الصندوق لكل عملة = الحركات اليدوية
 * + ما وصلني فعلاً بعد تكاليف الوسيط − ما حوّلته − رسوم التحويل.
 */
export function cashBalances(movements: CashMovement[], ops: Operation[], payments: Payment[]): Amounts {
  const b: Amounts = {};
  for (const m of movements) add(b, m.currency, m.amount);
  for (const o of live(ops)) add(b, o.currency, o.amount - opCosts(o));
  for (const p of live(payments)) {
    add(b, p.payoutCurrency, -p.payoutAmount);
    add(b, p.currency, -(p.fee ?? 0));
  }
  return b;
}

export interface Summary {
  opCount: number;
  customerCount: number;
  received: Amounts; // ما وصلني بعملات الاستلام الفعلية
  commission: Amounts; // ما أخذته من الزبائن (إجمالي)
  costs: Amounts; // تكاليفي: وسطاء + رسوم تحويل + أخرى
  fxProfit: Amounts; // ربح فرق السعر عند التحويل
  profit: Amounts; // الربح الصافي = ما أخذته − التكاليف + فرق السعر
  paidOut: Amounts;
}

/** ملخص فترة: عدد العمليات والزبائن، المستلم، ما أخذته، التكاليف، الربح الصافي، والمحوَّل. */
export function summarize(ops: Operation[], payments: Payment[]): Summary {
  const s: Summary = { opCount: 0, customerCount: 0, received: {}, commission: {}, costs: {}, fxProfit: {}, profit: {}, paidOut: {} };
  const customers = new Set<string>();
  for (const o of live(ops)) {
    s.opCount++;
    customers.add(o.customerId);
    add(s.received, o.recvCurrency ?? o.currency, o.recvAmount ?? o.amount);
    add(s.commission, o.currency, o.commission);
    add(s.costs, o.currency, opCosts(o));
    add(s.profit, o.currency, opProfit(o));
  }
  for (const p of live(payments)) {
    add(s.paidOut, p.payoutCurrency, p.payoutAmount);
    add(s.fxProfit, p.payoutCurrency, p.fxProfit ?? 0);
    add(s.profit, p.payoutCurrency, p.fxProfit ?? 0);
    add(s.fxProfit, p.currency, p.rateProfit ?? 0);
    add(s.profit, p.currency, p.rateProfit ?? 0);
    add(s.costs, p.currency, p.fee ?? 0);
    add(s.profit, p.currency, -(p.fee ?? 0));
  }
  s.customerCount = customers.size;
  return s;
}

/** ربح العملية الكامل بعملة الحساب = ربحها − رسوم دفعاتها المرتبطة (فرق السعر يُعرض منفصلاً) */
export function opNetProfit(o: Operation, payments: Payment[]): number {
  const linked = live(payments).filter((p) => p.operationId === o.id && p.currency === o.currency);
  return opProfit(o) + linked.reduce((a, p) => a + (p.rateProfit ?? 0) - (p.fee ?? 0), 0);
}

export interface GroupRow {
  key: string;
  count: number;
  received: Amounts;
  profit: Amounts;
}

/** تجميع العمليات حسب مفتاح (الزبون أو طريقة الاستلام) مع الربح الصافي لكل مجموعة. */
export function groupOps(ops: Operation[], keyOf: (o: Operation) => string, payments: Payment[] = []): GroupRow[] {
  const map = new Map<string, GroupRow>();
  for (const o of live(ops)) {
    const k = keyOf(o);
    let r = map.get(k);
    if (!r) map.set(k, (r = { key: k, count: 0, received: {}, profit: {} }));
    r.count++;
    add(r.received, o.recvCurrency ?? o.currency, o.recvAmount ?? o.amount);
    add(r.profit, o.currency, opNetProfit(o, payments));
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** يوزّع الربح الصافي (عمليات − رسوم + فرق سعر) على مفاتيح زمنية */
function profitByKey(ops: Operation[], payments: Payment[], keyOf: (iso: string) => string) {
  const map = new Map<string, { count: number; commission: Amounts; costs: Amounts; fxProfit: Amounts; profit: Amounts }>();
  const get = (k: string) => {
    let r = map.get(k);
    if (!r) map.set(k, (r = { count: 0, commission: {}, costs: {}, fxProfit: {}, profit: {} }));
    return r;
  };
  for (const o of live(ops)) {
    const r = get(keyOf(o.date));
    r.count++;
    add(r.commission, o.currency, o.commission);
    add(r.costs, o.currency, opCosts(o));
    add(r.profit, o.currency, opProfit(o));
  }
  for (const p of live(payments)) {
    if (!p.fxProfit && !p.fee && !p.rateProfit) continue;
    const r = get(keyOf(p.date));
    add(r.fxProfit, p.payoutCurrency, p.fxProfit ?? 0);
    add(r.profit, p.payoutCurrency, p.fxProfit ?? 0);
    add(r.fxProfit, p.currency, p.rateProfit ?? 0);
    add(r.profit, p.currency, p.rateProfit ?? 0);
    add(r.costs, p.currency, p.fee ?? 0);
    add(r.profit, p.currency, -(p.fee ?? 0));
  }
  return map;
}

/** الأرباح الصافية اليومية لسلسلة أيام (للرسم البياني). dayOf يحوّل ISO إلى YYYY-MM-DD محلي. */
export function dailyProfit(ops: Operation[], payments: Payment[], days: string[], dayOf: (iso: string) => string): { day: string; profit: Amounts; count: number }[] {
  const map = profitByKey(ops, payments, dayOf);
  return days.map((day) => ({ day, profit: map.get(day)?.profit ?? {}, count: map.get(day)?.count ?? 0 }));
}

/** حذف الأصفار من مجموعة مبالغ. */
export const nonZero = (m: Amounts) => Object.entries(m).filter(([, v]) => v !== 0);

export interface MonthRow {
  month: string; // YYYY-MM
  count: number;
  commission: Amounts; // ما أخذته من الزبائن
  costs: Amounts; // تكاليفي
  fxProfit: Amounts;
  profit: Amounts; // ربح الشهر الصافي
  cumulative: Amounts; // المتراكم حتى نهاية الشهر
}

/**
 * الأرباح الصافية شهراً بشهر مع المتراكم. monthOf يحوّل ISO إلى YYYY-MM محلي.
 * تُرجع من الأقدم إلى الأحدث (المتراكم يتصاعد).
 */
export function monthlyProfit(ops: Operation[], payments: Payment[], monthOf: (iso: string) => string): MonthRow[] {
  const map = profitByKey(ops, payments, monthOf);
  const rows: MonthRow[] = [...map.entries()].map(([month, r]) => ({ month, ...r, cumulative: {} })).sort((a, b) => a.month.localeCompare(b.month));
  const running: Amounts = {};
  for (const r of rows) {
    for (const [c, v] of Object.entries(r.profit)) add(running, c, v);
    r.cumulative = { ...running };
  }
  return rows;
}
