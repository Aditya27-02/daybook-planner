import { hereRegion } from "@daybook/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  COMMON_CURRENCIES,
  DEFAULT_MONEY_CATEGORIES,
  advanceBillDueDate,
  computeMonthSummaries,
  computeUpcomingBillTasks,
  emptyMoneyState,
  findMoneyDuplicate,
  formatMinorForInput,
  formatMoneyMinor,
  formatSignedMoneyMinor,
  isValidCurrency,
  learnMerchantCategory,
  monthKeyFromDate,
  nextMonthKey,
  normalizeCurrency,
  parseBankCsv,
  parseBillText,
  parseMoneyAmountMinor,
  parseMoneyChatText,
  readIncome,
  parseMoneyDate,
  previousMonthKey,
  suggestCategory,
  todayIsoDate,
  type MoneyConfidence,
  type MoneyEntry,
  type MoneyKind,
  type MoneyOriginal,
  type MoneyRecurrence,
  type MoneySource,
  type MoneySplit,
  type MoneyState,
  type RecurringBill,
  type Task,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";
import {
  preparePhoto,
  readFileAsBase64,
  readPdfBillOnDevice,
  readPhotoBillOnDevice,
} from "./money-reader.js";
import {
  clearMoneyState,
  loadMoneyState,
  saveMoneyState,
  saveTasks,
} from "./storage.js";
import { PaymentsToCheck } from "./phone-cards.js";
import type { PendingPayment } from "./phone-inbox.js";

type Props = {
  payments?: PendingPayment[];
  onPaymentGone?: (id: string) => void;
  db: IDBDatabase | null;
  tasks: Task[];
  onTasks: (next: Task[]) => void;
  bridge?: DaybookNativeBridge;
  now?: Date;
};

type DraftEntry = {
  editingId?: string;
  kind: MoneyKind;
  amountText: string;
  currency: string;
  date: string;
  shop: string;
  category: string;
  notes: string;
  source: MoneySource;
  sourceHash?: string;
  confidence: MoneyConfidence;
  confidenceReasons: string[];
  untrustedNotice?: string;
  splits: { label: string; category: string; amountText: string }[];
  pendingOriginal?: MoneyOriginal;
};

type CsvDraftRow = {
  key: string;
  selected: boolean;
  kind: MoneyKind;
  amountText: string;
  currency: string;
  date: string;
  shop: string;
  category: string;
  notes: string;
  sourceHash: string;
  confidence: MoneyConfidence;
  confidenceReasons: string[];
  duplicateOf: MoneyEntry | null;
};

function currentMonthKey(now: Date): string {
  return (
    `${String(now.getFullYear()).padStart(4, "0")}-` +
    `${String(now.getMonth() + 1).padStart(2, "0")}`
  );
}

function makeDraftFromCandidate(
  candidate: {
    kind: MoneyKind;
    amountMinor: number | null;
    currency: string;
    date: string;
    shop: string;
    category: string;
    notes?: string;
    source: MoneySource;
    sourceHash?: string;
    confidence: MoneyConfidence;
    confidenceReasons: string[];
    untrustedNotice?: string;
  },
  pendingOriginal?: MoneyOriginal,
): DraftEntry {
  return {
    kind: candidate.kind,
    amountText:
      candidate.amountMinor !== null
        ? formatMinorForInput(candidate.amountMinor)
        : "",
    currency: candidate.currency,
    date: candidate.date,
    shop: candidate.shop,
    category: candidate.category,
    notes: candidate.notes ?? "",
    source: candidate.source,
    sourceHash: candidate.sourceHash,
    confidence: candidate.confidence,
    confidenceReasons: candidate.confidenceReasons,
    untrustedNotice: candidate.untrustedNotice,
    splits: [],
    pendingOriginal,
  };
}

