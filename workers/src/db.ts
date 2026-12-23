import {
  findProjectEntry,
  getProjectEntryResourceUrl,
  parseProjectFoldersIndex
} from './drive-project';
import {
  Env,
  FastState,
  HabitSnapshotItem,
  ListsSnapshot,
  LogEntry,
  MemoryMap,
  ShoppingSnapshotItem,
  StockSnapshotItem,
  TaskSnapshotItem
} from './types';
import {
  formatJstCompact,
  formatJstDateTime,
  formatJstIso,
  formatJstYmd,
  getDefaultHabitEstimatedMins,
  getLogicalDayKey,
  pad2,
  parseCycleStampItems,
  parsePositiveEstimatedMins,
  sortTasksByUrgency
} from './utils';

// ==========================================
// 1. 内部ヘルパー（GAS互換正規化・ソート・デフォルト値）
// ==========================================

function getDefaultTaskEstimatedMins(title: string): number {
  if (/\[お出かけ\]/.test(String(title || ''))) return 90;
  return 30;
}

function getDefaultInputStockEstimatedMins(type: string): number {
  const t = String(type || '').trim();
  if (t === '本' || t === '漫画') return 20;
  if (t === '映画' || t === 'アニメ') return 120;
  if (t === '音楽') return 30;
  return 30;
}

function clampEstimatedMins(val: unknown): number | null {
  const n = parsePositiveEstimatedMins(val);
  if (n === null) return null;
  return Math.min(480, Math.max(5, n));
}

function extractDatePart(val: unknown): string {
  const s = String(val || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function splitTaskCategoryAndTitle(title: string): { cat: string; cleanTitle: string } {
  let cat = 'その他';
  let cleanTitle = String(title || '').trim();
  const bm = cleanTitle.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (bm) {
    cat = bm[1].trim();
    cleanTitle = bm[2].trim();
  }
  return { cat, cleanTitle };
}

function formatTaskTitleWithBadge(title: string): string {
  if (!title) return '';
  const trimmed = title.trim();
  if (/^\[[^\]]+\]/.test(trimmed)) {
    return trimmed;
  }
  const colonMatch = trimmed.match(/^([^：:]+)[：:]\s*(.*)$/);
  if (colonMatch) {
    const prefix = colonMatch[1].trim();
    const taskBody = colonMatch[2].trim();
    if (taskBody) {
      return `[${prefix}] ${taskBody}`;
    }
  }
  return trimmed;
}

function applyTaskCategoryPrefix(currentTitle: string, rawCategory: string): string {
  const base = String(currentTitle || '').trim();
  const cleanedRaw = String(rawCategory || '').replace(/[\[\]]/g, '').trim();
  if (!cleanedRaw) return base;

  const nextPrefix = cleanedRaw.replace(/^\d{2}_/, '').trim();
  if (!nextPrefix) return base;

  if (/^\[[^\]]+\]\s*/.test(base)) {
    return base.replace(/^\[[^\]]+\]\s*/, `[${nextPrefix}] `);
  }
  return base ? `[${nextPrefix}] ${base}` : `[${nextPrefix}]`;
}

function normalizeTaskRemindContext(title: string, rawRemindContext: unknown): string {
  let ctx = String(rawRemindContext || '').trim();
  const t = String(title || '');
  const hasDaytimeDeadline = /(?:0?[4-9]|1[0-3]):[0-5]\d\s*(?:まで|締切)|午前中|正午まで/.test(t);
  if (hasDaytimeDeadline) {
    if (!ctx.includes('前日') && !ctx.includes('朝')) {
      ctx = ctx ? `締切前日夜・当日朝 / ${ctx}` : '締切前日夜 または 当日朝';
    }
  }
  return ctx;
}

// ==========================================
// 2. FastState 管理
// ==========================================

export function createEmptyFastState(dayKey?: string): FastState {
  return {
    dayKey: dayKey || getLogicalDayKey(),
    revision: 1,
    activeSession: null,
    pausedSession: null,
    completedToday: {},
    dismissedToday: {},
    triagedToday: false,
    lastAction: null,
    weatherFetchedAt: '',
    dailyBriefing: null,
    aiDeck: {
      generatedAt: '',
      cards: []
    },
    listCache: {
      updatedAt: '',
      tasks: [],
      shopping: [],
      stock: [],
      habits: []
    }
  };
}

export function ensureLogicalDayBoundary(
  state: FastState | null,
  now: Date = new Date()
): { state: FastState; rolledOver: boolean } {
  const currentDayKey = getLogicalDayKey(now);
  if (!state || typeof state !== 'object') {
    return { state: createEmptyFastState(currentDayKey), rolledOver: true };
  }

  const normalized: FastState = Object.assign(createEmptyFastState(currentDayKey), state);
  if (
    !normalized.completedToday ||
    typeof normalized.completedToday !== 'object' ||
    Array.isArray(normalized.completedToday)
  ) {
    normalized.completedToday = {};
  }
  if (
    !normalized.dismissedToday ||
    typeof normalized.dismissedToday !== 'object' ||
    Array.isArray(normalized.dismissedToday)
  ) {
    normalized.dismissedToday = {};
  }
  delete (normalized as unknown as Record<string, unknown>).isLowMode;
  if (normalized.aiDeck && typeof normalized.aiDeck === 'object') {
    delete (normalized.aiDeck as unknown as Record<string, unknown>).lowCards;
  }
  normalized.triagedToday = Boolean(normalized.triagedToday);

  if (normalized.dayKey === currentDayKey) {
    return { state: normalized, rolledOver: false };
  }

  // 03:00 境界を跨いだ場合: 日次フラグのみリセットし、就寝セッションは維持する
  const preservedSleep =
    normalized.activeSession && normalized.activeSession.isSleepCard
      ? normalized.activeSession
      : null;

  normalized.dayKey = currentDayKey;
  normalized.activeSession = preservedSleep;
  normalized.pausedSession = null;
  normalized.completedToday = {};
  normalized.dismissedToday = {};
  normalized.triagedToday = false;
  return { state: normalized, rolledOver: true };
}

