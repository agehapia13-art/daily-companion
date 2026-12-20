/**
 * midnight-batch.ts - 深夜 03:00 JST 統合バッチ（Workers Cron 完全統合版）
 * src/Batch.js の全10ステップを D1 正本＋Sheets ミラー構成で実装
 */
import { getEventsInDateRange, getWorkModeAndBoundary } from './calendar';
import {
  buildListsSnapshot,
  getInputStockList,
  getMemory,
  getRoutines,
  getTasks,
  loadFastState,
  mutateFastState,
  setMemoryValue
} from './db';
import { buildDailyBriefingObj, generateAiDeck } from './deck-engine';
import { syncProjectFoldersIndex } from './drive-project';
import { createDailyReport, createMonthlyReport, queryMonthlyReports } from './notion';
import {
  analyzeMemoryUpdates,
  generateDailyReportMarkdown,
  generateMonthlyJournalMarkdown,
  mergeDictionarySafely,
  mergeProfileSafely
} from './report-generator';
import { MirrorEvent, drainMirrorQueue, mirrorToSheets } from './sheets-mirror';
import { Env, LogEntry, StockSnapshotItem, TaskSnapshotItem } from './types';
import { addDaysToYmd, formatJstYmd, pad2, toJstDate } from './utils';
import { fetchWeatherAndPressure } from './weather';

export interface MidnightBatchOptions {
  dryRun?: boolean;
  targetDate?: string; // YYYY-MM-DD
}

export interface MidnightBatchSummary {
  dryRun: boolean;
  todayStr: string;
  targetDateStr: string;
  windowStart: string;
  windowEnd: string;
  counts: {
    logs: number;
    completedTasks: number;
    consumedInputs: number;
    targetEvents: number;
  };
  dailyReport: {
    attempted: boolean;
    success: boolean;
    skippedReason?: string;
    pageId?: string;
    skippedDuplicate?: boolean;
  };
  monthlyReport: {
    attempted: boolean;
    success: boolean;
    monthStr?: string;
    skippedReason?: string;
    pageId?: string;
    skippedDuplicate?: boolean;
  };
  memoryUpdatedKeys: string[];
  routinesGenerated: string[];
  routinesExpired: string[];
  projectFoldersSynced: number;
  cleaned: {
    logs: number;
    tasks: number;
    routines: number;
  };
  v2Reset: {
    done: boolean;
    dayKey?: string;
    cardsCount?: number;
    lowCardsCount?: number;
  };
  errors: string[];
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

function getDefaultTaskEstimatedMins(title: string): number {
  if (/\[お出かけ\]/.test(String(title || ''))) return 90;
  return 30;
}

function normalizeTaskRemindContext(title: string, rawRemindContext: string): string {
  let ctx = String(rawRemindContext || '').trim();
  const t = String(title || '');
  const hasDaytimeDeadline = /(?:0?[4-9]|1[0-3]):[0-5]\d\s*(?:まで|締切)|午前中|正午まで/.test(t);
  if (hasDaytimeDeadline && !ctx.includes('前日') && !ctx.includes('朝')) {
    ctx = ctx ? `締切前日夜・当日朝 / ${ctx}` : '締切前日夜 または 当日朝';
  }
  return ctx;
}

/**
 * ルーティン名またはメモに含まれる期日（例: "〜11/07まで" / "2026-11-07まで"）を解析し、
 * 本日時点で期間満了しているかを判定する
 */
function isRoutineExpired(
  routine: { ruleName?: string; memo?: string },
  now: Date,
  todayStr: string
): boolean {
  const text = `${routine.ruleName || ''} ${routine.memo || ''}`;

  const ymdMatch = text.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\s*まで/);
  if (ymdMatch) {
    const expStr = `${ymdMatch[1]}-${pad2(parseInt(ymdMatch[2], 10))}-${pad2(parseInt(ymdMatch[3], 10))}`;
    return todayStr > expStr;
  }

