interface SwitchProps {
  on: boolean;
  label: string;
  onToggle: () => void;
  large?: boolean;
  disabled?: boolean;
  /** Needed inside a form, where a plain button would submit. */
  type?: "button";
  data?: Readonly<Record<`data-${string}`, string>>;
}

export const Switch = ({ on, label, onToggle, large, type, data, disabled }: SwitchProps) => (
  <button className={large ? "switch is-large" : "switch"} type={type} role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle} {...data} />
);