async function readFastStateCandidate(
  env: Env,
  now: Date
): Promise<{
  hasRow: boolean;
  dbRevision: number;
  state: FastState;
  rolledOver: boolean;
}> {
  let parsed: FastState | null = null;
  let hasRow = false;
  let dbRevision = 0;

  const row = await env.DB.prepare('SELECT revision, json_data FROM fast_state WHERE id = 1').first<{
    revision: number;
    json_data: string;
  }>();
  if (row && row.json_data) {
    hasRow = true;
    dbRevision = Number(row.revision) || 0;
    try {
      parsed = JSON.parse(row.json_data) as FastState;
    } catch {
      parsed = null;
    }
  }

  if (!parsed) {
    const memRow = await env.DB.prepare("SELECT value FROM memory WHERE key = 'V2_FAST_STATE'").first<{
      value: string;
    }>();
    if (memRow && memRow.value) {
      try {
        parsed = JSON.parse(memRow.value) as FastState;
      } catch {
        parsed = null;
      }
    }
  }

  const check = ensureLogicalDayBoundary(parsed, now);
  if (hasRow && dbRevision > 0) {
    check.state.revision = dbRevision;
  }
  return {
    hasRow,
    dbRevision,
    state: check.state,
    rolledOver: check.rolledOver
  };
}

export async function loadFastState(env: Env, now: Date = new Date()): Promise<FastState> {
  return mutateFastState(env, () => false, now);
}

/**
 * D1 の fast_state を楽観的ロック（revision CAS）付きで部分更新する。
 * 競合発生時は最新状態を再読込して mutator を再実行する。
 */
export async function mutateFastState(
  env: Env,
  mutator: (state: FastState) => boolean | void | Promise<boolean | void>,
  now: Date = new Date(),
  maxRetries = 5
): Promise<FastState> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { hasRow, dbRevision, state, rolledOver } = await readFastStateCandidate(env, now);
    const mutResult = await mutator(state);
    const shouldWrite = mutResult !== false || rolledOver || !hasRow;
    if (!shouldWrite) {
      return state;
    }

    const nextRevision = (hasRow ? dbRevision : 0) + 1;
    state.revision = nextRevision;
    const jsonData = JSON.stringify(state);
    const updatedAt = formatJstIso();

    if (!hasRow) {
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO fast_state (id, day_key, revision, json_data, updated_at)
         VALUES (1, ?, ?, ?, ?)`
      )
        .bind(state.dayKey, nextRevision, jsonData, updatedAt)
        .run();
      if ((res.meta?.changes ?? 0) > 0) {
        return state;
      }
    } else {
      const res = await env.DB.prepare(
        `UPDATE fast_state
         SET day_key = ?, revision = ?, json_data = ?, updated_at = ?
         WHERE id = 1 AND revision = ?`
      )
        .bind(state.dayKey, nextRevision, jsonData, updatedAt, dbRevision)
        .run();
      if ((res.meta?.changes ?? 0) > 0) {
        return state;
      }
    }
  }

  throw new Error('fast_state の同時更新が競合しました。もう一度お試しください。');
}

// ==========================================
// 3. Memory 管理
// ==========================================

const DEFAULT_MEMORY_KEYS: MemoryMap = {
  profile: '',
  weather_info: '',
  pressure_alert: 'FALSE',
  cycle_stamps: '',
  weekly_summary: '',
  briefing_delivered_date: '',
  monthly_report_ready: 'FALSE',
  custom_system_prompt: '',
  rolling_memory: '',
  dictionary: '',
  ideal_self: '',
  lifestyle_habits: '',
  skill_options: '',
  V2_FAST_STATE: ''
};

export async function getMemory(env: Env): Promise<MemoryMap> {
  const memoryObj: MemoryMap = { ...DEFAULT_MEMORY_KEYS };
  const { results } = await env.DB.prepare('SELECT key, value FROM memory').all<{ key: string; value: string }>();

  for (const row of results) {
    const key = String(row.key || '').trim();
    if (!key) continue;
    const val = String(row.value ?? '').trim();
    if (key === 'pressure_alert' || key === 'monthly_report_ready') {
      memoryObj[key] = val.toUpperCase() === 'TRUE' ? 'TRUE' : 'FALSE';
    } else {
      memoryObj[key] = val;
    }
  }
  return memoryObj;
}

export async function setMemoryValue(env: Env, key: string, value: string): Promise<void> {
  const updatedAt = formatJstIso();
  await env.DB.prepare(
    `INSERT INTO memory (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  )
    .bind(String(key).trim(), String(value ?? ''), updatedAt)
    .run();
}

// ==========================================
// 4. CRUD & スナップショット
// ==========================================

interface TaskRow {
  id: string;
  title: string;
  due_date: string;
  status: string;
  created_at: string;
  completed_at: string;
  memo: string;
  remind_context: string;
  doc_url: string;
  estimated_mins: number | null;
  sheet_row: number | null;
}

function mapTaskRow(row: TaskRow, idx: number): TaskSnapshotItem {
  const title = String(row.title || '');
  const { cat, cleanTitle } = splitTaskCategoryAndTitle(title);
  const parsedMins = clampEstimatedMins(row.estimated_mins);
  return {
    id: String(row.id),
    title,
    cleanTitle,
    cat,
    dueDate: extractDatePart(row.due_date),
    status: String(row.status || '未完了'),
    done: row.status === '完了',
    memo: String(row.memo || ''),
    remindContext: String(row.remind_context || '').trim(),
    docUrl: String(row.doc_url || '').trim(),
    estimatedMins: parsedMins || getDefaultTaskEstimatedMins(title),
    rowIndex: row.sheet_row && row.sheet_row > 0 ? row.sheet_row : idx + 2
  };
}

export async function getTasks(env: Env, filterStatus?: string): Promise<TaskSnapshotItem[]> {
  const stmt = filterStatus
    ? env.DB.prepare(
        'SELECT id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins, sheet_row FROM tasks WHERE status = ? ORDER BY rowid ASC'
      ).bind(filterStatus)
    : env.DB.prepare(
        'SELECT id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins, sheet_row FROM tasks ORDER BY rowid ASC'
      );

  const { results } = await stmt.all<TaskRow>();
  const mapped = results.map((row, idx) => mapTaskRow(row, idx));
  if (filterStatus === '未完了') {
    return sortTasksByUrgency(mapped);
  }
  return mapped;
}

interface ShoppingRow {
  id: number;
  item: string;
  category: string;
  status: string;
  created_at: string;
  sheet_row: number | null;
}

