// Screen 02 · Capture — see design/v2/html/Capture.dc.html (Arabic: CaptureAR.dc.html)
// Now the Muntej chat, one chat per subject (owner, 2 Dec 2026, option A): ＋ starts a new one, the title opens «محادثاتي»,
// and after 4 hours away it starts fresh with the last one a tap away. The muntej-chat Edge Function decides whether to reply,
// create a task (saved immediately), update, cancel or delete one. Everything is changed by talking: no edit page.
// Task cards offer Cancel / Delete and fill-in-missing chips; optional next-step suggestions sit under the latest reply.
// Focus: opened with ?focus=<task id> (or "Talk about this" / picking a candidate) the chat is locked on that task and
// every message changes it directly. Without focus, describing a task gives a proposed change the user must confirm.
// Team changes ("add Reem under Khalid", "Noura left") always come as an OrgProposalCard: saved only on Confirm.
// Status ("I finished it") changes the task right away with Undo; "mark all my tasks done" and other changes to many
// tasks come as a BulkCard (untick any, Apply, then Undo for 5 minutes). A new task for several people or one that
// looks like an open task asks first (PeopleCard / DuplicateCard). Repeating work ("standup every Monday") comes as a
// RecurringCard to confirm. Task cards show the estimate and Muntej's predicted finish.
// «حط اجتماع مع نورة الأحد 5» comes as a MeetingCard (backlog 3.00f): nothing reaches Google before «أرسل الدعوة».
import { InviteLinkCard, type InviteLinkPayload } from '@/features/invite/InviteLinkCard';
import { intlTag } from '@/lib/i18n/locale';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronLeft, Plus, X } from 'lucide-react-native';
import { TourTarget } from '@/features/walkthrough/TourTarget';
import { ChatList } from '@/features/chat/ChatList';
import { MeetingCards } from '@/features/chat/MeetingCard';
import { meetingParts } from '@/features/chat/meetingApi';
import { asksNewChat, chatToOpen, dayKey, FRESH_AFTER_MS, newChatId, refuseCard, useChats, type ChatRow } from '@/features/chat/chats';
import { AppText, BrandSymbol, IconButton, Screen } from '@/components/ui';
import { colors, radius, shadows, sizes, spacing } from '@/theme/tokens';
import { useDirection } from '@/lib/i18n';
import { useScreenT } from '@/lib/i18n/register';
import { useMyProfile, useTask, useTeam } from '@/lib/api';
import { MicDeniedError, useVoiceRecorder } from '@/features/capture/useVoiceRecorder';
import { TranscribeTimeoutError, transcribeAudio } from '@/features/capture/api';
import { personName } from '@/features/capture/TaskReview';
import {
  appendToChat,
  chatKey,
  applyBulkChange,
  applyBriefFixes,
  undoTaskChanges,
  confirmChange,
  confirmOrg,
  confirmRecurring,
  createHeldTask,
  payloadPart,
  undoTaskChange,
  confirmObjective,
  invalidateObjectiveData,
  objectiveDone,
  objectiveProposal,
  invalidateTaskData,
  invalidateTeamData,
  isCandidates,
  mergeTask,
  orgDone,
  orgProposal,
  sendChat,
  ChatTimeoutError,
  CHAT_PAGE,
  fetchChat,
  type ChatData,
  cancelTask,
  setClosesItself,
  undoNewTask,
  taskSnapshot,
  useChat,
  type BriefRow,
  type BulkChange,
  type ChatMessage,
  type ChatSource,
  type HeldTask,
  type ProposedPatch,
  type MissingItem,
  type OrgPatch,
  type ObjectiveOp,
  type ObjectivePatch,
  type TaskSnapshot,
} from '@/features/chat/api';
import { OrgProposalCard, type OrgProposalState } from '@/features/chat/OrgProposalCard';
import { TeamDraftCard, type TeamDraftPayload } from '@/features/teamImport/TeamDraftCard';
import { ObjectiveProposalCard, type ObjectiveProposalState } from '@/features/chat/ObjectiveProposalCard';
import { MuntejAvatar, MuntejBubble, MuntejText, NoticeBubble, TypingBubble, UserBubble } from '@/features/chat/Bubbles';
import { ProposalCard, TaskCard, type CardState, type ProposalState } from '@/features/chat/TaskCard';
import { Suggestions } from '@/features/chat/Suggestions';
import { BriefCard } from '@/features/chat/BriefCard';
import { Candidates } from '@/features/chat/Candidates';
import { FocusBar } from '@/features/chat/FocusBar';
import { Composer, type VoiceState } from '@/features/chat/Composer';
import { NS } from '@/features/chat/strings';
import {
  BulkCard,
  BulkDoneCard,
  CreatedListCard,
  DuplicateCard,
  PeopleCard,
  RecurringCard,
  UndoRow,
  type AskState,
} from '@/features/chat/ActionCards';
import { munti } from '@/features/munti/store';
import { MUNTI_NS } from '@/features/munti/tips';
import { useAiConsent } from '@/features/ai-consent/api';
import { AiOffCard } from '@/features/ai-consent/AiDisclosure';
import { AI_NS } from '@/features/ai-consent/strings';
import { errorText } from '@/lib/errors';

type Pending = {
  chatId: string;
  content: string;
  source: ChatSource;
  focus: string | null;
  at: string;
  status: 'sending' | 'error';
  error?: string;
};

/** a card is good for 24 hours (the server says so too) */
const CARD_MS = 24 * 3_600_000;