  const mdMatch = text.match(/[〜~\-（\(]?\s*(\d{1,2})\/(\d{1,2})\s*まで/);
  if (mdMatch) {
    const jstNow = toJstDate(now);
    const expMonth = parseInt(mdMatch[1], 10);
    const expDay = parseInt(mdMatch[2], 10);
    let expYear = jstNow.getUTCFullYear();
    if (jstNow.getUTCMonth() + 1 >= 10 && expMonth <= 3) {
      expYear += 1;
    }
    const expStr = `${expYear}-${pad2(expMonth)}-${pad2(expDay)}`;
    return todayStr > expStr;
  }

  return false;
}

/**
 * D1 の指定期間（targetDateStr 03:00:00 〜 翌02:59:59 JST）のログを取得する
 */
async function getLogsInWindow(
  env: Env,
  windowStart: string,
  windowEnd: string
): Promise<LogEntry[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, timestamp_str, sender, message, image_url, ai_reply, meta_json
     FROM logs
     WHERE timestamp_str >= ? AND timestamp_str <= ?
     ORDER BY timestamp_str ASC, id ASC`
  )
    .bind(windowStart, windowEnd)
    .all<LogRow>();

  return (results || []).map((row) => ({
    id: row.id,
    timestampStr: String(row.timestamp_str || ''),
    sender: String(row.sender || 'user'),
    message: String(row.message || ''),
    imageUrl: String(row.image_url || ''),
    aiReply: String(row.ai_reply || ''),
    metaJson: String(row.meta_json || '')
  }));
}

/**
 * 深夜 03:00 JST 統合バッチメイン処理
 */
export async function runMidnightBatch(
  env: Env,
  now: Date = new Date(),
  options: MidnightBatchOptions = {}
): Promise<MidnightBatchSummary> {
  const dryRun = Boolean(options.dryRun);
  const jstNow = toJstDate(now);
  const todayStr = formatJstYmd(now);
  const targetDateStr =
    options.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(options.targetDate.trim())
      ? options.targetDate.trim()
      : addDaysToYmd(todayStr, -1);

  const nextDayStr = addDaysToYmd(targetDateStr, 1);
  const windowStart = `${targetDateStr} 03:00:00`;
  const windowEnd = `${nextDayStr} 02:59:59`;

  const summary: MidnightBatchSummary = {
    dryRun,
    todayStr,
    targetDateStr,
    windowStart,
    windowEnd,
    counts: { logs: 0, completedTasks: 0, consumedInputs: 0, targetEvents: 0 },
    dailyReport: { attempted: false, success: false },
    monthlyReport: { attempted: false, success: false },
    memoryUpdatedKeys: [],
    routinesGenerated: [],
    routinesExpired: [],
    projectFoldersSynced: 0,
    cleaned: { logs: 0, tasks: 0, routines: 0 },
    v2Reset: { done: false },
    errors: []
  };

  console.log(
    `[midnight-batch] 開始 (target=${targetDateStr}, window=${windowStart}..${windowEnd}, dryRun=${dryRun})`
  );

  // ----------------------------------------------------
  // 0. 対象日のデータ抽出
  // ----------------------------------------------------
  const [logs, allTasks, allStocks, memory, targetEvents, completedTaskIdsRes] = await Promise.all([
    getLogsInWindow(env, windowStart, windowEnd),
    getTasks(env),
    getInputStockList(env),
    getMemory(env),
    getEventsInDateRange(env, targetDateStr, targetDateStr).catch((err) => {
      console.warn('[midnight-batch] 対象日予定取得警告:', err);
      return [] as string[];
    }),
    env.DB.prepare("SELECT id FROM tasks WHERE status = '完了' AND completed_at = ?")
      .bind(targetDateStr)
      .all<{ id: string }>()
  ]);

  const completedIdSet = new Set((completedTaskIdsRes.results || []).map((r) => String(r.id)));
  const completedTasks: TaskSnapshotItem[] = allTasks.filter((t) => completedIdSet.has(t.id));
  const consumedInputs: StockSnapshotItem[] = allStocks.filter(
    (inp) => inp.status === '完' && inp.consumedAt === targetDateStr
  );

  summary.counts = {
    logs: logs.length,
    completedTasks: completedTasks.length,
    consumedInputs: consumedInputs.length,
    targetEvents: targetEvents.length
  };

  const mirrorEvents: MirrorEvent[] = [];
  let isDailyReportSuccess = false;

  // ----------------------------------------------------
  // 1. 日報生成 & Notion 投稿（データ保護付き）
  // ----------------------------------------------------
  try {
    const hasNotionDaily = Boolean(env.NOTION_API_KEY && env.NOTION_DAILY_DB_ID);
    if (!hasNotionDaily) {
      summary.dailyReport.skippedReason = 'NOTION_API_KEY or NOTION_DAILY_DB_ID not configured';
      console.warn('[midnight-batch] ' + summary.dailyReport.skippedReason + '（30日整理は保護のためスキップ）');
      isDailyReportSuccess = false;
    } else if (logs.length === 0 && completedTasks.length === 0 && consumedInputs.length === 0) {
      summary.dailyReport.skippedReason = 'no logs/tasks/inputs for target date';
      summary.dailyReport.success = true;
      isDailyReportSuccess = true;
    } else if (dryRun) {
      summary.dailyReport.skippedReason = 'dryRun';
      summary.dailyReport.success = true;
      isDailyReportSuccess = true;
    } else {
      summary.dailyReport.attempted = true;
      const dailyMarkdown = await generateDailyReportMarkdown(
        env,
        logs,
        completedTasks,
        memory,
        targetDateStr,
        consumedInputs
      );
      const reportRes = await createDailyReport(env, dailyMarkdown, targetDateStr);
      if (reportRes && reportRes.id) {
        isDailyReportSuccess = true;
        summary.dailyReport.success = true;
        summary.dailyReport.pageId = reportRes.id;
        summary.dailyReport.skippedDuplicate = reportRes.skippedDuplicate;
      }
    }
  } catch (err) {
    const msg = `日報生成・Notion投稿エラー: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[midnight-batch] ' + msg);
    summary.errors.push(msg);
    isDailyReportSuccess = false;
  }

