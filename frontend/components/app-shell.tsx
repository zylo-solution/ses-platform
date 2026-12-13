"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Ban, LayoutDashboard, Loader2, LogOut, Mail, Menu, Send, Settings, Users, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { api, getToken, setToken } from "@/lib/api";
import { cn, errMsg } from "@/lib/utils";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/campaigns", label: "Campaigns", icon: Send },
  { href: "/leads", label: "Leads", icon: Users },
  { href: "/senders", label: "Sender accounts", icon: Mail },
  { href: "/suppression", label: "Suppression list", icon: Ban },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [state, setState] = useState<"checking" | "ready" | "error">("checking");
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ auth_required: boolean }>("/api/auth/status")
      .then((s) => {
        if (cancelled) return;
        setAuthRequired(s.auth_required);
        if (s.auth_required && !getToken()) router.replace("/login");
        else setState("ready");
      })
      .catch((e) => {
        if (cancelled) return;
        setError(errMsg(e));
        setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => setOpen(false), [pathname]);

  if (state !== "ready") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
        {state === "checking" ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          <>
            <p className="max-w-md text-sm text-destructive">{error}</p>
            <Button variant="outline" onClick={() => window.location.reload()}>
              Retry
            </Button>
          </>
        )}
      </div>
    );
  }

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  const nav = (
    <nav className="flex flex-1 flex-col gap-1 p-3">
      {NAV.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={cn(
            "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
            isActive(item.href)
              ? "bg-accent text-accent-foreground"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}
        >
          <item.icon className="h-4 w-4" />
          {item.label}
        </Link>
      ))}
      {authRequired ? (
        <button
          type="button"
          onClick={() => {
            setToken("");
            router.replace("/login");
          }}
          className="mt-auto flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      ) : null}
    </nav>
  );

  const brand = (
    <Link href="/" className="flex items-center gap-2.5 px-5 py-4">
      <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <Send className="h-4 w-4" />
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold">SES Outreach</span>
        <span className="block text-[11px] text-muted-foreground">Amazon SES · us-east-1</span>
      </span>
    </Link>
  );

  return (
    <div className="min-h-screen lg:flex">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-card lg:flex">
        {brand}
        {nav}
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b bg-card px-3 lg:hidden">
        {brand}
        <Button variant="ghost" size="icon" onClick={() => setOpen((v) => !v)} aria-label="Toggle navigation">
          {open ? <X /> : <Menu />}
        </Button>
      </header>
      {open ? <div className="sticky top-[65px] z-20 border-b bg-card lg:hidden">{nav}</div> : null}

      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1320px] p-4 sm:p-6 lg:p-8">{children}</div>
      </main>
    </div>
  );
}
