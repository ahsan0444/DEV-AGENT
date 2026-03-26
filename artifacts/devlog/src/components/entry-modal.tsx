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
 */

import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import type { TimeEntry, CreateTimeEntryInput, UpdateTimeEntryInput } from "@workspace/api-client-react/src/generated/api.schemas";
import { Clock, Tag, Plus } from "lucide-react";

interface EntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  /** When editing an existing entry, pass it here. */
  initialData?: TimeEntry | null;
  /** Pre-fill the ticket ID field (e.g. from a Jira panel click). */
  prefilledTicket?: string;
  /** Pre-fill the description field (e.g. from a Jira or Bitbucket panel click). */
  prefilledDesc?: string;
  /**
   * When provided, the start time field is pre-filled with this value.
   * Used for the "Continue last entry" feature — pass the end time of the previous entry.
   */
  continuedFromTime?: string;
  onSave: (data: CreateTimeEntryInput | UpdateTimeEntryInput) => void;
  isSaving: boolean;
}

/** Adds `minutesToAdd` minutes to a HH:MM string. Returns the new HH:MM string. */
function addMinutes(time: string, minutesToAdd: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = h * 60 + m + minutesToAdd;
  const newH = Math.floor(total / 60) % 24;
  const newM = total % 60;
  return `${String(newH).padStart(2, "0")}:${String(newM).padStart(2, "0")}`;
}

export function EntryModal({
  isOpen,
  onClose,
  date,
  initialData,
  prefilledTicket,
  prefilledDesc,
  continuedFromTime,
  onSave,
  isSaving,
}: EntryModalProps) {
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [description, setDescription] = useState("");

  // Reset or initialize form data whenever the modal opens or props change
  useEffect(() => {
    if (!isOpen) return;

    if (initialData) {
      // Editing mode — load existing entry data
      setStartTime(initialData.startTime);
      setEndTime(initialData.endTime);
      setTicketId(initialData.ticketId);
      setDescription(initialData.description);
    } else {
      // New entry mode — determine the starting time
      let st: string;

      if (continuedFromTime) {
        // "Continue" mode: start exactly where the last entry ended
        st = continuedFromTime;
      } else {
        // Default: current time rounded down to nearest 15 min
        const now = new Date();
        const mins = Math.floor(now.getMinutes() / 15) * 15;
        now.setMinutes(mins, 0, 0);
        st = now.toTimeString().slice(0, 5);
      }

      setStartTime(st);
      setEndTime(addMinutes(st, 60)); // Default 1 hour duration
      setTicketId(prefilledTicket || "");
      setDescription(prefilledDesc || "");
    }
  }, [isOpen, initialData, prefilledTicket, prefilledDesc, continuedFromTime]);

  /** Adjusts end time by adding the given number of minutes to the current start time. */
  const applyQuickDuration = (minutes: number) => {
    setEndTime(addMinutes(startTime, minutes));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!startTime || !endTime || !ticketId || !description) return;
    onSave({ date, startTime, endTime, ticketId, description });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[500px] glass-panel bg-black/80 border-white/10 text-foreground">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold tracking-tight">
            {initialData ? "Edit Time Entry" : continuedFromTime ? "Continue from Last" : "Log Work"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm">
            {initialData
              ? "Update your logged time."
              : continuedFromTime
              ? `Starting from ${continuedFromTime} — pick an end time and fill in what you worked on.`
              : "Record time spent on a ticket or task."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5 mt-4">
          {/* Time row */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">Start</Label>
              <div className="relative">
                <Clock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="time"
                  required
                  value={startTime}
                  onChange={e => setStartTime(e.target.value)}
                  className="pl-9 bg-black/50 border-white/10 focus-visible:ring-primary/50 font-mono"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">End</Label>
              <div className="relative">
                <Clock className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  type="time"
                  required
                  value={endTime}
                  onChange={e => setEndTime(e.target.value)}
                  className="pl-9 bg-black/50 border-white/10 focus-visible:ring-primary/50 font-mono"
                />
              </div>
            </div>
          </div>

          {/* Quick duration chips — tap to auto-set end time */}
          {!initialData && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wider">Quick:</span>
              {[30, 60, 90, 120].map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => applyQuickDuration(m)}
                  className="text-[10px] px-2 py-0.5 rounded-full border border-white/10 bg-white/5 hover:bg-white/10 text-muted-foreground hover:text-white transition-colors font-mono"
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

          {/* Ticket ID */}
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Ticket ID</Label>
            <div className="relative">
              <Tag className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="e.g. OMGXI-8771"
                required
                value={ticketId}
                onChange={e => setTicketId(e.target.value.toUpperCase())}
                className="pl-9 bg-black/50 border-white/10 focus-visible:ring-primary/50 font-mono uppercase"
              />
            </div>
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Description</Label>
            <Textarea
              placeholder="What did you work on?"
              required
              rows={3}
              value={description}
              onChange={e => setDescription(e.target.value)}
              className="bg-black/50 border-white/10 focus-visible:ring-primary/50 resize-none text-sm"
            />
          </div>

          {/* Duration preview — live calculated */}
          {startTime && endTime && (
            <div className="text-xs text-muted-foreground font-mono text-right">
              Duration:{" "}
              <span className="text-primary font-semibold">
                {(() => {
                  const [sh, sm] = startTime.split(":").map(Number);
                  const [eh, em] = endTime.split(":").map(Number);
                  const mins = eh * 60 + em - (sh * 60 + sm);
                  if (mins <= 0) return "—";
                  return `${(mins / 60).toFixed(2)}h`;
                })()}
              </span>
            </div>
          )}

          {/* Actions */}
          <div className="pt-2 flex justify-end gap-3 border-t border-white/10">
            <Button type="button" variant="outline" onClick={onClose} className="bg-transparent border-white/10 hover:bg-white/5">
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving} className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/25 gap-1.5">
              <Plus className="w-4 h-4" />
              {isSaving ? "Saving..." : initialData ? "Save Changes" : "Log Time"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
