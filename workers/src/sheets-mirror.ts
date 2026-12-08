import { getGoogleAccessToken } from './google-auth';
import { Env, LogEntry } from './types';
import { formatJstDateTime, formatJstIso } from './utils';

export type MirrorEvent =
  | { type: 'append_log'; entry: LogEntry }
  | { type: 'delete_log'; timestampStr: string; message: string }
  | { type: 'sync_snapshot' }
  | { type: 'set_memory'; key: string; value: string };

export interface MirrorToSheetsOptions {
  rethrowOnError?: boolean;
}

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

const TASK_HEADERS = [
  'タスクID',
  'タスク名',
  '期限',
  'ステータス(未完了/完了/破棄)',
  '登録日',
  '完了日',
  'メモ',
  'リマインド目安',
  '関連URL',
  '見込み所要時間(分)'
];
const SHOPPING_HEADERS = ['品名', 'カテゴリ', 'ステータス(未買/購入済)', '登録日'];
const INPUT_STOCK_HEADERS = ['種別', 'タイトル', 'メモ', 'ステータス(未/完)', '消化日', '見込み所要時間(分)'];

async function sheetsFetch(
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<any> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers || {})
    }
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sheets API error (${res.status}): ${errText}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

function formatLogRowForSheet(entry: LogEntry): (string | number)[] {
  const ts = entry.timestampStr || formatJstDateTime();
  const sender = entry.sender || 'user';
  const message = entry.message || '';
  const imageUrl = entry.imageUrl || '';
  const aiReply = entry.aiReply || '';

  let meta: Record<string, any> | null = null;
  if (entry.metaJson) {
    try {
      meta = JSON.parse(entry.metaJson);
    } catch {
      meta = null;
    }
  }

  if (meta && (meta.isTwoModel || meta.newTotalTokens !== undefined)) {
    return [
      ts,
      sender,
      message,
      imageUrl,
      aiReply,
      meta.litePromptTokens ?? '',
      meta.liteCandidatesTokens ?? '',
      meta.liteCachedTokens ?? '',
      meta.flashPromptTokens ?? '',
      meta.flashCandidatesTokens ?? '',
      meta.flashCachedTokens ?? '',
      meta.newTotalTokens ?? '',
      meta.phaseAndTags || meta.phaseTag || '',
      meta.oldAiReply || '',
      meta.oldTotalTokens ?? '',
      meta.tokenReductionDiff ?? ''
    ];
  }

  if (meta && (meta.promptTokenCount !== undefined || meta.totalTokenCount !== undefined)) {
    return [
      ts,
      sender,
      message,
      imageUrl,
      aiReply,
      '',
      '',
      '',
      meta.promptTokenCount ?? 0,
      meta.candidatesTokenCount ?? 0,
      meta.cachedContentTokenCount ?? 0,
      '',
      '[OLD単独モード]',
      '',
      meta.totalTokenCount ?? 0,
      ''
    ];
  }

  return [ts, sender, message, imageUrl, aiReply, '', '', '', '', '', '', '', '', '', '', ''];
}