export async function getShoppingList(env: Env, filterStatus?: string): Promise<ShoppingSnapshotItem[]> {
  const stmt = filterStatus
    ? env.DB.prepare(
        'SELECT id, item, category, status, created_at, sheet_row FROM shopping WHERE status = ? ORDER BY id ASC'
      ).bind(filterStatus)
    : env.DB.prepare('SELECT id, item, category, status, created_at, sheet_row FROM shopping ORDER BY id ASC');

  const { results } = await stmt.all<ShoppingRow>();
  return results.map((row) => ({
    id: 'SHOP_' + row.id,
    rowIndex: Number(row.id),
    item: String(row.item || ''),
    category: String(row.category || '日用品'),
    status: String(row.status || '未買'),
    done: row.status === '購入済',
    createdAt: extractDatePart(row.created_at)
  }));
}

interface InputStockRow {
  id: number;
  type: string;
  title: string;
  memo: string;
  status: string;
  consumed_at: string;
  estimated_mins: number | null;
  sheet_row: number | null;
}

export async function getInputStockList(env: Env, filterStatus?: string): Promise<StockSnapshotItem[]> {
  const stmt = filterStatus
    ? env.DB.prepare(
        'SELECT id, type, title, memo, status, consumed_at, estimated_mins, sheet_row FROM input_stock WHERE status = ? ORDER BY id ASC'
      ).bind(filterStatus)
    : env.DB.prepare(
        'SELECT id, type, title, memo, status, consumed_at, estimated_mins, sheet_row FROM input_stock ORDER BY id ASC'
      );

  const { results } = await stmt.all<InputStockRow>();
  return results.map((row) => {
    const type = String(row.type || 'その他');
    const parsedMins = clampEstimatedMins(row.estimated_mins);
    return {
      id: 'INPUT_' + row.id,
      rowIndex: Number(row.id),
      type,
      title: String(row.title || ''),
      memo: String(row.memo || ''),
      status: String(row.status || '未'),
      done: row.status === '完',
      consumedAt: String(row.consumed_at || ''),
      estimatedMins: parsedMins || getDefaultInputStockEstimatedMins(type)
    };
  });
}

interface RoutineRow {
  id: number;
  title: string;
  type: string;
  value: string;
  last_generated_at: string;
  memo: string;
  status: string;
  completed_at: string;
  estimated_mins: number | null;
  sheet_row: number | null;
}

export async function getRoutines(env: Env, filterStatus?: string): Promise<any[]> {
  const stmt = filterStatus
    ? env.DB.prepare(
        'SELECT id, title, type, value, last_generated_at, memo, status, completed_at, estimated_mins, sheet_row FROM routines WHERE status = ? ORDER BY id ASC'
      ).bind(filterStatus)
    : env.DB.prepare(
        'SELECT id, title, type, value, last_generated_at, memo, status, completed_at, estimated_mins, sheet_row FROM routines ORDER BY id ASC'
      );

  const { results } = await stmt.all<RoutineRow>();
  return results.map((row) => ({
    id: row.id,
    rowIndex: row.sheet_row && row.sheet_row > 0 ? row.sheet_row : row.id,
    ruleName: String(row.title || ''),
    title: String(row.title || ''),
    type: String(row.type || ''),
    value: String(row.value || ''),
    lastGeneratedDate: extractDatePart(row.last_generated_at),
    memo: String(row.memo || ''),
    status: String(row.status || '有効'),
    completedDate: extractDatePart(row.completed_at),
    estimatedMins: clampEstimatedMins(row.estimated_mins)
  }));
}

interface LogRow {
  id: number;
  timestamp_str: string;
  sender: string;
  message: string;
  image_url: string;
  ai_reply: string;
  meta_json: string;
}

export async function getLogicalTodayLogs(env: Env, now: Date = new Date()): Promise<LogEntry[]> {
  const dayKey = getLogicalDayKey(now);
  const [y, m, d] = dayKey.split('-').map((n) => parseInt(n, 10));
  const nextDayUtc = new Date(Date.UTC(y, m - 1, d + 1));
  const nextDayKey = `${nextDayUtc.getUTCFullYear()}-${pad2(nextDayUtc.getUTCMonth() + 1)}-${pad2(nextDayUtc.getUTCDate())}`;

  const startStr = `${dayKey} 03:00:00`;
  const endStr = `${nextDayKey} 02:59:59`;

  const { results } = await env.DB.prepare(
    `SELECT id, timestamp_str, sender, message, image_url, ai_reply, meta_json
     FROM logs
     WHERE timestamp_str >= ? AND timestamp_str <= ?
     ORDER BY timestamp_str ASC, id ASC`
  )
    .bind(startStr, endStr)
    .all<LogRow>();

  return results.map((r) => ({
    id: r.id,
    timestampStr: String(r.timestamp_str || ''),
    sender: String(r.sender || ''),
    message: String(r.message || ''),
    imageUrl: String(r.image_url || ''),
    aiReply: String(r.ai_reply || ''),
    metaJson: String(r.meta_json || '')
  }));
}

