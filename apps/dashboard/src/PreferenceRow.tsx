import { type ReactNode, useId } from "react";

/** One preference: its name and a hint on the left, its control on the right. */
export const Row = ({ name, hint, children }: { name: string; hint?: ReactNode; children: ReactNode }) => {
  const id = useId();
  return (
    <div className="pref" role="group" aria-labelledby={id} aria-describedby={hint ? `${id}-hint` : undefined}>
      <div>
        <h3 id={id}>{name}</h3>
        {hint && <p id={`${id}-hint`}>{hint}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
};
