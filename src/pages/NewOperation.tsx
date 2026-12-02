import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, setSetting } from '../db/db';
import { createOperation, ensureMethod, updateCustomer, updateOperation, type OperationInput, type PaymentInput } from '../db/ops';
import { useData } from '../data';
import { customerBalances } from '../lib/aggregate';
import { calcDeal, calcPayout, cutProfit, deriveRate, feeOf, isForeign, type Fee, type PayoutMode } from '../lib/calc';
import { fromLocalInput, toLocalInput } from '../lib/dates';
import { useDraft } from '../lib/draft';
import { FX_MEMORY_KEY, recallRate, rememberRate, type FxMemory } from '../lib/fxMemory';
import { formatMoney, formatPercent, formatRate, normalizeDigits, parseMoney, parsePercent, parseRate, toInputString } from '../lib/money';
import type { Customer, FeeMode } from '../lib/types';
import { Avatar, Chips, DateField, DraftNotice, Field, FreeChoice, Money, MoneyInput, MoneyList, PageTitle, cx, useToast } from '../components/ui';
import { Icon } from '../components/icons';

// ذاكرة الأسعار لكل زوج عملات:
// - عند الاستلام بعملة أجنبية: سعر قص التاجر (inRates) وسعر قص الزبون (custRates)
// - عند التحويل: سعر الزبون payoutRate وسعر التاجر marketRate (fxRates)
const IN_RATES_KEY = 'inRates';
const CUST_RATES_KEY = 'custRates';
const ACCOUNT = 'USD'; // عملة الحساب للعملات الأجنبية (USDT = دولار)

type Pricing = 'percent' | 'fixed' | 'cut';

// تفضيلات الإدخال السريع (على هذا الجهاز)
const PREFS = 'sarraf-op-prefs';
type Prefs = { currency?: string; method?: string; payoutMode?: PayoutMode; payoutCurrency?: Record<string, string>; payoutMethod?: string };
const readPrefs = (): Prefs => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) || '{}');
  } catch {
    return {};
  }
};
const savePrefs = (p: Prefs) => {
  try {
    localStorage.setItem(PREFS, JSON.stringify(p));
  } catch {
    /* تجاهل */
  }
};

interface Form {
  customer: string;
  // ١. وصلني
  recvAmount: string;
  recvCurrency: string;
  method: string;
  kind: string;
  // ٢. العمولة
  pricing: Pricing;
  pValue: string; // نسبة "5" أو مبلغ "50"
  merchantRate: string; // سعر القص من التاجر: 1$ = ؟ من العملة الأجنبية
  customerRate: string; // سعر القص للزبون: 1$ = ؟ من العملة الأجنبية
  inFeeMode: FeeMode;
  inFee: string; // عمولة الوسيط على الاستلام
  extraCost: string;
  // ٣. حوّلت له
  payMode: PayoutMode;
  payCurrency: string;
  payMethod: string;
  payKind: string;
  rate: string; // سعر التحويل للزبون (عندما لا يكون قصاً)
  marketRate: string; // سعر التاجر/السوق الاختياري (لحساب ربح فرق السعر)
  payAmount: string;
  payFeeMode: FeeMode;
  payFee: string; // رسوم التحويل
  // أخرى
  date: string;
  reference: string;
  notes: string;
}

