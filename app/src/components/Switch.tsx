interface SwitchProps {
  on: boolean;
  label: string;
  onToggle: () => void;
  large?: boolean;
  /** Needed inside a form, where a plain button would submit. */
  type?: "button";
  /** Tells the switches of one list apart, for styles and checks. */
  data?: Readonly<Record<`data-${string}`, string>>;
}

export const Switch = ({ on, label, onToggle, large, type, data }: SwitchProps) => (
  <button className={large ? "switch is-large" : "switch"} type={type} role="switch" aria-checked={on} aria-label={label} onClick={onToggle} {...data} />
);
