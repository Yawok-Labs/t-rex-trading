import { type Dict, en } from "../i18n/en";

/** An error this app raises itself, so it can be shown in the visitor's language. */
export class AppError extends Error {
  constructor(
    readonly code: keyof Dict["errors"],
    readonly detail = "",
    options?: ErrorOptions,
  ) {
    super(en.errors[code](detail), options);
  }
}

/** A readable line from whatever a wallet, provider or builder threw. */
export function errorText(err: unknown, texts: Dict = en): string {
  if (err instanceof AppError) return texts.errors[err.code](err.detail);
  if (err instanceof Error && err.message !== "") return err.message.split("\n")[0] ?? "";
  if (typeof err === "string" && err !== "") return err.split("\n")[0]?.slice(0, 200) ?? "";
  // CIP-30 wallets reject with { code, info }.
  if (typeof err === "object" && err !== null && "info" in err && typeof err.info === "string") {
    return err.info;
  }
  return texts.errors.unknown();
}
