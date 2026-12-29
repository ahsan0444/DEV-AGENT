/**
 * @file entry-modal.tsx
 *
 * Modal dialog for creating or editing a time entry.
 *
 * Features:
 *   - Auto-fills start time from current time (rounded to 15 min) for new entries
 *   - Accepts `continuedFromTime` to chain entries (start = last entry's end)
 *   - Quick duration buttons: +30m, +1h, +2h for fast end-time adjustment
 *   - Accepts `prefilledTicket` and `prefilledDesc` from integration panel clicks
 *   - Ticket autocomplete: typing 3+ chars queries Jira; empty focus shows Recent
 *   - AI description enhancer: sparkles button expands short descriptions via Groq
 */

import { useToast } from "@/hooks/use-toast";
import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import type { TimeEntry, CreateTimeEntryInput, UpdateTimeEntryInput } from "@workspace/api-client-react/src/generated/api.schemas";
import { Clock, Tag, Plus, Sparkles, Loader2 } from "lucide-react";
import { useSearchJiraTickets, useGetRecentTickets } from "@workspace/api-client-react/src/generated/api";
import { useDebounce } from "@/hooks/use-debounce";
import { addMinutes } from "@/lib/day-view";

interface EntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  initialData?: TimeEntry | null;
  prefilledTicket?: string;
  prefilledDesc?: string;
  continuedFromTime?: string;
  prefilledEnd?: string;
  onSave: (data: CreateTimeEntryInput | UpdateTimeEntryInput) => void;
  isSaving: boolean;
  /** Set when the last save attempt failed — shown inline, form stays as typed. */
  error?: string | null;
}

