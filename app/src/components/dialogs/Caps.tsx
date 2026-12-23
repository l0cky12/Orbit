/** Keys drawn as key caps. */
export const Caps = ({ keys }: { keys: readonly string[] }) => (
  <span className="caps">
    {keys.map((key, index) => (
      <kbd key={index}>{key}</kbd>
    ))}
  </span>
);
