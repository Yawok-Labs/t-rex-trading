import type { Dict } from "../i18n";

/** A base-unit amount as a decimal without trailing zeros, exact at any size. */
export function formatAmount(units: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const fraction = (units % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${units / scale}${fraction === "" ? "" : `.${fraction}`}`;
}

/** An amount for reading: thousands separated. */
export function readable(units: bigint, decimals = 0): string {
  const [whole = "0", fraction] = formatAmount(units, decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

export const short = (text: string, head = 8, tail = 6) =>
  text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;

export const txUrl = (hash: string) => `https://preprod.cardanoscan.io/transaction/${hash}`;
export const addressUrl = (address: string) => `https://preprod.cardanoscan.io/address/${address}`;

/** Preprod's MIN has no registered decimals: it is shown with the 6 that MIN has on mainnet. */
const MIN_DECIMALS = 6;

/** A MIN amount for reading, cut (never rounded up) to two decimals when it is 1 or more. */
export function minAmount(units: bigint): string {
  return `${readable(units >= 1_000_000n ? units - (units % 10_000n) : units, MIN_DECIMALS)} MIN`;
}

/** "3 min ago" for a Unix time in seconds. */
export function ago(time: number, texts: Dict["ago"], now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now / 1000 - time) / 60));
  if (minutes < 1) return texts.now;
  if (minutes < 60) return texts.minutes(minutes);
  if (minutes < 60 * 24) return texts.hours(Math.floor(minutes / 60));
  return texts.days(Math.floor(minutes / (60 * 24)));
}
