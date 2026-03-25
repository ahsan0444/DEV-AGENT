/**
 * @file submit-day-modal.tsx
 * @description Modal component to submit the day's time entries. Syncs entries to Basecamp and emails summary.
 */
import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Send, CheckCircle } from "lucide-react";
import type { TimeEntry, SubmitDayInput } from "@workspace/api-client-react/src/generated/api.schemas";

interface SubmitDayModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  entries: TimeEntry[];
  onSubmit: (data: SubmitDayInput) => void;
  isSubmitting: boolean;
}

/**
 * SubmitDayModal Component
 * Review view before dispatching a day's log out to integrated systems.
 */
export function SubmitDayModal({ isOpen, onClose, date, entries, onSubmit, isSubmitting }: SubmitDayModalProps) {
  // Configurable options for submission
  const [sendEmail, setSendEmail] = useState(true);
  const [pushToBasecamp, setPushToBasecamp] = useState(true);

  // Compute total hours of entries
  const totalHours = entries.reduce((sum, e) => sum + e.durationHours, 0);

  /**
   * Finalizes the submission with the selected boolean options.
   */
  const handleSubmit = () => {
    onSubmit({
      date,
      sendEmail,
      pushToBasecamp
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[425px] glass-panel bg-black/90 border-white/10">
        <DialogHeader>
          <DialogTitle className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <CheckCircle className="w-6 h-6 text-green-500" /> End of Day Review
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Review your logged time for {date} before dispatching.
          </DialogDescription>
        </DialogHeader>

        <div className="py-6 space-y-6">
          {/* Summary Stats */}
          <div className="bg-black/50 border border-white/10 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground font-medium mb-1">Total Entries</p>
              <p className="text-2xl font-bold text-white">{entries.length}</p>
            </div>
            <div className="w-px h-10 bg-white/10" />
            <div className="text-right">
              <p className="text-sm text-muted-foreground font-medium mb-1">Total Hours</p>
              <p className="text-2xl font-bold text-primary font-mono">{totalHours.toFixed(2)}h</p>
            </div>
          </div>

          {/* Action Checkboxes */}
          <div className="space-y-4 bg-white/5 border border-white/5 rounded-xl p-4">
            <h4 className="text-sm font-semibold text-white/80 uppercase tracking-wider mb-2">Actions</h4>
            
            <div className="flex items-center space-x-3">
              <Checkbox 
                id="email" 
                checked={sendEmail} 
                onCheckedChange={(c) => setSendEmail(c as boolean)} 
                className="border-white/20 data-[state=checked]:bg-primary data-[state=checked]:border-primary"
              />
              <Label htmlFor="email" className="text-sm cursor-pointer hover:text-white transition-colors">
                Send Daily Log Email to Team Leads
              </Label>
            </div>
            
            <div className="flex items-center space-x-3">
              <Checkbox 
                id="basecamp" 
                checked={pushToBasecamp} 
                onCheckedChange={(c) => setPushToBasecamp(c as boolean)} 
                className="border-white/20 data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600"
              />
              <Label htmlFor="basecamp" className="text-sm cursor-pointer hover:text-white transition-colors">
                Sync entries to Terminal Todo Lists
              </Label>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex justify-end gap-3 border-t border-white/10 pt-4">
          <Button variant="outline" onClick={onClose} disabled={isSubmitting} className="bg-transparent border-white/10">
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isSubmitting} className="bg-primary hover:bg-primary/90 shadow-lg shadow-primary/20 gap-2">
            {isSubmitting ? (
              "Processing..."
            ) : (
              <>
                <Send className="w-4 h-4" /> Dispatch Day
              </>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
