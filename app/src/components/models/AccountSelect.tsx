import { accountsOf } from "../../core/providers/catalog";
import { useProviders } from "../../ui/models";

/** An empty value follows the provider default. A specific choice stays pinned across default changes. */
export function AccountSelect({ provider, account, onChange, label = "Account" }: {
  label?: string;
  provider: string;
  account: string | undefined;
  onChange: (value: string) => void;
}) {
  const { overview } = useProviders();
  const accounts = overview ? accountsOf(overview, provider) : [];
  if (accounts.length === 0 && !account) return null;
  const active = accounts.find((each) => each.isDefault);
  const missing = account && !accounts.some((each) => each.id === account);
  return (
    <label className="account-select">
      <span>{label}</span>
      <select aria-label={label} value={account ?? ""} onChange={(event) => onChange(event.target.value)}>
        <option value="">{active ? `Default · ${active.label}` : "Provider default"}</option>
        {missing && <option value={account} disabled>{overview ? "Account unavailable" : "Checking account…"}</option>}
        {accounts.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  );
}
