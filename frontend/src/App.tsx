import { useEffect, useMemo, useState } from "react";

import { firstLanguage, LanguageContext, LANGUAGES, rememberLanguage } from "./i18n";
import { loadSettings } from "./lib/chain";
import { usePool } from "./lib/useMarket";
import { useVault } from "./lib/useVault";
import { DEMO_VAULT, loadOwnVault } from "./lib/vaults";
import { Dashboard } from "./ui/Dashboard";
import { How } from "./ui/How";
import { Landing } from "./ui/Landing";

type Page = "landing" | "how" | "app";

function currentPage(): Page {
  if (location.hash.startsWith("#/app")) return "app";
  return location.hash.startsWith("#/how") ? "how" : "landing";
}

export function App() {
  const [page, setPage] = useState(currentPage);
  const app = page === "app";
  const [language, setLanguage] = useState(() => firstLanguage());
  const [settings, setSettings] = useState(() => loadSettings());
  const [own, setOwn] = useState(() => loadOwnVault());
  const [view, setView] = useState<"own" | "demo">(own === undefined ? "demo" : "own");
  // The landing page always shows the project's vault; the dashboard can show the visitor's.
  const stored = app && view === "own" && own !== undefined ? own : DEMO_VAULT;
  const { chain, data, round, refresh } = useVault(settings, stored);
  const pool = usePool(chain, round);

  useEffect(() => {
    const change = () => {
      setPage(currentPage());
      scrollTo(0, 0);
    };
    addEventListener("hashchange", change);
    return () => {
      removeEventListener("hashchange", change);
    };
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = LANGUAGES[language].title;
  }, [language]);

  const languages = useMemo(
    () => ({
      language,
      setLanguage: (next: typeof language) => {
        rememberLanguage(next);
        setLanguage(next);
      },
    }),
    [language],
  );

  return (
    <LanguageContext value={languages}>
      {app ? (
        <Dashboard
          chain={chain}
          data={data}
          pool={pool}
          stored={stored}
          settings={settings}
          own={own}
          onSettings={setSettings}
          onOwn={(record) => {
            setOwn(record);
            setView(record === undefined ? "demo" : "own");
          }}
          onView={setView}
          onRefresh={refresh}
        />
      ) : page === "how" ? (
        <How chain={chain} data={data} />
      ) : (
        <Landing chain={chain} data={data} pool={pool} />
      )}
    </LanguageContext>
  );
}
