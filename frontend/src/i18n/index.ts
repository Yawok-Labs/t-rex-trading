import { createContext, useContext } from "react";

import { type Dict, en } from "./en";
import { es } from "./es";

export type { Dict };
export const LANGUAGES = { en, es } satisfies Record<string, Dict>;
export type Language = keyof typeof LANGUAGES;

const KEY = "t-rex.language";
const isLanguage = (v: unknown): v is Language => v === "en" || v === "es";

/** The visitor's last choice, else Spanish for a Spanish browser, else English. */
export function firstLanguage(
  storage: Pick<Storage, "getItem"> = localStorage,
  browser: string = navigator.language,
): Language {
  const saved = storage.getItem(KEY);
  if (isLanguage(saved)) return saved;
  return /^es\b/i.test(browser) ? "es" : "en";
}

export function rememberLanguage(language: Language): void {
  localStorage.setItem(KEY, language);
}

export const LanguageContext = createContext<{
  language: Language;
  setLanguage: (l: Language) => void;
}>({ language: "en", setLanguage: () => undefined });

export const useLanguage = () => useContext(LanguageContext);
export const useText = (): Dict => LANGUAGES[useContext(LanguageContext).language];