/** بطاقة خطوة برأس ملوّن */
function Step({ title, icon, tone, children, aside, hint }: { title: string; icon: string; tone: 'in' | 'out' | 'plain'; children: ReactNode; aside?: ReactNode; hint?: ReactNode }) {
  const toneCls = tone === 'in' ? 'bg-income/12 text-income' : tone === 'out' ? 'bg-gold/20 text-pending-ink dark:text-gold' : 'bg-primary/10 text-primary-2 dark:text-gold';
  return (
    <section className="card space-y-4">
      <div className="flex items-center gap-2.5">
        <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', toneCls)}>
          <Icon name={icon} size={19} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-bold">{title}</h2>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** خانة رسم: نسبة % أو مبلغ ثابت، مع قيمتها المحسوبة */
function FeeInput({ label, sub, mode, value, onMode, onValue, computed, currency, hint, disabled, error }: {
  label: string;
  sub?: string;
  mode: FeeMode;
  value: string;
  onMode: (m: FeeMode) => void;
  onValue: (v: string) => void;
  computed: number;
  currency: string;
  hint?: ReactNode;
  disabled?: boolean;
  error?: string | null;
}) {
  const { cur } = useData();
  return (
    <div className={cx(disabled && 'opacity-50')}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <span className="label mb-0">{label}</span>
          {sub && <span className="block truncate text-xs text-muted">{sub}</span>}
        </div>
        <Chips
          className="shrink-0 flex-nowrap"
          small
          value={mode}
          onChange={onMode}
          options={[
            { value: 'percent', label: '%' },
            { value: 'fixed', label: cur(currency).symbol },
          ]}
        />
      </div>
      <div className="grid grid-cols-[1fr_auto] items-center gap-3">
        <MoneyInput value={value} disabled={disabled} onChange={(e) => onValue(e.target.value)} placeholder="0" />
        <span className="min-w-[5.5rem] text-end text-sm font-semibold text-muted">
          {computed > 0 ? (
            <>
              − <Money value={computed} currency={currency} />
            </>
          ) : (
            'لا شيء'
          )}
        </span>
      </div>
      {error ? <span className="mt-1 block text-sm font-medium text-danger">{error}</span> : hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </div>
  );
}

/** سطر في إيصال الملخص */
function Line({ label, value, sub, strong, indent, tone }: { label: ReactNode; value: ReactNode; sub?: ReactNode; strong?: boolean; indent?: boolean; tone?: 'dim' | 'gold' }) {
  return (
    <div className={cx('flex items-start justify-between gap-3 py-1', indent && 'ps-3')}>
      <dt className={cx('text-sm', tone === 'dim' || indent ? 'opacity-75' : 'opacity-90')}>{label}</dt>
      <dd className="text-end">
        <div className={cx(strong ? 'text-lg font-bold' : 'font-semibold', tone === 'gold' && 'text-gold', indent && 'opacity-90')}>{value}</div>
        {sub && <div className="text-xs opacity-75">{sub}</div>}
      </dd>
    </div>
  );
}

export default function NewOperation() {
  const { id } = useParams();
  const editing = !!id;
  const [params] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const { activeCurrencies, inMethods, outMethods, methods, defaultCommissionBp, cur } = useData();
  const prefs = useMemo(readPrefs, []);
  const amountRef = useRef<HTMLInputElement>(null);
  const customerRef = useRef<HTMLInputElement>(null);

  const customers = useLiveQuery(() => db.customers.orderBy('updatedAt').reverse().toArray(), []);
  const allOps = useLiveQuery(() => db.operations.toArray(), []);
  const allPays = useLiveQuery(() => db.payments.toArray(), []);
  const fxMemo = useLiveQuery(async () => ((await db.settings.get(FX_MEMORY_KEY))?.value as FxMemory | undefined) ?? {}, []);
  const inMemo = useLiveQuery(async () => ((await db.settings.get(IN_RATES_KEY))?.value as FxMemory | undefined) ?? {}, []);
  const custMemo = useLiveQuery(async () => ((await db.settings.get(CUST_RATES_KEY))?.value as FxMemory | undefined) ?? {}, []);

  // التكلفة الافتراضية لكل طريقة (من الإعدادات)
  const methodFee = (name: string, side: 'in' | 'out') => {
    const m = methods.find((x) => x.name === name.trim());
    const bp = side === 'in' ? m?.inFeeBp : m?.outFeeBp;
    return bp ? formatPercent(bp) : '';
  };

  // الطرق مرتّبة حسب الأكثر استخداماً
  const byUsage = (names: string[], used: string[]) => {
    const count = new Map<string, number>();
    for (const u of used) count.set(u, (count.get(u) ?? 0) + 1);
    return [...names].sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0));
  };
  const inMethodNames = useMemo(() => byUsage(inMethods.map((m) => m.name), (allOps ?? []).map((o) => o.method)), [inMethods, allOps]);
  const outMethodNames = useMemo(() => byUsage(outMethods.map((m) => m.name), (allPays ?? []).map((p) => p.method)), [outMethods, allPays]);

  const pick = <T,>(want: T | undefined, list: T[]) => (want !== undefined && list.includes(want) ? want : list[0]);
  const accountOf = (recvCurrency: string) => (isForeign(recvCurrency) ? ACCOUNT : recvCurrency);
  /** هل القص على جهة الاستلام (عملة أجنبية وصلتني) أم على جهة التحويل (عملة أجنبية أحوّلها) */
  const cutSideOf = (s: Pick<Form, 'pricing' | 'recvCurrency'>) => (s.pricing !== 'cut' ? null : isForeign(s.recvCurrency) ? 'in' : 'out');

  /** يملأ أسعار القص/التحويل المحفوظة حسب العملات الحالية */
  const withRates = (s: Form): Form => {
    const acc = accountOf(s.recvCurrency);
    const n = { ...s };
    if (isForeign(s.recvCurrency)) {
      n.merchantRate = (() => {
        const m = recallRate(inMemo, s.recvCurrency, acc);
        return m ? formatRate(m.payoutRate) : '';
      })();
      const c = recallRate(custMemo, s.recvCurrency, acc);
      n.customerRate = c ? formatRate(c.payoutRate) : '';
    } else if (s.pricing === 'cut') {
      const m = recallRate(fxMemo, acc, s.payCurrency);
      n.customerRate = m ? formatRate(m.payoutRate) : '';
      n.merchantRate = m?.marketRate ? formatRate(m.marketRate) : '';
    }
    if (s.payCurrency === acc || s.pricing === 'cut') {
      n.rate = '';
      n.marketRate = '';
    } else {
      const m = recallRate(fxMemo, acc, s.payCurrency);
      n.rate = m ? formatRate(m.payoutRate) : '';
      n.marketRate = m?.marketRate ? formatRate(m.marketRate) : '';
    }
    if (s.payMode !== 'partial') n.payAmount = '';
    return n;
  };

  /** العملات الأجنبية تبدأ بسعر القص، والدولار والشيكل بالنسبة */
  const defaultPricing = (recvCurrency: string, payCurrency: string): Pricing => (isForeign(recvCurrency) || isForeign(payCurrency) ? 'cut' : 'percent');

  const blank = (): Form => {
    const codes = activeCurrencies.map((c) => c.code);
    const recvCurrency = pick(prefs.currency, codes) ?? 'USD';
    const acc = accountOf(recvCurrency);
    const method = pick(prefs.method, inMethodNames) ?? '';
    const payMethod = pick(prefs.payoutMethod, outMethodNames) ?? '';
    const payCurrency = prefs.payoutCurrency?.[acc] ?? acc;
    return {
      customer: '',
      recvAmount: '',
      recvCurrency,
      method,
      kind: '',
      pricing: defaultPricing(recvCurrency, payCurrency),
      pValue: formatPercent(defaultCommissionBp),
      merchantRate: '',
      customerRate: '',
      inFeeMode: 'percent',
      inFee: methodFee(method, 'in'),
      extraCost: '',
      payMode: prefs.payoutMode ?? 'full',
      payCurrency,
      payMethod,
      payKind: '',
      rate: '',
      marketRate: '',
      payAmount: '',
      payFeeMode: 'percent',
      payFee: methodFee(payMethod, 'out'),
      date: toLocalInput(),
      reference: '',
      notes: '',
    };
  };
  const [f, setF] = useState<Form>(blank);
  const [more, setMore] = useState(false);
  const [showMarket, setShowMarket] = useState(false);
  const [showInKind, setShowInKind] = useState(false);
  const [showOutKind, setShowOutKind] = useState(false);
  const [showExtra, setShowExtra] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [dateTouched, setDateTouched] = useState(false); // تاريخ اختاره المستخدم (إدخال بأثر رجعي)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((s) => ({ ...s, [k]: v }));

  // ─── المسودة: ما يُكتب يُحفظ فوراً على الجهاز ولا يضيع قبل الضغط على «حفظ» ───
  const draftValue = useMemo(() => ({ v: 6, f, dateTouched, more, showMarket, showExtra }), [f, dateTouched, more, showMarket, showExtra]);
  const draft = useDraft(
    'new-operation',
    draftValue,
    (d) => {
      if (d.v !== 6) return; // مسودة من نسخة أقدم بشكل مختلف — نتجاهلها
      setF((s) => ({ ...s, ...d.f }));
      setDateTouched(!!d.dateTouched);
      setMore(!!d.more);
      setShowMarket(!!d.showMarket);
      setShowExtra(!!d.showExtra);
    },
    (d) => !!(d?.v === 6 && d.f && (d.f.customer?.trim() || d.f.recvAmount?.trim() || d.f.reference?.trim() || d.f.notes?.trim() || d.f.payAmount?.trim())),
    !editing,
  );
  const discardDraft = () => {
    draft.clear();
    setF(withRates(blank()));
    setDateTouched(false);
    setMore(false);
    setShowMarket(false);
    setShowExtra(false);
    setSubmitted(false);
    customerRef.current?.focus();
  };

  // أول تحميل: الأسعار المحفوظة + زبون من الرابط
  const initRef = useRef(false);
  useEffect(() => {
    if (editing || initRef.current || !fxMemo || !inMemo || !custMemo || !customers) return;
    initRef.current = true;
    if (draft.restoredAt) return; // مسودة مسترجعة: نتركها كما كتبها المستخدم
    const preId = params.get('customer');
    const pre = preId ? customers.find((c) => c.id === preId) : undefined;
    setF((s) => {
      let n = withRates(s);
      if (pre) n = { ...n, customer: pre.name, pValue: formatPercent(pre.commissionBp ?? defaultCommissionBp) };
      return n;
    });
    if (pre) setTimeout(() => amountRef.current?.focus(), 50);
    else customerRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fxMemo, inMemo, custMemo, customers]);

  // تحميل العملية عند التعديل
  const existing = useLiveQuery(() => (id ? db.operations.get(id) : undefined), [id]);
  const existingPay = useLiveQuery(
    async () => (id ? (await db.payments.where('operationId').equals(id).sortBy('createdAt')).find((p) => p.status === 'active') ?? null : null),
    [id],
  );
  const loadedRef = useRef(false);
  useEffect(() => {
    if (!existing || existingPay === undefined || loadedRef.current) return;
    loadedRef.current = true;
    const acc = existing.currency;
    const recvCurrency = existing.recvCurrency ?? acc;
    const rd = cur(recvCurrency).decimals;
    const ad = cur(acc).decimals;
    const p = existingPay;
    const pd = p ? cur(p.payoutCurrency).decimals : 2;
    const full = !!p && p.settled === existing.due;
    const mode = existing.pricingMode ?? existing.commissionMode;
    const pricing: Pricing = mode === 'rate' ? 'cut' : mode;
    const cutIn = pricing === 'cut' && recvCurrency !== acc;
    const cutOut = pricing === 'cut' && !cutIn;
    setF({
      customer: existing.customerName,
      recvAmount: toInputString(existing.recvAmount ?? existing.amount, rd),
      recvCurrency,
      method: existing.method,
      kind: existing.kind ?? '',
      pricing,
      pValue: pricing === 'percent' && existing.commissionBp != null ? formatPercent(existing.commissionBp) : pricing === 'fixed' ? toInputString(existing.commission, ad) : formatPercent(defaultCommissionBp),
      merchantRate: existing.inRate ? formatRate(existing.inRate) : cutOut && p?.marketRate ? formatRate(p.marketRate) : '',
      customerRate: cutIn && existing.customerRate ? formatRate(existing.customerRate) : cutOut && p?.rate ? formatRate(p.rate) : '',
      inFeeMode: existing.inFeeMode ?? (existing.inFee ? 'fixed' : 'percent'),
      inFee: existing.inFeeMode === 'percent' && existing.inFeeBp ? formatPercent(existing.inFeeBp) : existing.inFee ? toInputString(existing.inFee, ad) : '',
      extraCost: existing.extraCost ? toInputString(existing.extraCost, ad) : '',
      payMode: !p ? 'later' : full ? 'full' : 'partial',
      payCurrency: p?.payoutCurrency ?? acc,
      payMethod: p?.method ?? outMethods[0]?.name ?? '',
      payKind: p?.kind ?? '',
      rate: !cutOut && p?.rate ? formatRate(p.rate) : '',
      marketRate: !cutOut && p?.marketRate ? formatRate(p.marketRate) : '',
      // المبلغ المحفوظ يُعرض كما هو (لا يُعاد حسابه من السعر)
      payAmount: p && (!full || p.payoutCurrency !== acc) ? toInputString(p.payoutAmount, pd) : '',
      payFeeMode: p?.feeMode ?? (p?.fee ? 'fixed' : 'percent'),
      payFee: p?.feeMode === 'percent' && p.feeBp ? formatPercent(p.feeBp) : p?.fee ? toInputString(p.fee, ad) : '',
      date: toLocalInput(existing.date),
      reference: existing.reference ?? '',
      notes: existing.notes ?? '',
    });
    setShowMarket(!cutOut && !!p?.marketRate);
    setShowInKind(!!existing.kind);
    setShowOutKind(!!p?.kind);
    setShowExtra(!!existing.extraCost);
    setMore(!!(existing.reference || existing.notes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing, existingPay, cur, outMethods]);

  // ─── الزبون ───
  const name = f.customer.trim().replace(/\s+/g, ' ');
  const customer: Customer | undefined = customers?.find((c) => c.name === name);
  const matches = useMemo(() => {
    if (!customers) return [];
    const q = normalizeDigits(name.toLowerCase());
    const list = q ? customers.filter((c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(q)) : customers;
    return list.filter((c) => c.name !== name).slice(0, 6);
  }, [customers, name]);
  const balances = useMemo(() => customerBalances((allOps ?? []).filter((o) => o.id !== id), (allPays ?? []).filter((p) => !id || p.operationId !== id)), [allOps, allPays, id]);
  const prevBalance = customer ? balances.get(customer.id) ?? {} : {};

  const chooseCustomer = (c: Customer) => {
    setF((s) => ({ ...s, customer: c.name, pValue: s.pricing === 'percent' ? formatPercent(c.commissionBp ?? defaultCommissionBp) : s.pValue }));
    setSuggest(false);
    setTimeout(() => amountRef.current?.focus(), 30);
  };

  // ─── الحساب الفوري ───
  const convert = isForeign(f.recvCurrency);
  const acc = accountOf(f.recvCurrency);
  const cutSide = cutSideOf(f);
  const rc = cur(f.recvCurrency);
  const ac = cur(acc);
  const pc = cur(f.payCurrency);
  const same = f.payCurrency === acc;
  const foreignCode = cutSide === 'in' ? f.recvCurrency : f.payCurrency; // العملة التي يُحسب عليها القص
  const fc = cur(foreignCode);
  const received = parseMoney(f.recvAmount, rc.decimals);
  const merchant = parseRate(f.merchantRate);
  const custRate = parseRate(f.customerRate);
  const pValue = f.pricing === 'percent' ? parsePercent(f.pValue) : f.pricing === 'fixed' ? parseMoney(f.pValue, ac.decimals) : 0;
  const feeFrom = (mode: FeeMode, v: string): Fee | null => {
    if (!v.trim()) return null;
    const n = mode === 'percent' ? parsePercent(v) : parseMoney(v, ac.decimals);
    return n == null ? null : { mode, value: n };
  };
  const inFeeObj = feeFrom(f.inFeeMode, f.inFee);
  const payFeeObj = feeFrom(f.payFeeMode, f.payFee);
  const extra = f.extraCost.trim() ? parseMoney(f.extraCost, ac.decimals) : 0;
  const deal = calcDeal({
    received: received ?? 0,
    recvDecimals: rc.decimals,
    convert,
    accountDecimals: ac.decimals,
    inRate: convert ? merchant : null,
    pricing: cutSide === 'in' ? 'rate' : f.pricing === 'cut' ? 'fixed' : f.pricing,
    pricingValue: cutSide === 'in' ? custRate : f.pricing === 'cut' ? 0 : pValue,
    inFee: inFeeObj,
    extraCost: extra ?? 0,
  });
  const due = deal.due;
  const typedAmount = f.payAmount.trim() ? parseMoney(f.payAmount, pc.decimals) : null;
  // «كامل» بعملة أخرى: إن كتبتَ المبلغ المحوَّل بنفسك يُستنتج السعر منه
  const amountDrives = f.payMode === 'full' && !same && typedAmount != null && typedAmount > 0;
  const enteredRate = cutSide === 'out' ? custRate : parseRate(f.rate);
  const rate = same ? null : amountDrives ? deriveRate(due, ac.decimals, typedAmount!, pc.decimals) : enteredRate;
  const myRate = same ? null : cutSide === 'out' ? merchant : showMarket && f.marketRate ? parseRate(f.marketRate) : null;
  const payout = calcPayout({
    due,
    decimals: ac.decimals,
    mode: f.payMode,
    sameCurrency: same,
    payoutDecimals: pc.decimals,
    rate,
    partialAmount: f.payMode === 'partial' ? typedAmount : null,
    fullAmount: amountDrives ? typedAmount : null,
  });
  const paid = f.payMode !== 'later' && payout.ok && payout.payoutAmount > 0;
  const rateProfit = paid && !same ? cutProfit(payout.settled, ac.decimals, payout.payoutAmount, pc.decimals, myRate) : 0;
  const payFee = paid ? feeOf(payout.settled, payFeeObj) : 0;
  const keep = deal.charged - deal.inFee - deal.extraCost; // ما يبقى لي من العمولة بعد الوسيط
  const net = deal.profit + rateProfit - payFee; // ربحي الصافي بالدولار/عملة الحساب
  const netPct = deal.gross > 0 ? Math.round((net * 10000) / deal.gross) : 0;
  const newBalance = { ...prevBalance, [acc]: (prevBalance[acc] ?? 0) + payout.remaining };
  const sym = (code: string) => cur(code).symbol;
  const pct = (bp: number) => `${formatMoney(bp, 2, { grouping: false, trimZeros: true })}%`;

  const errors = {
    customer: !name ? 'اكتب اسم الزبون' : null,
    amount: received == null || received <= 0 ? (f.recvAmount ? `مبلغ غير صالح (حتى ${rc.decimals} خانات عشرية)` : 'أدخل المبلغ الذي وصلك') : null,
    method: !f.method.trim() ? 'اختر أو اكتب كيف وصلك المبلغ' : null,
    merchant: (convert || cutSide === 'out') && !merchant ? `اكتب سعر القص من التاجر (كم ${fc.name} = 1 ${ac.name})` : null,
    customerRate: cutSide && !custRate && !(cutSide === 'out' && amountDrives) ? `اكتب سعر القص للزبون (كم ${fc.name} = 1 ${ac.name})` : null,
    cutCurrency: cutSide === 'out' && f.payMode !== 'later' && same ? 'للقص على التحويل اختر عملة أجنبية في «حوّلت للزبون»' : null,
    pricing: f.pricing === 'percent' ? (pValue == null || pValue < 0 || pValue > 10000 ? 'نسبة غير صالحة' : null) : f.pricing === 'fixed' ? (pValue == null || pValue < 0 ? 'مبلغ غير صالح' : null) : null,
    inFee: f.inFee.trim() && !inFeeObj ? 'قيمة غير صالحة' : null,
    payFee: f.payFee.trim() && !payFeeObj ? 'قيمة غير صالحة' : null,
    extra: f.extraCost.trim() && extra == null ? 'مبلغ غير صالح' : null,
    rate: f.payMode !== 'later' && !same && cutSide !== 'out' && !rate ? 'اكتب السعر أو المبلغ الذي حوّلته' : showMarket && f.marketRate && cutSide !== 'out' && !parseRate(f.marketRate) ? 'سعر غير صالح' : null,
    payAmount: f.payMode === 'partial' && (typedAmount == null || typedAmount <= 0) ? 'اكتب المبلغ الذي حوّلته' : f.payAmount.trim() && typedAmount == null ? 'مبلغ غير صالح' : null,
    payMethod: f.payMode !== 'later' && !f.payMethod.trim() ? 'اختر أو اكتب نوع التحويل' : null,
  };
  const hasError = Object.values(errors).some(Boolean);
  const err = (k: keyof typeof errors) => (submitted ? errors[k] : null);

  // تغيير الطريقة يملأ تكلفتها الافتراضية (إن لم تكتب قيمة بنفسك)
  const chooseInMethod = (v: string) =>
    setF((s) => {
      const keepIt = s.inFee.trim() && s.inFee !== methodFee(s.method, 'in');
      return { ...s, method: v, inFee: keepIt ? s.inFee : methodFee(v, 'in'), inFeeMode: keepIt ? s.inFeeMode : 'percent' };
    });
  const choosePayMethod = (v: string) =>
    setF((s) => {
      const keepIt = s.payFee.trim() && s.payFee !== methodFee(s.payMethod, 'out');
      return { ...s, payMethod: v, payFee: keepIt ? s.payFee : methodFee(v, 'out'), payFeeMode: keepIt ? s.payFeeMode : 'percent' };
    });
  const chooseRecvCurrency = (v: string) =>
    setF((s) => {
      const account = accountOf(v);
      const payCurrency = prefs.payoutCurrency?.[account] ?? (s.payCurrency === accountOf(s.recvCurrency) ? account : s.payCurrency);
      return withRates({ ...s, recvCurrency: v, payCurrency, pricing: defaultPricing(v, payCurrency) });
    });
  const choosePayCurrency = (v: string) =>
    setF((s) => {
      // التحويل بعملة أجنبية يبدأ بسعر القص، والعودة للدولار/الشيكل تعيد النسبة
      const pricing: Pricing = isForeign(s.recvCurrency) ? s.pricing : isForeign(v) ? 'cut' : s.pricing === 'cut' ? 'percent' : s.pricing;
      return withRates({ ...s, payCurrency: v, pricing });
    });
  const choosePricing = (v: Pricing) =>
    setF((s) => withRates({ ...s, pricing: v, pValue: v === 'percent' ? formatPercent(customer?.commissionBp ?? defaultCommissionBp) : v === 'fixed' ? '' : s.pValue }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (hasError || received == null || !deal.ok) return toast('أكمل الحقول المطلوبة', 'error');
    const op: OperationInput = {
      date: fromLocalInput(f.date),
      kind: f.kind.trim() || undefined,
      method: f.method.trim(),
      reference: f.reference.trim() || undefined,
      amount: deal.gross,
      currency: acc,
      recvAmount: received,
      recvCurrency: f.recvCurrency,
      inRate: convert ? merchant! : undefined,
      pricingMode: f.pricing === 'cut' ? 'rate' : f.pricing,
      customerRate: cutSide === 'in' ? custRate! : undefined,
      commissionMode: f.pricing === 'fixed' || f.pricing === 'cut' ? 'fixed' : 'percent',
      commissionBp: f.pricing === 'percent' ? pValue! : undefined,
      commission: deal.charged,
      due,
      inFee: deal.inFee,
      inFeeMode: inFeeObj?.mode,
      inFeeBp: inFeeObj?.mode === 'percent' ? inFeeObj.value : undefined,
      extraCost: deal.extraCost,
      profit: deal.profit,
      notes: f.notes.trim() || undefined,
    };
    const pay: PaymentInput | null = !paid
      ? null
      : {
          date: fromLocalInput(f.date),
          currency: acc,
          settled: payout.settled,
          payoutCurrency: f.payCurrency,
          payoutAmount: payout.payoutAmount,
          rate: same ? undefined : rate!,
          marketRate: myRate ?? undefined,
          rateProfit: rateProfit || undefined,
          fee: payFee,
          feeMode: payFeeObj?.mode,
          feeBp: payFeeObj?.mode === 'percent' ? payFeeObj.value : undefined,
          kind: f.payKind.trim() || undefined,
          method: f.payMethod.trim(),
        };
    setSaving(true);
    try {
      // ما كتبه المستخدم من طرق جديدة يُضاف للقائمة
      await ensureMethod(op.method, 'in');
      if (pay) await ensureMethod(pay.method, 'out');
      let customerId: string;
      if (editing) {
        await updateOperation(id!, name, op, pay);
        customerId = (await db.customers.where('name').equals(name).first())!.id;
      } else {
        customerId = (await createOperation(name, op, pay)).customer.id;
      }
      // نسبة الزبون تُحفظ له للمرة القادمة؛ والأسعار تُحفظ لكل زوج عملات
      if (f.pricing === 'percent' && pValue != null) await updateCustomer(customerId, { commissionBp: pValue });
      const now = new Date().toISOString();
      if (convert && merchant) await setSetting(IN_RATES_KEY, rememberRate(inMemo, f.recvCurrency, acc, merchant, null, now));
      if (cutSide === 'in' && custRate) await setSetting(CUST_RATES_KEY, rememberRate(custMemo, f.recvCurrency, acc, custRate, null, now));
      if (pay && !same && rate) await setSetting(FX_MEMORY_KEY, rememberRate(fxMemo, acc, f.payCurrency, rate, myRate, now));
      if (editing) {
        toast('حُفظت التعديلات');
        nav(-1);
      } else {
        savePrefs({
          currency: f.recvCurrency,
          method: f.method,
          payoutMode: f.payMode === 'partial' ? 'full' : f.payMode,
          payoutCurrency: { ...(prefs.payoutCurrency ?? {}), [acc]: f.payCurrency },
          payoutMethod: f.payMode !== 'later' ? f.payMethod : prefs.payoutMethod,
        });
        draft.clear();
        toast(`حُفظت عملية ${name} ✓`);
        // نفس العملات والطرق والأسعار والتكاليف تبقى للعملية التالية؛ والتاريخ المختار يدوياً يبقى أيضاً
        setF({
          ...blank(),
          recvCurrency: f.recvCurrency,
          method: f.method.trim(),
          pricing: f.pricing,
          pValue: f.pricing === 'percent' ? formatPercent(defaultCommissionBp) : f.pValue,
          merchantRate: f.merchantRate,
          customerRate: cutSide === 'out' && amountDrives && rate ? formatRate(rate) : f.customerRate,
          inFeeMode: f.inFeeMode,
          inFee: f.inFee,
          payCurrency: f.payCurrency,
          payMethod: f.payMethod.trim(),
          rate: cutSide !== 'out' && !same && rate ? formatRate(rate) : '',
          marketRate: f.marketRate,
          payFeeMode: f.payFeeMode,
          payFee: f.payFee,
          date: dateTouched ? f.date : toLocalInput(),
        });
        setSubmitted(false);
        setMore(false);
        setShowInKind(false);
        setShowOutKind(false);
        setShowExtra(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
        customerRef.current?.focus();
      }
    } catch (e2) {
      toast((e2 as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (editing && (existing === undefined || existingPay === undefined)) return null;
  if (editing && existing?.status === 'cancelled') return <p className="text-muted">لا يمكن تعديل عملية ملغاة.</p>;

  // اقتراحات «الوصف»: ما استخدمته سابقاً + بدايات افتراضية
  const used = (vals: (string | undefined)[], starters: string[]) => [...new Set([...vals.filter((v): v is string => !!v), ...starters])].slice(0, 8);
  const inKinds = used((allOps ?? []).map((o) => o.kind), ['حوالة', 'أمانة', 'سداد دين', 'دفعة']);
  const outKinds = used((allPays ?? []).map((p) => p.kind), ['تحويل', 'تسليم باليد', 'دفعة']);
  const currencyChips = activeCurrencies.map((x) => ({ value: x.code, label: x.name }));
  const rateLabel = (who: string) => `${who}: 1 ${ac.symbol} = ؟ ${fc.symbol}`;
  const pricingSummary =
    f.pricing === 'percent' && pValue != null ? ` (${pct(pValue)})` : f.pricing === 'cut' && cutSide === 'in' && custRate ? ` (قص ${formatRate(custRate)})` : f.pricing === 'cut' ? ' (بالقص)' : '';

  return (
    <form onSubmit={submit} noValidate className="mx-auto max-w-3xl pb-24 md:pb-0">
      <PageTitle>{editing ? 'تعديل عملية' : 'عملية جديدة'}</PageTitle>
      {!editing && <DraftNotice at={draft.restoredAt} onDiscard={discardDraft} />}

      <div className="grid gap-4 md:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          {/* التاريخ والزبون */}
          <section className="card space-y-4">
            <DateField
              value={f.date}
              onChange={(v) => {
                set('date', v);
                setDateTouched(true);
              }}
            />
            <div>
              <Field label="الزبون" error={err('customer')}>
                <div className="relative">
                  <input
                    ref={customerRef}
                    className="input pe-12"
                    value={f.customer}
                    onChange={(e) => {
                      set('customer', e.target.value);
                      setSuggest(true);
                    }}
                    onFocus={() => setSuggest(true)}
                    onBlur={() => setTimeout(() => setSuggest(false), 150)}
                    placeholder="اسم الزبون (جديد أو قديم)"
                    autoComplete="off"
                  />
                  {name && (
                    <span className="absolute end-2 top-1/2 -translate-y-1/2">
                      {customer ? <Avatar name={customer.name} size={34} /> : <span className="rounded-full bg-gold/25 px-2 py-0.5 text-xs font-semibold text-pending-ink">زبون جديد</span>}
                    </span>
                  )}
                </div>
              </Field>
              {suggest && matches.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {matches.map((m) => (
                    <button key={m.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => chooseCustomer(m)} className="flex items-center gap-2 rounded-full border border-card-border bg-paper py-1 pe-3 ps-1 text-sm font-semibold">
                      <Avatar name={m.name} size={28} /> {m.name}
                    </button>
                  ))}
                </div>
              )}
              {customer && Object.values(prevBalance).some((v) => v !== 0) && (
                <p className="mt-2 rounded-2xl bg-pending-bg px-3 py-2 text-sm font-medium text-pending-ink">
                  رصيد سابق له عندي: <MoneyList values={prevBalance} className="font-bold" />
                </p>
              )}
            </div>
          </section>

          {/* ١. وصلني */}
          <Step title="وصلني من الزبون" icon="inbox" tone="in">
            <Field label="كم وصلك؟" error={err('amount')}>
              <div className="relative">
                <MoneyInput ref={amountRef} value={f.recvAmount} onChange={(e) => set('recvAmount', e.target.value)} placeholder="0" className="pr-20 text-3xl font-bold" />
                <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-base font-semibold text-muted" dir="ltr">
                  {sym(f.recvCurrency)}
                </span>
              </div>
            </Field>
            <div>
              <span className="label">العملة</span>
              <Chips small value={f.recvCurrency} onChange={chooseRecvCurrency} options={currencyChips} />
              <p className="mt-1.5 text-xs text-muted">USDT يُحسب دولاراً. العملات غير الدولار والشيكل تُحسب بسعر القص.</p>
            </div>
            <FreeChoice label="وصلني عن طريق" value={f.method} options={inMethodNames} onChange={chooseInMethod} limit={6} placeholder="مثلاً: وسيط المغرب، بنك أمريكي…" error={err('method')} />
            {showInKind || f.kind ? (
              <FreeChoice label="وصف (اختياري)" value={f.kind} options={inKinds} onChange={(v) => set('kind', v)} placeholder="مثلاً: أمانة، سداد…" />
            ) : (
              <button type="button" className="text-sm font-medium text-muted underline" onClick={() => setShowInKind(true)}>
                + وصف لما وصلني (حوالة، أمانة، سداد…)
              </button>
            )}
          </Step>

          {/* ٢. العمولة: ما آخذه من الزبون وما يأخذه الوسيط منها */}
          <Step title="العمولة" icon="chart" tone="plain" hint="ما آخذه من الزبون، وما يأخذه الوسيط منه، وما يبقى لي">
            <Chips
              value={f.pricing}
              onChange={choosePricing}
              options={[
                { value: 'percent', label: 'نسبة %' },
                { value: 'fixed', label: 'مبلغ' },
                { value: 'cut', label: 'سعر قص' },
              ]}
            />

            {f.pricing !== 'cut' ? (
              <>
                {convert && (
                  <Field label={rateLabel('سعر القص من التاجر')} error={err('merchant')} hint="لتحويل ما وصلني إلى دولار">
                    <MoneyInput value={f.merchantRate} onChange={(e) => set('merchantRate', e.target.value)} placeholder="11.5" className="text-xl" />
                  </Field>
                )}
                <Field label={f.pricing === 'percent' ? 'آخذ من الزبون %' : `آخذ من الزبون (${sym(acc)})`} error={err('pricing')}>
                  <MoneyInput value={f.pValue} onChange={(e) => set('pValue', e.target.value)} className="text-xl" />
                </Field>
              </>
            ) : (
              <div className="rounded-2xl bg-paper p-3">
                <p className="mb-3 text-sm text-muted">
                  القص على <b className="text-ink">{fc.name}</b> {cutSide === 'in' ? '(ما وصلني)' : '(ما أحوّله للزبون)'} — الربح هو الفرق بين السعرين، ويُحسب بالدولار.
                </p>
                {err('cutCurrency') ? (
                  <p className="mb-3 rounded-xl bg-pending-bg px-3 py-2 text-sm font-medium text-pending-ink">{err('cutCurrency')}</p>
                ) : null}
                <div className="grid grid-cols-2 gap-3">
                  <Field label={rateLabel('من التاجر')} error={err('merchant')}>
                    <MoneyInput value={f.merchantRate} onChange={(e) => set('merchantRate', e.target.value)} placeholder={cutSide === 'in' ? '11.5' : '50'} className="text-xl" />
                  </Field>
                  <Field label={rateLabel('للزبون')} error={err('customerRate')}>
                    <MoneyInput
                      value={cutSide === 'out' && amountDrives && rate ? formatRate(rate) : f.customerRate}
                      onChange={(e) => setF((s) => ({ ...s, customerRate: e.target.value, payAmount: s.payMode === 'full' ? '' : s.payAmount }))}
                      placeholder={cutSide === 'in' ? '13' : '48'}
                      className={cx('text-xl', cutSide === 'out' && amountDrives && 'text-muted')}
                    />
                  </Field>
                </div>
              </div>
            )}

            <FeeInput
              label="عمولة الوسيط"
              sub={`على ما وصلني${f.method ? ` · ${f.method}` : ''}`}
              mode={f.inFeeMode}
              value={f.inFee}
              onMode={(m) => setF((s) => ({ ...s, inFeeMode: m, inFee: '' }))}
              onValue={(v) => set('inFee', v)}
              computed={deal.inFee}
              currency={acc}
              error={err('inFee')}
              hint={methodFee(f.method, 'in') ? 'من إعدادات الطريقة — يمكنك تعديلها هنا' : undefined}
            />
            {showExtra || f.extraCost ? (
              <Field label={`تكاليف أخرى (${sym(acc)})`} error={err('extra')}>
                <MoneyInput value={f.extraCost} onChange={(e) => set('extraCost', e.target.value)} placeholder="0" />
              </Field>
            ) : (
              <button type="button" className="text-sm font-medium text-muted underline" onClick={() => setShowExtra(true)}>
                + تكاليف أخرى
              </button>
            )}

            {/* خلاصة العمولة */}
            <div className="rounded-2xl bg-primary/5 p-3 text-sm dark:bg-gold/10">
              {convert && deal.ok && (
                <div className="flex justify-between py-0.5 text-muted">
                  <span>وصلني بالدولار (سعر التاجر)</span>
                  <Money value={deal.gross} currency={acc} />
                </div>
              )}
              {cutSide !== 'out' ? (
                <>
                  <div className="flex justify-between py-0.5">
                    <span>آخذ من الزبون{pricingSummary}</span>
                    <Money value={deal.charged} currency={acc} className="font-semibold" />
                  </div>
                  {deal.inFee + deal.extraCost > 0 && (
                    <div className="flex justify-between py-0.5 text-muted">
                      <span>− للوسيط والتكاليف</span>
                      <Money value={deal.inFee + deal.extraCost} currency={acc} />
                    </div>
                  )}
                  <div className="mt-1 flex justify-between border-t border-card-border pt-1.5 font-bold">
                    <span>{keep < 0 ? 'خسارة من العمولة' : 'يبقى لي'}</span>
                    <Money value={Math.abs(keep)} currency={acc} tone={keep >= 0 ? 'income' : undefined} />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between py-0.5">
                    <span>ربحي من القص</span>
                    <Money value={rateProfit} currency={acc} className="font-semibold" />
                  </div>
                  {deal.inFee + deal.extraCost > 0 && (
                    <div className="flex justify-between py-0.5 text-muted">
                      <span>− للوسيط والتكاليف</span>
                      <Money value={deal.inFee + deal.extraCost} currency={acc} />
                    </div>
                  )}
                  <div className="mt-1 flex justify-between border-t border-card-border pt-1.5 font-bold">
                    <span>يبقى لي</span>
                    <Money value={rateProfit - deal.inFee - deal.extraCost} currency={acc} tone="income" />
                  </div>
                </>
              )}
              <div className="mt-2 flex justify-between rounded-xl bg-card px-2.5 py-1.5">
                <span className="font-semibold">المستحق للزبون</span>
                <Money value={due} currency={acc} className="font-bold" />
              </div>
            </div>
          </Step>

          {/* ٣. حوّلت له */}
          <Step title="حوّلت للزبون" icon="send" tone="out">
            <Chips
              value={f.payMode}
              onChange={(v) => setF((s) => ({ ...s, payMode: v, payAmount: v === s.payMode ? s.payAmount : '' }))}
              options={[
                { value: 'full', label: 'كامل المستحق' },
                { value: 'partial', label: 'جزء منه' },
                { value: 'later', label: 'لم أحوّل بعد' },
              ]}
            />
            {f.payMode === 'later' ? (
              <p className="rounded-2xl bg-pending-bg px-3 py-2.5 text-sm font-medium text-pending-ink">
                يبقى المستحق <Money value={due} currency={acc} className="font-bold" /> رصيداً له عندك، وتحوّله لاحقاً من صفحة الزبون.
              </p>
            ) : (
              <>
                <div>
                  <span className="label">حوّلت له بعملة</span>
                  <Chips small value={f.payCurrency} onChange={choosePayCurrency} options={currencyChips} />
                </div>
                <FreeChoice label="عن طريق" value={f.payMethod} options={outMethodNames} onChange={choosePayMethod} limit={6} placeholder="مثلاً: بنك القاهرة، إنستاباي…" error={err('payMethod')} />

                {same ? (
                  f.payMode === 'partial' && (
                    <Field label={`كم حوّلت له؟ (${sym(f.payCurrency)})`} error={err('payAmount')}>
                      <MoneyInput value={f.payAmount} onChange={(e) => set('payAmount', e.target.value)} className="text-xl font-bold" />
                    </Field>
                  )
                ) : cutSide === 'out' ? (
                  <Field label={`كم حوّلت؟ (${sym(f.payCurrency)})`} error={err('payAmount')} hint={f.payMode === 'full' ? 'يُحسب من سعر القص للزبون، أو اكتب المبلغ فيُحسب السعر' : 'اكتب المبلغ الذي حوّلته'}>
                    <MoneyInput
                      value={f.payAmount}
                      onChange={(e) => set('payAmount', e.target.value)}
                      placeholder={f.payMode === 'full' && payout.ok && payout.payoutAmount > 0 ? toInputString(payout.payoutAmount, pc.decimals) : '0'}
                      className="text-xl font-bold"
                    />
                  </Field>
                ) : (
                  <div className="rounded-2xl bg-paper p-3">
                    <div className="grid grid-cols-2 gap-3">
                      <Field label={`كم حوّلت؟ (${sym(f.payCurrency)})`} error={err('payAmount')}>
                        <MoneyInput
                          value={f.payAmount}
                          onChange={(e) => set('payAmount', e.target.value)}
                          placeholder={f.payMode === 'full' && payout.ok && payout.payoutAmount > 0 ? toInputString(payout.payoutAmount, pc.decimals) : '0'}
                          className="text-xl font-bold"
                        />
                      </Field>
                      <Field label={`السعر: 1 ${sym(acc)} =`} error={err('rate')}>
                        <MoneyInput
                          value={amountDrives && rate ? formatRate(rate) : f.rate}
                          onChange={(e) => setF((s) => ({ ...s, rate: e.target.value, payAmount: s.payMode === 'full' ? '' : s.payAmount }))}
                          placeholder="0"
                          className={cx('text-xl', amountDrives && 'text-muted')}
                        />
                      </Field>
                    </div>
                    <p className="mt-2 text-xs text-muted">اكتب السعر فيُحسب المبلغ، أو اكتب المبلغ فيُحسب السعر.</p>
                    {showMarket ? (
                      <Field label="سعر التاجر/السوق (لحساب ربح فرق السعر)" hint="اختياري" className="mt-3">
                        <MoneyInput value={f.marketRate} onChange={(e) => set('marketRate', e.target.value)} />
                      </Field>
                    ) : (
                      <button type="button" className="mt-2 text-sm font-medium text-muted underline" onClick={() => setShowMarket(true)}>
                        + سعر التاجر (لحساب ربح فرق السعر)
                      </button>
                    )}
                  </div>
                )}

                <FeeInput
                  label="رسوم التحويل"
                  sub={`على ما حوّلته${f.payMethod ? ` · ${f.payMethod}` : ''}`}
                  mode={f.payFeeMode}
                  value={f.payFee}
                  onMode={(m) => setF((s) => ({ ...s, payFeeMode: m, payFee: '' }))}
                  onValue={(v) => set('payFee', v)}
                  computed={payFee}
                  currency={acc}
                  error={err('payFee')}
                />

                {showOutKind || f.payKind ? (
                  <FreeChoice label="وصف التحويل (اختياري)" value={f.payKind} options={outKinds} onChange={(v) => set('payKind', v)} />
                ) : (
                  <button type="button" className="text-sm font-medium text-muted underline" onClick={() => setShowOutKind(true)}>
                    + وصف للتحويل
                  </button>
                )}
              </>
            )}
          </Step>

          <button type="button" className="btn-ghost w-full" onClick={() => setMore((m) => !m)}>
            {more ? 'إخفاء ▲' : 'رقم مرجعي، ملاحظات ▼'}
          </button>
          {more && (
            <section className="card grid gap-4 sm:grid-cols-2">
              <Field label="رقم مرجعي (اختياري)">
                <input className="input num text-left" dir="ltr" value={f.reference} onChange={(e) => set('reference', e.target.value)} placeholder="TxID / MTCN" />
              </Field>
              <Field label="ملاحظات" className="sm:col-span-2">
                <textarea className="input min-h-[80px] text-base" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
              </Field>
            </section>
          )}
        </div>

        {/* ═══ الإيصال: بالترتيب الطبيعي للعملية ═══ */}
        <aside id="op-summary" className="scroll-mt-24 space-y-3 md:sticky md:top-24 md:self-start">
          <div className="hero rounded-[28px] p-5">
            <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/15 pb-3">
              <p className="font-bold">ملخص العملية</p>
              {name && <span className="truncate text-sm opacity-85">{name}</span>}
            </div>
            <dl>
              <Line label="⬇ وصلني" value={received ? <Money value={received} currency={f.recvCurrency} /> : '—'} sub={f.method && <bdi>{`عن طريق ${f.method}`}</bdi>} strong />
              {convert && <Line indent label={<>بسعر قص التاجر {merchant ? <span className="num">{formatRate(merchant)}</span> : ''}</>} value={deal.ok ? <Money value={deal.gross} currency={acc} /> : '—'} />}

              <div className="my-1.5 border-t border-dashed border-white/20" />
              {cutSide === 'out' ? (
                <Line label="العمولة" value="بسعر القص" tone="dim" />
              ) : (
                <Line label={`آخذ من الزبون${pricingSummary}`} value={<Money value={deal.charged} currency={acc} />} />
              )}
              {deal.inFee > 0 && <Line indent label={`− للوسيط${inFeeObj?.mode === 'percent' ? ` (${pct(inFeeObj.value)})` : ''}`} value={<Money value={deal.inFee} currency={acc} />} />}
              {deal.extraCost > 0 && <Line indent label="− تكاليف أخرى" value={<Money value={deal.extraCost} currency={acc} />} />}
              <Line label="= المستحق للزبون" value={<Money value={due} currency={acc} />} strong />

              <div className="my-1.5 border-t border-dashed border-white/20" />
              {f.payMode === 'later' ? (
                <Line label="⬆ حوّلت له" value="لم أحوّل بعد" tone="dim" />
              ) : (
                <Line
                  label="⬆ حوّلت له"
                  value={paid ? <Money value={payout.payoutAmount} currency={f.payCurrency} /> : '—'}
                  sub={<bdi>{[f.payMethod && `عن طريق ${f.payMethod}`, !same && rate ? `${cutSide === 'out' ? 'قص' : 'السعر'} ${formatRate(rate)}` : ''].filter(Boolean).join(' · ')}</bdi>}
                  strong
                />
              )}
              {rateProfit !== 0 && <Line indent label={`${cutSide === 'out' ? 'ربح القص' : 'ربح فرق السعر'}${myRate ? ` (التاجر ${formatRate(myRate)})` : ''}`} value={<Money value={rateProfit} currency={acc} />} />}
              {payFee > 0 && <Line indent label="− رسوم التحويل" value={<Money value={payFee} currency={acc} />} />}
              <div className={cx('mt-1.5 flex items-center justify-between rounded-2xl px-3 py-2', payout.remaining !== 0 ? 'bg-gold/25' : 'bg-white/10')}>
                <span className="text-sm font-semibold">{payout.remaining < 0 ? 'دفعت له زيادة' : 'الباقي له عندي'}</span>
                <Money value={Math.abs(payout.remaining)} currency={acc} className="font-bold" />
              </div>

              <div className="mt-3 flex items-center justify-between border-t border-white/15 pt-3">
                <span className="font-bold">{net < 0 ? 'خسارتي الصافية' : 'ربحي الصافي'}</span>
                <span className="text-end">
                  <Money value={Math.abs(net)} currency={acc} className={cx('block text-2xl font-bold', net >= 0 ? 'text-gold' : 'text-pending-bg')} />
                  {deal.gross > 0 && <span className="num block text-xs opacity-80">{`${net < 0 ? '−' : ''}${pct(Math.abs(netPct))} من المستلم`}</span>}
                </span>
              </div>
            </dl>
            {customer && Object.values(prevBalance).some((v) => v !== 0) && (
              <p className="mt-3 text-sm opacity-90">
                رصيده الكلي بعد العملية: <MoneyList values={newBalance} className="font-bold" />
              </p>
            )}
          </div>

          <button type="submit" disabled={saving} className="btn-gold hidden w-full py-4 text-lg md:flex">
            <Icon name="check" size={22} /> {editing ? 'حفظ التعديلات' : 'حفظ العملية'}
          </button>
          {editing && (
            <button type="button" className="btn-ghost w-full" onClick={() => nav(-1)}>
              رجوع
            </button>
          )}
        </aside>
      </div>

      {/* شريط ثابت أسفل الشاشة على الجوال (بدل شريط التنقل): ربحي + حفظ — يبقى ظاهراً ولا يغطي المحتوى */}
      <div className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-card-border bg-card/95 px-3 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2 shadow-[0_-6px_20px_-10px_rgb(var(--shadow)/0.35)] backdrop-blur-md md:hidden">
        <div className="mx-auto flex max-w-md items-center gap-3">
          <button
            type="button"
            className="min-w-0 flex-1 rounded-2xl px-2 py-1 text-start leading-tight active:bg-ink/5"
            onClick={() => document.getElementById('op-summary')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            aria-label="عرض ملخص العملية"
          >
            <span className="block text-xs text-muted">{net < 0 ? 'خسارة صافية' : 'ربحي الصافي'} · الملخص ▾</span>
            <Money value={Math.abs(net)} currency={acc} tone={net >= 0 ? 'income' : 'muted'} className="text-lg font-bold" />
          </button>
          <button type="submit" disabled={saving} className="btn-gold shrink-0 px-6 py-3.5">
            <Icon name="check" size={20} /> {editing ? 'حفظ' : 'حفظ العملية'}
          </button>
        </div>
      </div>
    </form>
  );
}