async function appendLogToSheet(
  accessToken: string,
  spreadsheetId: string,
  entry: LogEntry
): Promise<void> {
  const range = encodeURIComponent('logs!A:P');
  const url = `${SHEETS_API_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
  await sheetsFetch(accessToken, url, {
    method: 'POST',
    body: JSON.stringify({
      values: [formatLogRowForSheet(entry)]
    })
  });
}

async function deleteLogFromSheet(
  accessToken: string,
  spreadsheetId: string,
  timestampStr: string,
  message: string
): Promise<void> {
  const tsTarget = String(timestampStr || '').trim();
  const msgTarget = String(message || '').trim();
  if (!tsTarget) return;

  const metaUrl = `${SHEETS_API_BASE}/${spreadsheetId}?fields=${encodeURIComponent('sheets(properties(sheetId,title))')}`;
  const metaData = await sheetsFetch(accessToken, metaUrl, { method: 'GET' });
  const sheetsList: any[] = Array.isArray(metaData.sheets) ? metaData.sheets : [];
  const logsSheet = sheetsList.find((s) => s?.properties?.title === 'logs');
  const sheetId = logsSheet?.properties?.sheetId;
  if (sheetId === undefined || sheetId === null) return;

  const valuesUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values/${encodeURIComponent('logs!A:C')}`;
  const valuesData = await sheetsFetch(accessToken, valuesUrl, { method: 'GET' });
  const rows: string[][] = Array.isArray(valuesData.values) ? valuesData.values : [];

  let targetRowIndex = -1;
  const prefix = msgTarget ? msgTarget.slice(0, 30) : '';
  for (let i = rows.length - 1; i >= 1; i--) {
    const rowTs = String(rows[i]?.[0] || '').trim();
    if (rowTs !== tsTarget) continue;
    const rowMsg = String(rows[i]?.[2] || '').trim();
    if (!msgTarget || rowMsg === msgTarget || (prefix && rowMsg.startsWith(prefix))) {
      targetRowIndex = i;
      break;
    }
  }

  if (targetRowIndex < 1) return;

  const batchUrl = `${SHEETS_API_BASE}/${spreadsheetId}:batchUpdate`;
  await sheetsFetch(accessToken, batchUrl, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: targetRowIndex,
              endIndex: targetRowIndex + 1
            }
          }
        }
      ]
    })
  });
}

async function upsertMemoryKeysToSheet(
  accessToken: string,
  spreadsheetId: string,
  pairs: Array<{ key: string; value: string }>
): Promise<void> {
  if (pairs.length === 0) return;

  const getUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values/${encodeURIComponent('memory!A:B')}`;
  const data = await sheetsFetch(accessToken, getUrl, { method: 'GET' });
  const rows: string[][] = Array.isArray(data.values) ? data.values : [];

  const keyRowMap = new Map<string, number>();
  for (let i = 1; i < rows.length; i++) {
    const k = String(rows[i]?.[0] || '').trim();
    if (k && !keyRowMap.has(k)) {
      keyRowMap.set(k, i + 1); // 1-indexed sheet row
    }
  }

  const updateData: Array<{ range: string; values: string[][] }> = [];
  const appendRows: string[][] = [];

  for (const { key, value } of pairs) {
    const existingRow = keyRowMap.get(key);
    if (existingRow) {
      updateData.push({
        range: `memory!B${existingRow}`,
        values: [[String(value ?? '')]]
      });
    } else {
      appendRows.push([key, String(value ?? '')]);
      keyRowMap.set(key, rows.length + appendRows.length);
    }
  }

  if (updateData.length > 0) {
    const batchUpdateUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values:batchUpdate`;
    await sheetsFetch(accessToken, batchUpdateUrl, {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: updateData
      })
    });
  }

  if (appendRows.length > 0) {
    const appendUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values/${encodeURIComponent('memory!A:B')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
    await sheetsFetch(accessToken, appendUrl, {
      method: 'POST',
      body: JSON.stringify({ values: appendRows })
    });
  }
}

