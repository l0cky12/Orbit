interface SwitchProps {
  on: boolean;
  label: string;
  onToggle: () => void;
  large?: boolean;
  /** Tells the switches of one list apart, for styles and checks. */
  data?: Readonly<Record<`data-${string}`, string>>;
}

export const Switch = ({ on, label, onToggle, large, data }: SwitchProps) => (
  <button className={large ? "switch is-large" : "switch"} type="button" role="switch" aria-checked={on} aria-label={label} onClick={onToggle} {...data} />
);
