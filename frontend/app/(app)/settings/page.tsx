"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";

import { Banner, ErrorBlock, LoadingBlock, PageHeader } from "@/components/common";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { usePolling } from "@/hooks/use-polling";
import { api, API_URL } from "@/lib/api";
import type { AppSettings } from "@/lib/types";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b py-2.5 text-sm last:border-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-right font-medium">{children}</span>
    </div>
  );
}

function YesNo({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return <Badge variant={ok ? "success" : "warning"}>{ok ? yes : no}</Badge>;
}

export default function SettingsPage() {
  const settings = usePolling<AppSettings>(() => api.get("/api/settings"), 0);
  const [copied, setCopied] = useState(false);
  const s = settings.data;

  const copy = async () => {
    if (!s) return;
    try {
      await navigator.clipboard.writeText(s.webhook_url);
      setCopied(true);
      toast.success("Webhook URL copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the URL and copy it manually.");
    }
  };

  return (
    <>
      <PageHeader title="Settings" description="Read-only view of the server configuration. Change values in .env and restart the backend." />
      {settings.loading && !s ? (
        <LoadingBlock />
      ) : settings.error && !s ? (
        <ErrorBlock message={settings.error} onRetry={settings.refresh} />
      ) : s ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle>SES bounce & complaint webhook (AWS SNS)</CardTitle>
              <CardDescription>
                Create an SNS topic, set it as the Bounce, Complaint and Delivery notification topic of your SES identity,
                then add an HTTPS subscription pointing at this URL. The subscription is confirmed automatically.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-md border bg-muted/50 px-3 py-2 font-mono text-sm">{s.webhook_url}</code>
                <Button variant="outline" onClick={copy}>
                  {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              {s.public_url_is_local ? (
                <Banner>
                  PUBLIC_BASE_URL points at localhost, which AWS cannot reach. Expose the backend with ngrok or a
                  Cloudflare Tunnel and set PUBLIC_BASE_URL to that HTTPS address; it is also used for unsubscribe
                  and tracking links inside emails.
                </Banner>
              ) : null}
              {!s.sns_verify_signature ? (
                <Banner tone="danger">SNS signature verification is disabled (SNS_VERIFY_SIGNATURE=false). Anyone who knows the URL could post fake bounces.</Banner>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Amazon SES</CardTitle>
            </CardHeader>
            <CardContent>
              <Row label="SMTP endpoint">
                {s.ses_smtp_host}:{s.ses_smtp_port}
              </Row>
              <Row label="SMTP credentials">
                <YesNo ok={s.ses_smtp_configured} yes="Configured" no="Not set" />
              </Row>
              <Row label="AWS region">{s.aws_region}</Row>
              <Row label="SES API access keys">
                <YesNo ok={s.ses_api_configured} yes="Configured" no="Not set (optional)" />
              </Row>
              <Row label="Configuration set">{s.ses_configuration_set || "None"}</Row>
              <Row label="Account send rate cap">{s.ses_max_send_rate} emails / second</Row>
              <Row label="Default Reply-To">{s.default_reply_to || "None"}</Row>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Deliverability protection</CardTitle>
            </CardHeader>
            <CardContent>
              <Row label="Bounce auto-pause threshold">{s.bounce_threshold_percent}%</Row>
              <Row label="Complaint auto-pause threshold">{s.complaint_threshold_percent}%</Row>
              <Row label="Minimum sample before auto-pause">{s.bounce_min_sample} emails sent</Row>
              <Row label="SNS signature verification">
                <YesNo ok={s.sns_verify_signature} yes="On" no="Off" />
              </Row>
              <Row label="Public base URL">{s.public_base_url}</Row>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>System</CardTitle>
            </CardHeader>
            <CardContent>
              <Row label="Background worker">
                {s.worker_mode === "celery" ? "Celery + Redis" : "Embedded (in the API process)"}
              </Row>
              <Row label="Database">{s.database === "sqlite" ? "SQLite (local file)" : "PostgreSQL"}</Row>
              <Row label="Default timezone">{s.default_timezone}</Row>
              <Row label="Dashboard password">
                <YesNo ok={s.auth_enabled} yes="Enabled" no="Disabled" />
              </Row>
              <Row label="API URL used by this page">{API_URL}</Row>
            </CardContent>
          </Card>

          {!s.auth_enabled ? (
            <div className="lg:col-span-2">
              <Banner>
                ADMIN_PASSWORD is empty, so anyone who can reach this server can send email from your SES account. Set
                it before exposing the app beyond your own machine.
              </Banner>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
