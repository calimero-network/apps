import type { ReactNode } from "react";
import { DEFAULT_UNITS, type BillingError, type UnitNames } from "./errors";
import { entitlementStatus, formatMoney, isSubscription, num, perInterval, perUnit, unitsLabel, untilDate } from "./format";
import { BillingIcon } from "./icons";
import { labelsWith, type BillingLabels } from "./labels";
import type { Account, CatalogProduct } from "./types";
import "./billing.css";

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/** A button that starts a purchase: its price in its label, a spinner while the checkout opens. */
export function BuyButton({
  onBuy,
  busy = false,
  disabled = false,
  children,
  variant = "primary",
  label,
  labels,
}: {
  onBuy: () => void;
  /** The checkout is opening. */
  busy?: boolean;
  disabled?: boolean;
  children: ReactNode;
  variant?: "primary" | "secondary";
  /** The accessible name, when the visible text is not enough ("Buy 1,000 credits for €10"). */
  label?: string;
  labels?: Partial<BillingLabels>;
}) {
  const words = labelsWith(labels);
  return (
    <button
      type="button"
      className={cx("cb-btn", `cb-btn--${variant}`)}
      onClick={() => {
        if (!busy) onBuy();
      }}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-label={label}
    >
      {busy ? <span className="cb-spinner" aria-hidden="true" /> : <BillingIcon name="card" />}
      <span>{busy ? words.openingCheckout : children}</span>
    </button>
  );
}

/** A refusal or failure in words, with an optional way out. */
export function BillingNotice({
  error,
  tone = "error",
  action,
}: {
  error: Pick<BillingError, "message">;
  tone?: "error" | "info";
  action?: ReactNode;
}) {
  return (
    <div className={cx("cb-notice", `cb-notice--${tone}`)} role={tone === "error" ? "alert" : "status"}>
      <BillingIcon name={tone === "error" ? "alert" : "clock"} />
      <p>{error.message}</p>
      {action}
    </div>
  );
}

/**
 * Asks for an upgrade where a premium feature would be: a lock, why it is locked, and the
 * way to buy. `action` is the buy path (a link to the billing page, or a {@link BuyButton}).
 */
export function UpgradePrompt({
  title,
  children,
  action,
  compact = false,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={cx("cb-upgrade", compact && "cb-upgrade--compact")} role="note" aria-label={title}>
      <span className="cb-upgrade-icon" aria-hidden="true">
        <BillingIcon name="lock" />
      </span>
      <div className="cb-upgrade-body">
        <p className="cb-upgrade-title">{title}</p>
        {children && <p className="cb-upgrade-text">{children}</p>}
      </div>
      {action && <div className="cb-upgrade-action">{action}</div>}
    </div>
  );
}

/**
 * Wraps a premium feature: unlocked, the feature as it is; locked, the feature shown faded
 * and out of reach (not focusable, hidden from screen readers) under an {@link UpgradePrompt}.
 */
