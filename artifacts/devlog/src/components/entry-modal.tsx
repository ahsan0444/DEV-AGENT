/**
 * @file entry-modal.tsx
 * @description Modal component to create or edit a time entry. Pre-fills start and end times dynamically.
 */
import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import type { TimeEntry, CreateTimeEntryInput, UpdateTimeEntryInput } from "@workspace/api-client-react/src/generated/api.schemas";
import { Clock, Tag } from "lucide-react";

interface EntryModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  initialData?: TimeEntry | null;
  prefilledTicket?: string;
  prefilledDesc?: string;
  onSave: (data: CreateTimeEntryInput | UpdateTimeEntryInput) => void;
  isSaving: boolean;
}

/**
 * EntryModal Component
 * Form dialog used to log work or update an existing logged entry.
 */
export function EntryModal({ 
  isOpen, 
  onClose, 
  date, 
  initialData, 
  prefilledTicket, 
  prefilledDesc, 
  onSave, 
  isSaving 
}: EntryModalProps) {
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [ticketId, setTicketId] = useState("");
  const [description, setDescription] = useState("");

  // Reset or initialize form data whenever the modal opens
  useEffect(() => {
    if (isOpen) {
      if (initialData) {
        setStartTime(initialData.startTime);
        setEndTime(initialData.endTime);
        setTicketId(initialData.ticketId);
        setDescription(initialData.description);
      } else {
        // Find current time rounded to nearest 15 mins for defaults
        const now = new Date();
        const mins = Math.floor(now.getMinutes() / 15) * 15;
        now.setMinutes(mins);
        const st = now.toTimeString().slice(0, 5);
        
        now.setHours(now.getHours() + 1);
        const et = now.toTimeString().slice(0, 5);

        setStartTime(st);
        setEndTime(et);
        setTicketId(prefilledTicket || "");
        setDescription(prefilledDesc || "");
      }
    }
  }, [isOpen, initialData, prefilledTicket, prefilledDesc]);

  /**
   * Submit handler for the time entry
   */
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!startTime || !endTime || !ticketId || !description) return;
    
    onSave({
      date,
      startTime,
      endTime,
      ticketId,
      description
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[500px] glass-panel bg-black/80 border-white/10 text-foreground">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold tracking-tight">
            {initialData ? "Edit Time Entry" : "Log Work"}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {initialData ? "Modify your logged time." : "Record your time spent on tickets and tasks."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5 mt-4">
          <div className="grid grid-cols-2 gap-4">
            {/* Start Time Field */}
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">Start Time</Label>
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
            {/* End Time Field */}
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">End Time</Label>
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

          {/* Ticket ID Field */}
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Ticket ID</Label>
            <div className="relative">
              <Tag className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input 
                placeholder="e.g. OMGXI-8771" 
                required
                value={ticketId}
                onChange={e => setTicketId(e.target.value)}
                className="pl-9 bg-black/50 border-white/10 focus-visible:ring-primary/50 font-mono uppercase"
              />
            </div>
          </div>

          {/* Description Field */}
          <div className="space-y-2">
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

          {/* Actions */}
          <div className="pt-4 flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={onClose} className="bg-transparent border-white/10 hover:bg-white/5 hover:text-white">
              Cancel
            </Button>
            <Button type="submit" disabled={isSaving} className="bg-primary hover:bg-primary/90 text-primary-foreground shadow-lg shadow-primary/25">
              {isSaving ? "Saving..." : initialData ? "Save Changes" : "Log Time"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