export function MoneyScreen({
  db,
  tasks,
  onTasks,
  bridge,
  now = new Date(),
  payments = [],
  onPaymentGone,
}: Props) {
  const [state, setState] = useState<MoneyState>(emptyMoneyState);
  const [loaded, setLoaded] = useState(false);
  const [unlocked, setUnlocked] = useState(true);
  const [monthKey, setMonthKey] = useState(() => currentMonthKey(now));
  const monthName = new Date(`${monthKey}-15T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const [quickText, setQuickText] = useState("");
  const [emailBillText, setEmailBillText] = useState("");
  const [draft, setDraft] = useState<DraftEntry | null>(null);
  const [csvRows, setCsvRows] = useState<CsvDraftRow[] | null>(null);
  const [budgetCurrency, setBudgetCurrency] = useState(() => hereRegion().currency);
  const [budgetInput, setBudgetInput] = useState("");
  const [billName, setBillName] = useState("");
  const [billAmount, setBillAmount] = useState("");
  const [billCurrency, setBillCurrency] = useState(() => hereRegion().currency);
  const [billCategory, setBillCategory] = useState("Utilities");
  const [billRecurrence, setBillRecurrence] =
    useState<MoneyRecurrence>("monthly");
  const [billDueDate, setBillDueDate] = useState(() => todayIsoDate(now));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const taskListRef = useRef(tasks);
  taskListRef.current = tasks;

  const isAndroid = /Android/i.test(navigator.userAgent);
  const supportsDeviceLock =
    isAndroid && typeof bridge?.authenticateMoneyLock === "function";

  useEffect(() => {
    if (!db) {
      setLoaded(false);
      return;
    }
    let active = true;
    loadMoneyState(db)
      .then((saved) => {
        if (!active) return;
        setState(saved);
        setBudgetCurrency(saved.defaultCurrency);
        setBillCurrency(saved.defaultCurrency);
        setUnlocked(!saved.lockEnabled);
        setLoaded(true);
        setError("");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not load Money data.",
        );
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [db]);

  async function persist(next: MoneyState): Promise<boolean> {
    if (!db) {
      setError("Local storage is still opening. Try again in a moment.");
      return false;
    }
    try {
      await saveMoneyState(db, next);
      setState(next);
      return true;
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save Money data.",
      );
      return false;
    }
  }

  const summaries = useMemo(
    () => computeMonthSummaries(state.entries, state.budgets, monthKey),
    [state.entries, state.budgets, monthKey],
  );

  const monthEntries = useMemo(
    () =>
      state.entries
        .filter((entry) => monthKeyFromDate(entry.date) === monthKey)
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
    [state.entries, monthKey],
  );

  const draftDuplicate = useMemo(() => {
    if (!draft || draft.editingId) return null;
    const parsed = parseMoneyAmountMinor(draft.amountText, draft.currency);
    if (!parsed || parsed.amountMinor <= 0) return null;
    const normalizedDate = parseMoneyDate(draft.date) ?? draft.date;
    const existing = state.entries;
    return findMoneyDuplicate(existing, {
      kind: draft.kind,
      amountMinor: parsed.amountMinor,
      currency: normalizeCurrency(draft.currency, state.defaultCurrency),
      date: normalizedDate,
      shop: draft.shop,
      sourceHash: draft.sourceHash,
    });
  }, [draft, state.entries, state.defaultCurrency]);

  async function handleUnlock() {
    setError("");
    if (bridge?.authenticateMoneyLock) {
      const res = await bridge.authenticateMoneyLock({
        title: "Unlock Money",
        subtitle: "Confirm with fingerprint, face, or PIN.",
      });
      if (res.authenticated) {
        setUnlocked(true);
        setMessage("Money unlocked.");
        return;
      }
      if (res.errorCode === "cancelled") {
        setError("Unlock cancelled.");
      } else if (res.errorCode === "unavailable") {
        setError("No screen lock or fingerprint is set up on this device.");
      } else {
        setError("Could not unlock Money. Try again.");
      }
      return;
    }
    setUnlocked(true);
    setMessage("Device lock prompt is only available on Android.");
  }

  function handleQuickParse(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    const text = quickText.trim();
    if (!text) {
      setError("Enter an expense like “spent 12.40 at Aldi”.");
      return;
    }
    const candidate = parseMoneyChatText(text, {
      now,
      defaultCurrency: state.defaultCurrency,
      merchantCategories: state.merchantCategories,
    });
    if (!candidate) {
      setError(
        readIncome(text)?.direction === "unclear"
          ? "Did you get this or pay it? Write “refund 20 €” if you got it, or “spent 20 €” if you paid it."
          : "Could not understand that expense. Try “spent 12.40 at Aldi” or use the manual form.",
      );
      return;
    }
    setCsvRows(null);
    setDraft(makeDraftFromCandidate(candidate));
    setQuickText("");
  }

  function handleOpenManual() {
    setError("");
    setMessage("");
    setCsvRows(null);
    setDraft({
      kind: "expense",
      amountText: "",
      currency: state.defaultCurrency,
      date: todayIsoDate(now),
      shop: "",
      category: "Other",
      notes: "",
      source: "manual",
      confidence: "high",
      confidenceReasons: [],
      splits: [],
    });
  }

  function handleParseEmailBill(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    const text = emailBillText.trim();
    if (!text) {
      setError("Paste a bill or receipt email first.");
      return;
    }
    const parsed = parseBillText(text, {
      source: "email",
      now,
      defaultCurrency: state.defaultCurrency,
      merchantCategories: state.merchantCategories,
    });
    setCsvRows(null);
    setDraft(makeDraftFromCandidate(parsed));
    setEmailBillText("");
  }

  // A read bill is shown further down, so bring it into view for checking.
  const draftRef = useRef<HTMLFormElement | null>(null);
  const hasDraft = draft !== null;
  useEffect(() => {
    if (hasDraft) draftRef.current?.scrollIntoView?.({ block: "start" });
  }, [hasDraft]);

  async function handleBillFileUpload(picked: File | undefined) {
    if (!picked) return;
    setBusy(true);
    setError("");
    setMessage("");
    setCsvRows(null);
    try {
      const isPdf =
        picked.type === "application/pdf" ||
        picked.name.toLowerCase().endsWith(".pdf");
      const file = isPdf ? picked : await preparePhoto(picked);
      const result = isPdf
        ? await readPdfBillOnDevice(file)
        : await readPhotoBillOnDevice(file, bridge);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const parsed = parseBillText(result.text, {
        source: isPdf ? "pdf" : "photo",
        now,
        defaultCurrency: state.defaultCurrency,
        merchantCategories: state.merchantCategories,
        fileName: file.name,
      });
      let original: MoneyOriginal | undefined;
      if (state.keepOriginals) {
        const base64Data = await readFileAsBase64(file);
        original = {
          id: crypto.randomUUID(),
          fileName: file.name.slice(0, 200),
          mimeType: file.type || (isPdf ? "application/pdf" : "image/jpeg"),
          sizeBytes: file.size,
          base64Data,
          savedAt: new Date().toISOString(),
        };
      }
      setDraft(makeDraftFromCandidate(parsed, original));
      setMessage(
        "Bill read on this device. Check amount, date, shop, and category before saving.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvUpload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    setMessage("");
    setDraft(null);
    try {
      const raw = await file.text();
      const parsed = parseBankCsv(raw, {
        now,
        defaultCurrency: state.defaultCurrency,
        merchantCategories: state.merchantCategories,
      });
      if (!parsed.ok) {
        setError(parsed.error);
        setCsvRows(null);
        return;
      }
      const rows: CsvDraftRow[] = parsed.candidates.map((candidate, idx) => {
        const dup = findMoneyDuplicate(state.entries, candidate);
        return {
          key: `csv-${idx}-${candidate.sourceHash}`,
          selected: !dup,
          kind: candidate.kind,
          amountText:
            candidate.amountMinor !== null
              ? formatMinorForInput(candidate.amountMinor)
              : "",
          currency: candidate.currency,
          date: candidate.date,
          shop: candidate.shop,
          category: candidate.category,
          notes: candidate.notes ?? "",
          sourceHash: candidate.sourceHash,
          confidence: candidate.confidence,
          confidenceReasons: candidate.confidenceReasons,
          duplicateOf: dup,
        };
      });
      setCsvRows(rows);
      const dupCount = rows.filter((r) => r.duplicateOf).length;
      setMessage(
        `Loaded ${rows.length} CSV row${rows.length === 1 ? "" : "s"}` +
          `${dupCount > 0 ? ` (${dupCount} possible duplicate${dupCount === 1 ? "" : "s"} unchecked)` : ""}` +
          `${parsed.skippedRows > 0 ? ` · ${parsed.skippedRows} skipped` : ""}. Check before saving.`,
      );
    } catch {
      setError("Could not read that CSV file.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft(event: FormEvent) {
    event.preventDefault();
    if (!draft || busy) return;
    setError("");
    setMessage("");
    const parsedAmount = parseMoneyAmountMinor(
      draft.amountText,
      draft.currency,
    );
    if (!parsedAmount || parsedAmount.amountMinor <= 0) {
      setError("Enter a valid positive amount (for example 12.40 or 1.234,56).");
      return;
    }
    const normalizedDate = parseMoneyDate(draft.date);
    if (!normalizedDate) {
      setError("Enter a valid date (YYYY-MM-DD or DD.MM.YYYY).");
      return;
    }
    const shop = draft.shop.trim();
    if (!shop) {
      setError("Enter a shop or payee name.");
      return;
    }
    const currency = normalizeCurrency(draft.currency, state.defaultCurrency);
    const category = draft.category.trim() || "Other";

    let splits: MoneySplit[] | undefined;
    if (draft.splits.length > 0) {
      const built: MoneySplit[] = [];
      let sum = 0;
      for (const s of draft.splits) {
        const sAmt = parseMoneyAmountMinor(s.amountText, currency);
        if (!s.label.trim() || !sAmt || sAmt.amountMinor <= 0) {
          setError("Every split item needs a label and positive amount.");
          return;
        }
        sum += sAmt.amountMinor;
        built.push({
          label: s.label.trim().slice(0, 120),
          category: s.category.trim() || "Other",
          amountMinor: sAmt.amountMinor,
        });
      }
      if (sum !== parsedAmount.amountMinor) {
        setError(
          `Split items total ${formatMoneyMinor(sum, currency)}, which must equal ${formatMoneyMinor(parsedAmount.amountMinor, currency)}.`,
        );
        return;
      }
      splits = built;
    }

    setBusy(true);
    try {
      const nextOriginals =
        state.keepOriginals && draft.pendingOriginal
          ? [draft.pendingOriginal, ...state.originals].slice(0, 50)
          : state.originals;
      const entry: MoneyEntry = {
        id: draft.editingId ?? crypto.randomUUID(),
        kind: draft.kind,
        amountMinor: parsedAmount.amountMinor,
        currency,
        date: normalizedDate,
        shop: shop.slice(0, 120),
        category: category.slice(0, 60),
        ...(draft.notes.trim() ? { notes: draft.notes.trim().slice(0, 500) } : {}),
        source: draft.source,
        ...(draft.sourceHash ? { sourceHash: draft.sourceHash } : {}),
        confidence: draft.confidence,
        ...(draft.confidenceReasons.length > 0
          ? { confidenceReasons: draft.confidenceReasons }
          : {}),
        ...(splits ? { splits } : {}),
        ...(state.keepOriginals && draft.pendingOriginal
          ? { originalRef: draft.pendingOriginal.id }
          : {}),
        createdAt: draft.editingId
          ? (state.entries.find((e) => e.id === draft.editingId)?.createdAt ??
              new Date().toISOString())
          : new Date().toISOString(),
      };
      const nextEntries = draft.editingId
        ? state.entries.map((item) => (item.id === draft.editingId ? entry : item))
        : [entry, ...state.entries];
      const nextLearned = learnMerchantCategory(
        state.merchantCategories,
        shop,
        category,
      );
      const ok = await persist({
        ...state,
        entries: nextEntries,
        merchantCategories: nextLearned,
        originals: nextOriginals,
      });
      if (!ok) return;
      setMonthKey(monthKeyFromDate(normalizedDate));
      setDraft(null);
      setMessage(
        `${draft.editingId ? "Updated" : "Saved"} ${entry.kind === "refund" ? "refund" : "expense"} ` +
          `${formatMoneyMinor(entry.amountMinor, entry.currency)} at ${entry.shop}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCsvRows() {
    if (!csvRows || busy) return;
    setError("");
    setMessage("");
    const chosen = csvRows.filter((row) => row.selected);
    if (chosen.length === 0) {
      setError("Select at least one CSV row to save.");
      return;
    }
    const newEntries: MoneyEntry[] = [];
    let learned = state.merchantCategories;
    const stamp = new Date().toISOString();
    for (const row of chosen) {
      const parsedAmount = parseMoneyAmountMinor(row.amountText, row.currency);
      const normalizedDate = parseMoneyDate(row.date);
      const shop = row.shop.trim();
      if (!parsedAmount || parsedAmount.amountMinor <= 0 || !normalizedDate || !shop) {
        setError(
          `Fix invalid amount, date, or shop on CSV row “${row.shop || "?"}” before saving.`,
        );
        return;
      }
      const currency = normalizeCurrency(row.currency, state.defaultCurrency);
      const category = row.category.trim() || "Other";
      newEntries.push({
        id: crypto.randomUUID(),
        kind: row.kind,
        amountMinor: parsedAmount.amountMinor,
        currency,
        date: normalizedDate,
        shop: shop.slice(0, 120),
        category: category.slice(0, 60),
        ...(row.notes.trim() ? { notes: row.notes.trim().slice(0, 500) } : {}),
        source: "csv",
        sourceHash: row.sourceHash,
        confidence: row.confidence,
        ...(row.confidenceReasons.length > 0
          ? { confidenceReasons: row.confidenceReasons }
          : {}),
        createdAt: stamp,
      });
      learned = learnMerchantCategory(learned, shop, category);
    }
    setBusy(true);
    try {
      const ok = await persist({
        ...state,
        entries: [...newEntries, ...state.entries],
        merchantCategories: learned,
      });
      if (!ok) return;
      setMonthKey(monthKeyFromDate(newEntries[0].date));
      setCsvRows(null);
      setMessage(
        `Saved ${newEntries.length} CSV transaction${newEntries.length === 1 ? "" : "s"}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteEntry(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = {
        ...state,
        entries: state.entries.filter((item) => item.id !== id),
      };
      if (await persist(next)) {
        setMessage("Entry removed.");
      }
    } finally {
      setBusy(false);
    }
  }

  function handleEditEntry(entry: MoneyEntry) {
    setError("");
    setMessage("");
    setCsvRows(null);
    setDraft({
      editingId: entry.id,
      kind: entry.kind,
      amountText: formatMinorForInput(entry.amountMinor),
      currency: entry.currency,
      date: entry.date,
      shop: entry.shop,
      category: entry.category,
      notes: entry.notes ?? "",
      source: entry.source,
      sourceHash: entry.sourceHash,
      confidence: entry.confidence,
      confidenceReasons: entry.confidenceReasons ?? [],
      splits: (entry.splits ?? []).map((s) => ({
        label: s.label,
        category: s.category,
        amountText: formatMinorForInput(s.amountMinor),
      })),
    });
  }

  async function handleSaveBudget(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    const code = normalizeCurrency(budgetCurrency, state.defaultCurrency);
    if (!isValidCurrency(code)) {
      setError("Enter a 3-letter currency code like EUR or INR.");
      return;
    }
    if (!budgetInput.trim()) {
      const nextBudgets = { ...state.budgets };
      delete nextBudgets[code];
      if (await persist({ ...state, budgets: nextBudgets })) {
        setMessage(`Cleared monthly budget for ${code}.`);
      }
      return;
    }
    const parsed = parseMoneyAmountMinor(budgetInput, code);
    if (!parsed || parsed.amountMinor <= 0) {
      setError("Enter a valid monthly budget amount.");
      return;
    }
    const nextBudgets = { ...state.budgets, [code]: parsed.amountMinor };
    if (await persist({ ...state, budgets: nextBudgets })) {
      setBudgetInput("");
      setMessage(
        `Saved ${code} monthly budget of ${formatMoneyMinor(parsed.amountMinor, code)}.`,
      );
    }
  }

  async function handleAddRecurringBill(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage("");
    const name = billName.trim();
    const parsed = parseMoneyAmountMinor(billAmount, billCurrency);
    const dueDate = parseMoneyDate(billDueDate);
    if (!name || !parsed || parsed.amountMinor <= 0 || !dueDate) {
      setError("Enter a bill name, positive amount, and valid next due date.");
      return;
    }
    const bill: RecurringBill = {
      id: crypto.randomUUID(),
      name: name.slice(0, 120),
      amountMinor: parsed.amountMinor,
      currency: normalizeCurrency(billCurrency, state.defaultCurrency),
      category: billCategory,
      recurrence: billRecurrence,
      nextDueDate: dueDate,
      anchorDay: Number(dueDate.slice(8, 10)),
      active: true,
    };
    if (
      await persist({
        ...state,
        recurringBills: [bill, ...state.recurringBills],
      })
    ) {
      setBillName("");
      setBillAmount("");
      setMessage(
        `Added recurring bill “${bill.name}” (${formatMoneyMinor(bill.amountMinor, bill.currency)}).`,
      );
    }
  }

  async function handleAdvanceBill(bill: RecurringBill) {
    const nextDueDate = advanceBillDueDate(
      bill.nextDueDate,
      bill.recurrence,
      bill.anchorDay,
    );
    const updatedBills = state.recurringBills.map((item) =>
      item.id === bill.id ? { ...item, nextDueDate } : item,
    );
    if (await persist({ ...state, recurringBills: updatedBills })) {
      setMessage(`Moved “${bill.name}” next due date to ${nextDueDate}.`);
    }
  }

  async function handleDeleteBill(id: string) {
    const updatedBills = state.recurringBills.filter((item) => item.id !== id);
    if (await persist({ ...state, recurringBills: updatedBills })) {
      setMessage("Recurring bill removed.");
    }
  }

  async function handleCreateUpcomingBillTasks() {
    if (!db || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const { tasks: newTasks, updatedBills } = computeUpcomingBillTasks(
        state.recurringBills,
        taskListRef.current,
        todayIsoDate(now),
        14,
      );
      if (newTasks.length === 0) {
        setMessage("No new upcoming bill tasks to add.");
        return;
      }
      const nextTasks = [...newTasks, ...taskListRef.current];
      await saveTasks(db, nextTasks);
      onTasks(nextTasks);
      await persist({ ...state, recurringBills: updatedBills });
      setMessage(
        `Added ${newTasks.length} upcoming bill task${newTasks.length === 1 ? "" : "s"} to your plan.`,
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not create bill tasks.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResetLearnedCategories() {
    if (await persist({ ...state, merchantCategories: {} })) {
      setMessage("Learned shop categories cleared.");
    }
  }

  async function handleDeleteAllMoneyData() {
    if (!db || busy) return;
    if (
      !window.confirm(
        "Delete all Money entries, recurring bills, budgets, learned categories, and saved originals from this device?",
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await clearMoneyState(db);
      setState(emptyMoneyState());
      setDraft(null);
      setCsvRows(null);
      setUnlocked(true);
      setMessage("All money data deleted from this device.");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not delete money data.",
      );
    } finally {
      setBusy(false);
    }
  }

  const learnedCount = Object.keys(state.merchantCategories).length;

  return (
    <section aria-label="Money">
      <h2>Monthly spending</h2>
      {error && (
        <p role="alert" className="error banner">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="banner info">
          {message}
        </p>
      )}

      {state.lockEnabled && !unlocked ? (
        <div className="money-lock-box">
          <h3>Money is locked</h3>
          <p className="note">
            Unlock with your phone&apos;s fingerprint or PIN to view amounts.
          </p>
          <button type="button" className="primary" onClick={handleUnlock}>
            Unlock Money
          </button>
        </div>
      ) : (
        <>
          {loaded && onPaymentGone && (
            <PaymentsToCheck
              payments={payments}
              state={state}
              onSave={persist}
              onGone={onPaymentGone}
            />
          )}
          <div className="money-month-bar">
            <button
              type="button"
              onClick={() => setMonthKey((m) => previousMonthKey(m))}
            >
              <span aria-hidden="true">‹</span><span className="sr-only">Previous month</span>
            </button>
            <h3>{monthName}</h3>
            <button
              type="button"
              onClick={() => setMonthKey((m) => nextMonthKey(m))}
            >
              <span aria-hidden="true">›</span><span className="sr-only">Next month</span>
            </button>
          </div>

          {summaries.length === 0 ? (
            <p className="note">
              No spending recorded for {monthName} yet. Add an expense below or
              through Chat.
            </p>
          ) : (
            <div className="money-summaries">
              {summaries.map((summary) => (
                <article
                  key={summary.currency}
                  className="money-summary-card"
                  aria-label={`${summary.currency} summary for ${monthKey}`}
                >
                  <div className="money-summary-head">
                    <strong>{summary.currency} total</strong>
                    <span className="money-total">
                      {formatMoneyMinor(summary.netMinor, summary.currency)}
                    </span>
                  </div>
                  <p className="note">
                    Expenses:{" "}
                    {formatMoneyMinor(summary.expensesMinor, summary.currency)} ·
                    Refunds:{" "}
                    {formatMoneyMinor(summary.refundsMinor, summary.currency)} ·
                    vs last month:{" "}
                    {formatSignedMoneyMinor(summary.deltaMinor, summary.currency)}
                  </p>
                  {summary.budgetMinor !== null && (
                    <p className={summary.overBudget ? "error" : "note"}>
                      Budget:{" "}
                      {formatMoneyMinor(summary.budgetMinor, summary.currency)} ·{" "}
                      {summary.overBudget
                        ? `Over by ${formatMoneyMinor(Math.abs(summary.remainingMinor ?? 0), summary.currency)}`
                        : `Remaining ${formatMoneyMinor(summary.remainingMinor ?? 0, summary.currency)}`}
                    </p>
                  )}
                  {summary.byCategory.length > 0 && (
                    <ul className="money-cat-list">
                      {summary.byCategory.map((item) => (
                        <li key={item.category} style={{ "--part": Math.max(0, item.netMinor) / Math.max(1, ...summary.byCategory.map((one) => one.netMinor)) } as CSSProperties}>
                          <span>{item.category}</span>
                          <span>
                            {formatMoneyMinor(item.netMinor, summary.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </div>
          )}

          <label className="scan-bill">
            Take a photo of a bill
            <input
              type="file"
              className="sr-only"
              accept="image/*"
              capture="environment"
              disabled={!loaded || !db || busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                void handleBillFileUpload(file);
              }}
            />
          </label>
          {busy && <p className="note">Working…</p>}

          <form onSubmit={handleQuickParse} noValidate className="money-form">
            <label htmlFor="money-quick-input">Quick expense</label>
            <div className="money-inline">
              <input
                id="money-quick-input"
                type="text"
                value={quickText}
                disabled={!loaded || !db || busy}
                onChange={(e) => setQuickText(e.target.value)}
                placeholder="spent 12.40 at Aldi"
              />
              <button
                type="submit"
                className="primary"
                disabled={!loaded || !db || busy}
              >
                Check expense
              </button>
              <button
                type="button"
                disabled={!loaded || !db || busy}
                onClick={handleOpenManual}
              >
                Manual form
              </button>
            </div>
          </form>

          <div className="money-import-grid">
            <label className="file-action">
              <span>Import bill PDF or photo (on device only)</span>
              <input
                type="file"
                accept="application/pdf,image/*"
                disabled={!loaded || !db || busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void handleBillFileUpload(file);
                }}
              />
            </label>
            <label className="file-action">
              <span>Import bank CSV</span>
              <input
                type="file"
                accept=".csv,.tsv,text/csv"
                disabled={!loaded || !db || busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void handleCsvUpload(file);
                }}
              />
            </label>
          </div>

          <form onSubmit={handleParseEmailBill} noValidate className="money-form">
            <label htmlFor="money-email-text">Shared / pasted email bill</label>
            <textarea
              id="money-email-text"
              rows={3}
              value={emailBillText}
              disabled={!loaded || !db || busy}
              onChange={(e) => setEmailBillText(e.target.value)}
              placeholder="Paste receipt or invoice email text here"
            />
            <button type="submit" disabled={!loaded || !db || busy}>
              Read email bill
            </button>
          </form>

          {draft && (
            <form
              onSubmit={handleSaveDraft}
              noValidate
              className="money-preview"
              aria-label="Expense preview"
              ref={draftRef}
            >
              <h3>{draft.editingId ? "Edit entry" : "Check before saving"}</h3>
              {draft.confidence === "low" && (
                <p role="status" className="money-badge money-badge-warn">
                  Low confidence — please check amount, date, shop, and category.
                </p>
              )}
              {draft.untrustedNotice && (
                <p role="status" className="money-badge money-badge-warn">
                  {draft.untrustedNotice}
                </p>
              )}
              {draft.confidenceReasons.length > 0 && (
                <ul className="note">
                  {draft.confidenceReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              )}
              {draftDuplicate && (
                <p role="alert" className="error banner">
                  Possible duplicate of{" "}
                  {formatMoneyMinor(
                    draftDuplicate.amountMinor,
                    draftDuplicate.currency,
                  )}{" "}
                  at {draftDuplicate.shop} on {draftDuplicate.date} (
                  {draftDuplicate.source}). Save only if this is a separate
                  purchase.
                </p>
              )}

              <div className="money-fields">
                <label>
                  <span>Amount</span>
                  <input
                    aria-label="Preview amount"
                    type="text"
                    value={draft.amountText}
                    onChange={(e) =>
                      setDraft({ ...draft, amountText: e.target.value })
                    }
                    placeholder={state.defaultCurrency === "INR" ? "250 or 1,23,456.50" : "12.40 or 1.234,56"}
                  />
                </label>
                <label>
                  <span>Currency</span>
                  <input
                    aria-label="Preview currency"
                    type="text"
                    list="money-currency-options"
                    value={draft.currency}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        currency: e.target.value.toUpperCase(),
                      })
                    }
                  />
                  <datalist id="money-currency-options">
                    {COMMON_CURRENCIES.map((code) => (
                      <option key={code} value={code} />
                    ))}
                  </datalist>
                </label>
                <label>
                  <span>Date</span>
                  <input
                    aria-label="Preview date"
                    type="text"
                    value={draft.date}
                    onChange={(e) =>
                      setDraft({ ...draft, date: e.target.value })
                    }
                    placeholder="YYYY-MM-DD or DD.MM.YYYY"
                  />
                </label>
                <label>
                  <span>Shop</span>
                  <input
                    aria-label="Preview shop"
                    type="text"
                    value={draft.shop}
                    onChange={(e) => {
                      const shop = e.target.value;
                      const cat = suggestCategory(
                        shop,
                        draft.kind,
                        state.merchantCategories,
                      );
                      setDraft({
                        ...draft,
                        shop,
                        category:
                          draft.category === "Other" || draft.editingId
                            ? draft.editingId
                              ? draft.category
                              : cat.category
                            : draft.category,
                      });
                    }}
                  />
                </label>
                <label>
                  <span>Category</span>
                  <select
                    aria-label="Preview category"
                    value={draft.category}
                    onChange={(e) =>
                      setDraft({ ...draft, category: e.target.value })
                    }
                  >
                    {DEFAULT_MONEY_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="money-check">
                  <input
                    type="checkbox"
                    checked={draft.kind === "refund"}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        kind: e.target.checked ? "refund" : "expense",
                      })
                    }
                  />
                  <span>Refund / credit</span>
                </label>
              </div>

              <label>
                <span>Notes (optional)</span>
                <input
                  type="text"
                  value={draft.notes}
                  onChange={(e) =>
                    setDraft({ ...draft, notes: e.target.value })
                  }
                />
              </label>

              <div className="money-splits">
                <div className="money-inline">
                  <strong>Split items (optional)</strong>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        splits: [
                          ...draft.splits,
                          {
                            label: "",
                            category: draft.category,
                            amountText: "",
                          },
                        ],
                      })
                    }
                  >
                    Add split
                  </button>
                </div>
                {draft.splits.map((split, idx) => (
                  <div key={idx} className="money-split-row">
                    <input
                      aria-label={`Split ${idx + 1} label`}
                      type="text"
                      placeholder="Item label"
                      value={split.label}
                      onChange={(e) => {
                        const next = [...draft.splits];
                        next[idx] = { ...split, label: e.target.value };
                        setDraft({ ...draft, splits: next });
                      }}
                    />
                    <select
                      aria-label={`Split ${idx + 1} category`}
                      value={split.category}
                      onChange={(e) => {
                        const next = [...draft.splits];
                        next[idx] = { ...split, category: e.target.value };
                        setDraft({ ...draft, splits: next });
                      }}
                    >
                      {DEFAULT_MONEY_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={`Split ${idx + 1} amount`}
                      type="text"
                      placeholder="0.00"
                      value={split.amountText}
                      onChange={(e) => {
                        const next = [...draft.splits];
                        next[idx] = { ...split, amountText: e.target.value };
                        setDraft({ ...draft, splits: next });
                      }}
                    />
                    <button
                      type="button"
                      className="delete"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          splits: draft.splits.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              <div className="preview-actions">
                <button type="submit" className="primary" disabled={busy}>
                  {draft.editingId ? "Save changes" : "Save entry"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {csvRows && (
            <div className="money-preview" aria-label="CSV import preview">
              <h3>Review bank CSV rows</h3>
              <ul className="money-csv-list">
                {csvRows.map((row, idx) => (
                  <li key={row.key} className="money-csv-row">
                    <label className="money-check">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => {
                          const next = [...csvRows];
                          next[idx] = { ...row, selected: e.target.checked };
                          setCsvRows(next);
                        }}
                      />
                      <span>
                        {row.date} · {row.shop} ·{" "}
                        {row.kind === "refund" ? "Refund " : ""}
                        {row.amountText} {row.currency}
                      </span>
                    </label>
                    {row.duplicateOf && (
                      <span className="money-badge money-badge-warn">
                        Possible duplicate of {row.duplicateOf.shop} (
                        {row.duplicateOf.date},{" "}
                        {formatMoneyMinor(
                          row.duplicateOf.amountMinor,
                          row.duplicateOf.currency,
                        )}
                        )
                      </span>
                    )}
                    {row.confidence === "low" && (
                      <span className="money-badge money-badge-warn">
                        Low confidence
                      </span>
                    )}
                    <div className="money-inline">
                      <select
                        aria-label={`CSV row ${idx + 1} category`}
                        value={row.category}
                        onChange={(e) => {
                          const next = [...csvRows];
                          next[idx] = { ...row, category: e.target.value };
                          setCsvRows(next);
                        }}
                      >
                        {DEFAULT_MONEY_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={`CSV row ${idx + 1} amount`}
                        type="text"
                        value={row.amountText}
                        onChange={(e) => {
                          const next = [...csvRows];
                          next[idx] = { ...row, amountText: e.target.value };
                          setCsvRows(next);
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
              <div className="preview-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={handleSaveCsvRows}
                >
                  Save selected rows
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setCsvRows(null)}
                >
                  Cancel import
                </button>
              </div>
            </div>
          )}

          <div className="money-section">
            <h3>Entries for {monthName}</h3>
            {monthEntries.length === 0 ? (
              <p className="note">No entries in this month.</p>
            ) : (
              <ul className="money-entry-list">
                {monthEntries.map((entry) => (
                  <li key={entry.id} className="money-entry-row">
                    <div>
                      <strong>{entry.shop}</strong>{" "}
                      <span className="money-amount">
                        {entry.kind === "refund" ? "-" : ""}
                        {formatMoneyMinor(entry.amountMinor, entry.currency)}
                      </span>
                      <p className="note">
                        {entry.date} · {entry.category} · {entry.source}
                        {entry.kind === "refund" ? " · Refund" : ""}
                        {entry.confidence === "low" ? " · Low confidence" : ""}
                      </p>
                      {entry.splits && entry.splits.length > 0 && (
                        <p className="note">
                          Split:{" "}
                          {entry.splits
                            .map(
                              (s) =>
                                `${s.label} (${s.category}: ${formatMoneyMinor(s.amountMinor, entry.currency)})`,
                            )
                            .join(", ")}
                        </p>
                      )}
                    </div>
                    <div className="money-actions">
                      <button
                        type="button"
                        onClick={() => handleEditEntry(entry)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="delete"
                        onClick={() => void handleDeleteEntry(entry.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <form onSubmit={handleSaveBudget} noValidate className="money-section">
            <h3>Optional monthly budget</h3>
            <div className="money-inline">
              <input
                aria-label="Budget currency"
                type="text"
                value={budgetCurrency}
                onChange={(e) =>
                  setBudgetCurrency(e.target.value.toUpperCase())
                }
                placeholder={state.defaultCurrency}
              />
              <input
                aria-label="Budget amount"
                type="text"
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                placeholder="Leave blank to clear"
              />
              <button type="submit" disabled={!loaded || !db || busy}>
                Save budget
              </button>
            </div>
          </form>

          <div className="money-section">
            <h3>Recurring bills</h3>
            <form onSubmit={handleAddRecurringBill} noValidate className="money-form">
              <div className="money-fields">
                <label>
                  <span>Bill name</span>
                  <input
                    aria-label="Bill name"
                    type="text"
                    value={billName}
                    onChange={(e) => setBillName(e.target.value)}
                    placeholder="Internet"
                  />
                </label>
                <label>
                  <span>Bill amount</span>
                  <input
                    aria-label="Bill amount"
                    type="text"
                    value={billAmount}
                    onChange={(e) => setBillAmount(e.target.value)}
                    placeholder="39.99"
                  />
                </label>
                <label>
                  <span>Bill currency</span>
                  <input
                    aria-label="Bill currency"
                    type="text"
                    value={billCurrency}
                    onChange={(e) =>
                      setBillCurrency(e.target.value.toUpperCase())
                    }
                  />
                </label>
                <label>
                  <span>Bill category</span>
                  <select
                    aria-label="Bill category"
                    value={billCategory}
                    onChange={(e) => setBillCategory(e.target.value)}
                  >
                    {DEFAULT_MONEY_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>Bill repeat</span>
                  <select
                    aria-label="Bill repeat"
                    value={billRecurrence}
                    onChange={(e) =>
                      setBillRecurrence(e.target.value as MoneyRecurrence)
                    }
                  >
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </label>
                <label>
                  <span>Next due date</span>
                  <input
                    aria-label="Next due date"
                    type="date"
                    value={billDueDate}
                    onChange={(e) => setBillDueDate(e.target.value)}
                  />
                </label>
              </div>
              <div className="preview-actions">
                <button type="submit" disabled={!loaded || !db || busy}>
                  Add recurring bill
                </button>
                <button
                  type="button"
                  disabled={
                    !loaded || !db || busy || state.recurringBills.length === 0
                  }
                  onClick={() => void handleCreateUpcomingBillTasks()}
                >
                  Add upcoming bill tasks
                </button>
              </div>
            </form>
            {state.recurringBills.length > 0 && (
              <ul className="money-entry-list">
                {state.recurringBills.map((bill) => (
                  <li key={bill.id} className="money-entry-row">
                    <div>
                      <strong>{bill.name}</strong>{" "}
                      <span>
                        {formatMoneyMinor(bill.amountMinor, bill.currency)}
                      </span>
                      <p className="note">
                        {bill.recurrence} · Next due: {bill.nextDueDate} ·{" "}
                        {bill.category}
                      </p>
                    </div>
                    <div className="money-actions">
                      <button
                        type="button"
                        onClick={() => void handleAdvanceBill(bill)}
                      >
                        Mark paid
                      </button>
                      <button
                        type="button"
                        className="delete"
                        onClick={() => void handleDeleteBill(bill.id)}
                      >
                        Delete bill
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <div className="money-section">
        <h3>Privacy and security</h3>
        <p className="note">
        Read-only spending tracker: no bank login, no payments, and no
        investment advice. Money data stays on this device unless you turn on
        encrypted sync below, and is never sent to feeds, logs, or any online
        AI.
      </p>

        <p className="note">
            Currencies are always shown separately — Daybook never invents
            exchange rates.
          </p>
        <label className="money-check">
          <input
            type="checkbox"
            checked={state.syncEnabled}
            disabled={!loaded || !db || busy}
            onChange={(e) =>
              void persist({ ...state, syncEnabled: e.target.checked })
            }
          />
          <span>
            Include Money in end-to-end encrypted sync (off by default)
          </span>
        </label>
        <label className="money-check">
          <input
            type="checkbox"
            checked={state.keepOriginals}
            disabled={!loaded || !db || busy}
            onChange={(e) =>
              void persist({
                ...state,
                keepOriginals: e.target.checked,
                ...(e.target.checked ? {} : { originals: [] }),
              })
            }
          />
          <span>
            Keep original bill files on this device (off by default;{" "}
            {state.originals.length} saved)
          </span>
        </label>
        {(supportsDeviceLock || state.lockEnabled) && (
          <label className="money-check">
            <input
              type="checkbox"
              checked={state.lockEnabled}
              disabled={!loaded || !db || busy}
              onChange={(e) => {
                const enabled = e.target.checked;
                void persist({ ...state, lockEnabled: enabled }).then((ok) => {
                  if (ok && enabled) setUnlocked(false);
                  if (ok && !enabled) setUnlocked(true);
                });
              }}
            />
            <span>Lock Money with fingerprint or PIN (Android)</span>
          </label>
        )}
        <div className="preview-actions">
          <button
            type="button"
            disabled={!loaded || !db || busy || learnedCount === 0}
            onClick={() => void handleResetLearnedCategories()}
          >
            Reset learned categories ({learnedCount})
          </button>
          {state.lockEnabled && unlocked && (
            <button type="button" onClick={() => setUnlocked(false)}>
              Lock now
            </button>
          )}
          <button
            type="button"
            className="delete"
            disabled={!loaded || !db || busy}
            onClick={() => void handleDeleteAllMoneyData()}
          >
            Delete all money data
          </button>
        </div>
      </div>
    </section>
  );
}