async function syncSnapshotToSheets(
  env: Env,
  accessToken: string,
  spreadsheetId: string,
  pendingMemoryPairs: Array<{ key: string; value: string }>
): Promise<void> {
  const [tasksRes, shoppingRes, stockRes, routinesRes, fastStateRow] = await Promise.all([
    env.DB.prepare(
      'SELECT id, title, due_date, status, created_at, completed_at, memo, remind_context, doc_url, estimated_mins FROM tasks ORDER BY rowid ASC'
    ).all<any>(),
    env.DB.prepare(
      'SELECT item, category, status, created_at FROM shopping ORDER BY id ASC'
    ).all<any>(),
    env.DB.prepare(
      'SELECT type, title, memo, status, consumed_at, estimated_mins FROM input_stock ORDER BY id ASC'
    ).all<any>(),
    env.DB.prepare(
      'SELECT title, type, value, last_generated_at, memo, status, completed_at FROM routines ORDER BY id ASC'
    ).all<any>(),
    env.DB.prepare('SELECT json_data FROM fast_state WHERE id = 1').first<{ json_data: string }>()
  ]);

  const taskValues: (string | number)[][] = [
    TASK_HEADERS,
    ...tasksRes.results.map((r) => [
      r.id || '',
      r.title || '',
      r.due_date || '',
      r.status || '未完了',
      r.created_at || '',
      r.completed_at || '',
      r.memo || '',
      r.remind_context || '',
      r.doc_url || '',
      r.estimated_mins ?? 30
    ])
  ];

  const shoppingValues: (string | number)[][] = [
    SHOPPING_HEADERS,
    ...shoppingRes.results.map((r) => [
      r.item || '',
      r.category || '日用品',
      r.status || '未買',
      r.created_at || ''
    ])
  ];

  const stockValues: (string | number)[][] = [
    INPUT_STOCK_HEADERS,
    ...stockRes.results.map((r) => [
      r.type || '映画',
      r.title || '',
      r.memo || '',
      r.status || '未',
      r.consumed_at || '',
      r.estimated_mins ?? 30
    ])
  ];

  const routineValues: (string | number)[][] = [
    ['ルール名', 'タイプ', '設定値', '最終生成日', 'メモ', 'ステータス', '完了日'],
    ...routinesRes.results.map((r) => [
      r.title || '',
      r.type || 'day_of_week',
      r.value || '',
      r.last_generated_at || '',
      r.memo || '',
      r.status || '有効',
      r.completed_at || ''
    ])
  ];

  // 既存行ズレ防止のため、対象範囲をクリアしてから一括書き込み
  const clearUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values:batchClear`;
  await sheetsFetch(accessToken, clearUrl, {
    method: 'POST',
    body: JSON.stringify({
      ranges: ['tasks!A:J', 'shopping!A:D', 'input_stock!A:F', 'routines!A:G']
    })
  });

  const batchUpdateUrl = `${SHEETS_API_BASE}/${spreadsheetId}/values:batchUpdate`;
  await sheetsFetch(accessToken, batchUpdateUrl, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: [
        { range: 'tasks!A1', values: taskValues },
        { range: 'shopping!A1', values: shoppingValues },
        { range: 'input_stock!A1', values: stockValues },
        { range: 'routines!A1', values: routineValues }
      ]
    })
  });

  if (fastStateRow && fastStateRow.json_data) {
    pendingMemoryPairs.push({ key: 'V2_FAST_STATE', value: fastStateRow.json_data });
  }
}

async function enqueueMirrorFailure(
  env: Env,
  event: MirrorEvent,
  errorMsg: string
): Promise<void> {
  try {
    if (event.type === 'sync_snapshot') {
      const existing = await env.DB.prepare(
        "SELECT id FROM mirror_queue WHERE action_type = 'sync_snapshot' AND retry_count < 5 ORDER BY id DESC LIMIT 1"
      ).first<{ id: number }>();
      if (existing) {
        await env.DB.prepare('UPDATE mirror_queue SET last_error = ?, created_at = ? WHERE id = ?')
          .bind(errorMsg.slice(0, 1000), formatJstIso(), existing.id)
          .run();
        return;
      }
    }
    await env.DB.prepare(
      `INSERT INTO mirror_queue (action_type, payload_json, retry_count, last_error, created_at)
       VALUES (?, ?, 0, ?, ?)`
    )
      .bind(event.type, JSON.stringify(event), errorMsg.slice(0, 1000), formatJstIso())
      .run();
  } catch (qErr) {
    console.error('[sheets-mirror] Failed to enqueue mirror failure:', qErr);
  }
}

export async function drainMirrorQueue(env: Env): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT id, action_type, payload_json, retry_count FROM mirror_queue WHERE retry_count < 5 ORDER BY id ASC LIMIT 50`
  ).all<{ id: number; action_type: string; payload_json: string; retry_count: number }>();

  if (!results || results.length === 0) return 0;

  const nonSnapshotRows: typeof results = [];
  const snapshotRows: typeof results = [];
  for (const row of results) {
    if (row.action_type === 'sync_snapshot') {
      snapshotRows.push(row);
    } else {
      nonSnapshotRows.push(row);
    }
  }

  // べき等な sync_snapshot は最新1件のみ残し、古い重複行を事前整理する
  if (snapshotRows.length > 1) {
    const staleIds = snapshotRows.slice(0, -1).map((r) => r.id);
    const placeholders = staleIds.map(() => '?').join(',');
    await env.DB.prepare(`DELETE FROM mirror_queue WHERE id IN (${placeholders})`)
      .bind(...staleIds)
      .run();
  }

  // Workers 1 invocation あたりの subrequest 上限(50)を超えないよう安全な件数に制限する
  const targets = nonSnapshotRows.slice(0, 6);
  if (snapshotRows.length > 0) {
    targets.push(snapshotRows[snapshotRows.length - 1]);
  }

  let processed = 0;
  for (const row of targets) {
    try {
      const event = JSON.parse(row.payload_json) as MirrorEvent;
      await mirrorToSheets(env, [event], { rethrowOnError: true });
      await env.DB.prepare('DELETE FROM mirror_queue WHERE id = ?').bind(row.id).run();
      processed += 1;
    } catch (err) {
      const nextRetry = (row.retry_count || 0) + 1;
      const msg = err instanceof Error ? err.message : String(err);
      if (nextRetry >= 5) {
        console.warn(`[sheets-mirror] mirror_queue id=${row.id} 破棄（上限到達）: ${msg}`);
        await env.DB.prepare('DELETE FROM mirror_queue WHERE id = ?').bind(row.id).run();
      } else {
        await env.DB.prepare('UPDATE mirror_queue SET retry_count = ?, last_error = ? WHERE id = ?')
          .bind(nextRetry, msg.slice(0, 1000), row.id)
          .run();
      }
    }
  }
  return processed;
}

