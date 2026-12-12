import logo from "../assets/logo.png";
import { type Language, LANGUAGES, useLanguage, useText } from "../i18n";

const REPO = "https://github.com/Yawok-Labs/t-rex-trading";
const NAMES: Record<Language, string> = { en: "English", es: "Español" };

export function Brand() {
  return (
    <a className="brand" href="#/">
      <img src={logo} alt="" width={192} height={192} />
      <span>
        T-ReX <em>Trading</em>
      </span>
    </a>
  );
}

export function LanguageSwitch() {
  const t = useText();
  const { language, setLanguage } = useLanguage();
  return (
    <div className="tabs small" role="group" aria-label={t.language}>
      {(Object.keys(LANGUAGES) as Language[]).map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          aria-label={NAMES[l]}
          aria-pressed={l === language}
          onClick={() => {
            setLanguage(l);
          }}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

/** The header of the pages outside the dashboard. */
export function SiteHeader({ how = false }: { how?: boolean }) {
  const t = useText();
  return (
    <header>
      <Brand />
      <nav aria-label={t.landing.nav}>
        <a href="#/how" aria-current={how ? "page" : undefined}>
          {t.how.title}
        </a>
        <a href={REPO} target="_blank" rel="noreferrer">
          {t.landing.code}
        </a>
        <LanguageSwitch />
      </nav>
    </header>
  );
}
