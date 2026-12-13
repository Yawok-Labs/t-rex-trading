import { type SyntheticEvent, useState } from "react";

import { useText } from "../i18n";
import { PROVIDERS, type ProviderKind, type ProviderSettings, settingsError } from "../lib/chain";
import { type AppError, errorText } from "../lib/errors";

export function ProviderForm(p: {
  current: ProviderSettings;
  onSave: (s: ProviderSettings) => void;
}) {
  const texts = useText();
  const t = texts.provider;
  const [kind, setKind] = useState<ProviderKind>(p.current.kind);
  const [key, setKey] = useState(p.current.key);
  const [error, setError] = useState<AppError>();

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const next = { kind, key: key.trim() };
    const problem = settingsError(next);
    setError(problem);
    if (problem === undefined) p.onSave(next);
  };

  return (
    <form className="panel provider" onSubmit={submit}>
      <p>{t.intro}</p>
      <label htmlFor="provider-kind">
        {t.label}
        <select
          id="provider-kind"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as ProviderKind);
            setKey("");
            setError(undefined);
          }}
        >
          {Object.entries(PROVIDERS).map(([id, { label }]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="provider-key">
        {t.keys[kind]}
        <input
          id="provider-key"
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
          }}
        />
      </label>
      <button type="submit" className="button">
        {t.use}
      </button>
      <p
        className={error === undefined ? "line" : "line bad"}
        role={error === undefined ? undefined : "alert"}
      >
        {error === undefined ? t.note : errorText(error, texts)}
      </p>
    </form>
  );
}
