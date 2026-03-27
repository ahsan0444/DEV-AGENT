/**
 * @file settings.tsx
 *
 * Settings page for configuring DevAgent preferences.
 *
 * Displays two sections:
 *   1. Connected Accounts — read-only view of configured environment credentials
 *   2. App Configuration — editable fields saved to the database:
 *        - Email recipients
 *        - Basecamp todo list IDs
 *        - Email greeting (opening line, e.g. "AOA Sir,")
 *        - Email signature (closing block)
 */

import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Layout } from "@/components/layout";
import { useAppSettings } from "@/hooks/use-app-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Settings2, Save, Mail, Github, Trello, Layers } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";

const settingsSchema = z.object({
  emailRecipients: z.string().min(1, "Email recipients are required"),
  basecampTodoListIds: z.string().min(1, "At least one list ID is required"),
  emailGreeting: z.string().min(1, "Greeting is required"),
  emailSignature: z.string().min(1, "Signature is required"),
});

type SettingsFormValues = z.infer<typeof settingsSchema>;

export default function SettingsPage() {
  const { settings, isLoading, updateSettings, isUpdating } = useAppSettings();

  const form = useForm<SettingsFormValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      emailRecipients: "",
      basecampTodoListIds: "",
      emailGreeting: "AOA Sir,",
      emailSignature: "Regards,\nAhsan Zaheer (Senior Software Engineer)\nJin Technologies Private Limited\nhttp://www.jintech.com",
    },
  });

  // Populate form once settings load from the API
  useEffect(() => {
    if (settings) {
      form.reset({
        emailRecipients: settings.emailRecipients || "",
        basecampTodoListIds: (settings.basecampTodoListIds || []).join(", "),
        emailGreeting: (settings as { emailGreeting?: string }).emailGreeting || "AOA Sir,",
        emailSignature: (settings as { emailSignature?: string }).emailSignature ||
          "Regards,\nAhsan Zaheer (Senior Software Engineer)\nJin Technologies Private Limited\nhttp://www.jintech.com",
      });
    }
  }, [settings, form]);

  const onSubmit = (data: SettingsFormValues) => {
    updateSettings({
      emailRecipients: data.emailRecipients,
      basecampTodoListIds: data.basecampTodoListIds.split(",").map(s => s.trim()).filter(Boolean),
      // @ts-expect-error — new fields not yet in generated types, but handled by API
      emailGreeting: data.emailGreeting,
      emailSignature: data.emailSignature,
    });
  };

  return (
    <Layout>
      <div className="h-full overflow-y-auto">
        <div className="max-w-2xl mx-auto px-4 sm:px-8 py-8 space-y-8">

          {/* Page header */}
          <div className="flex items-center gap-3 border-b border-white/5 pb-6">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary/20 to-purple-600/20 border border-primary/30 flex items-center justify-center">
              <Settings2 className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">Settings</h1>
              <p className="text-sm text-muted-foreground mt-0.5">Configure integrations and email format.</p>
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-[180px] w-full bg-white/5 rounded-xl" />
              <Skeleton className="h-[400px] w-full bg-white/5 rounded-xl" />
            </div>
          ) : (
            <div className="space-y-6">

              {/* ─ Connected Accounts ─ */}
              <Card className="bg-card/40 border-white/10">
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold text-foreground">Connected Accounts</CardTitle>
                  <CardDescription className="text-xs">Set via Replit Secrets. Read-only.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[
                      { icon: Mail, color: "text-red-400", label: "Gmail", value: settings?.gmailUser },
                      { icon: Trello, color: "text-blue-400", label: "Jira", value: settings?.jiraUserEmail },
                      { icon: Github, color: "text-white", label: "Bitbucket", value: settings?.bitbucketUsername },
                      { icon: Layers, color: "text-green-400", label: "Basecamp", value: "Configured via env" },
                    ].map(({ icon: Icon, color, label, value }) => (
                      <div key={label} className="flex items-center justify-between p-3 rounded-lg bg-black/30 border border-white/5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon className={`w-4 h-4 ${color} shrink-0`} />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-foreground">{label}</p>
                            <p className="text-[10px] text-muted-foreground font-mono truncate">{value}</p>
                          </div>
                        </div>
                        <Badge variant="outline" className="text-[9px] bg-green-500/10 text-green-400 border-green-500/20 shrink-0 ml-2">
                          Connected
                        </Badge>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* ─ App Configuration ─ */}
              <Card className="bg-card/40 border-white/10">
                <CardHeader className="pb-3">
                  <CardTitle className="text-sm font-semibold text-foreground">App Configuration</CardTitle>
                  <CardDescription className="text-xs">Saved to database — changes take effect immediately.</CardDescription>
                </CardHeader>
                <CardContent>
                  <Form {...form}>
                    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">

                      {/* Email recipients */}
                      <FormField
                        control={form.control}
                        name="emailRecipients"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Recipients</FormLabel>
                            <FormControl>
                              <Input
                                placeholder="lead@company.com, manager@company.com"
                                {...field}
                                className="bg-black/40 border-white/10 focus-visible:ring-primary/50 text-sm"
                              />
                            </FormControl>
                            <FormDescription className="text-xs">
                              Comma-separated list of addresses that receive your end-of-day email.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      {/* Basecamp IDs */}
                      <FormField
                        control={form.control}
                        name="basecampTodoListIds"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Basecamp Sprint List IDs</FormLabel>
                            <FormControl>
                              <Input
                                placeholder="32108375, 32108374, ..."
                                {...field}
                                className="bg-black/40 border-white/10 focus-visible:ring-primary/50 font-mono text-sm"
                              />
                            </FormControl>
                            <FormDescription className="text-xs">
                              Comma-separated list IDs. Entries are always logged to the most recently created sprint (highest ID).
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <Separator className="bg-white/5" />

                      {/* Email greeting */}
                      <FormField
                        control={form.control}
                        name="emailGreeting"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Opening Line</FormLabel>
                            <FormControl>
                              <Input
                                placeholder="AOA Sir,"
                                {...field}
                                className="bg-black/40 border-white/10 focus-visible:ring-primary/50 text-sm"
                              />
                            </FormControl>
                            <FormDescription className="text-xs">
                              First line of your daily log email.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      {/* Email signature */}
                      <FormField
                        control={form.control}
                        name="emailSignature"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs text-foreground/80 uppercase tracking-wider">Email Signature</FormLabel>
                            <FormControl>
                              <Textarea
                                placeholder={"Regards,\nYour Name\nCompany Name"}
                                {...field}
                                rows={4}
                                className="bg-black/40 border-white/10 focus-visible:ring-primary/50 font-mono text-xs resize-none"
                              />
                            </FormControl>
                            <FormDescription className="text-xs">
                              Closing signature block — appears at the bottom of every email.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      {/* Save button */}
                      <div className="flex justify-end pt-2">
                        <Button
                          type="submit"
                          disabled={isUpdating}
                          className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20 gap-2"
                        >
                          <Save className="w-4 h-4" />
                          {isUpdating ? "Saving..." : "Save Settings"}
                        </Button>
                      </div>
                    </form>
                  </Form>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>
    </Layout>
  );
}