export function Locked({
  locked,
  title,
  reason,
  action,
  children,
}: {
  locked: boolean;
  title: string;
  reason?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  if (!locked) return <>{children}</>;
  return (
    <div className="cb-locked" data-locked="true">
      <div className="cb-locked-preview" inert aria-hidden="true">
        {children}
      </div>
      <UpgradePrompt title={title} action={action}>
        {reason}
      </UpgradePrompt>
    </div>
  );
}

/** What a balance and plan look like on a {@link PlanCard}. */
export interface PlanCardProps {
  /** The workspace's account; `null` while it is read. */
  account: Account | null;
  /** The balance to show, e.g. `credits`. */
  balance: string;
  units?: UnitNames;
  /** Who the units belong to, in words; `labels.owner` by default. */
  owner?: string;
  /** Opens the customer portal; shown when the workspace bought something and the person may manage billing. */
  onManage?: () => void;
  /** Whether the person may manage billing; without it, a line asks them to ask an admin. `true` by default. */
  canManage?: boolean;
  managing?: boolean;
  /** A plan name for each entitlement name (`planNamesOf(catalog)`); the entitlement's own name otherwise. */
  planNames?: Record<string, string>;
  locale?: string;
  /** The heading with no plan: what the balance is; `labels.noPlanTitle` by default. */
  fallbackTitle?: string;
  /** The words shown, an app's own on top of the defaults. */
  labels?: Partial<BillingLabels>;
  /** Extra content under the balance (a buy button). */
  children?: ReactNode;
}

/** The workspace's plan and balance: units left, its plan and how it stands, and Manage. */
export function PlanCard({
  account,
  balance,
  units = DEFAULT_UNITS,
  owner,
  onManage,
  canManage = true,
  managing = false,
  planNames = {},
  locale,
  fallbackTitle,
  labels,
  children,
}: PlanCardProps) {
  const words = labelsWith(labels);
  const whose = owner ?? words.owner;
  if (!account) {
    return (
      <section className="cb-plan cb-plan--loading" aria-busy="true" aria-label="Plan and balance">
        <span className="cb-skeleton cb-skeleton--title" />
        <span className="cb-skeleton cb-skeleton--number" />
        <span className="cb-skeleton cb-skeleton--line" />
      </section>
    );
  }
  const total = num(account.balances?.[balance]);
  const plan = account.entitlements.find((e) => entitlementStatus(e).tone !== "off") ?? account.entitlements[0];
  const standing = plan ? entitlementStatus(plan, words.status) : null;
  const until = plan ? untilDate(plan.until, locale) : null;
  return (
    <section className="cb-plan" aria-labelledby="cb-plan-title">
      <div className="cb-plan-head">
        <h3 id="cb-plan-title">{plan ? (planNames[plan.name] ?? plan.name) : (fallbackTitle ?? words.noPlanTitle)}</h3>
        {standing && <span className={cx("cb-pill", `cb-pill--${standing.tone}`)}>{standing.label}</span>}
      </div>
      <p className="cb-plan-balance" data-testid="cb-balance">
        <strong>{total.toLocaleString(locale)}</strong> <span>
          {total === 1 ? units.one : units.other} {words.left}
        </span>
      </p>
      <p className="cb-plan-sub">
        {words.ownerNote(whose)}
      </p>
      {standing?.tone === "warn" && (
        <BillingNotice
          error={{ message: words.paymentFailed }}
          action={
            canManage &&
            onManage && (
              <button type="button" className="cb-link" onClick={onManage}>
                {words.updatePayment}
              </button>
            )
          }
        />
      )}
      {plan && until && standing?.tone !== "off" && (
        <p className="cb-plan-meta">
          {plan.status === "canceled" ? words.ends : words.renews} {until}
        </p>
      )}
      {plan && standing?.tone === "off" && <p className="cb-plan-meta">{words.planEnded}</p>}
      {children}
      {account.hasCustomer && !canManage && (
        <p className="cb-plan-meta" data-testid="cb-ask-admin">
          {words.askAdmin}
        </p>
      )}
      {account.hasCustomer && canManage && onManage && (
        <button type="button" className="cb-btn cb-btn--secondary cb-plan-manage" onClick={onManage} aria-busy={managing || undefined}>
          {managing ? <span className="cb-spinner" aria-hidden="true" /> : <BillingIcon name="external" />}
          <span>{managing ? words.openingPortal : words.manage}</span>
        </button>
      )}
    </section>
  );
}

/** One product of a {@link PricingList}. */
function PriceRow({
  product,
  units,
  locale,
  onBuy,
  busy,
  canBuy,
  held,
  featured,
  words,
}: {
  product: CatalogProduct;
  units: UnitNames;
  locale?: string;
  onBuy: (priceId: string) => void;
  busy: boolean;
  canBuy: boolean;
  /** Another checkout is opening. */
  held: boolean;
  featured: boolean;
  words: BillingLabels;
}) {
  const price = formatMoney(product.unitAmount, product.currency, locale);
  const count = num(product.units);
  const each = perUnit(product, units, locale);
  const interval = perInterval(product.interval);
  const what = count ? unitsLabel(count, units, locale) : product.productName;
  const action = isSubscription(product) ? words.subscribe : words.buy;
  const label = price ? `${words.buy} ${product.productName} for ${price}${interval ? ` ${interval}` : ""}` : `${words.buy} ${product.productName}`;
  return (
    <li className={cx("cb-price", featured && "cb-price--featured")}>
      <div className="cb-price-main">
        <p className="cb-price-name">{product.productName}</p>
        {product.description && <p className="cb-price-desc">{product.description}</p>}
        <p className="cb-price-meta">
          {count > 0 && (isSubscription(product) ? `${what} ${product.period === "add" ? "added" : "every"} ${product.interval}` : what)}
          {each && <span> · {each}</span>}
          {!isSubscription(product) && <span> · {words.paidOnce}</span>}
        </p>
      </div>
      <div className="cb-price-buy">
        <p className="cb-price-amount">
          <strong>{price ?? "—"}</strong>
          {interval && <span> {interval}</span>}
        </p>
        {canBuy && (
          <BuyButton onBuy={() => onBuy(product.priceId)} busy={busy} disabled={held} label={label} variant={featured ? "primary" : "secondary"} labels={words}>
            {action}
          </BuyButton>
        )}
      </div>
    </li>
  );
}

/**
 * What the developer sells, from the catalog: products paid once, then plans that renew,
 * each with its price in the currency's own format. The first one-time product is featured.
 */
export function PricingList({
  catalog,
  onBuy,
  busy = null,
  canBuy = true,
  units = DEFAULT_UNITS,
  locale,
  labels,
}: {
  catalog: CatalogProduct[];
  onBuy: (priceId: string) => void;
  /** The price id whose checkout is opening. */
  busy?: string | null;
  /** Whether the person may buy; else the prices are shown alone. */
  canBuy?: boolean;
  units?: UnitNames;
  locale?: string;
  /** The words shown, an app's own on top of the defaults. */
  labels?: Partial<BillingLabels>;
}) {
  const words = labelsWith(labels);
  const packs = catalog.filter((p) => !isSubscription(p));
  const plans = catalog.filter(isSubscription);
  if (catalog.length === 0) {
    return <p className="cb-empty">{words.nothingForSale}</p>;
  }
  const group = (title: string, list: CatalogProduct[], id: string) =>
    list.length > 0 && (
      <section className="cb-group" aria-labelledby={id}>
        <h3 id={id} className="cb-group-title">
          {title}
        </h3>
        <ul className="cb-prices">
          {list.map((p, i) => (
            <PriceRow
              key={p.priceId}
              product={p}
              units={units}
              locale={locale}
              onBuy={onBuy}
              busy={busy === p.priceId}
              canBuy={canBuy}
              held={busy !== null && busy !== p.priceId}
              featured={id === "cb-packs" && i === 0}
              words={words}
            />
          ))}
        </ul>
      </section>
    );
  return (
    <div className="cb-pricing">
      {group(words.oneTime, packs, "cb-packs")}
      {group(words.recurring, plans, "cb-plans")}
    </div>
  );
}
