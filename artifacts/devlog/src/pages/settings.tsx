/**
 * @file settings.tsx
 * @description Settings page for managing app configurations such as connected accounts, basecamp lists, and email preferences.
 */
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Layout } from "@/components/layout";
import { useAppSettings } from "@/hooks/use-app-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Settings2, Save, Mail, Github, Trello, Layers } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

// Zod schema for validating the settings form
const settingsSchema = z.object({
  basecampTodoListIds: z.string().min(1, "At least one list ID is required"),
  emailRecipients: z.string().min(1, "Email recipients are required"),
});

type SettingsFormValues = z.infer<typeof settingsSchema>;

/**
 * SettingsPage Component
 * Displays readonly connected integrations and allows editing editable configurations.
 */
export default function SettingsPage() {
  const { settings, isLoading, updateSettings, isUpdating } = useAppSettings();

  // Initialize the form with react-hook-form and zod resolver
  const form = useForm<SettingsFormValues>({
    resolver: zodResolver(settingsSchema),
    defaultValues: {
      basecampTodoListIds: "",
      emailRecipients: "",
    },
  });

  // Load initial settings from the API into the form state when ready
  useEffect(() => {
    if (settings) {
      form.reset({
        basecampTodoListIds: settings.basecampTodoListIds.join(", "),
        emailRecipients: settings.emailRecipients,
      });
    }
  }, [settings, form]);

  /**
   * Submit handler for the settings form
   * Splits comma-separated basecamp list IDs into an array
   * @param data Validated form data
   */
  const onSubmit = (data: SettingsFormValues) => {
    updateSettings({
      basecampTodoListIds: data.basecampTodoListIds.split(",").map(s => s.trim()).filter(Boolean),
      emailRecipients: data.emailRecipients,
    });
  };

  return (
    <Layout>
      <div className="h-full overflow-y-auto p-8 lg:p-12">
        <div className="max-w-3xl mx-auto space-y-8">
          
          <div className="flex items-center gap-3 border-b border-white/10 pb-6">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-primary/20 to-purple-600/20 border border-primary/30 flex items-center justify-center shadow-lg shadow-primary/10">
              <Settings2 className="w-6 h-6 text-primary" />
            </div>
            <div>
              <h1 className="text-3xl font-bold tracking-tight text-white">Settings</h1>
              <p className="text-muted-foreground mt-1 text-sm">Configure your app integrations and defaults.</p>
            </div>
          </div>

          {isLoading ? (
            <div className="space-y-6">
              <Skeleton className="h-[200px] w-full bg-white/5 rounded-xl" />
              <Skeleton className="h-[300px] w-full bg-white/5 rounded-xl" />
            </div>
          ) : (
            <div className="grid gap-8">
              {/* Connected Accounts Read-only view */}
              <Card className="glass-panel bg-card/40 border-white/10 shadow-mac-sm">
                <CardHeader>
                  <CardTitle className="text-lg">Connected Accounts</CardTitle>
                  <CardDescription>Configured via Replit Secrets. Read-only here.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Gmail Connection Status */}
                    <div className="flex items-center justify-between p-4 rounded-xl bg-black/40 border border-white/5">
                      <div className="flex items-center gap-3">
                        <Mail className="w-5 h-5 text-red-400" />
                        <div>
                          <p className="text-sm font-medium text-white">Gmail</p>
                          <p className="text-xs text-muted-foreground font-mono">{settings?.gmailUser}</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="bg-green-500/10 text-green-400 border-green-500/30">Connected</Badge>
                    </div>

                    {/* Jira Connection Status */}
                    <div className="flex items-center justify-between p-4 rounded-xl bg-black/40 border border-white/5">
                      <div className="flex items-center gap-3">
                        <Trello className="w-5 h-5 text-blue-400" />
                        <div>
                          <p className="text-sm font-medium text-white">Jira</p>
                          <p className="text-xs text-muted-foreground font-mono">{settings?.jiraUserEmail}</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="bg-green-500/10 text-green-400 border-green-500/30">Connected</Badge>
                    </div>

                    {/* Bitbucket Connection Status */}
                    <div className="flex items-center justify-between p-4 rounded-xl bg-black/40 border border-white/5">
                      <div className="flex items-center gap-3">
                        <Github className="w-5 h-5 text-white" />
                        <div>
                          <p className="text-sm font-medium text-white">Bitbucket</p>
                          <p className="text-xs text-muted-foreground font-mono">{settings?.bitbucketUsername}</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="bg-green-500/10 text-green-400 border-green-500/30">Connected</Badge>
                    </div>

                    {/* Basecamp Connection Status */}
                    <div className="flex items-center justify-between p-4 rounded-xl bg-black/40 border border-white/5">
                      <div className="flex items-center gap-3">
                        <Layers className="w-5 h-5 text-green-400" />
                        <div>
                          <p className="text-sm font-medium text-white">Basecamp</p>
                          <p className="text-xs text-muted-foreground">Configured in env</p>
                        </div>
                      </div>
                      <Badge variant="outline" className="bg-green-500/10 text-green-400 border-green-500/30">Connected</Badge>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Editable Settings Form */}
              <Card className="glass-panel bg-card/40 border-white/10 shadow-mac-sm">
                <CardHeader>
                  <CardTitle className="text-lg">App Configuration</CardTitle>
                  <CardDescription>Manage destinations for your daily submissions.</CardDescription>
                </CardHeader>
                <CardContent>
                  <Form {...form}>
                    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                      
                      <FormField
                        control={form.control}
                        name="emailRecipients"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-white/90">Email Recipients</FormLabel>
                            <FormControl>
                              <Input placeholder="lead1@company.com, lead2@company.com" {...field} className="bg-black/50 border-white/10 focus-visible:ring-primary/50" />
                            </FormControl>
                            <FormDescription>
                              Comma-separated list of emails that will receive your end-of-day daily log.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <FormField
                        control={form.control}
                        name="basecampTodoListIds"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-white/90">Basecamp Todo List IDs</FormLabel>
                            <FormControl>
                              <Input placeholder="e.g. 12943248, 1234567" {...field} className="bg-black/50 border-white/10 font-mono focus-visible:ring-primary/50" />
                            </FormControl>
                            <FormDescription>
                              Comma-separated list of IDs. The app will sync your entries as completed todos here.
                            </FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                      <div className="pt-4 border-t border-white/10 flex justify-end">
                        <Button type="submit" disabled={isUpdating} className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/25">
                          {isUpdating ? "Saving..." : <><Save className="w-4 h-4 mr-2" /> Save Preferences</>}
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
