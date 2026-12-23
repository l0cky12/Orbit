import type { ReactNode } from "react";

interface SectionProps {
  id: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  "data-key"?: string;
}

export const Section = ({ id, title, aside, children, ...rest }: SectionProps) => (
  <section className="section" data-section={id} {...rest}>
    <header>
      <h3>{title}</h3>
      {aside}
    </header>
    {children}
  </section>
);
