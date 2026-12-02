import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Bell,
  BellRing,
  Plus,
  Trash2,
  CheckCircle2,
  Clock,
  AlertCircle,
  CalendarClock,
  Pencil,
  BellOff,
  Repeat,
} from 'lucide-react';
import type { ReminderRecurrence, ReminderView } from '../agent/reminders/reminderTypes';
import {
  cancelReminder,
  completeReminder,
  createReminder,
  deleteReminder,
  getNotificationPermission,
  getUserTimeZone,
  listReminders,
  requestNotificationPermission,
  supportsNotifications,
  updateReminder,
} from '../utils/reminderClient';

interface RemindersModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called after any change so the host can refresh its own state. */
  onChanged?: () => void;
}

type Tab = 'upcoming' | 'history';

const REPEAT_OPTIONS: { value: ReminderRecurrence; label: string }[] = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
];

const STATUS_STYLES: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Scheduled', cls: 'text-blue-300 bg-blue-500/15 border-blue-500/30' },
  fired: { label: 'Fired', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/30' },
  completed: { label: 'Done', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' },
  cancelled: { label: 'Cancelled', cls: 'text-slate-400 bg-slate-500/15 border-slate-500/30' },
};

/** Local wall-clock helpers — the browser's own zone is the user's zone. */
function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function defaultTimeValue(): string {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Split an epoch instant into the local date + time inputs. */
function splitLocal(instant: number): { date: string; time: string } {
  const d = new Date(instant);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export const RemindersModal: React.FC<RemindersModalProps> = ({ isOpen, onClose, onChanged }) => {
  const [reminders, setReminders] = useState<ReminderView[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('upcoming');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // New reminder (structured form)
  const [newTitle, setNewTitle] = useState('');
  const [newDate, setNewDate] = useState(todayKey());
  const [newTime, setNewTime] = useState(defaultTimeValue());
  const [newRepeat, setNewRepeat] = useState<ReminderRecurrence>('none');
  // New reminder (natural language)
  const [nlText, setNlText] = useState('');
  const [clarification, setClarification] = useState<string | null>(null);
  // Edit form
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editRepeat, setEditRepeat] = useState<ReminderRecurrence>('none');

  const [permission, setPermission] = useState<string>('default');

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await listReminders();
      setReminders(list);
    } catch (err: any) {
      setError(err?.message || 'Could not load your reminders.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setPermission(getNotificationPermission());
    void refresh();
  }, [isOpen, refresh]);

  // Keep the list honest while the panel is open (a reminder may fire).
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => {
      void refresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [isOpen, refresh]);

  const upcoming = useMemo(
    () => reminders.filter((r) => r.status === 'pending' || r.status === 'fired'),
    [reminders]
  );
  const history = useMemo(
    () => reminders.filter((r) => r.status === 'completed' || r.status === 'cancelled'),
    [reminders]
  );
  const shown = tab === 'upcoming' ? upcoming : history;

  const handleEnableNotifications = async () => {
    const result = await requestNotificationPermission();
    setPermission(result);
  };

  const handleCreateStructured = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    const [y, m, d] = newDate.split('-').map(Number);
    const [hh, mm] = newTime.split(':').map(Number);
    const fireAt = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0).getTime();
    if (!Number.isFinite(fireAt)) {
      setError('That date and time could not be read.');
      return;
    }
    setError(null);
    const result = await createReminder({
      title,
      fireAt,
      timezone: getUserTimeZone(),
      recurrence: newRepeat,
      source: 'ui',
    });
    if (result.status === 'created') {
      setNewTitle('');
      setShowForm(false);
      setNotice('Reminder scheduled.');
      await refresh();
      onChanged?.();
    } else {
      setError(result.error || result.clarification || 'Could not schedule that reminder.');
    }
  };

  const handleCreateNatural = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = nlText.trim();
    if (!text) return;
    setError(null);
    setClarification(null);
    const result = await createReminder({ text, timezone: getUserTimeZone(), source: 'ui' });
    if (result.status === 'created' && result.reminder) {
      setNlText('');
      setNotice(`Scheduled — ${result.reminder.whenLabel}.`);
      await refresh();
      onChanged?.();
    } else if (result.status === 'clarification') {
      setClarification(result.clarification || 'When should I remind you?');
    } else {
      setError(result.error || 'Could not schedule that reminder.');
    }
  };

  const startEdit = (r: ReminderView) => {
    const parts = splitLocal(r.fireAt);
    setEditingId(r.id);
    setEditTitle(r.title);
    setEditDate(parts.date);
    setEditTime(parts.time);
    setEditRepeat(r.recurrence);
    setError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    const [y, m, d] = editDate.split('-').map(Number);
    const [hh, mm] = editTime.split(':').map(Number);
    const fireAt = new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0).getTime();
    const updated = await updateReminder(editingId, {
      title: editTitle.trim() || undefined,
      fireAt,
      timezone: getUserTimeZone(),
      recurrence: editRepeat,
    });
    setEditingId(null);
    if (updated) {
      setNotice('Reminder updated.');
      await refresh();
      onChanged?.();
    } else {
      setError('Could not update that reminder.');
    }
  };

  const handleCancel = async (id: string) => {
    const result = await cancelReminder(id);
    if (result) {
      setNotice('Reminder cancelled.');
      await refresh();
      onChanged?.();
    } else {
      setError('Could not cancel that reminder.');
    }
  };

  const handleComplete = async (id: string) => {
    const result = await completeReminder(id);
    if (result) {
      setNotice('Marked as done.');
      await refresh();
      onChanged?.();
    } else {
      setError('Could not update that reminder.');
    }
  };

  const handleDelete = async (id: string) => {
    const okDelete = await deleteReminder(id);
    if (okDelete) {
      setNotice('Reminder deleted.');
      await refresh();
      onChanged?.();
    } else {
      setError('Could not delete that reminder.');
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 overflow-hidden">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-[#020409]/85 backdrop-blur-md"
          />

          {/* Modal Window */}
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 14 }}
            transition={{ duration: 0.24, ease: 'easeOut' }}
            className="relative w-full max-w-4xl bg-[#060a17] border border-blue-900/40 rounded-3xl shadow-[0_0_60px_rgba(0,0,0,0.85)] flex flex-col max-h-[90vh] z-10 text-slate-200 overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-blue-900/30 bg-[#080d1e]/90 backdrop-blur-md shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-500/20 border border-blue-400/30 flex items-center justify-center text-blue-400 shadow-[0_0_15px_rgba(59,130,246,0.3)]">
                  <BellRing className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold tracking-wider uppercase text-blue-100">
                      Reminders &amp; Alarms
                    </h2>
                    <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30">
                      Offline-first
                    </span>
                  </div>
                  <p className="text-xs text-blue-300/60 mt-0.5">
                    Scheduled locally — they survive restarts and ring at the right hour
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close reminders"
                className="p-2 rounded-xl text-slate-400 hover:text-slate-100 hover:bg-blue-950/50 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              {/* Notification permission */}
              {supportsNotifications() && permission !== 'granted' && (
                <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/30">
                  <div className="flex items-center gap-2.5 text-amber-200 text-sm">
                    <BellOff className="w-4 h-4 shrink-0" />
                    <span>
                      {permission === 'denied'
                        ? 'Browser notifications are blocked — reminders still arrive in chat.'
                        : 'Turn on browser notifications so alarms pop up even when this tab is in the background.'}
                    </span>
                  </div>
                  {permission !== 'denied' && (
                    <button
                      type="button"
                      onClick={handleEnableNotifications}
                      className="shrink-0 px-3 py-1.5 rounded-xl bg-amber-600/80 hover:bg-amber-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Enable
                    </button>
                  )}
                </div>
              )}

              {/* Natural language composer */}
              <form onSubmit={handleCreateNatural} className="space-y-3">
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={nlText}
                    onChange={(e) => setNlText(e.target.value)}
                    placeholder="Remind me tomorrow at 7 AM to submit my homework"
                    className="flex-1 bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2.5 text-slate-200 placeholder-slate-600 focus:outline-none focus:border-cyan-500/50"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium shadow-[0_0_12px_rgba(59,130,246,0.3)] cursor-pointer flex items-center justify-center gap-2"
                  >
                    <Bell className="w-4 h-4" />
                    Remind me
                  </button>
                </div>
                {clarification && (
                  <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 text-sm">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{clarification}</span>
                  </div>
                )}
              </form>

              {/* Structured composer */}
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setShowForm((v) => !v)}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-blue-900/40 text-blue-300 hover:text-blue-100 hover:border-blue-500/40 hover:bg-blue-950/40 text-xs font-medium transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  {showForm ? 'Hide the exact-time form' : 'Set an exact date & time'}
                </button>
              </div>

              {showForm && (
                <form onSubmit={handleCreateStructured} className="space-y-3 p-4 rounded-2xl bg-[#080d1e]/70 border border-blue-900/30">
                  <div>
                    <label className="block text-slate-400 font-medium mb-1 text-xs">What should I remind you about?</label>
                    <input
                      type="text"
                      required
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Submit my homework"
                      className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 placeholder-slate-600 focus:outline-none focus:border-cyan-500/50"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-slate-400 font-medium mb-1 text-xs">Date</label>
                      <input
                        type="date"
                        required
                        value={newDate}
                        onChange={(e) => setNewDate(e.target.value)}
                        className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 font-medium mb-1 text-xs">Time</label>
                      <input
                        type="time"
                        required
                        value={newTime}
                        onChange={(e) => setNewTime(e.target.value)}
                        className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-400 font-medium mb-1 text-xs">Repeat</label>
                      <select
                        value={newRepeat}
                        onChange={(e) => setNewRepeat(e.target.value as ReminderRecurrence)}
                        className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                      >
                        {REPEAT_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowForm(false)}
                      className="px-4 py-2 rounded-xl text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium shadow-[0_0_12px_rgba(59,130,246,0.3)] cursor-pointer"
                    >
                      Schedule
                    </button>
                  </div>
                </form>
              )}

              {/* Notices */}
              {notice && (
                <div className="px-4 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-sm">
                  {notice}
                </div>
              )}
              {error && (
                <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-200 text-sm">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {/* Tabs */}
              <div className="flex items-center gap-2 pt-1">
                {(
                  [
                    { id: 'upcoming' as Tab, label: `Upcoming (${upcoming.length})` },
                    { id: 'history' as Tab, label: `History (${history.length})` },
                  ]
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer border ${
                      tab === t.id
                        ? 'bg-blue-500/20 text-blue-200 border-blue-500/40'
                        : 'text-slate-400 border-transparent hover:text-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* List */}
              {isLoading && reminders.length === 0 && (
                <div className="flex items-center gap-2 text-sm text-slate-500 py-4">
                  <Clock className="w-4 h-4 animate-spin" />
                  Loading your reminders…
                </div>
              )}

              {!isLoading && shown.length === 0 && (
                <div className="text-center py-10">
                  <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400/70">
                    <Bell className="w-6 h-6" />
                  </div>
                  <p className="mt-3 text-sm text-slate-400">
                    {tab === 'upcoming' ? 'No reminders scheduled yet.' : 'Nothing finished yet.'}
                  </p>
                  <p className="mt-1 text-xs text-slate-600">
                    Try “remind me tomorrow at 7 AM to submit my homework”.
                  </p>
                </div>
              )}

              <ul className="space-y-2.5">
                {shown.map((r) => {
                  const status = STATUS_STYLES[r.status] ?? STATUS_STYLES.pending;
                  const isEditing = editingId === r.id;
                  return (
                    <li
                      key={r.id}
                      className="p-4 rounded-2xl bg-[#080d1e]/70 border border-blue-900/30 hover:border-blue-500/40 transition-colors"
                    >
                      {isEditing ? (
                        <form onSubmit={handleSaveEdit} className="space-y-3">
                          <div>
                            <label className="block text-slate-400 font-medium mb-1 text-xs">Reminder</label>
                            <input
                              type="text"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                              className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                            />
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <input
                              type="date"
                              required
                              value={editDate}
                              onChange={(e) => setEditDate(e.target.value)}
                              className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                            />
                            <input
                              type="time"
                              required
                              value={editTime}
                              onChange={(e) => setEditTime(e.target.value)}
                              className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                            />
                            <select
                              value={editRepeat}
                              onChange={(e) => setEditRepeat(e.target.value as ReminderRecurrence)}
                              className="w-full bg-[#050812] border border-blue-900/40 rounded-xl px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500/50"
                            >
                              {REPEAT_OPTIONS.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-3 py-1.5 rounded-xl text-slate-400 hover:text-slate-200 transition-colors cursor-pointer text-xs"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer text-xs"
                            >
                              Save
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className={`text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full border ${status.cls}`}>
                                  {status.label}
                                </span>
                                {r.recurrence !== 'none' && (
                                  <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 flex items-center gap-1">
                                    <Repeat className="w-3 h-3" />
                                    {REPEAT_OPTIONS.find((o) => o.value === r.recurrence)?.label ?? r.recurrence}
                                  </span>
                                )}
                                {r.missed && (
                                  <span className="text-[10px] uppercase font-bold tracking-widest px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-300">
                                    was late
                                  </span>
                                )}
                              </div>
                              <p className="mt-1.5 text-sm text-slate-200 font-medium break-words">{r.title}</p>
                              <p className="mt-1 text-xs text-slate-500 flex items-center gap-1.5 flex-wrap">
                                <CalendarClock className="w-3.5 h-3.5" />
                                {r.whenLabel}
                                <span className="text-slate-600">·</span>
                                {r.relativeLabel}
                                <span className="text-slate-600">·</span>
                                {r.timezone}
                              </p>
                              {r.lastError && (
                                <p className="mt-1 text-xs text-amber-400/80">
                                  Last delivery failed: {r.lastError}
                                </p>
                              )}
                            </div>

                            {r.status === 'pending' && (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  title="Edit"
                                  onClick={() => startEdit(r)}
                                  className="p-2 rounded-lg text-slate-400 hover:text-blue-300 hover:bg-blue-950/50 transition-colors cursor-pointer"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  title="Mark as done"
                                  onClick={() => handleComplete(r.id)}
                                  className="p-2 rounded-lg text-slate-400 hover:text-emerald-300 hover:bg-emerald-950/40 transition-colors cursor-pointer"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  title="Cancel"
                                  onClick={() => handleCancel(r.id)}
                                  className="p-2 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-950/40 transition-colors cursor-pointer"
                                >
                                  <BellOff className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  title="Delete"
                                  onClick={() => handleDelete(r.id)}
                                  className="p-2 rounded-lg text-slate-400 hover:text-red-300 hover:bg-red-950/40 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
