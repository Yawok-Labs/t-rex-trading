import { type Dict, useText } from "../i18n";
import { errorText } from "../lib/errors";
import { ago, minAmount, readable, txUrl } from "../lib/format";
import type { OrderState, VaultOrder } from "../lib/orders";
import { Icon, type IconName } from "./Icon";

const ICONS: Record<OrderState, IconName> = {
  pending: "clock",
  filled: "check",
  refunded: "back",
  cancelled: "no",
  unknown: "clock",
};

function result({ state, order, received }: VaultOrder, t: Dict["orders"]): string {
  switch (state) {
    case "pending":
      return t.inQueue;
    case "filled":
      return received === undefined ? t.ownerPaid : t.paid(minAmount(received));
    case "refunded":
      return t.refunded(`${readable(order.swapAmount, 6)} ADA`);
    case "cancelled":
      return t.cancelled;
    case "unknown":
      return t.unknown;
  }
}

export function Orders(p: { orders: VaultOrder[] | undefined; error: unknown; limit?: number }) {
  const texts = useText();
  const t = texts.orders;
  if (p.error !== undefined) {
    return (
      <p role="alert" className="empty bad">
        {t.failed} {errorText(p.error, texts)}
      </p>
    );
  }
  if (p.orders === undefined) return <p className="empty">{t.loading}</p>;
  if (p.orders.length === 0) return <p className="empty">{t.none}</p>;
  return (
    <ul className="orders">
      {p.orders.slice(0, p.limit).map((o) => (
        <li key={o.txHash}>
          <b>{readable(o.order.swapAmount, 6)} ADA → MIN</b>
          <span className={`state ${o.state}`}>
            <Icon name={ICONS[o.state]} /> {t.states[o.state]}
          </span>
          <span>{result(o, t)}</span>
          <time dateTime={new Date(o.time * 1000).toISOString()}>{ago(o.time, texts.ago)}</time>
          <span className="links">
            <a href={txUrl(o.txHash)} target="_blank" rel="noreferrer">
              {t.order}
            </a>
            {o.settledBy !== undefined && (
              <a href={txUrl(o.settledBy)} target="_blank" rel="noreferrer">
                {t.result}
              </a>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