export function EntryModal({
  isOpen,
  onClose,
  date,
  initialData,
  prefilledTicket,
  prefilledDesc,
  continuedFromTime,
  prefilledEnd,
  onSave,
  isSaving,
  error,
}: EntryModalProps) {
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [description, setDescription] = useState("");

  // Autocomplete state
  const [ticketFocused, setTicketFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  // The description a ticket filled in, replaced by the next pick unless edited.
  const autoFilled = useRef("");

  // Description enhancer
  const [isEnhancing, setIsEnhancing] = useState(false);
  const [enhancedOnce, setEnhancedOnce] = useState(false);

  const debouncedTicket = useDebounce(ticketId, 400);
  // True during the 400ms debounce window itself, before the request even fires —
  // without this, typing shows nothing happening for 400ms, then a sudden jump.
  const isDebouncePending = ticketId !== debouncedTicket;

  // Jira search — enabled when ticket field has 3+ chars
  const { data: searchResults, isFetching: isSearchFetching, isError: isSearchError } = useSearchJiraTickets(
    { query: debouncedTicket },
    { query: { enabled: debouncedTicket.length >= 3 && ticketFocused } }
  );

  // Recent tickets — loaded once when modal opens
  const { data: recentData } = useGetRecentTickets({
    query: { enabled: isOpen }
  });

  const recentTickets = recentData?.tickets ?? [];
  const lastWritten = (recentData as { last?: Record<string, string> } | undefined)?.last;
  const isSearchMode = debouncedTicket.length >= 3;
  // Covers both "waiting out the debounce" and "request in flight" — previously
  // neither was shown, so the dropdown displayed stale "Recent" results the whole
  // time you were typing a search, which read as laggy/wrong rather than loading.
  const isSearching = isSearchMode && (isDebouncePending || isSearchFetching);

  // Determine dropdown content
  const dropdownItems: Array<{ key: string; summary?: string; isRecent?: boolean }> = isSearchMode
    ? (searchResults ?? []).slice(0, 8).map(t => ({ key: t.key, summary: t.summary }))
    : recentTickets.slice(0, 6).map(k => ({ key: k, summary: lastWritten?.[k], isRecent: true }));

  // Computed directly from render-time state — this used to be mirrored into its
  // own `showDropdown` state via an effect, which added a full extra render (and
  // therefore a visible frame of lag) to every keystroke and focus change.
  const dropdownOpen = ticketFocused && (isSearchMode || dropdownItems.length > 0);

  // Keep the keyboard-highlighted row in range as the result set changes.
  useEffect(() => {
    setHighlightedIndex(-1);
  }, [debouncedTicket, ticketFocused]);

  // Reset / init form when modal opens or props change
  useEffect(() => {
    if (!isOpen) return;
    setEnhancedOnce(false);
    autoFilled.current = initialData ? "" : prefilledDesc || "";

    if (initialData) {
      setStartTime(initialData.startTime);
      setEndTime(initialData.endTime);
      setTicketId(initialData.ticketId);
      setDescription(initialData.description);
    } else {
      let st: string;
      if (continuedFromTime) {
        st = continuedFromTime;
      } else {
        const now = new Date();
        const mins = Math.floor(now.getMinutes() / 15) * 15;
        now.setMinutes(mins, 0, 0);
        st = now.toTimeString().slice(0, 5);
      }
      setStartTime(st);
      setEndTime(prefilledEnd ?? addMinutes(st, 60));
      setTicketId(prefilledTicket || "");
      setDescription(prefilledDesc || "");
    }
  }, [isOpen, initialData, prefilledTicket, prefilledDesc, continuedFromTime, prefilledEnd]);

  const { toast } = useToast();
  const descRef = useRef<HTMLTextAreaElement>(null);
  const applyQuickDuration = (minutes: number) => { if (startTime) setEndTime(addMinutes(startTime, minutes)); };

  const selectDropdownItem = (item: typeof dropdownItems[0]) => {
    setTicketId(item.key);
    // Never over something already typed.
    if (!initialData && (!description.trim() || description === autoFilled.current)) {
      autoFilled.current = item.summary ?? "";
      setDescription(autoFilled.current);
    }
    setTicketFocused(false);
  };

  const handleTicketKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen || isSearching || dropdownItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex(i => Math.min(i + 1, dropdownItems.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex(i => Math.max(i - 1, 0));
    } else if ((e.key === "Enter" || e.key === "Tab") && highlightedIndex >= 0) {
      // Tab picks and moves on to the next field.
      if (e.key === "Enter") e.preventDefault();
      selectDropdownItem(dropdownItems[highlightedIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setTicketFocused(false);
    }
  };

  const enhanceDescription = async () => {
    if (!description.trim() || isEnhancing) return;
    setIsEnhancing(true);
    try {
      const r = await fetch("/api/entries/enhance-description", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId, description }),
      });
      const data = await r.json();
      if (!data.aiEnhanced) toast({ title: "Nothing to expand", description: "AI expands short notes (under 8 words) and needs a Groq key in Settings." });
      if (data.enhanced && data.aiEnhanced) {
        setDescription(data.enhanced);
        setEnhancedOnce(true);
      }
    } catch { /* silently ignore */ } finally {
      setIsEnhancing(false);
    }
  };

  // Positive when end is after start — used for both the preview and to block invalid submits.
  const durationMinutes = (() => {
    if (!startTime || !endTime) return null;
    const [sh, sm] = startTime.split(":").map(Number);
    const [eh, em] = endTime.split(":").map(Number);
    return eh * 60 + em - (sh * 60 + sm);
  })();
  const hasInvalidDuration = durationMinutes !== null && durationMinutes <= 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const ticket = ticketId.trim(), text = description.trim();
    if (!ticket || !text) {
      // Emptied, so the browser's own "fill in this field" shows on it.
      const form = e.currentTarget as HTMLFormElement;
      setTicketId(ticket);
      setDescription(text);
      setTimeout(() => form.reportValidity());
      return;
    }
    if (isSaving || !startTime || !endTime || hasInvalidDuration) return;
    onSave({ date, startTime, endTime, ticketId: ticket, description: text });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        onInteractOutside={e => e.preventDefault()}
        // Esc closes the ticket list first, not the form with what was typed.
        onEscapeKeyDown={e => { if (dropdownOpen) { e.preventDefault(); setTicketFocused(false); } }}
        // With the ticket already known, typing starts at the description.
        onOpenAutoFocus={e => { if (initialData || prefilledTicket) { e.preventDefault(); descRef.current?.focus(); } }}
        className="sm:max-w-2xl p-0 gap-0 bg-card border-border text-foreground overflow-hidden flex flex-col max-h-[90vh]">
        <DialogHeader className="px-6 py-4 border-b border-border space-y-0.5">
          <DialogTitle className="text-lg font-bold tracking-tight">
            {initialData ? "Edit Time Entry" : "Log Work"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            {initialData
              ? "Update your logged time."
              : "Record time spent on a ticket or task."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col"
          onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); e.currentTarget.requestSubmit(); } }}>
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-5">
          {/* Time row */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="entry-start" className="text-xs uppercase tracking-wider text-muted-foreground">Start</Label>
              <div className="relative">
                <Clock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="time"
                  required
                  id="entry-start"
                  value={startTime}
                  onChange={e => setStartTime(e.target.value)}
                  className="pl-9 bg-muted border-border focus-visible:ring-primary/50 font-mono"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="entry-end" className="text-xs uppercase tracking-wider text-muted-foreground">End</Label>
              <div className="relative">
                <Clock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="time"
                  required
                  id="entry-end"
                  value={endTime}
                  onChange={e => setEndTime(e.target.value)}
                  className="pl-9 bg-muted border-border focus-visible:ring-primary/50 font-mono"
                />
              </div>
            </div>
          </div>

          {/* Quick duration chips */}
          {!initialData && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider">Quick:</span>
              {[30, 60, 90, 120].map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => applyQuickDuration(m)}
                  className="text-[10px] px-2 py-0.5 rounded-full border border-border bg-muted/30 hover:bg-accent/40 text-muted-foreground hover:text-foreground transition-colors font-mono"
                >
                  {m < 60 ? `${m}m` : `${m / 60}h`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setEndTime(new Date().toTimeString().slice(0, 5))}
                className="text-[10px] px-2 py-0.5 rounded-full border border-primary/30 bg-primary/10 hover:bg-primary/20 text-primary transition-colors"
              >
                Now
              </button>
            </div>
          )}

          {/* Ticket ID with autocomplete */}
          <div className="space-y-1.5">
            <Label htmlFor="entry-ticket" className="text-xs uppercase tracking-wider text-muted-foreground">Ticket ID</Label>
            <div className="relative">
              <Tag className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground z-10" />
              <Input
                id="entry-ticket"
                placeholder="e.g. OMGXI-8771"
                required
                value={ticketId}
                onChange={e => { setTicketId(e.target.value.toUpperCase()); setTicketFocused(true); }}
                onFocus={() => setTicketFocused(true)}
                // After focus has moved: the dialog takes it back if the list goes mid-move.
                onBlur={() => setTimeout(() => setTicketFocused(false))}
                onKeyDown={handleTicketKeyDown}
                className="pl-9 bg-muted border-border focus-visible:ring-primary/50 font-mono uppercase"
                autoComplete="off"
                role="combobox"
                aria-expanded={dropdownOpen}
                aria-controls="ticket-dropdown-list"
                aria-activedescendant={highlightedIndex >= 0 ? `ticket-option-${highlightedIndex}` : undefined}
              />
              {dropdownOpen && (
                <div
                  id="ticket-dropdown-list"
                  role="listbox"
                  // Keeps focus in the field, or the list would close before the click.
                  onMouseDown={e => e.preventDefault()}
                  className="absolute top-full left-0 right-0 z-50 mt-1 rounded-lg border border-border bg-popover shadow-2xl overflow-hidden"
                >
                  {!isSearchMode && (
                    <div className="px-3 py-1.5 text-[10px] text-muted-foreground/60 uppercase tracking-wider border-b border-border">
                      Recent
                    </div>
                  )}
                  {isSearching ? (
                    <div className="px-3 py-3 flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching Jira…
                    </div>
                  ) : isSearchError ? (
                    <div className="px-3 py-3 text-xs text-muted-foreground">
                      Couldn't search Jira. You can still use the ticket as typed.
                    </div>
                  ) : dropdownItems.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-muted-foreground">
                      No ticket matches "{debouncedTicket}" — you can still use it as typed.
                    </div>
                  ) : (
                    dropdownItems.map((item, i) => (
                      <button
                        key={item.key}
                        id={`ticket-option-${i}`}
                        role="option"
                        aria-selected={i === highlightedIndex}
                        type="button"
                        tabIndex={-1}
                        onMouseEnter={() => setHighlightedIndex(i)}
                        onClick={() => selectDropdownItem(item)}
                        className={`w-full px-3 py-2 text-left transition-colors flex items-start gap-2 ${
                          i === highlightedIndex ? "bg-accent/50" : "hover:bg-accent/40"
                        }`}
                      >
                        <span className="font-mono text-xs text-primary shrink-0 mt-0.5">{item.key}</span>
                        {item.summary && (
                          <span className="text-xs text-muted-foreground truncate">{item.summary}</span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Description with AI enhancer */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="entry-description" className="text-xs uppercase tracking-wider text-muted-foreground">Description</Label>
              <button
                type="button"
                onClick={enhanceDescription}
                disabled={isEnhancing || !description.trim()}
                title={!description.trim() ? "Type a description first" : enhancedOnce ? "Enhance again" : "Expand with AI"}
                className="flex items-center gap-1.5 text-xs font-medium text-amber-600 hover:text-amber-700 hover:underline dark:text-amber-400/80 dark:hover:text-amber-400 transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:no-underline"
              >
                {isEnhancing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {isEnhancing ? "Enhancing…" : "AI Expand"}
              </button>
            </div>
            <Textarea
              id="entry-description"
              ref={descRef}
              placeholder="What did you work on?"
              required
              rows={3}
              value={description}
              onChange={e => setDescription(e.target.value)}
              className="bg-muted border-border focus-visible:ring-primary/50 resize-none text-sm"
            />
          </div>

          {/* Duration preview / validation */}
          {startTime && endTime && (
            hasInvalidDuration ? (
              <p className="text-xs text-destructive text-right">Start must be before end.</p>
            ) : (
              <div className="text-xs text-muted-foreground font-mono text-right">
                Duration:{" "}
                <span className="text-primary font-semibold">
                  {(durationMinutes! / 60).toFixed(2)}h
                </span>
              </div>
            )
          )}

          {/* Save error — form stays open and filled in so nothing typed is lost */}
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              <span>{error}</span>
            </div>
          )}
        </div>

          {/* Actions */}
          <div className="shrink-0 px-6 py-4 border-t border-border flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={onClose} disabled={isSaving} className="bg-transparent border-border hover:bg-muted">
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving || hasInvalidDuration} className="bg-primary hover:bg-primary-border shadow-lg shadow-primary/25 gap-1.5">
              <Plus className="w-4 h-4" />
              {isSaving ? "Saving..." : error ? "Try again" : initialData ? "Save Changes" : "Log Time"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
