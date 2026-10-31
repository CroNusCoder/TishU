import type { ReactNode } from "react";

// The signed-out screens from Join.dc.html. The header stays black in both themes: the logo is drawn on black.
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex justify-center bg-black pt-[26px] pb-5">
        <img src="/logo-lockup.png" alt="TishU" className="h-[150px] w-auto" />
      </header>
      <main className="mx-auto flex w-full max-w-[480px] flex-1 flex-col gap-5 px-6 pt-4 pb-7">
        {children}
      </main>
    </div>
  );
}