export async function appendLog(env: Env, entry: LogEntry): Promise<number> {
  const ts = entry.timestampStr || formatJstDateTime();
  const res = await env.DB.prepare(
    `INSERT INTO logs (timestamp_str, sender, message, image_url, ai_reply, meta_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      ts,
      entry.sender || 'user',
      entry.message || '',
      entry.imageUrl || '',
      entry.aiReply || '',
      entry.metaJson || ''
    )
    .run();
  return Number(res.meta?.last_row_id) || 0;
}

export async function deleteLogByIdOrTimestamp(
  env: Env,
  target: { logId?: number; timestampStr?: string; userText?: string }
): Promise<{ id: number; timestampStr: string; message: string } | null> {
  const logId = Number(target.logId) || 0;
  const timestampStr = String(target.timestampStr || '').trim();

  let row: { id: number; timestamp_str: string; message: string } | null = null;
  if (logId > 0) {
    row = await env.DB.prepare(
      "SELECT id, timestamp_str, message FROM logs WHERE id = ? AND sender != 'system' LIMIT 1"
    )
      .bind(logId)
      .first<{ id: number; timestamp_str: string; message: string }>();
  }

  if (!row && timestampStr) {
    row = await env.DB.prepare(
      "SELECT id, timestamp_str, message FROM logs WHERE timestamp_str = ? AND sender != 'system' ORDER BY id DESC LIMIT 1"
    )
      .bind(timestampStr)
      .first<{ id: number; timestamp_str: string; message: string }>();
  }

  if (!row || !row.id) {
    return null;
  }

  await env.DB.prepare('DELETE FROM logs WHERE id = ?').bind(row.id).run();
  return {
    id: Number(row.id),
    timestampStr: String(row.timestamp_str || ''),
    message: String(row.message || '')
  };
}

export async function buildListsSnapshot(
  env: Env,
  memory?: MemoryMap,
  now: Date = new Date()
): Promise<ListsSnapshot> {
  const todayStr = getLogicalDayKey(now);
  const mem = memory || (await getMemory(env));

  // 1. Tasks（未完了 ＋ 本日論理日完了分、緊急度順ソート）
  const { results: allTaskRows } = await env.DB.prepare(
    `SELECT id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins, sheet_row
     FROM tasks
     WHERE status = '未完了' OR status = '完了'
     ORDER BY rowid ASC`
  ).all<TaskRow>();

  const rawTaskRows = allTaskRows.filter((row) => {
    if (row.status === '未完了') return true;
    const raw = String(row.completed_at || '').trim();
    if (!raw) return false;
    const d = new Date(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}+09:00`);
    return !Number.isNaN(d.getTime()) && getLogicalDayKey(d) === todayStr;
  });

  const tasks = sortTasksByUrgency(
    rawTaskRows.map((row, idx) => mapTaskRow(row, idx)),
    todayStr
  );

  // 2. Shopping（未買のみ）
  const shopping = await getShoppingList(env, '未買');

  // 3. Input Stock（未消化 ＋ 本日消化分）
  const allStock = await getInputStockList(env);
  const stock = allStock.filter(
    (item) => item.status === '未' || (item.status === '完' && extractDatePart(item.consumedAt) === todayStr)
  );

  // 4. Habits（cycle_stamps ベース）
  const rawStamps = (mem && mem.cycle_stamps ? String(mem.cycle_stamps) : '').trim();
  const habits: HabitSnapshotItem[] = parseCycleStampItems(rawStamps, todayStr).map((item) => ({
    id: 'HABIT_' + item.label,
    label: item.label,
    date: item.date,
    elapsedDays: item.elapsedDays,
    elapsed: item.elapsed,
    stampedToday: item.elapsedDays === 0,
    estimatedMins: getDefaultHabitEstimatedMins(item.label)
  }));

  habits.sort((a, b) => {
    const ae = a.elapsedDays === null ? 9999 : a.elapsedDays;
    const be = b.elapsedDays === null ? 9999 : b.elapsedDays;
    return be - ae;
  });

  return {
    updatedAt: formatJstIso(now),
    tasks,
    shopping,
    stock,
    habits
  };
}

// ==========================================
// 5. AI アクション適用（Tasks / Shopping / InputStock / Routines / Habits）
// ==========================================

function resolveTaskDocUrl(
  act: any,
  createdProjectUrlMap?: Record<string, string>,
  rawProjectFolders?: string
): string | null {
  if (!act) return null;
  if (act.doc_url !== undefined) {
    return String(act.doc_url || '').trim();
  }
  const projQuery = act.project_name ? String(act.project_name).trim() : '';
  if (!projQuery) return null;

  const qNoDate = projQuery.replace(/^\d{4}_/, '').trim();
  if (createdProjectUrlMap && typeof createdProjectUrlMap === 'object') {
    if (createdProjectUrlMap[projQuery]) return createdProjectUrlMap[projQuery];
    for (const key of Object.keys(createdProjectUrlMap)) {
      const keyNoDate = key.replace(/^\d{4}_/, '').trim();
      if (key === projQuery || (qNoDate && keyNoDate === qNoDate)) {
        return createdProjectUrlMap[key];
      }
      if (qNoDate && (key.includes(qNoDate) || qNoDate.includes(keyNoDate))) {
        return createdProjectUrlMap[key];
      }
    }
  }

  if (rawProjectFolders) {
    const entries = parseProjectFoldersIndex(rawProjectFolders);
    const matched = findProjectEntry(entries, projQuery);
    if (matched) {
      return getProjectEntryResourceUrl(matched) || null;
    }
  }
  return null;
}

export interface ActionApplyResult {
  notices: string[];
  warnings: string[];
  completedIds: string[];
  appliedCount: number;
  skippedCount: number;
}

