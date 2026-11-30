// Every failure says what happened and what to do, in plain words, with a ref number (owner, 30 Nov 2026: "simple,
// easy, understood and reliable with no need for human interaction"). About 65 places used to show the raw error
// ("Edge Function returned a non-2xx status code", a column name…). A message our server wrote for people (Arabic, or a
// plain sentence) is kept; anything technical becomes «صار خلل عندنا…». Each one is reported to client-error with the
// same ref (as sign-in does since 11 Nov), so "رقم 4821" on a screenshot points to the log line.
import i18n from '@/lib/i18n';
import { registerStrings } from '@/lib/i18n/register';
import { deviceInfo, kindOf, report, statusOf } from '@/features/auth/signInError';

const en = {
  network: 'I couldn’t reach Muntej. Check your internet and try again (ref {{ref}})',
  session: 'Your sign-in ended. Sign in again and try once more (ref {{ref}})',
  busy: 'Too many tries at once. Wait a minute and try again (ref {{ref}})',
  other: 'Something went wrong on our side. Try again; if it keeps happening, send us ref {{ref}}',
  kept: '{{message}} (ref {{ref}})',
  retry: 'Try again',
};
const ar = {
  network: 'ما قدرت أوصل لمنتج. تأكد من النت وجرّب مرة ثانية (رقم {{ref}})',
  session: 'انتهى دخولك. ادخل مرة ثانية وجرّب (رقم {{ref}})',
  busy: 'محاولات كثيرة ورا بعض. انتظر دقيقة وجرّب (رقم {{ref}})',
  other: 'صار خلل عندنا. جرّب مرة ثانية، ولو تكرر أرسل لنا رقم {{ref}}',
  kept: '{{message}} (رقم {{ref}})',
  retry: 'حاول مرة ثانية',
};
export const ERRORS_NS = registerStrings('errors', { en, ar });
const t = (key: string, o?: Record<string, unknown>) => i18n.t(`${ERRORS_NS}.${key}`, o);

/** words written for people: Arabic, or a sentence with no code-ish parts */
const TECHNICAL = /non-2xx|status code|column|relation|function |syntax|violates|constraint|null value|JSON|undefined|TypeError|fetch|PGRST|uuid|\b[45]\d\d\b|Edge Function|stack|permission denied for/i;
export function isHuman(message: string) {
  if (!message || message.length > 220) return false;
  if (/[؀-ۿ]/.test(message)) return !/[_{}<>]|PGRST|non-2xx/.test(message);
  return !TECHNICAL.test(message) && /^[A-Z].*[a-z]/.test(message);
}

/** the words to show for a failure (and the failure reported with the same ref); `where` names the screen / action */
export function errorText(err: unknown, where = 'app'): string {
  const message = String((err as { message?: unknown } | null)?.message ?? err ?? '');
  const status = statusOf(err);
  const kind = kindOf('app', err);
  const ref = String(1000 + Math.floor(Math.random() * 9000));
  void report({ ref, step: 'app', kind, message: `${where}: ${message}`.slice(0, 300), status: status ?? null, email: null, client_at: new Date().toISOString(), ...deviceInfo() }).catch(() => {});
  // «تأكد من النت» only when the request never reached us (a slow database is our problem, not their internet)
  const unreached = /FunctionsFetchError/.test(String((err as { name?: unknown } | null)?.name ?? '')) || /failed to fetch|network request failed|load failed|networkerror/i.test(message);
  if (kind === 'network' && unreached) return t('network', { ref });
  if (status === 401) return t('session', { ref });
  if (kind === 'rate_limited') return t('busy', { ref });
  if (isHuman(message)) return t('kept', { message: message.replace(/[.。]+$/, ''), ref });
  return t('other', { ref });
}

export const retryLabel = () => t('retry');
