/**
 * @file daily-log.tsx
 * @description Main application page for tracking and viewing daily time entries. Includes draggable entries and integrations context.
 */
import { useState, useEffect } from "react";
import { format, addDays, subDays } from "date-fns";
import { useDebounceValue } from "usehooks-ts";
import { Layout } from "@/components/layout";
import { EntryModal } from "@/components/entry-modal";
import { SubmitDayModal } from "@/components/submit-day-modal";
import { useEntriesHooks } from "@/hooks/use-entries";
import { useIntegrationsHooks } from "@/hooks/use-integrations";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChevronLeft, ChevronRight, Plus, Calendar, Clock, Edit2, Trash, Send, GitCommit, Search, ListTodo, GripVertical, GitPullRequest } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import type { TimeEntry, JiraTicketDetail, BitbucketPR } from "@workspace/api-client-react/src/generated/api.schemas";

// Dnd Kit Imports
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

/**
 * SortableEntryCard Component
 * Displays an individual time entry with drag-and-drop capabilities.
 * @param {Object} props Component properties
 */
function SortableEntryCard({ entry, onEdit, onDelete }: { entry: TimeEntry; onEdit: (e: TimeEntry) => void; onDelete: (id: number) => void; }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: entry.id.toString() });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group flex flex-col sm:flex-row gap-4 p-4 rounded-xl bg-card border transition-all shadow-sm relative overflow-hidden ${
        isDragging ? "opacity-75 shadow-lg border-primary/50 scale-[1.02] z-50 bg-card/90" : "border-white/5 hover:border-white/15 hover:shadow-mac-sm"
      }`}
    >
      {/* Left indicator line */}
      <div className="absolute left-0 top-0 bottom-0 w-1 bg-gradient-to-b from-primary/80 to-purple-500/80 opacity-50" />
      
      {/* Drag Handle */}
      <div 
        {...attributes} 
        {...listeners} 
        className="absolute left-2 top-1/2 -translate-y-1/2 cursor-grab active:cursor-grabbing text-muted-foreground/30 hover:text-muted-foreground transition-colors p-1"
      >
        <GripVertical className="w-4 h-4" />
      </div>

      <div className="flex-1 pl-6">
        <div className="flex items-center gap-2 mb-2">
          <Badge variant="outline" className="font-mono text-xs border-primary/30 text-primary bg-primary/10">
            {entry.ticketId}
          </Badge>
          {entry.basecampSynced && (
            <Badge variant="outline" className="text-[10px] border-green-500/30 text-green-400 bg-green-500/10 uppercase tracking-widest">
              Synced
            </Badge>
          )}
        </div>
        <p className="text-sm text-white/90 font-medium leading-relaxed">{entry.description}</p>
      </div>

      <div className="flex items-center justify-between sm:justify-end gap-6 sm:w-64">
        <div className="text-right">
          <div className="flex items-center justify-end gap-1.5 text-xs text-muted-foreground font-mono mb-1">
            <Clock className="w-3.5 h-3.5" />
            <span>{entry.startTime} - {entry.endTime}</span>
          </div>
          <span className="font-mono text-lg font-bold text-white">{entry.durationHours.toFixed(2)}<span className="text-muted-foreground text-sm">h</span></span>
        </div>

        <div className="flex flex-col gap-1 opacity-10 sm:opacity-0 group-hover:opacity-100 transition-opacity">
          <Button variant="ghost" size="icon" onClick={() => onEdit(entry)} className="h-8 w-8 text-muted-foreground hover:text-white bg-white/5">
            <Edit2 className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => onDelete(entry.id)} className="h-8 w-8 text-red-400 hover:text-red-300 hover:bg-red-500/20 bg-white/5">
            <Trash className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * DailyLog Page Component
 * Main interface for daily time tracking.
 */
export default function DailyLog() {
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const dateStr = format(currentDate, "yyyy-MM-dd");
  
  // Modals state
  const [isEntryModalOpen, setEntryModalOpen] = useState(false);
  const [isSubmitModalOpen, setSubmitModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<TimeEntry | null>(null);
  
  // Prefill state from integrations
  const [prefilledTicket, setPrefilledTicket] = useState("");
  const [prefilledDesc, setPrefilledDesc] = useState("");

  // Jira search
  const [jiraSearchTerm, setJiraSearchTerm] = useState("");
  const debouncedJiraSearch = useDebounceValue(jiraSearchTerm, 500);

  // Local state for dragging entries
  const [localEntries, setLocalEntries] = useState<TimeEntry[]>([]);

  // Integrations active tabs (Bitbucket)
  const [bitbucketTab, setBitbucketTab] = useState<"prs" | "commits">("prs");

  // Hooks
  const { 
    entries, isLoading: entriesLoading, createEntry, updateEntry, deleteEntry, isCreating, isUpdating, submitDay, isSubmitting
  } = useEntriesHooks(dateStr);

  const {
    jiraTickets, isJiraLoading, myJiraTickets, isMyJiraLoading, bitbucketCommits, isBitbucketLoading, myBitbucketPRs, isMyBitbucketPRsLoading
  } = useIntegrationsHooks(dateStr, debouncedJiraSearch[0]);

  // Sync local entries with API data when it changes
  useEffect(() => {
    if (entries) {
      setLocalEntries(entries);
    }
  }, [entries]);

  const totalHours = localEntries.reduce((sum, e) => sum + e.durationHours, 0);

  // Handlers for date navigation
  const handlePrevDay = () => setCurrentDate(subDays(currentDate, 1));
  const handleNextDay = () => setCurrentDate(addDays(currentDate, 1));
  const handleToday = () => setCurrentDate(new Date());

  /**
   * Opens the new entry modal with optional prefilled data
   */
  const openNewEntry = (ticket = "", desc = "") => {
    setEditingEntry(null);
    setPrefilledTicket(ticket);
    setPrefilledDesc(desc);
    setEntryModalOpen(true);
  };

  /**
   * Opens the edit entry modal for an existing entry
   */
  const openEditEntry = (entry: TimeEntry) => {
    setEditingEntry(entry);
    setEntryModalOpen(true);
  };

  /**
   * Handles saving a new or edited entry
   */
  const onSaveEntry = (data: any) => {
    if (editingEntry) {
      updateEntry(editingEntry.id, data);
    } else {
      createEntry(data);
    }
    setEntryModalOpen(false);
  };

  // Drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  /**
   * Reorders local entries after a drag-and-drop event ends
   */
  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (active.id !== over?.id) {
      setLocalEntries((items) => {
        const oldIndex = items.findIndex((i) => i.id.toString() === active.id);
        const newIndex = items.findIndex((i) => i.id.toString() === over?.id);
        return arrayMove(items, oldIndex, newIndex);
      });
    }
  };

  // Group Jira tickets by status category
  const groupedMyTickets = myJiraTickets.reduce((acc, ticket) => {
    const cat = ticket.statusCategory || "To Do";
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(ticket);
    return acc;
  }, {} as Record<string, JiraTicketDetail[]>);

  // Group Bitbucket PRs by state
  const groupedMyPRs = myBitbucketPRs.reduce((acc, pr) => {
    const state = pr.state || "OPEN";
    if (!acc[state]) acc[state] = [];
    acc[state].push(pr);
    return acc;
  }, {} as Record<string, BitbucketPR[]>);

  return (
    <Layout>
      <div className="flex h-full max-h-screen">
        
        {/* LEFT PANE: Logs */}
        <div className="flex-1 flex flex-col min-w-0 border-r border-white/5 bg-background/50">
          {/* Header */}
          <header className="h-16 px-6 flex items-center justify-between border-b border-white/5 bg-black/20 backdrop-blur-md sticky top-0 z-10">
            <div className="flex items-center gap-4">
              <div className="flex items-center bg-black/40 border border-white/10 rounded-lg p-1">
                <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-white" onClick={handlePrevDay}>
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <div className="px-4 flex items-center gap-2 cursor-pointer hover:text-white" onClick={handleToday}>
                  <Calendar className="w-4 h-4 text-primary" />
                  <span className="font-semibold text-sm w-32 text-center tracking-tight">
                    {format(currentDate, "MMM d, yyyy")}
                  </span>
                </div>
                <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-white" onClick={handleNextDay}>
                  <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            </div>
            
            <div className="flex items-center gap-3">
              <div className="px-4 py-1.5 rounded-full bg-primary/10 border border-primary/20 text-primary font-mono text-sm font-bold tracking-tight">
                {totalHours.toFixed(2)}h total
              </div>
              <Button onClick={() => setSubmitModalOpen(true)} disabled={localEntries.length === 0} className="bg-primary hover:bg-primary/90 text-white shadow-lg shadow-primary/20">
                <Send className="w-4 h-4 mr-2" /> Dispatch Day
              </Button>
            </div>
          </header>

          {/* Entries Body */}
          <ScrollArea className="flex-1 p-6">
            <div className="max-w-4xl mx-auto space-y-4">
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-xl font-bold text-white tracking-tight">Time Log</h2>
                <Button onClick={() => openNewEntry()} variant="outline" className="border-white/10 bg-white/5 hover:bg-white/10 text-white shadow-sm">
                  <Plus className="w-4 h-4 mr-2" /> Add Entry
                </Button>
              </div>

              {entriesLoading ? (
                <div className="space-y-3">
                  {[1, 2, 3].map(i => <Skeleton key={i} className="h-20 w-full bg-white/5 rounded-xl" />)}
                </div>
              ) : localEntries.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center border border-dashed border-white/10 rounded-2xl bg-black/20">
                  <img src={`${import.meta.env.BASE_URL}images/empty-state.png`} alt="No entries" className="w-48 h-48 opacity-40 mb-6 drop-shadow-2xl" />
                  <h3 className="text-lg font-medium text-white mb-2 tracking-tight">No logs yet for this day</h3>
                  <p className="text-sm text-muted-foreground max-w-sm mb-6">
                    Start tracking your work by adding an entry manually or picking a task from the integrations panel.
                  </p>
                  <Button onClick={() => openNewEntry()} className="bg-white/10 hover:bg-white/20 text-white border border-white/5">
                    <Plus className="w-4 h-4 mr-2" /> Create First Entry
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext items={localEntries.map(e => e.id.toString())} strategy={verticalListSortingStrategy}>
                      {localEntries.map(entry => (
                        <SortableEntryCard key={entry.id} entry={entry} onEdit={openEditEntry} onDelete={deleteEntry} />
                      ))}
                    </SortableContext>
                  </DndContext>
                </div>
              )}
            </div>
          </ScrollArea>
        </div>

        {/* RIGHT PANE: Integrations context */}
        <div className="w-80 bg-black/40 flex flex-col z-10 border-l border-black">
          <div className="h-16 px-4 flex items-center border-b border-white/5 bg-black/40">
            <h3 className="font-semibold text-sm text-white/80 uppercase tracking-wider flex items-center gap-2">
              <ListTodo className="w-4 h-4 text-primary" /> Context
            </h3>
          </div>

          <Tabs defaultValue="jira" className="flex-1 flex flex-col w-full min-h-0">
            <div className="px-4 py-3 border-b border-white/5 bg-card/30">
              <TabsList className="w-full bg-black/50 border border-white/10 p-1">
                <TabsTrigger value="jira" className="flex-1 text-xs data-[state=active]:bg-primary data-[state=active]:text-white">Jira</TabsTrigger>
                <TabsTrigger value="bitbucket" className="flex-1 text-xs data-[state=active]:bg-[#0052CC] data-[state=active]:text-white">Bitbucket</TabsTrigger>
              </TabsList>
            </div>

            {/* Jira Tab Content */}
            <TabsContent value="jira" className="flex-1 flex flex-col min-h-0 m-0 outline-none">
              <div className="p-4 border-b border-white/5">
                <div className="relative">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input 
                    placeholder="Search tickets..." 
                    value={jiraSearchTerm}
                    onChange={e => setJiraSearchTerm(e.target.value)}
                    className="pl-9 bg-black text-sm border-white/10 focus-visible:ring-primary/50"
                  />
                </div>
              </div>
              <ScrollArea className="flex-1 p-4">
                {/* Search Mode Active */}
                {jiraSearchTerm.length > 2 ? (
                  isJiraLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                    </div>
                  ) : jiraTickets.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-10">No tickets found.</p>
                  ) : (
                    <div className="space-y-2">
                      {jiraTickets.map(ticket => (
                        <div 
                          key={ticket.key} 
                          onClick={() => openNewEntry(ticket.key, ticket.summary)}
                          className="p-3 rounded-lg border border-white/5 bg-white/5 hover:bg-white/10 cursor-pointer transition-colors group"
                        >
                          <div className="flex items-start justify-between mb-1">
                            <span className="font-mono text-xs font-bold text-primary group-hover:text-primary-foreground transition-colors">{ticket.key}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-black/50 text-muted-foreground">{ticket.status}</span>
                          </div>
                          <p className="text-xs text-white/80 line-clamp-2 leading-relaxed">{ticket.summary}</p>
                        </div>
                      ))}
                    </div>
                  )
                ) : (
                  /* Default View: My Tickets Grouped by Category */
                  isMyJiraLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                    </div>
                  ) : myJiraTickets.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-10">No assigned tickets found.</p>
                  ) : (
                    <div className="space-y-6">
                      {/* Render each status group if tickets exist */}
                      {["In Progress", "To Do", "Done"].map(category => {
                        const items = groupedMyTickets[category]?.slice(0, 5);
                        if (!items || items.length === 0) return null;
                        
                        let dotColor = "bg-blue-400";
                        if (category === "In Progress") dotColor = "bg-yellow-400";
                        if (category === "Done") dotColor = "bg-green-400";

                        return (
                          <div key={category} className="space-y-2">
                            <h4 className="text-[10px] font-semibold text-muted-foreground uppercase flex items-center gap-1.5">
                              <span className={`w-2 h-2 rounded-full ${dotColor}`} /> {category}
                            </h4>
                            <div className="space-y-2">
                              {items.map(ticket => (
                                <div 
                                  key={ticket.key} 
                                  onClick={() => openNewEntry(ticket.key, ticket.summary)}
                                  className="p-3 rounded-lg border border-white/5 bg-white/5 hover:bg-white/10 cursor-pointer transition-colors group"
                                >
                                  <div className="flex items-start justify-between mb-1">
                                    <span className="font-mono text-xs font-bold text-primary group-hover:text-primary-foreground transition-colors">{ticket.key}</span>
                                    <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-black/50 text-muted-foreground max-w-[80px] truncate">{ticket.status}</span>
                                  </div>
                                  <p className="text-xs text-white/80 line-clamp-2 leading-relaxed">{ticket.summary}</p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                )}
              </ScrollArea>
            </TabsContent>

            {/* Bitbucket Tab Content */}
            <TabsContent value="bitbucket" className="flex-1 flex flex-col min-h-0 m-0 outline-none">
              <div className="p-2 border-b border-white/5 bg-card/20">
                 <Tabs value={bitbucketTab} onValueChange={(v: any) => setBitbucketTab(v)} className="w-full">
                  <TabsList className="w-full bg-black/40 h-8">
                    <TabsTrigger value="prs" className="flex-1 text-[10px] uppercase h-6 data-[state=active]:bg-white/10">My PRs</TabsTrigger>
                    <TabsTrigger value="commits" className="flex-1 text-[10px] uppercase h-6 data-[state=active]:bg-white/10">Commits</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <ScrollArea className="flex-1 p-4">
                {bitbucketTab === "prs" ? (
                  /* PRs View */
                  isMyBitbucketPRsLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                    </div>
                  ) : myBitbucketPRs.length === 0 ? (
                     <p className="text-xs text-center text-muted-foreground pt-10">No recent Pull Requests.</p>
                  ) : (
                    <div className="space-y-6">
                      {/* Render PRs by State */}
                      {["OPEN", "MERGED", "DECLINED"].map(state => {
                        const items = groupedMyPRs[state]?.slice(0, 5);
                        if (!items || items.length === 0) return null;
                        
                        let badgeColor = "text-muted-foreground bg-white/10 border-white/10";
                        if (state === "OPEN") badgeColor = "text-green-400 bg-green-500/10 border-green-500/20";
                        if (state === "DECLINED") badgeColor = "text-red-400 bg-red-500/10 border-red-500/20";

                        return (
                          <div key={state} className="space-y-2">
                             <h4 className="text-[10px] font-semibold text-muted-foreground uppercase">{state}</h4>
                             <div className="space-y-2">
                               {items.map(pr => (
                                 <div 
                                  key={pr.id} 
                                  onClick={() => openNewEntry("", `PR #${pr.id}: ${pr.title}`)}
                                  className="p-3 rounded-lg border border-white/5 bg-white/5 hover:bg-[#0052CC]/20 cursor-pointer transition-colors group"
                                >
                                  <div className="flex justify-between items-start mb-1.5 gap-2">
                                    <span className="font-mono text-xs text-[#0052CC] font-bold shrink-0">#{pr.id}</span>
                                    <Badge variant="outline" className={`text-[9px] px-1 py-0 h-4 border ${badgeColor}`}>{pr.state}</Badge>
                                  </div>
                                  <p className="text-xs text-white/90 font-medium mb-1 line-clamp-2">{pr.title}</p>
                                  <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                                    <span className="truncate max-w-[100px]">{pr.repo}</span>
                                    {pr.sourceBranch && <span className="font-mono truncate">{pr.sourceBranch} → {pr.destBranch}</span>}
                                  </div>
                                </div>
                               ))}
                             </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                ) : (
                  /* Commits View */
                  isBitbucketLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                      <Skeleton className="h-16 w-full bg-white/5 rounded-lg" />
                    </div>
                  ) : bitbucketCommits.length === 0 ? (
                    <p className="text-xs text-center text-muted-foreground pt-10">No commits found for {format(currentDate, "MMM d")}.</p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground mb-4 flex items-center gap-2">
                        <GitCommit className="w-4 h-4" /> Commits for {format(currentDate, "MMM d")}
                      </p>
                      {bitbucketCommits.map(commit => (
                        <div 
                          key={commit.hash}
                          onClick={() => openNewEntry("", commit.message)}
                          className="p-3 rounded-lg border border-white/5 bg-white/5 hover:bg-[#0052CC]/20 cursor-pointer transition-colors group"
                        >
                          <div className="flex justify-between items-start mb-1.5">
                            <span className="font-mono text-xs text-[#0052CC] font-bold">{commit.hash.substring(0,7)}</span>
                            <span className="text-[10px] text-muted-foreground max-w-[100px] truncate">{commit.repo}</span>
                          </div>
                          <p className="text-xs text-white/80 leading-relaxed">{commit.message}</p>
                        </div>
                      ))}
                    </div>
                  )
                )}
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      {/* Modals */}
      <EntryModal 
        isOpen={isEntryModalOpen}
        onClose={() => setEntryModalOpen(false)}
        date={dateStr}
        initialData={editingEntry}
        prefilledTicket={prefilledTicket}
        prefilledDesc={prefilledDesc}
        onSave={onSaveEntry}
        isSaving={isCreating || isUpdating}
      />

      <SubmitDayModal 
        isOpen={isSubmitModalOpen}
        onClose={() => setSubmitModalOpen(false)}
        date={dateStr}
        entries={localEntries}
        onSubmit={(data) => {
          submitDay(data);
          setSubmitModalOpen(false);
        }}
        isSubmitting={isSubmitting}
      />
    </Layout>
  );
}