function normalizeStockTitle(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/^[「『"']+|[」』"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseStockRowId(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const prefixed = s.match(/^INPUT_(\d+)$/i);
  if (prefixed) {
    const n = parseInt(prefixed[1], 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function findMatchingInputStock(
  list: StockSnapshotItem[],
  rawId: unknown,
  rawQuery: unknown
): { item: StockSnapshotItem | null; reason?: 'not_found' | 'ambiguous'; label: string } {
  const queryStr = String(rawQuery ?? '').trim();
  const idStr = String(rawId ?? '').trim();
  const label = idStr || queryStr || '(未指定)';

  // 1. 明示IDによる完全一致
  if (idStr) {
    const parsedId = parseStockRowId(rawId);
    const byId = list.find(
      (item) =>
        (parsedId !== null && item.rowIndex === parsedId) ||
        item.id.toUpperCase() === idStr.toUpperCase()
    );
    if (byId) return { item: byId, label };
  }

  // 2. query自体が INPUT_<id> 形式の場合（api-core.ts の linkedId 互換）
  if (queryStr && /^INPUT_(\d+)$/i.test(queryStr)) {
    const parsedQueryId = parseStockRowId(queryStr);
    if (parsedQueryId !== null) {
      const byQueryId = list.find(
        (item) =>
          item.rowIndex === parsedQueryId || item.id.toUpperCase() === queryStr.toUpperCase()
      );
      if (byQueryId) return { item: byQueryId, label };
    }
  }

  const normQuery = normalizeStockTitle(queryStr);
  if (!normQuery) {
    return { item: null, reason: 'not_found', label };
  }

  // 3. 正規化タイトルの完全一致
  const exactMatches = list.filter((item) => normalizeStockTitle(item.title) === normQuery);
  if (exactMatches.length === 1) {
    return { item: exactMatches[0], label };
  }
  if (exactMatches.length > 1) {
    return { item: null, reason: 'ambiguous', label };
  }

  // 4. 双方向部分一致（2文字以上、かつちょうど1件のみ採用）
  if (normQuery.length >= 2) {
    const partialMatches = list.filter((item) => {
      const normItem = normalizeStockTitle(item.title);
      return Boolean(normItem && (normItem.includes(normQuery) || normQuery.includes(normItem)));
    });
    if (partialMatches.length === 1) {
      return { item: partialMatches[0], label };
    }
    if (partialMatches.length > 1) {
      return { item: null, reason: 'ambiguous', label };
    }
  }

  return { item: null, reason: 'not_found', label };
}

export async function applyTaskActions(
  env: Env,
  actions: any[],
  createdProjectUrlMap?: Record<string, string>,
  rawProjectFolders?: string
): Promise<ActionApplyResult> {
  const notices: string[] = [];
  const warnings: string[] = [];
  const completedIds: string[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    return { notices, warnings, completedIds, appliedCount, skippedCount };
  }

  const todayStr = formatJstYmd();

  for (const act of actions) {
    if (!act || !act.action) continue;

    const rawAddTitle = act.title || act.new_title || '';
    if (act.action === 'add') {
      if (!String(rawAddTitle).trim()) {
        warnings.push('⚠️ タスク追加をスキップしました（タイトル未指定）');
        skippedCount++;
        continue;
      }
      let addTitle = String(rawAddTitle).trim();
      if (act.category && !/^\[[^\]]+\]/.test(addTitle)) {
        addTitle = applyTaskCategoryPrefix(addTitle, String(act.category));
      }
      const taskId = `T_${formatJstCompact()}_${Math.floor(Math.random() * 1000)}`;
      const dueDate = act.due_date ? String(act.due_date).trim() : '';
      const memo = act.memo ? String(act.memo).trim() : '';
      const remindContext = normalizeTaskRemindContext(addTitle, act.remind_context);
      const docUrl = resolveTaskDocUrl(act, createdProjectUrlMap, rawProjectFolders) || '';
      const estMins = clampEstimatedMins(act.estimated_mins) || getDefaultTaskEstimatedMins(addTitle);

      await env.DB.prepare(
        `INSERT INTO tasks (id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins, sheet_row)
         VALUES (?, ?, ?, '未完了', ?, '', ?, ?, ?, ?, 0)`
      )
        .bind(taskId, addTitle, dueDate, todayStr, memo, remindContext, docUrl, estMins)
        .run();

      const formattedTitle = formatTaskTitleWithBadge(addTitle);
      notices.push(
        `📝 タスク追加: ${formattedTitle}${dueDate ? ` (期限: ${dueDate})` : ''}${estMins ? ` (${estMins}分)` : ''}${docUrl ? ' 🔗 資料連携' : ''}`
      );
      appliedCount++;
    } else if (act.action === 'update') {
      const tasks = await getTasks(env, '未完了');
      const searchTitle = String(act.target_title || (!act.new_title ? act.title : '') || '');
      let matched = false;
      for (const t of tasks) {
        const matchById = Boolean(act.task_id && t.id === act.task_id);
        const matchByTitle = Boolean(searchTitle && (t.title.includes(searchTitle) || searchTitle.includes(t.title)));
        if (!matchById && !matchByTitle) continue;
        matched = true;

        let updatedTitle = String(t.title || '').trim();
        let resolvedNewTitle = '';
        if (act.new_title !== undefined && String(act.new_title).trim() !== '') {
          resolvedNewTitle = String(act.new_title).trim();
        } else if (matchById && act.title !== undefined && String(act.title).trim() !== '') {
          const candTitle = String(act.title).trim();
          const hasOtherFieldUpdate =
            act.due_date !== undefined ||
            act.memo !== undefined ||
            act.remind_context !== undefined ||
            act.doc_url !== undefined ||
            act.project_name !== undefined ||
            act.category !== undefined ||
            act.estimated_mins !== undefined;
          const curBody = updatedTitle.replace(/^\[[^\]]+\]\s*/, '');
          const candBody = candTitle.replace(/^\[[^\]]+\]\s*/, '');
          const isCategoryPrefixOnlyChange =
            /^\[[^\]]+\]\s*/.test(candTitle) && curBody === candBody && candTitle !== updatedTitle;
          const isCopiedDisplayString =
            /\|\s*(?:estimated_mins|remind_context|memo):|\[目安:|\[📄資料連携済\]|\(見込み\d+分\)|\[⚠️/.test(
              candTitle
            );
          if (!isCopiedDisplayString && !updatedTitle.includes(candTitle) && (!hasOtherFieldUpdate || isCategoryPrefixOnlyChange)) {
            resolvedNewTitle = candTitle;
          }
        }

        if (resolvedNewTitle) {
          updatedTitle = resolvedNewTitle;
        }
        if (act.category !== undefined && String(act.category).trim() !== '') {
          updatedTitle = applyTaskCategoryPrefix(updatedTitle, String(act.category));
        }

        let hasChanges = updatedTitle !== String(t.title || '').trim();
        let updatedDue = String(t.dueDate || '').trim();
        if (act.due_date !== undefined) {
          const nextDue = String(act.due_date || '').trim();
          if (nextDue !== updatedDue) {
            updatedDue = nextDue;
            hasChanges = true;
          }
        }

        let updatedMemo = String(t.memo || '').trim();
        if (act.memo !== undefined) {
          const nextMemo = String(act.memo || '').trim();
          if (nextMemo !== updatedMemo) {
            updatedMemo = nextMemo;
            hasChanges = true;
          }
        }

        let updatedRemind = String(t.remindContext || '').trim();
        if (act.remind_context !== undefined) {
          const nextRemind = normalizeTaskRemindContext(updatedTitle, act.remind_context);
          if (nextRemind !== updatedRemind) {
            updatedRemind = nextRemind;
            hasChanges = true;
          }
        }

        let updatedDocUrl = String(t.docUrl || '').trim();
        let urlLinked = false;
        const resolvedDocUrl = resolveTaskDocUrl(act, createdProjectUrlMap, rawProjectFolders);
        if (resolvedDocUrl !== null) {
          if (resolvedDocUrl !== updatedDocUrl) {
            updatedDocUrl = resolvedDocUrl;
            hasChanges = true;
          }
          urlLinked = Boolean(resolvedDocUrl);
        }

        let updatedMins = t.estimatedMins;
        let minsChangedNote = '';
        if (act.estimated_mins !== undefined) {
          const parsedNextMins = clampEstimatedMins(act.estimated_mins);
          if (parsedNextMins && parsedNextMins !== t.estimatedMins) {
            updatedMins = parsedNextMins;
            minsChangedNote = ` (${parsedNextMins}分)`;
            hasChanges = true;
          }
        }

        if (hasChanges) {
          await env.DB.prepare(
            `UPDATE tasks
             SET title = ?, due_date = ?, memo = ?, remind_context = ?, doc_url = ?, estimated_mins = ?
             WHERE id = ?`
          )
            .bind(updatedTitle, updatedDue, updatedMemo, updatedRemind, updatedDocUrl, updatedMins, t.id)
            .run();

          const formattedTitle = formatTaskTitleWithBadge(updatedTitle);
          notices.push(
            `📝 タスク更新: ${formattedTitle}${updatedDue ? ` (期限: ${updatedDue})` : ''}${minsChangedNote}${urlLinked ? ' 🔗 資料連携' : ''}`
          );
          appliedCount++;
        } else {
          warnings.push(`⚠️ タスク更新の変更点がありませんでした: ${formatTaskTitleWithBadge(t.title)}`);
          skippedCount++;
        }
        break;
      }
      if (!matched) {
        warnings.push(`⚠️ タスクが見つかりませんでした: ${act.task_id || searchTitle || '(未指定)'}`);
        skippedCount++;
      }
    } else if (act.action === 'complete') {
      const tasks = await getTasks(env, '未完了');
      const targetTitle = String(act.target_title || act.title || '').trim();
      let matched = false;
      for (const t of tasks) {
        const matchById = Boolean(act.task_id && t.id === act.task_id);
        const matchByTitle = Boolean(targetTitle && (t.title.includes(targetTitle) || targetTitle.includes(t.title)));
        if (matchById || matchByTitle) {
          matched = true;
          const completedAtStr = formatJstDateTime();
          await env.DB.prepare("UPDATE tasks SET status = '完了', completed_at = ? WHERE id = ?")
            .bind(completedAtStr, t.id)
            .run();
          completedIds.push(t.id);
          notices.push(`✅ タスク完了: ${formatTaskTitleWithBadge(t.title)}`);
          appliedCount++;
          break;
        }
      }
      if (!matched) {
        warnings.push(`⚠️ タスクが見つかりませんでした: ${act.task_id || targetTitle || '(未指定)'}`);
        skippedCount++;
      }
    } else if (act.action === 'delete') {
      const tasks = await getTasks(env);
      const targetTitle = String(act.target_title || act.title || '').trim();
      let matched = false;
      for (const t of tasks) {
        const matchById = Boolean(act.task_id && t.id === act.task_id);
        const matchByTitle = Boolean(targetTitle && (t.title.includes(targetTitle) || targetTitle.includes(t.title)));
        if (matchById || matchByTitle) {
          matched = true;
          await env.DB.prepare("UPDATE tasks SET status = '破棄' WHERE id = ?").bind(t.id).run();
          notices.push(`🗑️ タスク破棄: ${formatTaskTitleWithBadge(t.title)}`);
          appliedCount++;
          break;
        }
      }
      if (!matched) {
        warnings.push(`⚠️ タスクが見つかりませんでした: ${act.task_id || targetTitle || '(未指定)'}`);
        skippedCount++;
      }
    }
  }

  return { notices, warnings, completedIds, appliedCount, skippedCount };
}

export async function applyShoppingActions(env: Env, actions: any[]): Promise<ActionApplyResult> {
  const notices: string[] = [];
  const warnings: string[] = [];
  const completedIds: string[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    return { notices, warnings, completedIds, appliedCount, skippedCount };
  }

  const todayStr = formatJstYmd();

  const findShoppingMatch = (items: ShoppingSnapshotItem[], rawItem: string): ShoppingSnapshotItem | null => {
    const query = String(rawItem || '').trim();
    if (!query) return null;
    const exact = items.find((it) => it.item.trim() === query);
    if (exact) return exact;
    const partial = items.filter((it) => it.item.includes(query) || query.includes(it.item));
    if (partial.length >= 1) return partial[0];
    return null;
  };

  for (const act of actions) {
    if (!act || !act.action) continue;
    const itemName = String(act.item || '').trim();

    if (act.action === 'add') {
      if (!itemName) {
        warnings.push('⚠️ 買物リスト追加をスキップしました（品名未指定）');
        skippedCount++;
        continue;
      }
      await env.DB.prepare(
        "INSERT INTO shopping (item, category, status, created_at, sheet_row) VALUES (?, ?, '未買', ?, 0)"
      )
        .bind(itemName, String(act.category || '日用品').trim(), todayStr)
        .run();
      notices.push(`🛒 買物リスト追加: ${itemName}`);
      appliedCount++;
    } else if (act.action === 'complete') {
      const items = await getShoppingList(env, '未買');
      const matched = findShoppingMatch(items, itemName);
      if (matched) {
        await env.DB.prepare("UPDATE shopping SET status = '購入済' WHERE id = ?").bind(matched.rowIndex).run();
        notices.push(`🛒 買物完了: ${matched.item}`);
        appliedCount++;
      } else {
        warnings.push(`⚠️ 買物対象が見つかりませんでした: ${itemName || '(未指定)'}`);
        skippedCount++;
      }
    } else if (act.action === 'delete') {
      const items = await getShoppingList(env, '未買');
      const matched = findShoppingMatch(items, itemName);
      if (matched) {
        await env.DB.prepare("UPDATE shopping SET status = '破棄' WHERE id = ?").bind(matched.rowIndex).run();
        notices.push(`🛒 買物削除: ${matched.item}`);
        appliedCount++;
      } else {
        warnings.push(`⚠️ 買物対象が見つかりませんでした: ${itemName || '(未指定)'}`);
        skippedCount++;
      }
    }
  }

  return { notices, warnings, completedIds, appliedCount, skippedCount };
}

export async function applyInputStockActions(
  env: Env,
  actions: any[]
): Promise<ActionApplyResult> {
  const notices: string[] = [];
  const warnings: string[] = [];
  const completedIds: string[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    return { notices, warnings, completedIds, appliedCount, skippedCount };
  }

  for (const act of actions) {
    if (!act || !act.action) continue;

    if (act.action === 'add') {
      const addTitle = normalizeStockTitle(act.title || act.new_title || '');
      if (!addTitle) {
        warnings.push('⚠️ インプット追加をスキップしました（タイトル未指定）');
        skippedCount++;
        continue;
      }
      const type = String(act.type || 'その他').trim();
      const estMins = clampEstimatedMins(act.estimated_mins) || getDefaultInputStockEstimatedMins(type);
      await env.DB.prepare(
        "INSERT INTO input_stock (type, title, memo, status, consumed_at, estimated_mins, sheet_row) VALUES (?, ?, ?, '未', '', ?, 0)"
      )
        .bind(type, addTitle, String(act.memo || '').trim(), estMins)
        .run();
      notices.push(`🎬 インプット追加: ${addTitle}${estMins ? ` (${estMins}分)` : ''}`);
      appliedCount++;
    } else if (act.action === 'update') {
      const list = await getInputStockList(env, '未');
      const rawQuery = act.target_title || (!act.new_title ? act.title : '') || '';
      const match = findMatchingInputStock(list, act.id, rawQuery);
      if (!match.item) {
        warnings.push(
          match.reason === 'ambiguous'
            ? `⚠️ インプット候補が複数あり特定できませんでした: ${match.label}`
            : `⚠️ インプット対象が見つかりませんでした: ${match.label}`
        );
        skippedCount++;
        continue;
      }

      const item = match.item;
      let nextType = item.type;
      let nextTitle = item.title;
      let nextMins = item.estimatedMins;
      let nextMemo = item.memo;
      let minsChanged = false;
      let changed = false;

      if (act.new_title !== undefined && String(act.new_title || '').trim() !== '') {
        const candNewTitle = normalizeStockTitle(act.new_title);
        if (candNewTitle && candNewTitle !== item.title) {
          nextTitle = candNewTitle;
          changed = true;
        }
      } else if (Boolean(act.id || act.target_title) && act.title !== undefined && String(act.title || '').trim() !== '') {
        const rawCand = String(act.title).trim();
        const isCopiedDisplayString = /\|\s*memo:|\(\d+分\)$/.test(rawCand);
        const candTitle = normalizeStockTitle(rawCand);
        if (!isCopiedDisplayString && candTitle && candTitle !== item.title) {
          nextTitle = candTitle;
          changed = true;
        }
      }

      if (act.type !== undefined && String(act.type || '').trim() !== '') {
        const candType = String(act.type).trim();
        if (candType !== item.type) {
          nextType = candType;
          changed = true;
        }
      }

      if (act.estimated_mins !== undefined) {
        const parsed = clampEstimatedMins(act.estimated_mins);
        if (parsed && parsed !== item.estimatedMins) {
          nextMins = parsed;
          minsChanged = true;
          changed = true;
        }
      }

      if (act.memo !== undefined) {
        const candMemo = String(act.memo || '').trim();
        if (candMemo !== item.memo) {
          nextMemo = candMemo;
          changed = true;
        }
      }

      if (changed) {
        await env.DB.prepare('UPDATE input_stock SET type = ?, title = ?, memo = ?, estimated_mins = ? WHERE id = ?')
          .bind(nextType, nextTitle, nextMemo, nextMins, item.rowIndex)
          .run();
        notices.push(`🎬 インプット更新: ${nextTitle}${minsChanged ? ` (${nextMins}分)` : ''}`);
        appliedCount++;
      } else {
        warnings.push(`⚠️ インプット更新の変更点がありませんでした: ${item.title}`);
        skippedCount++;
      }
    } else if (act.action === 'complete') {
      const list = await getInputStockList(env, '未');
      const match = findMatchingInputStock(list, act.id, act.target_title || act.title);
      if (!match.item) {
        warnings.push(
          match.reason === 'ambiguous'
            ? `⚠️ インプット候補が複数あり特定できませんでした: ${match.label}`
            : `⚠️ インプット対象が見つかりませんでした: ${match.label}`
        );
        skippedCount++;
        continue;
      }
      const item = match.item;
      const consumedAtStr = formatJstDateTime();
      await env.DB.prepare("UPDATE input_stock SET status = '完', consumed_at = ? WHERE id = ?")
        .bind(consumedAtStr, item.rowIndex)
        .run();
      completedIds.push(item.id);
      notices.push(`🎬 インプット完了: ${item.title}`);
      appliedCount++;
    } else if (act.action === 'delete') {
      const list = await getInputStockList(env, '未');
      const match = findMatchingInputStock(list, act.id, act.target_title || act.title);
      if (!match.item) {
        warnings.push(
          match.reason === 'ambiguous'
            ? `⚠️ インプット候補が複数あり特定できませんでした: ${match.label}`
            : `⚠️ インプット対象が見つかりませんでした: ${match.label}`
        );
        skippedCount++;
        continue;
      }
      const item = match.item;
      await env.DB.prepare("UPDATE input_stock SET status = '破棄' WHERE id = ?").bind(item.rowIndex).run();
      notices.push(`🎬 インプット削除: ${item.title}`);
      appliedCount++;
    }
  }

  return { notices, warnings, completedIds, appliedCount, skippedCount };
}

export async function applyRoutineActions(env: Env, actions: any[]): Promise<ActionApplyResult> {
  const notices: string[] = [];
  const warnings: string[] = [];
  const completedIds: string[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    return { notices, warnings, completedIds, appliedCount, skippedCount };
  }

  const todayStr = formatJstYmd();
  const stripPrefix = (s: string) => String(s || '').replace(/^\[[^\]]+\]\s*/, '').trim();

  for (const act of actions) {
    if (!act) continue;
    if (act.action === 'add') {
      const title = String(act.title || '').trim();
      if (!title) {
        warnings.push('⚠️ ルーティン追加をスキップしました（ルール名未指定）');
        skippedCount++;
        continue;
      }
      const type = String(act.type || 'day_of_week');
      const value = String(act.value || 'MON');
      await env.DB.prepare(
        "INSERT INTO routines (title, type, value, last_generated_at, memo, status, completed_at, estimated_mins, sheet_row) VALUES (?, ?, ?, '', ?, '有効', '', 30, 0)"
      )
        .bind(title, type, value, String(act.memo || '').trim())
        .run();
      notices.push(`🔄 ルーティン追加: ${title} (${value})`);
      appliedCount++;
    } else if (act.action === 'complete') {
      const targetName = String(act.title || act.ruleName || '').trim();
      if (!targetName) {
        warnings.push('⚠️ ルーティン対象が見つかりませんでした: (未指定)');
        skippedCount++;
        continue;
      }
      const targetBody = stripPrefix(targetName);
      const activeRoutines = await getRoutines(env, '有効');
      let matched = activeRoutines.find((r) => r.ruleName === targetName || stripPrefix(r.ruleName) === targetBody);
      if (!matched && targetBody) {
        matched = activeRoutines.find(
          (r) => r.ruleName.includes(targetBody) || targetBody.includes(stripPrefix(r.ruleName))
        );
      }
      if (matched) {
        await env.DB.prepare("UPDATE routines SET status = '完了', completed_at = ? WHERE id = ?")
          .bind(todayStr, matched.id)
          .run();
        notices.push(`🔄 ルーティン完了: ${matched.ruleName}`);
        appliedCount++;
      } else {
        warnings.push(`⚠️ ルーティン対象が見つかりませんでした: ${targetName}`);
        skippedCount++;
      }
    }
  }

  return { notices, warnings, completedIds, appliedCount, skippedCount };
}

function normalizeCycleStampKey(rawKey: string): string {
  let k = String(rawKey || '')
    .replace(/^[・\-\*\s]+/, '')
    .trim();
  // 前後のカギ括弧・引用符を外す（例: 「音楽を聴く」 -> 音楽を聴く）
  k = k.replace(/^[「『"']+|[」』"']+$/g, '').trim();
  // 末尾に経過日数などの状態注記が付いた場合は取り除く（項目名自体の括弧は保持）
  k = k.replace(/\s*[（(](?:\d+日前|今日|未着手)[)）]\s*$/g, '').trim();
  return k;
}

function normalizeCycleStampDateValue(rawVal: string): string {
  const val = String(rawVal || '').trim();
  const m = val.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (m) {
    return `${m[1]}-${pad2(parseInt(m[2], 10))}-${pad2(parseInt(m[3], 10))}`;
  }
  return val;
}

export async function updateCycleStampsSafely(env: Env, updates: string[]): Promise<string[]> {
  let updatesText = Array.isArray(updates) ? updates.join('\n') : String(updates || '');
  updatesText = updatesText.trim();
  if (!updatesText) return [];

  // 万が一 JSON 配列文字列で渡された場合も展開して扱う
  if (updatesText.startsWith('[') && updatesText.endsWith(']')) {
    try {
      const arr = JSON.parse(updatesText);
      if (Array.isArray(arr)) {
        updatesText = arr.map((x) => String(x || '').trim()).filter(Boolean).join('\n');
      }
    } catch {
      // 通常のテキストとしてそのまま処理
    }
  }

  const currentMemory = await getMemory(env);
  const existingRaw = (currentMemory.cycle_stamps || '').trim();

  const parseEntries = (text: string, normalizeKey: boolean) => {
    const map: Record<string, string> = {};
    const order: string[] = [];
    const lines = text
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const line of lines) {
      const m = line.match(/^([^:：]+)[：:]\s*(.+)$/);
      if (m) {
        const key = normalizeKey
          ? normalizeCycleStampKey(m[1])
          : m[1].replace(/^[・\-\s]+/, '').trim();
        const val = normalizeKey ? normalizeCycleStampDateValue(m[2]) : m[2].trim();
        if (key && val) {
          if (!Object.prototype.hasOwnProperty.call(map, key)) {
            order.push(key);
          }
          map[key] = val;
        }
      }
    }
    return { map, order };
  };

  const existing = parseEntries(existingRaw, false);
  const incoming = parseEntries(updatesText, true);

  // 正規化キーから既存キーへの名寄せマップ
  const normalizedToExistingKey: Record<string, string> = {};
  for (const ek of existing.order) {
    const nk = normalizeCycleStampKey(ek);
    if (nk && !normalizedToExistingKey[nk]) {
      normalizedToExistingKey[nk] = ek;
    }
  }

  const updatedEntries: string[] = [];
  for (const k of incoming.order) {
    const targetKey = normalizedToExistingKey[k] || k;
    if (!Object.prototype.hasOwnProperty.call(existing.map, targetKey)) {
      existing.order.push(targetKey);
      normalizedToExistingKey[k] = targetKey;
      updatedEntries.push(`${targetKey}: ${incoming.map[k]}`);
    } else if (existing.map[targetKey] !== incoming.map[k]) {
      updatedEntries.push(`${targetKey}: ${incoming.map[k]}`);
    }
    existing.map[targetKey] = incoming.map[k];
  }

  if (updatedEntries.length === 0) {
    return [];
  }

  const mergedLines = existing.order.map((k) => `${k}: ${existing.map[k]}`);
  await setMemoryValue(env, 'cycle_stamps', mergedLines.join('\n'));
  return updatedEntries;
}

export async function toggleShoppingItemById(
  env: Env,
  itemIdOrRow: number,
  done: boolean
): Promise<void> {
  const nextStatus = done ? '購入済' : '未買';
  const res = await env.DB.prepare('UPDATE shopping SET status = ? WHERE id = ?')
    .bind(nextStatus, itemIdOrRow)
    .run();

  if ((res.meta?.changes ?? 0) === 0) {
    await env.DB.prepare('UPDATE shopping SET status = ? WHERE sheet_row = ?')
      .bind(nextStatus, itemIdOrRow)
      .run();
  }
}

export async function isOpProcessed(env: Env, opId: string): Promise<boolean> {
  if (!opId) return false;
  const row = await env.DB.prepare('SELECT 1 AS found FROM processed_ops WHERE op_id = ?')
    .bind(opId)
    .first<{ found: number }>();
  return Boolean(row && row.found === 1);
}

export async function markOpProcessed(env: Env, opId: string): Promise<void> {
  if (!opId) return;
  await env.DB.prepare('INSERT OR IGNORE INTO processed_ops (op_id, created_at) VALUES (?, ?)')
    .bind(opId, Date.now())
    .run();
}
