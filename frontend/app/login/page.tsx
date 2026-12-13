"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { api, setToken } from "@/lib/api";
import { errMsg } from "@/lib/utils";

export default function LoginPage() {
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ auth_required: boolean }>("/api/auth/status")
      .then((s) => {
        if (!s.auth_required) router.replace("/");
        else setChecking(false);
      })
      .catch((e) => {
        setError(errMsg(e));
        setChecking(false);
      });
  }, [router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api.post<{ token: string }>("/api/auth/login", { password });
      setToken(res.token);
      router.replace("/");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Send className="h-4 w-4" />
          </div>
          <CardTitle>Sign in to SES Outreach</CardTitle>
          <CardDescription>Enter the admin password set in ADMIN_PASSWORD.</CardDescription>
        </CardHeader>
        <CardContent>
          {checking ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking…
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <Field label="Password">
                <Input
                  type="password"
                  autoFocus
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" className="w-full" disabled={busy || !password}>
                {busy ? <Loader2 className="animate-spin" /> : null} Sign in
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
