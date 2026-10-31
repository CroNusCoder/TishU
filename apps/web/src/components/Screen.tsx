import type { ReactNode } from "react";

// Page padding and title from Main.dc.html (phone) and Desktop.dc.html (laptop).
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <h1 className="text-title font-bold tracking-[-0.02em]">{title}</h1>
      {children}
    </div>
  );
}
