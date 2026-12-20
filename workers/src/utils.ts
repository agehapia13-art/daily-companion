import { LogEntry } from './types';

export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Date を JST の疑似 Date（UTC メソッドで JST 成分を読める Date）へ変換
 */
export function toJstDate(now: Date = new Date()): Date {
  return new Date(now.getTime() + JST_OFFSET_MS);
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatJstYmd(now: Date = new Date()): string {
  const d = toJstDate(now);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function formatJstDateTime(now: Date = new Date()): string {
  const d = toJstDate(now);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export function formatJstIso(now: Date = new Date()): string {
  const d = toJstDate(now);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+09:00`;
}

export function formatJstCompact(now: Date = new Date()): string {
  const d = toJstDate(now);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}_${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
}

/**
 * 論理日キー（03:00〜翌02:59 JST）を yyyy-MM-dd 形式で返す
 */
export function getLogicalDayKey(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return formatJstYmd(shifted);
}

/**
 * YYYY-MM-DD 文字列に deltaDays 日加算して YYYY-MM-DD を返す
 */
export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const m = String(ymd || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return String(ymd || '');
  const y = parseInt(m[1], 10);
  const mon = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const delta = Number.isFinite(deltaDays) ? Math.trunc(deltaDays) : 0;
  const dt = new Date(Date.UTC(y, mon - 1, d + delta));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

const DOW_LABELS_JA = ['日', '月', '火', '水', '木', '金', '土'] as const;

function parseCalendarYmd(ymd: string): { y: number; m: number; d: number; dow: number; normalized: string } | null {
  const match = String(ymd || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const d = parseInt(match[3], 10);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return {
    y,
    m,
    d,
    dow: dt.getUTCDay(),
    normalized: `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`
  };
}

/**
 * YYYY-MM-DD を YYYY-MM-DD(曜) 形式へ変換する（無効な文字列はそのまま返す）
 */
export function formatYmdWithDow(ymd: string): string {
  const raw = String(ymd || '').trim();
  const parsed = parseCalendarYmd(raw);
  if (!parsed) return raw;
  return `${parsed.normalized}(${DOW_LABELS_JA[parsed.dow]})`;
}

/**
 * 指定日起点で days 日分の曜日早見表を月曜始まり・週1行のコンパクト文字列で生成する
 */
export function buildCompactCalendarGuide(startYmd: string, days = 56): string {
  const start = parseCalendarYmd(startYmd);
  if (!start) return '';
  const totalDays = Number.isFinite(days) ? Math.max(1, Math.min(120, Math.trunc(days))) : 56;

  type DayInfo = { y: number; m: number; d: number; dow: number; normalized: string };
  const weeks: DayInfo[][] = [];
  for (let i = 0; i < totalDays; i++) {
    const curYmd = addDaysToYmd(start.normalized, i);
    const cur = parseCalendarYmd(curYmd);
    if (!cur) continue;
    if (weeks.length === 0 || cur.dow === 1) {
      weeks.push([cur]);
    } else {
      weeks[weeks.length - 1].push(cur);
    }
  }

  let prevYear = -1;
  return weeks
    .map((week, idx) => {
      const first = week[0];
      const showYearOnHeader = idx === 0 || first.y !== prevYear;
      if (week.length === 1 && idx === 0) {
        prevYear = first.y;
        return `${first.normalized}(${DOW_LABELS_JA[first.dow]})`;
      }
      const header = showYearOnHeader
        ? `[${first.y}/${first.m}/${first.d}週]`
        : `[${first.m}/${first.d}週]`;
      let localPrevYear = first.y;
      const cells = week.map((day, dIdx) => {
        const dow = DOW_LABELS_JA[day.dow];
        let dateLabel = String(day.d);
        if (dIdx > 0 && day.y !== localPrevYear) {
          dateLabel = `${day.y}/${day.m}/${day.d}`;
          localPrevYear = day.y;
        } else if (dIdx > 0 && day.d === 1) {
          dateLabel = `${day.m}/${day.d}`;
        }
        return `${dateLabel}(${dow})`;
      });
      prevYear = week[week.length - 1].y;
      return `${header} ${cells.join(' ')}`;
    })
    .join('\n');
}

/**
 * 指定期間（最大62日クランプ）のうち、予定行に日付が登場しなかった日の要約を返す
 */
export function extractUnscheduledDateSummary(
  eventLines: string[],
  startYmd: string,
  endYmd: string
): string {
  const start = parseCalendarYmd(startYmd);
  if (!start) return '';
  const endParsed = parseCalendarYmd(endYmd) || start;
  const effectiveEnd = endParsed.normalized < start.normalized ? start.normalized : endParsed.normalized;
  const maxEnd = addDaysToYmd(start.normalized, 62);
  const clampedEnd = effectiveEnd > maxEnd ? maxEnd : effectiveEnd;

  const scheduled = new Set<string>();
  const dateRegex = /\b(\d{4}-\d{2}-\d{2})\b/g;
  for (const line of eventLines || []) {
    const s = String(line || '');
    let m: RegExpExecArray | null;
    while ((m = dateRegex.exec(s)) !== null) {
      scheduled.add(m[1]);
    }
    dateRegex.lastIndex = 0;
  }

  const unscheduled: Array<{ y: number; m: number; d: number; dow: number; normalized: string }> = [];
  let totalDays = 0;
  for (let i = 0; i <= 62; i++) {
    const curYmd = addDaysToYmd(start.normalized, i);
    if (curYmd > clampedEnd) break;
    const cur = parseCalendarYmd(curYmd);
    if (!cur) break;
    totalDays++;
    if (!scheduled.has(cur.normalized)) {
      unscheduled.push(cur);
    }
  }

  if (unscheduled.length === 0 || totalDays === 0) return '';
  if (unscheduled.length === totalDays) {
    return `該当期間（${formatYmdWithDow(start.normalized)}〜${formatYmdWithDow(clampedEnd)}）の登録予定はありません。`;
  }

  let prevYear = start.y;
  const labels = unscheduled.map((day) => {
    const dow = DOW_LABELS_JA[day.dow];
    if (day.y !== prevYear) {
      prevYear = day.y;
      return `${day.y}/${day.m}/${day.d}(${dow})`;
    }
    return `${day.m}/${day.d}(${dow})`;
  });
  return `※予定行が確認されなかった日: ${labels.join(', ')}`;
}

export interface ParsedCycleStampItem {
  label: string;
  date: string;
  elapsedDays: number | null;
  elapsed: string;
}

/**
 * cycle_stamps 文字列をパースし、baseYmd (YYYY-MM-DD) からの経過日数を算出する
 */
export function parseCycleStampItems(rawStamps: string, baseYmd: string): ParsedCycleStampItem[] {
  const trimmed = String(rawStamps || '').trim();
  if (!trimmed) return [];

  const baseMatch = String(baseYmd || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  const resolvedBaseYmd = baseMatch ? baseMatch[0] : formatJstYmd();
  const [by, bm, bd] = resolvedBaseYmd.split('-').map((n) => parseInt(n, 10));
  const baseMs = Date.UTC(by, bm - 1, bd);

  const lines = trimmed.split(/[,\n、]+/).map((s) => s.trim()).filter(Boolean);
  const items: ParsedCycleStampItem[] = [];

  for (const line of lines) {
    const m = line.match(/^([^:：]+)[：:]\s*(.+)$/);
    const label = m ? m[1].replace(/^[・\-\s]+/, '').trim() : line;
    const val = m ? m[2].trim() : '';
    let dateStr = '';
    let elapsedDays: number | null = null;

    const dm = val.match(/(\d{4}[-\/]\d{1,2}[-\/]\d{1,2})/);
    if (dm) {
      const p = dm[1].replace(/\//g, '-').split('-');
      const y = parseInt(p[0], 10);
      const mon = parseInt(p[1], 10);
      const d = parseInt(p[2], 10);
      if (Number.isFinite(y) && Number.isFinite(mon) && Number.isFinite(d)) {
        dateStr = `${String(y).padStart(4, '0')}-${pad2(mon)}-${pad2(d)}`;
        const dtMs = Date.UTC(y, mon - 1, d);
        elapsedDays = Math.max(0, Math.floor((baseMs - dtMs) / 86400000));
      }
    }

    const elapsed =
      elapsedDays === null
        ? '未着手'
        : elapsedDays === 0
          ? '今日'
          : `${elapsedDays}日前`;

    items.push({
      label,
      date: dateStr,
      elapsedDays,
      elapsed
    });
  }

  return items;
}

/**
 * JST の曜日インデックス (0=日..6=土) と時分 (minsOfDay) を返す
 */
export function getJstClock(now: Date = new Date()): { dow: number; hours: number; mins: number; minsOfDay: number } {
  const d = toJstDate(now);
  const hours = d.getUTCHours();
  const mins = d.getUTCMinutes();
  return {
    dow: d.getUTCDay(),
    hours,
    mins,
    minsOfDay: hours * 60 + mins
  };
}

export function parsePositiveEstimatedMins(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

/**
 * タスク一覧を緊急度順（期限超過→本日期限→未来期限→期限なし登録順）でソートする
 */
export function sortTasksByUrgency<T extends { dueDate: string; rowIndex?: number }>(
  tasks: T[],
  todayStr?: string
): T[] {
  if (!tasks || tasks.length <= 1) return tasks || [];
  const today = todayStr || formatJstYmd();

  return tasks.slice().sort((a, b) => {
    const aDue = a.dueDate || '';
    const bDue = b.dueDate || '';

    // 1. 期限超過タスク (due < today)
    const aOverdue = Boolean(aDue && aDue < today);
    const bOverdue = Boolean(bDue && bDue < today);
    if (aOverdue && !bOverdue) return -1;
    if (!aOverdue && bOverdue) return 1;
    if (aOverdue && bOverdue) return aDue.localeCompare(bDue);

    // 2. 本日期限タスク (due === today)
    const aToday = aDue === today;
    const bToday = bDue === today;
    if (aToday && !bToday) return -1;
    if (!aToday && bToday) return 1;

    // 3. 未来期限タスク (due > today)
    const aFuture = Boolean(aDue && aDue > today);
    const bFuture = Boolean(bDue && bDue > today);
    if (aFuture && !bFuture) return -1;
    if (!aFuture && bFuture) return 1;
    if (aFuture && bFuture) return aDue.localeCompare(bDue);

    // 4. 期限なしタスク同士は登録順序維持
    return (a.rowIndex || 0) - (b.rowIndex || 0);
  });
}

/**
 * 習慣ラベルからデフォルトの見込み所要時間（分）を推定する。
 * ラベル内に明示的な分数表記（例: （15分） / (15分) / 15分）があれば 5〜480 分にクランプして優先する。
 */
export function getDefaultHabitEstimatedMins(label: string): number {
  const s = String(label || '');
  const explicitMatch = s.match(/(?:[（(]\s*)?(\d+)\s*分(?:\s*[）)])?/);
  if (explicitMatch) {
    const parsed = parseInt(explicitMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(480, Math.max(5, parsed));
    }
  }
  if (/爪切り/.test(s)) return 5;
  if (/室内運動|フィットネス/.test(s)) return 20;
  if (/散歩|外歩き/.test(s)) return 30;
  if (/アニメ|映画/.test(s)) return 45;
  if (/DTM|楽曲/.test(s)) return 45;
  return 20;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  return (crypto.subtle as unknown as { timingSafeEqual: (x: BufferSource, y: BufferSource) => boolean }).timingSafeEqual(bufA, bufB);
}

export function corsHeaders(origin = 'https://agehapia13-art.github.io'): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Internal-Secret',
    'Access-Control-Max-Age': '86400'
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders()
    }
  });
}

export function unauthorizedResponse(): Response {
  return jsonResponse({
    ok: true,
    data: {
      authorized: false,
      error: '認証キーが正しくありません。設定画面からオーナー認証キーを確認してください。'
    }
  });
}

/**
 * ログ配列をコンテキスト注入用の要約テキストへ整形する。
 * 直近4件でも異常長文・ループ出力の連鎖を防ぐため最大200文字に制限する。
 */
export function buildCondensedLogsFromArray(logsList: LogEntry[]): string {
  if (!logsList || logsList.length === 0) return '';
  const lines: string[] = [];
  const valid = logsList.filter((l) => l && l.message && String(l.message).trim() !== '');
  for (let i = 0; i < valid.length; i++) {
    const l = valid[i];
    const ts = String(l.timestampStr || '');
    const hhmm = ts.length >= 16 ? ts.substring(11, 16) : '';
    lines.push((hhmm ? `${hhmm} ` : '') + 'User: ' + String(l.message).trim());
    if (l.aiReply && String(l.aiReply).trim()) {
      const cleaned = String(l.aiReply)
        .split('\n')
        .filter((line) => {
          const t = line.trim();
          return (
            t &&
            !/^\[スタンプ:/.test(t) &&
            !/^(📝|✅|🗑️|📅|🛒|🎬|🔄|📌)/.test(t)
          );
        })
        .join(' ')
        .trim();
      if (cleaned) {
        const maxLen = i >= valid.length - 4 ? 200 : 80;
        lines.push(
          'AI: ' + (cleaned.length <= maxLen ? cleaned : cleaned.substring(0, maxLen) + '...')
        );
      }
    }
  }
  return lines.join('\n');
}