  // ----------------------------------------------------
  // 2. 中長期メモリー自動更新
  // ----------------------------------------------------
  try {
    if (!dryRun && (logs.length > 0 || completedTasks.length > 0)) {
      const updates = await analyzeMemoryUpdates(
        env,
        logs,
        memory.cycle_stamps || '',
        memory.weekly_summary || '',
        memory.rolling_memory || '',
        memory.profile || '',
        memory.dictionary || '',
        targetDateStr,
        {
          lifestyleHabits: memory.lifestyle_habits || '',
          targetEvents,
          completedTasks
        }
      );

      const saveIfChanged = async (key: string, nextVal: string) => {
        const cleaned = String(nextVal ?? '');
        if (!cleaned || cleaned === (memory[key] || '')) return;
        await setMemoryValue(env, key, cleaned);
        memory[key] = cleaned;
        summary.memoryUpdatedKeys.push(key);
        mirrorEvents.push({ type: 'set_memory', key, value: cleaned });
      };

      await saveIfChanged('rolling_memory', updates.rolling_memory);
      await saveIfChanged('profile', mergeProfileSafely(memory.profile || '', updates.profile));
      await saveIfChanged('cycle_stamps', updates.cycle_stamps);
      await saveIfChanged('weekly_summary', updates.weekly_summary);
      await saveIfChanged('dictionary', mergeDictionarySafely(memory.dictionary || '', updates.dictionary));
    }
  } catch (err) {
    const msg = `中長期メモリー更新エラー: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[midnight-batch] ' + msg);
    summary.errors.push(msg);
  }

  // ----------------------------------------------------
  // 3. 天気・気圧フォールバック取得（未設定時のみ）
  // ----------------------------------------------------
  if (!dryRun && !memory.weather_info) {
    try {
      const weatherRes = await fetchWeatherAndPressure(env, false);
      if (weatherRes && weatherRes.weatherInfo) {
        await setMemoryValue(env, 'weather_info', weatherRes.weatherInfo);
        await setMemoryValue(env, 'pressure_alert', weatherRes.pressureAlert);
        memory.weather_info = weatherRes.weatherInfo;
        memory.pressure_alert = weatherRes.pressureAlert;
        summary.memoryUpdatedKeys.push('weather_info', 'pressure_alert');
        mirrorEvents.push(
          { type: 'set_memory', key: 'weather_info', value: weatherRes.weatherInfo },
          { type: 'set_memory', key: 'pressure_alert', value: weatherRes.pressureAlert }
        );
      }
    } catch (err) {
      const msg = `天気フォールバックエラー: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[midnight-batch] ' + msg);
      summary.errors.push(msg);
    }
  }

  // ----------------------------------------------------
  // 4. ルーティンタスク自動投入
  // ----------------------------------------------------
  let routinesSnapshotChanged = false;
  try {
    const routines = await getRoutines(env);
    const dayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const currentDayName = dayNames[jstNow.getUTCDay()];
    const currentDayOfMonth = jstNow.getUTCDate();
    const todayDateMs = Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate());

    const existingTitles = allTasks
      .filter((t) => t.status === '未完了')
      .map((t) => t.title);

    for (let i = 0; i < routines.length; i++) {
      const r = routines[i];
      if (
        r.status === '完了' ||
        r.status === '期間満了' ||
        r.type === 'expired' ||
        (r.memo && String(r.memo).includes('[期間満了'))
      ) {
        continue;
      }

      if (isRoutineExpired(r, now, todayStr)) {
        summary.routinesExpired.push(r.ruleName);
        if (!dryRun) {
          await env.DB.prepare(
            "UPDATE routines SET status = '期間満了', completed_at = ? WHERE id = ?"
          )
            .bind(todayStr, r.id)
            .run();
          routinesSnapshotChanged = true;
        }
        continue;
      }

      if (r.lastGeneratedDate === todayStr) continue;

      const isAlreadyPending = existingTitles.some(
        (title) => title.includes(r.ruleName) || r.ruleName.includes(title)
      );
      if (isAlreadyPending) continue;

      let shouldGenerate = false;
      if (r.type === 'day_of_week') {
        if (String(r.value || '').toUpperCase().includes(currentDayName)) {
          shouldGenerate = true;
        }
      } else if (r.type === 'day_of_month') {
        const days = String(r.value || '')
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => !Number.isNaN(n));
        if (days.includes(currentDayOfMonth)) {
          shouldGenerate = true;
        }
      } else if (r.type === 'interval_days') {
        const interval = parseInt(String(r.value || ''), 10);
        if (!Number.isNaN(interval) && interval > 0) {
          if (!r.lastGeneratedDate) {
            shouldGenerate = true;
          } else {
            const parts = String(r.lastGeneratedDate).split('-');
            if (parts.length === 3) {
              const lastMs = Date.UTC(
                parseInt(parts[0], 10),
                parseInt(parts[1], 10) - 1,
                parseInt(parts[2], 10)
              );
              const diffDays = Math.floor((todayDateMs - lastMs) / 86400000);
              if (diffDays >= interval) shouldGenerate = true;
            }
          }
        }
      }

      if (shouldGenerate) {
        summary.routinesGenerated.push(r.ruleName);
        if (!dryRun) {
          const compactDate = todayStr.replace(/-/g, '');
          const taskId = `R_${compactDate}_${r.id}`;
          const remindCtx = normalizeTaskRemindContext(r.ruleName, '日課・隙間時間');
          const estMins = r.estimatedMins || getDefaultTaskEstimatedMins(r.ruleName);
          await env.DB.prepare(
            `INSERT OR IGNORE INTO tasks (id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins)
             VALUES (?, ?, ?, '未完了', ?, '', ?, ?, '', ?)`
          )
            .bind(taskId, r.ruleName, todayStr, todayStr, r.memo || '定期ルーティン自動投入', remindCtx, estMins)
            .run();
          await env.DB.prepare('UPDATE routines SET last_generated_at = ? WHERE id = ?')
            .bind(todayStr, r.id)
            .run();
          existingTitles.push(r.ruleName);
          routinesSnapshotChanged = true;
        }
      }
    }
  } catch (err) {
    const msg = `ルーティン投入エラー: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[midnight-batch] ' + msg);
    summary.errors.push(msg);
  }

  // ----------------------------------------------------
  // 5. 毎月1日限定処理（前月月報生成 & Notion投稿）
  // ----------------------------------------------------
  try {
    const jstDay = jstNow.getUTCDate();
    if (jstDay === 1) {
      const prevMonthDate = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth() - 1, 1));
      const prevYear = prevMonthDate.getUTCFullYear();
      const prevMonth = prevMonthDate.getUTCMonth() + 1;
      const prevMonthStr = `${prevYear}-${pad2(prevMonth)}`;
      summary.monthlyReport.monthStr = prevMonthStr;

      if (!env.NOTION_API_KEY || !env.NOTION_DAILY_DB_ID || !env.NOTION_MONTHLY_DB_ID) {
        summary.monthlyReport.skippedReason = 'Notion monthly DB secrets not configured';
      } else if (dryRun) {
        summary.monthlyReport.skippedReason = 'dryRun';
        summary.monthlyReport.success = true;
      } else {
        summary.monthlyReport.attempted = true;
        const lastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
        const monthlyDataText = await queryMonthlyReports(
          env,
          `${prevMonthStr}-01`,
          `${prevMonthStr}-${pad2(lastDay)}`
        );
        const monthlyJournal = await generateMonthlyJournalMarkdown(
          env,
          monthlyDataText,
          prevMonthStr,
          memory.dictionary || ''
        );
        const res = await createMonthlyReport(env, monthlyJournal, prevMonthStr);
        summary.monthlyReport.success = Boolean(res && res.id);
        summary.monthlyReport.pageId = res?.id;
        summary.monthlyReport.skippedDuplicate = res?.skippedDuplicate;

        await setMemoryValue(env, 'monthly_report_ready', 'TRUE');
        memory.monthly_report_ready = 'TRUE';
        summary.memoryUpdatedKeys.push('monthly_report_ready');
        mirrorEvents.push({ type: 'set_memory', key: 'monthly_report_ready', value: 'TRUE' });
      }
    } else if (!dryRun && memory.monthly_report_ready === 'TRUE') {
      const prevFast = await loadFastState(env, now);
      if (prevFast?.dailyBriefing?.dismissed) {
        await setMemoryValue(env, 'monthly_report_ready', 'FALSE');
        memory.monthly_report_ready = 'FALSE';
        summary.memoryUpdatedKeys.push('monthly_report_ready');
        mirrorEvents.push({ type: 'set_memory', key: 'monthly_report_ready', value: 'FALSE' });
      }
    }
  } catch (err) {
    const msg = `毎月1日処理エラー: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[midnight-batch] ' + msg);
    summary.errors.push(msg);
  }

  // ----------------------------------------------------
  // 6. Google Drive プロジェクトフォルダ台帳の最新同期
  // ----------------------------------------------------
  if (!dryRun) {
    try {
      const synced = await syncProjectFoldersIndex(env);
      summary.projectFoldersSynced = synced.entries.length;
      for (const pair of synced.updatedMemoryPairs) {
        memory[pair.key] = pair.value;
        summary.memoryUpdatedKeys.push(pair.key);
        mirrorEvents.push({ type: 'set_memory', key: pair.key, value: pair.value });
      }
    } catch (err) {
      const msg = `プロジェクトフォルダ同期エラー: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[midnight-batch] ' + msg);
      summary.errors.push(msg);
    }
  }

  // ----------------------------------------------------
  // 7. ローリング整理（直近30日保持・日報成功時のみ）
  // ----------------------------------------------------
  if (isDailyReportSuccess && !dryRun) {
    try {
      const cutoffDate = addDaysToYmd(todayStr, -30);
      const cutoffTs = `${cutoffDate} 00:00:00`;
      const [logDel, taskDel, routineDel] = await Promise.all([
        env.DB.prepare('DELETE FROM logs WHERE timestamp_str < ?').bind(cutoffTs).run(),
        env.DB.prepare(
          `DELETE FROM tasks
           WHERE status IN ('完了', '破棄')
             AND ((completed_at != '' AND completed_at < ?) OR (completed_at = '' AND created_at != '' AND created_at < ?))`
        )
          .bind(cutoffDate, cutoffDate)
          .run(),
        env.DB.prepare(
          `DELETE FROM routines
           WHERE status IN ('完了', '期間満了')
             AND completed_at != '' AND completed_at < ?`
        )
          .bind(cutoffDate)
          .run()
      ]);
      summary.cleaned = {
        logs: Number(logDel.meta?.changes || 0),
        tasks: Number(taskDel.meta?.changes || 0),
        routines: Number(routineDel.meta?.changes || 0)
      };
      if (summary.cleaned.tasks > 0 || summary.cleaned.routines > 0) {
        routinesSnapshotChanged = true;
      }
    } catch (err) {
      const msg = `ローリング整理エラー: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[midnight-batch] ' + msg);
      summary.errors.push(msg);
    }
  }

  // ----------------------------------------------------
  // 8. v2 03:00 論理日リセット・朝ブリーフィング・初期 aiDeck 生成
  // ----------------------------------------------------
  if (!dryRun) {
    try {
      const [fastState, freshMemory, workBoundary, latestUncompletedTasks] = await Promise.all([
        loadFastState(env, now),
        getMemory(env),
        getWorkModeAndBoundary(env, now),
        getTasks(env, '未完了')
      ]);

      const dailyBriefing = buildDailyBriefingObj(
        freshMemory.weather_info || '',
        freshMemory.pressure_alert || 'FALSE',
        workBoundary.workMode,
        workBoundary.todayEvents,
        latestUncompletedTasks,
        todayStr,
        now,
        freshMemory.monthly_report_ready === 'TRUE'
      );

      const lists = await buildListsSnapshot(env, freshMemory, now);
      const aiDeck = await generateAiDeck(env, {
        reason: 'midnight_init',
        now,
        memory: freshMemory,
        fastState,
        workMode: workBoundary.workMode,
        todayEvents: workBoundary.todayEvents,
        boundaryInfo: workBoundary.boundaryInfo,
        tasks: lists.tasks,
        stock: lists.stock,
        todayLogsText: '',
        useFlashModel: true
      });

      const updatedState = await mutateFastState(
        env,
        (latest) => {
          latest.dailyBriefing = dailyBriefing;
          latest.aiDeck = aiDeck;
          latest.listCache = lists;
          return true;
        },
        now
      );

      summary.v2Reset = {
        done: true,
        dayKey: updatedState.dayKey,
        cardsCount: updatedState.aiDeck.cards.length,
        lowCardsCount: updatedState.aiDeck.lowCards.length
      };
      routinesSnapshotChanged = true;
    } catch (err) {
      const msg = `v2 初期化エラー: ${err instanceof Error ? err.message : String(err)}`;
      console.error('[midnight-batch] ' + msg);
      summary.errors.push(msg);
    }
  }

  // ----------------------------------------------------
  // 9. Sheets ミラーリング & 失敗キュー消化
  // ----------------------------------------------------
  if (!dryRun) {
    if (routinesSnapshotChanged) {
      mirrorEvents.push({ type: 'sync_snapshot' });
    }
    if (mirrorEvents.length > 0) {
      await mirrorToSheets(env, mirrorEvents);
    }
    await drainMirrorQueue(env);
  }

  console.log(
    `[midnight-batch] 完了 (target=${targetDateStr}, errors=${summary.errors.length}, dryRun=${dryRun})`
  );
  return summary;
}
