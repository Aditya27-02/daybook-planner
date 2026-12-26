import { useEffect, useState } from "react";
import {
  DEFAULT_MONEY_CATEGORIES,
  MAIL_APPS,
  findMoneyDuplicate,
  formatMinorForInput,
  formatMoneyMinor,
  parseMoneyAmountMinor,
  suggestCategory,
  type MoneyEntry,
  type MoneyState,
  type RepeatIdea,
} from "@daybook/core";
import type { AppKind, PendingPayment, PhoneMemory, PhoneNews } from "./phone-inbox.js";
import type { PhoneBridge } from "./phone-bridge.js";
import { askShopCategory, createPhoneAi } from "./phone-ai.js";
import { getDaybookNativeBridge } from "./android-bridge.js";

export function PhoneNewsCards({
  news,
  payments,
  ideas,
  night,
  onUndo,
  onOk,
  onMail,
  onMoney,
  onPlanHabit,
  onNoHabit,
  onUseNight,
  onNoNight,
}: {
  news: PhoneNews[];
  payments: number;
  ideas: RepeatIdea[];
  night: { usualBed: string; usualWake: string; nights: number } | null;
  onUndo: (item: PhoneNews) => void;
  onOk: (item: PhoneNews) => void;
  onMail: (item: PhoneNews) => void;
  onMoney: () => void;
  onPlanHabit: (idea: RepeatIdea) => void;
  onNoHabit: (idea: RepeatIdea) => void;
  onUseNight: () => void;
  onNoNight: () => void;
}) {
  if (!news.length && !payments && !ideas.length && !night) return null;
  return (
    <section className="phone-news" aria-label="From your phone">
      {payments > 0 && (
        <div className="phone-row">
          <p>{payments === 1 ? "1 payment" : `${payments} payments`} to check.</p>
          <button type="button" onClick={onMoney}>Open Money</button>
        </div>
      )}
      {news.map((item) => (
        <div className="phone-row" key={item.id}>
          <p>{item.text}</p>
          {item.tasks.length + item.events.length > 0 && (
            <button type="button" onClick={() => onUndo(item)}>Undo</button>
          )}
          {item.mail && <button type="button" onClick={() => onMail(item)}>Check it</button>}
          <button type="button" onClick={() => onOk(item)}>OK</button>
        </div>
      ))}
      {ideas.map((idea) => (
        <div className="phone-row" key={idea.title}>
          <p>
            You do “{idea.title}” about every {idea.everyDays === 1 ? "day" : `${idea.everyDays} days`}.
            Plan it for {new Date(`${idea.nextDate}T12:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })}?
          </p>
          <button type="button" aria-label={`Plan ${idea.title}`} onClick={() => onPlanHabit(idea)}>Plan it</button>
          <button type="button" aria-label={`Do not suggest ${idea.title}`} onClick={() => onNoHabit(idea)}>No</button>
        </div>
      ))}
      {night && (
        <div className="phone-row">
          <p>
            Over {night.nights} nights you slept about {night.usualBed}–{night.usualWake}. Plan your days around that?
          </p>
          <button type="button" onClick={onUseNight}>Use these hours</button>
          <button type="button" onClick={onNoNight}>No</button>
        </div>
      )}
    </section>
  );
}

/** Shown inside Money, so its lock covers the amounts too. */
export function PaymentsToCheck({
  payments,
  state,
  onSave,
  onGone,
}: {
  payments: PendingPayment[];
  state: MoneyState;
  onSave: (next: MoneyState) => Promise<boolean>;
  onGone: (id: string) => void;
}) {
  if (payments.length === 0) return null;
  return (
    <section className="phone-card" aria-label="Payments to check">
      <h2>Payments to check</h2>
      {payments.map((payment) => (
        <PaymentRow key={payment.id} payment={payment} state={state} onSave={onSave} onGone={onGone} />
      ))}
    </section>
  );
}

function PaymentRow({
  payment,
  state,
  onSave,
  onGone,
}: {
  payment: PendingPayment;
  state: MoneyState;
  onSave: (next: MoneyState) => Promise<boolean>;
  onGone: (id: string) => void;
}) {
  const [shop, setShop] = useState(payment.shop);
  const [amount, setAmount] = useState(formatMinorForInput(payment.amountMinor));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const amountMinor = parseMoneyAmountMinor(amount, payment.currency)?.amountMinor ?? 0;
  const twin = findMoneyDuplicate(state.entries, { ...payment, amountMinor, shop });
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!shop.trim() || amountMinor <= 0) {
          setError("Add a shop and an amount.");
          return;
        }
        const guess = suggestCategory(shop, payment.kind, state.merchantCategories).category;
        const save = async () => {
        const asked = guess === "Other" && payment.kind === "expense"
          ? await askShopCategory(createPhoneAi(getDaybookNativeBridge(navigator.userAgent, window), navigator.userAgent), shop, DEFAULT_MONEY_CATEGORIES)
          : undefined;
        const entry: MoneyEntry = {
          id: crypto.randomUUID(),
          kind: payment.kind,
          amountMinor,
          currency: payment.currency,
          date: payment.date,
          shop: shop.trim(),
          category: asked ?? guess,
          source: "phone",
          confidence: "high",
          createdAt: new Date().toISOString(),
        };
        return onSave({ ...state, entries: [entry, ...state.entries] });
        };
        setBusy(true);
        void save()
          .then((saved) => {
            if (saved) onGone(payment.id);
          })
          .finally(() => setBusy(false));
      }}
    >
      <p>
        {payment.kind === "refund" ? "Refund" : "Paid"}{" "}
        {formatMoneyMinor(payment.amountMinor, payment.currency)} on{" "}
        {new Date(`${payment.date}T12:00`).toLocaleDateString()}
        {(twin || payment.known) && <strong> · looks already saved</strong>}
      </p>
      <label>
        Shop
        <input value={shop} maxLength={120} onChange={(event) => setShop(event.target.value)} />
      </label>
      <label>
        Amount ({payment.currency})
        <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>Save payment</button>
        <button type="button" onClick={() => onGone(payment.id)}>Leave out</button>
      </div>
    </form>
  );
}

const KIND_WORDS: Record<AppKind, string> = {
  trip: "train and bus changes",
  payment: "payments",
  parcel: "parcels",
  mail: "mails about your applications",
  other: "parcels and payments",
};

export function SignalAppsPanel({
  phone,
  apps,
  onChange,
}: {
  phone: PhoneBridge;
  apps: PhoneMemory["apps"];
  onChange: (apps: PhoneMemory["apps"]) => void;
}) {
  const [installed, setInstalled] = useState<{ id: string; name: string }[]>([]);
  const [pick, setPick] = useState("");
  useEffect(() => {
    void phone.listApps().then((res) => setInstalled(res.apps)).catch(() => undefined);
  }, [phone]);
  const chosen = installed.filter((app) => apps[app.id]);
  const rest = installed.filter((app) => !apps[app.id]);
  return (
    <section className="phone-card" aria-label="Apps Daybook may listen to">
      <h2>Apps Daybook may listen to</h2>
      <p>
        Only these apps’ notifications are used, only on this phone. Messages
        with codes or passwords are never kept.
      </p>
      <ul className="check-list">
        {chosen.map((app) => (
          <li key={app.id}>
            <span className="check-mark" aria-hidden="true">✓</span>
            <div>
              <b>{app.name}</b>
              <small>{KIND_WORDS[apps[app.id].kind]}</small>
            </div>
            <button
              type="button"
              aria-label={`Stop listening to ${app.name}`}
              onClick={() => {
                const { [app.id]: _gone, ...left } = apps;
                onChange(left);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {chosen.length === 0 && <p>None.</p>}
      <div className="row">
        <select aria-label="Add an app" value={pick} onChange={(event) => setPick(event.target.value)}>
          <option value="">Add an app…</option>
          {rest.map((app) => (
            <option key={app.id} value={app.id}>{app.name}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={!pick}
          onClick={() => {
            const name = installed.find((app) => app.id === pick)?.name ?? pick;
            onChange({ ...apps, [pick]: { name, kind: MAIL_APPS.has(pick) ? "mail" : "other" } });
            setPick("");
          }}
        >
          Add
        </button>
      </div>
    </section>
  );
}