export async function mirrorToSheets(
  env: Env,
  events: MirrorEvent[],
  options: MirrorToSheetsOptions = {}
): Promise<void> {
  if (!events || events.length === 0 || !env.SPREADSHEET_ID) return;

  try {
    // 安全ガード: 初回シート取り込み（D1_INITIALIZED = TRUE）が完了するまではシートを上書きしない
    const initRow = await env.DB.prepare("SELECT value FROM memory WHERE key = 'D1_INITIALIZED'").first<{
      value?: string;
    }>();
    if (!initRow || initRow.value !== 'TRUE') {
      return;
    }

    const accessToken = await getGoogleAccessToken(env);
    const spreadsheetId = env.SPREADSHEET_ID;

    const memoryPairs: Array<{ key: string; value: string }> = [];
    let hasSyncSnapshot = false;

    for (const ev of events) {
      if (ev.type === 'append_log') {
        await appendLogToSheet(accessToken, spreadsheetId, ev.entry);
      } else if (ev.type === 'delete_log') {
        await deleteLogFromSheet(accessToken, spreadsheetId, ev.timestampStr, ev.message);
      } else if (ev.type === 'sync_snapshot') {
        hasSyncSnapshot = true;
      } else if (ev.type === 'set_memory') {
        memoryPairs.push({ key: ev.key, value: ev.value });
      }
    }

    if (hasSyncSnapshot) {
      await syncSnapshotToSheets(env, accessToken, spreadsheetId, memoryPairs);
    }

    memoryPairs.push({ key: 'D1_LAST_MIRRORED_AT', value: formatJstDateTime() });
    await upsertMemoryKeysToSheet(accessToken, spreadsheetId, memoryPairs);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[sheets-mirror] mirrorToSheets error:', msg);
    if (options.rethrowOnError) {
      throw err;
    }
    for (const ev of events) {
      await enqueueMirrorFailure(env, ev, msg);
    }
  }
}