const EMPTY_KEYS = new Set<string>();
const EXAMPLES = ['ex1', 'ex2', 'ex3'] as const;
/** voice: a pause this long after speaking sends the recording by itself */
const AUTO_STOP_MS = 2000;
/** voice: nobody needs more than this for one message */
const MAX_RECORD_MS = 120_000;

/** someone who chose "Not now" on AI: the chat would send their words to OpenAI, so they get the hand-made form */
export default function CaptureScreen() {
  const ai = useAiConsent();
  const { isRTL } = useDirection();
  const { t } = useScreenT(AI_NS);
  if (ai.aiOn) return <MuntejChatScreen />;
  return (
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <IconButton label={t('back')} onPress={() => (router.canGoBack() ? router.back() : router.replace('/' as Href))}>
          <ChevronLeft color={colors.text} size={22} strokeWidth={2} style={{ transform: [{ scaleX: isRTL ? -1 : 1 }] }} />
        </IconButton>
      </View>
      <AiOffCard />
    </Screen>
  );
}

function MuntejChatScreen() {
  const { t } = useScreenT(NS);
  const { t: tg } = useTranslation();
  const { lang } = useDirection();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  // focus: opened from a task (Tasks list row / mic) → the chat is locked on that task
  // say: a message to send right away (Saree3's quick asks / hold-to-talk); draft: text to put in the box
  const { mode, focus, say, draft, via } = useLocalSearchParams<{
    mode?: 'voice' | 'text';
    focus?: string;
    say?: string;
    draft?: string;
    via?: 'voice' | 'text';
  }>();

  // ── which chat ─────────────────────────────────────────────────────────────
  const [chatId, setChatId] = useState<string | null>(null);
  const chatRef = useRef<string | null>(null);
  /** when this chat was put on screen: one opened from the list on purpose stays, however old */
  const shownAt = useRef(0);
  const lastMsgAt = useRef(0);
  const [limit, setLimit] = useState(CHAT_PAGE);
  const [listOpen, setListOpen] = useState(false);
  const showChat = (id: string) => {
    chatRef.current = id;
    shownAt.current = Date.now();
    setChatId(id);
    setLimit(CHAT_PAGE);
  };
  const opening = useRef<Promise<string> | null>(null);
  const openFor = (f: string | null) => {
    const work = chatToOpen(f);
    opening.current = work;
    void work.then((id) => {
      if (opening.current === work) showChat(id);
    });
  };
  const focusParam = typeof focus === 'string' && focus ? focus : null;
  // the same (modal) screen opened again for another task goes to that task's chat
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current && !focusParam) return;
    opened.current = true;
    openFor(focusParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusParam]);
  const chats = useChats();
  const titleOf = (c: ChatRow) => (c.kind === 'whatsapp' ? t('whatsapp') : c.kind === 'setup' ? t('setupChat') : c.title || t('newChat'));
  const chat = useChat(chatId, limit);
  const team = useTeam();
  const me = useMyProfile();
  const recorder = useVoiceRecorder();

  const [focusTaskId, setFocusTaskId] = useState<string | null>(typeof focus === 'string' && focus ? focus : null);
  // the same (modal) screen opened again for another task
  useEffect(() => {
    if (typeof focus === 'string' && focus) setFocusTaskId(focus);
  }, [focus]);

  const [text, setText] = useState('');
  // proposals the user turned down ("Not this one"), by message id
  const [rejected, setRejected] = useState<Record<string, true>>({});
  // one unsent message per chat: a reply on its way to another chat never shows here
  const [pendings, setPendings] = useState<Record<string, Pending>>({});
  const pending = (chatId && pendings[chatId]) || null;
  /** p = null: done with the message sent at `at` (a newer one stays) */
  const setPending = (id: string, p: Pending | null, at?: string) =>
    setPendings((all) => {
      if (p) return { ...all, [id]: p };
      if (at && all[id]?.at !== at) return all;
      const { [id]: _gone, ...rest } = all;
      return rest;
    });
  const [notice, setNotice] = useState<string | null>(null);
  const [voice, setVoice] = useState<VoiceState>('idle');
  // optimistic card states until the refetch confirms them
  const [ended, setEnded] = useState<Record<string, Exclude<CardState, 'active'>>>({});
  // when each message first showed up on this device: the 10-second Undo counts from there (phone and server clocks differ)
  const seenAt = useRef(new Map<string, number>());
  const firstSeen = (id: string, createdAt: string) => {
    if (!seenAt.current.has(id)) seenAt.current.set(id, Math.min(Date.now(), Date.parse(createdAt) + 60_000));
    return seenAt.current.get(id)!;
  };
  // the reply that just arrived: Munti talks on it (or celebrates a new task)
  const [freshId, setFreshId] = useState<string | null>(null);
  const markFresh = (rows: { id: string; role: string }[]) => {
    const reply = [...rows].reverse().find((r) => r.role === 'assistant');
    if (reply) setFreshId(reply.id);
  };

  const scroll = useRef<ScrollView>(null);
  const input = useRef<TextInput>(null);
  const started = useRef(false);

  const timeFmt = useMemo(() => {
    const f = new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-nu-latn', 'en-US'), { hour: 'numeric', minute: '2-digit' });
    return (iso: string) => {
      try {
        return f.format(new Date(iso));
      } catch {
        return '';
      }
    };
  }, [lang]);

  // ── sending ────────────────────────────────────────────────────────────────
  // focusOverride: send about a task picked just now (state hasn't updated yet); default = the current focus
  const send = useCallback(
    async (raw: string, source: ChatSource, focusOverride?: string | null) => {
      let content = raw.trim();
      if (!content) return;
      setNotice(null);
      let f = focusOverride !== undefined ? focusOverride : focusTaskId;
      // left open overnight: the first message starts clean, as opening it does
      if (f === null && isAway()) startNew();
      let inChat = chatRef.current ?? (await opening.current) ?? newChatId();
      // «موضوع جديد: …» starts a new chat; the rest is its first message
      const rest = asksNewChat(content);
      if (rest !== null) {
        inChat = startNew();
        f = null;
        content = rest;
        if (!content) return;
      }
      const p: Pending = { chatId: inChat, content, source, focus: f, at: new Date().toISOString(), status: 'sending' };
      setPending(inChat, p);
      try {
        const rows = await sendChat(content, source, f, { chatId: inChat });
        appendToChat(qc, rows);
        markFresh(rows);
        setPending(inChat, null, p.at);
        qc.invalidateQueries({ queryKey: chatKey });
        if (rows.some((r) => r.action !== 'none')) invalidateTaskData(qc);
        // "switch to X": everything on screen belonged to the old account → start fresh in the new one
        if (rows.some((r) => !!(r.payload as { account_switched?: unknown } | null)?.account_switched)) {
          qc.clear();
          router.replace('/');
        }
      } catch (e) {
        // a clear sentence in the person's language, never the server's English error (owner, 2 Nov: «Muntej could not»)
        const m = (e as Error)?.message ?? '';
        // no answer in 45 s: offer to send again (the text stays), and pick up a reply that lands late
        // no answer in 45 s: the server usually still saves and acts, so never "not sent" and never a blind resend
        // (reviewer, 30 Nov 2026). Look for the stored message every 10 s for 2 minutes; offer resend only if it never came
        if (e instanceof ChatTimeoutError) {
          const since = Date.parse(p.at) - 10_000;
          for (let i = 0; i < 12; i++) {
            await new Promise((ok) => setTimeout(ok, 10_000));
            const data = await qc.fetchQuery({ queryKey: [...chatKey, inChat, CHAT_PAGE], queryFn: () => fetchChat(inChat), staleTime: 0 }).catch(() => null);
            const msgs = (data as ChatData | null)?.messages ?? [];
            const mine = msgs.findIndex((m) => m.role === 'user' && m.content.trim() === content && Date.parse(m.created_at) >= since);
            if (mine >= 0) {
              const reply = msgs.slice(mine + 1).find((m) => m.role === 'assistant');
              if (reply) {
                markFresh([reply]);
                setPending(inChat, null, p.at);
                invalidateTaskData(qc);
                return;
              }
            }
          }
          setPending(inChat, { ...p, status: 'error', error: t('noReply') });
          return;
        }
        const error = /busy|429/i.test(m) ? t('busy') : /failed to send|fetch|network|timeout/i.test(m) ? t('failed') : t('didntGetIt');
        setPending(inChat, { ...p, status: 'error', error });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [qc, t, focusTaskId],
  );

  const busy = pending?.status === 'sending';
  // past 15 s Saree3 says it's taking longer (owner, 30 Nov 2026: "reliable")
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const id = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(id);
  }, [busy, pending?.at]);

  // opened by Saree3 with something to say (once per distinct message) or a draft for the box
  const said = useRef<string | null>(null);
  useEffect(() => {
    if (typeof say === 'string' && say.trim() && said.current !== say) {
      said.current = say;
      send(say, via === 'voice' ? 'voice' : 'text');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [say]);
  useEffect(() => {
    if (typeof draft === 'string' && draft) {
      setText(draft);
      input.current?.focus();
    }
  }, [draft]);

  const sendTyped = () => {
    if (busy || !text.trim()) return;
    const v = text;
    setText('');
    send(v, 'text');
  };

  // ── voice ──────────────────────────────────────────────────────────────────
  const startRecording = useCallback(async () => {
    setNotice(null);
    setVoice('recording');
    try {
      await recorder.start();
    } catch (e) {
      setVoice('idle');
      setNotice(e instanceof MicDeniedError ? tg('capture.micDenied') : tg('capture.failed'));
    }
  }, [recorder, tg]);

  // opened from the mic button → start listening right away
  useEffect(() => {
    if (mode === 'voice' && !started.current) {
      started.current = true;
      startRecording();
    }
  }, [mode, startRecording]);

  // one stop at a time (a double tap used to call the native stop twice and freeze the strip);
  // each recording gets a run id so Cancel while "writing it down" drops that result
  const stopping = useRef(false);
  const voiceRun = useRef(0);
  const stopRecording = async () => {
    if (stopping.current || voice !== 'recording') return;
    stopping.current = true;
    const run = ++voiceRun.current;
    const duration = recorder.durationMillis;
    setVoice('transcribing');
    const uri = await recorder.stop().catch(() => null);
    stopping.current = false;
    if (!uri || duration < 800) {
      setVoice('idle');
      setNotice(tg('capture.tooShort'));
      return;
    }
    // nothing but room noise: don't send it (the speech model can invent words from silence)
    if (recorder.wasSilent()) {
      setVoice('idle');
      setNotice(tg('capture.noSpeech'));
      return;
    }
    try {
      const transcript = await transcribeAudio(uri);
      if (run !== voiceRun.current) return; // cancelled meanwhile
      setVoice('idle');
      if (transcript.trim()) await send(transcript, 'voice');
      else setNotice(tg('capture.tooShort'));
    } catch (e) {
      if (run !== voiceRun.current) return;
      setVoice('idle');
      const msg = (e as Error).message;
      setNotice(
        e instanceof TranscribeTimeoutError
          ? tg('capture.slow')
          : msg === 'No speech detected'
            ? tg('capture.noSpeech')
            : msg ? errorText(e, 'capture') : tg('capture.failed'),
      );
    }
  };

  const cancelRecording = async () => {
    voiceRun.current++;
    stopping.current = false;
    setVoice('idle');
    if (recorder.isRecording) await recorder.stop().catch(() => {});
  };

  // hands-free: after the person has spoken, a pause of AUTO_STOP_MS sends it; very long recordings stop at MAX_RECORD_MS
  useEffect(() => {
    if (voice !== 'recording') return;
    const pausedAfterSpeech = recorder.silentForMs !== null && recorder.silentForMs > AUTO_STOP_MS && recorder.durationMillis > 1500;
    if (pausedAfterSpeech || recorder.durationMillis > MAX_RECORD_MS) stopRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, recorder.silentForMs, recorder.durationMillis]);

  // ── a new chat / another chat ──────────────────────────────────────────────
  const leaveChat = () => {
    if (voice !== 'idle') void cancelRecording();
    setNotice(null);
    setFocusTaskId(null);
    router.setParams({ focus: undefined });
    setListOpen(false);
  };
  /** text in the box comes along; a message on its way stays (and lands) in the chat it was sent from */
  function startNew() {
    leaveChat();
    const id = newChatId();
    opening.current = null;
    showChat(id);
    return id;
  }
  const openChat = (id: string) => {
    leaveChat();
    opening.current = null;
    showChat(id);
  };

  /** this chat has been left for longer than FRESH_AFTER_MS (an empty one is already clean) */
  function isAway() {
    return lastMsgAt.current > 0 && Date.now() - Math.max(lastMsgAt.current, shownAt.current) > FRESH_AFTER_MS;
  }
  // back to the app with the chat still open from last night
  const calm = useRef(false);
  calm.current = !focusTaskId && !pending && voice === 'idle';
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && calm.current && isAway()) openFor(null);
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── leaving ────────────────────────────────────────────────────────────────
  // opened from Home → go back; opened directly (deep link / web refresh) → land on Home
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/01-home'));
  const close = async () => {
    if (recorder.isRecording) await recorder.stop().catch(() => {});
    leave();
  };

  // ── task cards ─────────────────────────────────────────────────────────────
  const messages = chat.data?.messages ?? [];
  lastMsgAt.current = messages.length ? Date.parse(messages[messages.length - 1].created_at) : 0;
  const liveTasks = chat.data?.tasks ?? {};
  const refused = (id: string) => !!rejected[id] || !!messages.find((x) => x.id === id)?.refused_at;
  const expired = (id: string) => Date.now() - Date.parse(messages.find((x) => x.id === id)?.created_at ?? '') > CARD_MS;
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  // only the newest card per task is shown (it carries the latest state); proposals are always shown on their own message
  const latestCardFor = useMemo(() => {
    const m = new Map<string, string>();
    for (const msg of messages) {
      const snap = taskSnapshot(msg.payload);
      if (snap && !snap.confirm_update) m.set(snap.id, msg.id);
    }
    return m;
  }, [messages]);

  // a proposal counts as confirmed when a later assistant message updated that task
  const proposalState = (index: number, snap: TaskSnapshot, msgId: string): ProposalState => {
    if (refused(msgId)) return 'rejected';
    const later = messages.slice(index + 1);
    if (later.some((x) => x.role === 'assistant' && x.action === 'updated' && (x.task_id ?? taskSnapshot(x.payload)?.id) === snap.id))
      return 'confirmed';
    return msgId === lastAssistantId && !pending && !expired(msgId) ? 'open' : 'stale';
  };

  const confirmProposal = async (taskId: string, patch: NonNullable<TaskSnapshot['proposed_patch']>, cardId: string) => {
    try {
      const rows = await confirmChange(taskId, patch, lang, cardId);
      appendToChat(qc, rows);
      markFresh(rows);
      await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTaskData(qc)]);
    } catch {
      setNotice(t('confirmFailed'));
    }
  };

  // a team change counts as saved when the next assistant message is its "Done"
  const orgState = (index: number, msgId: string): OrgProposalState => {
    if (refused(msgId)) return 'rejected';
    const next = messages.slice(index + 1).find((x) => x.role === 'assistant');
    if (next && orgDone(next.payload)) return 'done';
    return msgId === lastAssistantId && !pending && !expired(msgId) ? 'open' : 'stale';
  };

  // errors are thrown back to the card, which shows them inline
  const confirmOrgChange = async (patch: OrgPatch, cardId: string) => {
    const rows = await confirmOrg(patch, lang, cardId);
    appendToChat(qc, rows);
    markFresh(rows);
    await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTeamData(qc), invalidateTaskData(qc)]);
  };

  // objective create/update/cancel/distribute proposals: saved only on Confirm, like team changes
  const objectiveState = (index: number, msgId: string): ObjectiveProposalState => {
    if (refused(msgId)) return 'rejected';
    const next = messages.slice(index + 1).find((x) => x.role === 'assistant');
    if (next && objectiveDone(next.payload)) return 'done';
    return msgId === lastAssistantId && !pending && !expired(msgId) ? 'open' : 'stale';
  };
  const confirmObjectiveChange = async (op: ObjectiveOp, id: string | null, patch: ObjectivePatch, cardId: string) => {
    const rows = await confirmObjective(op, id, patch, lang, cardId);
    appendToChat(qc, rows);
    markFresh(rows);
    await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateObjectiveData(qc), invalidateTaskData(qc)]);
  };

  // ── cards that ask first (bulk / several people / duplicate) and their results ──
  const undoneLogs = useMemo(
    () => new Set(messages.map((x) => payloadPart(x.payload, 'undo_done')?.log_id).filter((x): x is string => !!x)),
    [messages],
  );
  const askState = (index: number, msgId: string, doneWhen: (next: ChatMessage) => boolean): AskState => {
    if (refused(msgId)) return 'rejected';
    // a tap on the card sends no user message, so its result is the very next message
    const next = messages[index + 1];
    if (next?.role === 'assistant' && doneWhen(next)) return 'done';
    return msgId === lastAssistantId && !pending && !expired(msgId) ? 'open' : 'stale';
  };
  /** run a card action, show its reply, refresh tasks; errors go back to the card */
  const runCard = async (call: Promise<ChatMessage[]>) => {
    const rows = await call;
    appendToChat(qc, rows);
    markFresh(rows);
    await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTaskData(qc)]);
  };
  const applyBulk = (ids: string[], change: BulkChange, cardId: string) => runCard(applyBulkChange(ids, change, lang, cardId));
  const undo = (logId: string, cardId: string) => runCard(undoTaskChange(logId, lang, cardId));
  const undoAll = (ids: string[], cardId: string) => runCard(ids.length > 1 ? undoTaskChanges(ids, lang, cardId) : undoTaskChange(ids[0], lang, cardId));
  const applyBrief = (sourceId: string, rows: BriefRow[]) => runCard(applyBriefFixes(sourceId, rows, lang));
  // brief rows whose fix was applied, per brief message
  const briefApplied = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const x of messages) {
      const done = payloadPart(x.payload, 'bulk_done');
      const b = done?.brief;
      // undone → the row offers its fix again
      if (!b || (done.log_id && undoneLogs.has(done.log_id))) continue;
      const s = m.get(b.source_id) ?? new Set<string>();
      b.keys.forEach((k) => s.add(k));
      m.set(b.source_id, s);
    }
    return m;
  }, [messages, undoneLogs]);
  const createHeld = (task: HeldTask, opts: Parameters<typeof createHeldTask>[1], cardId: string) => runCard(createHeldTask(task, opts, lang, cardId));
  const updateExisting = (taskId: string, patch: ProposedPatch, cardId: string) => runCard(confirmChange(taskId, patch, lang, cardId));
  const saveRecurring = (id: string | null, patch: Record<string, unknown>, cardId: string) => runCard(confirmRecurring(id, patch, lang, cardId));

  const focusComposer = () => setTimeout(() => input.current?.focus(), 50);

  const rejectProposal = (msgId: string) => {
    setRejected((r) => ({ ...r, [msgId]: true }));
    void refuseCard(msgId).then(() => qc.invalidateQueries({ queryKey: chatKey }));
    setText('');
    focusComposer();
  };

  const talkAbout = (taskId: string) => {
    setFocusTaskId(taskId);
    focusComposer();
  };

  // ── focus bar ──────────────────────────────────────────────────────────────
  const focusLive = focusTaskId ? liveTasks[focusTaskId] : undefined;
  // not in the chat yet (opened from the Tasks list) → read the task itself
  const focusDetail = useTask(focusTaskId && !focusLive ? focusTaskId : undefined);
  const focusTitle = focusLive?.title ?? focusDetail.data?.title ?? null;
  const focusOwnerId = focusLive ? focusLive.owner_id : (focusDetail.data?.owner_id ?? null);
  const focusOwnerProfile = focusOwnerId ? (team.data ?? []).find((p) => p.id === focusOwnerId) : undefined;
  const focusOwnerFull = focusOwnerProfile
    ? personName(focusOwnerProfile, lang)
    : focusDetail.data?.owner
      ? (lang === 'ar' && focusDetail.data.owner.full_name_ar) || focusDetail.data.owner.full_name
      : null;
  const focusOwner = focusOwnerFull ? focusOwnerFull.split(' ')[0] : null;

  // the focused task was deleted → leave focus
  const goneIds = chat.data?.gone;
  useEffect(() => {
    if (focusTaskId && goneIds?.includes(focusTaskId)) setFocusTaskId(null);
  }, [focusTaskId, goneIds]);

  const end = async (taskId: string) => {
    try {
      await cancelTask(taskId);
      setEnded((e) => ({ ...e, [taskId]: 'cancelled' }));
      await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTaskData(qc)]);
    } catch {
      setNotice(t('cancelFailed'));
    }
  };

  // Undo within 10 seconds of creating: the owner is never told
  const undoNew = async (taskId: string) => {
    try {
      await undoNewTask(taskId);
      setEnded((e) => ({ ...e, [taskId]: 'cancelled' }));
      await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTaskData(qc)]);
    } catch {
      setNotice(t('cancelFailed'));
    }
  };

  const fillMissing = (item: MissingItem) => {
    setText(t(`s_${item}`));
    focusComposer();
  };

  const firstName = me.data ? personName(me.data, lang).split(' ')[0] : '';
  const gone = new Set(chat.data?.gone ?? []);
  const meId = me.data?.id;
  const empty = !!chatId && !chat.isLoading && !chat.isError && messages.length === 0 && !pending;
  const current = (chats.data ?? []).find((c) => c.id === chatId);
  const chatTitle = current ? titleOf(current) : (messages.find((m) => m.role === 'user')?.content ?? pending?.content ?? t('newChat'));
  const lastChat = (chats.data ?? []).find((c) => c.kind === 'app' && c.id !== chatId);
  const dayLine = (iso: string) => {
    const k = dayKey(Date.parse(iso));
    if (k === dayKey(Date.now())) return t('d_today');
    if (k === dayKey(Date.now() - 86_400_000)) return t('d_yesterday');
    return new Intl.DateTimeFormat(intlTag(lang, 'ar-SA-u-ca-gregory-nu-latn', 'en-GB'), { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Asia/Riyadh' }).format(new Date(iso));
  };
  // «اعرض الأقدم» keeps the place: no jump to the end
  const stay = useRef(false);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.bg }} behavior="padding">
      {/* Header */}
      <View
        style={{
          backgroundColor: colors.surface,
          borderBottomLeftRadius: 24,
          borderBottomRightRadius: 24,
          boxShadow: shadows.card,
          paddingTop: insets.top + 4,
          paddingBottom: spacing.xl,
          paddingStart: spacing.screen,
          paddingEnd: 18,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.lg,
          zIndex: 1,
        }}
      >
        <Pressable
          onPress={() => munti.sayKey('tip_chat')}
          accessibilityRole="button"
          accessibilityLabel={tg(`${MUNTI_NS}.name`)}
          accessibilityHint={tg(`${MUNTI_NS}.tip_chat`)}
          style={{ width: 56, height: 56 }}
        >
          <MuntejAvatar size="md" mood={busy ? 'think' : pending?.status === 'error' ? 'oops' : 'idle'} />
          <View
            style={{
              position: 'absolute',
              end: 0,
              bottom: 1,
              width: 11,
              height: 11,
              borderRadius: 6,
              backgroundColor: colors.green,
              borderWidth: 2,
              borderColor: colors.surface,
            }}
          />
        </Pressable>
        {/* Saree3 lights this up when he announces it (FEATURE_PLACES new_chat) */}
        <TourTarget id="chat.new" style={{ flex: 1, minWidth: 0 }}>
        <Pressable
          onPress={() => {
            void chats.refetch();
            setListOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel={t('openChats', { title: chatTitle })}
          style={({ pressed }) => ({ minHeight: sizes.touch, justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <AppText variant="title" display>
              {t('title')}
            </AppText>
            <BrandSymbol size={24} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <AppText variant="caption" weight="bold" color={empty ? 'textMuted' : 'primary'} numberOfLines={1} style={{ flexShrink: 1 }}>
              {chatTitle}
            </AppText>
            <ChevronDown color={empty ? colors.textMuted : colors.primary} size={14} strokeWidth={2.4} />
          </View>
        </Pressable>
        </TourTarget>
        {!empty && (
          <IconButton label={t('newChat')} onPress={() => startNew()}>
            <Plus color={colors.primary} size={22} strokeWidth={2.4} />
          </IconButton>
        )}
        <IconButton label={t('close')} onPress={close}>
          <X color={colors.text} size={20} strokeWidth={1.9} />
        </IconButton>
      </View>

      {/* Messages */}
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: spacing.xxl, paddingTop: spacing.xxl, paddingBottom: spacing.xxl, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        onContentSizeChange={() => (stay.current ? undefined : scroll.current?.scrollToEnd({ animated: true }))}
      >
        {(!chatId || chat.isLoading) && (
          <View style={{ alignItems: 'center', gap: spacing.sm, marginTop: 40 }}>
            <ActivityIndicator color={colors.primary} />
            <AppText color="textMuted">{t('loading')}</AppText>
          </View>
        )}

        {chat.isError && (
          <NoticeBubble text={t('loadFailed')} retryLabel={t('retry')} onRetry={() => chat.refetch()} />
        )}

        {empty && (
          <>
            <MuntejBubble>
              <MuntejText text={firstName ? t('welcomeName', { name: firstName }) : t('welcome')} />
            </MuntejBubble>
            {lastChat && (
              <Pressable
                onPress={() => openChat(lastChat.id)}
                accessibilityRole="button"
                style={({ pressed }) => ({
                  minHeight: sizes.touch,
                  justifyContent: 'center',
                  paddingHorizontal: 18,
                  borderRadius: radius.pill,
                  borderWidth: 1.5,
                  borderColor: colors.primary,
                  backgroundColor: colors.surface,
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <AppText weight="bold" color="primary" numberOfLines={1} align="center">
                  {t('continueLast', { title: titleOf(lastChat) })}
                </AppText>
              </Pressable>
            )}
            <View style={{ gap: spacing.sm, paddingStart: 38 }}>
              <AppText variant="caption" weight="bold" color="textMuted">
                {t('tryOne')}
              </AppText>
              {EXAMPLES.map((k) => (
                <Pressable
                  key={k}
                  onPress={() => send(t(k), 'text')}
                  accessibilityRole="button"
                  style={({ pressed }) => ({
                    alignSelf: 'flex-start',
                    minHeight: sizes.touch,
                    justifyContent: 'center',
                    paddingHorizontal: 18,
                    borderRadius: radius.pill,
                    borderWidth: 1,
                    borderColor: colors.borderBlue,
                    backgroundColor: colors.surface,
                    boxShadow: shadows.tile,
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  <AppText weight="bold" color="primary">
                    {t(k)}
                  </AppText>
                </Pressable>
              ))}
            </View>
          </>
        )}

        {chat.data?.more && (
          <Pressable
            onPress={() => {
              stay.current = true;
              setLimit((n) => n + CHAT_PAGE);
              setTimeout(() => (stay.current = false), 4000);
            }}
            accessibilityRole="button"
            style={{ minHeight: sizes.touch, justifyContent: 'center' }}
          >
            <AppText weight="bold" color="primary" align="center">
              {t('showOlder')}
            </AppText>
          </Pressable>
        )}
        {messages.map((m, i) => {
          // the day, wherever it changes (and on top unless it's all today)
          const newDay = i === 0 ? dayKey(Date.parse(m.created_at)) !== dayKey(Date.now()) : dayKey(Date.parse(m.created_at)) !== dayKey(Date.parse(messages[i - 1].created_at));
          const day = newDay ? (
            <AppText variant="caption" weight="bold" color="textMuted" align="center">
              {dayLine(m.created_at)}
            </AppText>
          ) : null;
          if (m.role === 'user')
            return (
              <View key={m.id} style={{ gap: spacing.lg }}>
                {day}
                <UserBubble text={m.content} time={timeFmt(m.created_at)} />
              </View>
            );
          const snap = taskSnapshot(m.payload);
          const org = orgProposal(m.payload);
          // a whole team drawn from the message (chat action "team")
          const teamDraft = ((m.payload as Record<string, unknown> | null)?.team_draft ?? null) as TeamDraftPayload | null;
          const obj = objectiveProposal(m.payload);
          const bulk = payloadPart(m.payload, 'bulk_proposal');
          const bulkDone = payloadPart(m.payload, 'bulk_done');
          const people = payloadPart(m.payload, 'people_choice');
          const dup = payloadPart(m.payload, 'duplicate');
          const createdList = payloadPart(m.payload, 'created_list');
          const rec = payloadPart(m.payload, 'recurring_proposal');
          const brief = payloadPart(m.payload, 'brief');
          const invite = (m.payload as { invite_link?: InviteLinkPayload } | null)?.invite_link;
          const isLatest = m.id === lastAssistantId && !pending && !expired(m.id);
          let card = null;
          if (invite) {
            card = <InviteLinkCard key={`inv-${m.id}`} invite={invite} />;
          } else if (brief) {
            card = (
              <BriefCard
                key={`br-${m.id}`}
                brief={brief}
                applied={briefApplied.get(m.id) ?? EMPTY_KEYS}
                open={isLatest}
                onApply={(rows) => applyBrief(m.id, rows)}
              />
            );
          } else if (rec) {
            card = (
              <RecurringCard
                key={`r-${m.id}`}
                proposal={rec}
                state={askState(i, m.id, (n) => !!payloadPart(n.payload, 'recurring_done'))}
                onConfirm={() => saveRecurring(rec.recurring_id, rec.patch, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (bulk) {
            card = (
              <BulkCard
                key={`b-${m.id}`}
                proposal={bulk}
                state={askState(i, m.id, (n) => !!payloadPart(n.payload, 'bulk_done'))}
                onApply={(ids) => applyBulk(ids, bulk.change, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (bulkDone) {
            card = (
              <BulkDoneCard
                key={`bd-${m.id}`}
                done={bulkDone}
                undone={!!bulkDone.log_id && undoneLogs.has(bulkDone.log_id)}
                onUndo={() => undoAll(bulkDone.log_ids?.length ? bulkDone.log_ids : [bulkDone.log_id!], m.id)}
              />
            );
          } else if (people) {
            card = (
              <PeopleCard
                key={`pc-${m.id}`}
                choice={people}
                state={askState(i, m.id, (n) => n.action === 'created')}
                onPick={(mode, ids) => createHeld(people.task, { owner_ids: ids, mode }, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (dup) {
            card = (
              <DuplicateCard
                key={`dp-${m.id}`}
                dup={dup}
                state={askState(i, m.id, (n) => n.action === 'created' || n.action === 'updated')}
                onNew={() => createHeld(dup.task, { force: true }, m.id)}
                onUpdate={() => updateExisting(dup.existing.id, dup.patch, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (createdList) {
            card = <CreatedListCard key={`cl-${m.id}`} items={createdList} />;
          } else if (teamDraft) {
            card = <TeamDraftCard key={`td-${m.id}`} draft={teamDraft} />;
          } else if (org) {
            card = (
              <OrgProposalCard
                key={`o-${m.id}`}
                proposal={org}
                state={orgState(i, m.id)}
                onConfirm={() => confirmOrgChange(org.patch, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (obj) {
            card = (
              <ObjectiveProposalCard
                key={`ob-${m.id}`}
                proposal={obj}
                state={objectiveState(i, m.id)}
                onConfirm={() => confirmObjectiveChange(obj.op, obj.objective_id, obj.patch, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (snap?.confirm_update) {
            const patch = snap.proposed_patch ?? {};
            card = (
              <ProposalCard
                key={`p-${m.id}`}
                snap={snap}
                team={team.data ?? []}
                state={proposalState(i, snap, m.id)}
                onConfirm={() => confirmProposal(snap.id, patch, m.id)}
                onReject={() => rejectProposal(m.id)}
              />
            );
          } else if (snap && latestCardFor.get(snap.id) === m.id) {
            const task = mergeTask(snap, liveTasks[snap.id]);
            const state: CardState =
              ended[task.id] ?? (gone.has(task.id) ? 'deleted' : task.status === 'cancelled' ? 'cancelled' : 'active');
            const owner = (team.data ?? []).find((p) => p.id === task.owner_id);
            // one option, Cancel (owner, 9 Nov): only whoever gave it, the owner's manager or an admin; the server checks too
            const amAdmin = me.data?.role === 'admin' || me.data?.role === 'super_admin';
            const canCancel =
              !!meId && (task.assigner_id === meId || owner?.manager_id === meId || amAdmin || (!task.assigner_id && task.owner_id === meId));
            card = (
              <TaskCard
                key={`${task.id}-${m.id}`}
                task={task}
                action={m.action}
                team={team.data ?? []}
                state={state}
                canCancel={canCancel}
                askCancel={!!snap.confirm_delete && m.id === lastAssistantId}
                onCancel={() => end(task.id)}
                onCloseMode={
                  !!meId && task.assigner_id === meId && task.owner_id !== meId
                    ? async (v) => {
                        await setClosesItself(task.id, v);
                        void qc.invalidateQueries({ queryKey: chatKey });
                      }
                    : undefined
                }
                onMissing={fillMissing}
                ownerOptions={snap.owner_options}
                onPickOwner={async (id) => {
                  const rows = await confirmChange(task.id, { owner_id: id }, lang, m.id, true);
                  appendToChat(qc, rows);
                  markFresh(rows);
                  await Promise.all([qc.invalidateQueries({ queryKey: chatKey }), invalidateTaskData(qc)]);
                }}
                onTalkAbout={focusTaskId === task.id ? undefined : () => talkAbout(task.id)}
                estimateHours={snap.estimate_hours}
                prediction={snap.prediction}
                nextCheckAt={snap.next_check_at}
                undoUntil={m.action === 'created' && Date.now() - Date.parse(m.created_at) < 120_000 ? firstSeen(m.id, m.created_at) + 10_000 : undefined}
                onUndo={() => undoNew(task.id)}
              />
            );
            // status just changed here: Undo for 5 minutes
            const logId = snap.undo_log_id;
            if (logId) {
              card = (
                <View key={`u-${m.id}`} style={{ gap: spacing.sm, alignSelf: 'stretch' }}>
                  {card}
                  <UndoRow until={Date.parse(m.created_at) + 5 * 60_000} undone={undoneLogs.has(logId)} onUndo={() => undo(logId, m.id)} />
                </View>
              );
            }
          }
          // meetings in the calendar (backlog 3.00f): the invite card, its confirm card, «اربط تقويمك» under a reminder
          const cal = meetingParts(m.payload);
          if (cal) card = <MeetingCards key={`mt-${m.id}`} parts={cal} cardId={m.id} below={card} />;
          const next = isLatest && !(snap && ended[snap.id]) ? (m.payload?.suggestions ?? []) : [];
          const candidates = isLatest && isCandidates(m.payload) ? m.payload : null;
          return (
            <View key={m.id} style={{ gap: spacing.md }}>
              {day}
              <MuntejBubble
                time={timeFmt(m.created_at)}
                below={card}
                mood={m.id === freshId ? (m.action === 'created' ? 'celebrate' : 'talk') : undefined}
              >
                <MuntejText text={m.content} />
              </MuntejBubble>
              {candidates && (
                <Candidates
                  items={candidates.candidates}
                  disabled={busy}
                  onPick={(c) => {
                    setFocusTaskId(c.id);
                    send(candidates.original_message, 'text', c.id);
                  }}
                />
              )}
              <Suggestions items={next} onPick={(x) => send(x, 'text')} disabled={busy} />
            </View>
          );
        })}

        {pending && (
          <UserBubble
            text={pending.content}
            time={timeFmt(pending.at)}
            failed={pending.status === 'error' ? t('notSent') : undefined}
          />
        )}
        {pending?.status === 'sending' && <TypingBubble label={slow ? t('slow') : t('thinking')} />}
        {pending?.status === 'error' && (
          <NoticeBubble
            text={pending.error ?? t('failed')}
            retryLabel={t('retry')}
            onRetry={() => send(pending.content, pending.source, pending.focus)}
          />
        )}
        {notice && <NoticeBubble text={notice} />}
      </ScrollView>

      {!!focusTaskId && !!focusTitle && (
        <FocusBar
          title={focusTitle}
          ownerFirstName={focusOwner}
          onClear={() => {
            setFocusTaskId(null);
            // drop it from the route too, or a reload would lock onto the task again
            router.setParams({ focus: undefined });
          }}
        />
      )}

      <Composer
        value={text}
        onChangeText={setText}
        onSend={sendTyped}
        onMic={startRecording}
        busy={busy}
        autoFocus={mode === 'text'}
        inputRef={input}
        voice={voice}
        level={recorder.isRecording ? recorder.level : 0}
        durationMs={recorder.durationMillis}
        onStop={stopRecording}
        onCancel={cancelRecording}
        bottomInset={insets.bottom}
      />

      <ChatList
        open={listOpen}
        onClose={() => setListOpen(false)}
        rows={chats.data ?? []}
        loading={chats.isLoading}
        error={chats.isError}
        onRetry={() => void chats.refetch()}
        currentId={chatId}
        titleOf={titleOf}
        onPick={openChat}
        onNew={() => startNew()}
      />

    </KeyboardAvoidingView>
  );
}
