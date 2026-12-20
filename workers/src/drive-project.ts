import { getGoogleAccessToken } from './google-auth';
import { Env, MemoryMap } from './types';
import { formatJstDateTime, pad2, toJstDate } from './utils';

const DRIVE_FILES_ENDPOINT = 'https://www.googleapis.com/drive/v3/files';
const DOCS_ENDPOINT = 'https://docs.googleapis.com/v1/documents';

export const MEMORY_KEY_PROJECT_ROOT_IDS = 'project_root_ids';
export const MEMORY_KEY_PROJECT_FOLDERS = 'project_folders';
const PROJECT_ARCHIVE_FOLDER_NAME = '_completed';

export interface ProjectCategoryEntry {
  prefix: string;
  folderName: string;
}

export const PROJECT_ROOT_CATEGORIES: ProjectCategoryEntry[] = [
  { prefix: '仕事', folderName: '01_仕事' },
  { prefix: '制作・創作', folderName: '02_制作・創作' },
  { prefix: '家事・環境', folderName: '03_家事・環境' },
  { prefix: '実務・手続', folderName: '04_実務・手続' },
  { prefix: '趣味・文化', folderName: '05_趣味・文化' },
  { prefix: '身体・ケア', folderName: '06_身体・ケア' },
  { prefix: 'お出かけ', folderName: '07_お出かけ' }
];

export interface ProjectFolderEntry {
  categoryFolderName: string;
  projectName: string;
  folderId: string;
  docId: string;
}

function isArchiveProjectFolderName(folderName: string): boolean {
  const normalized = String(folderName || '').trim().toLowerCase();
  return normalized === PROJECT_ARCHIVE_FOLDER_NAME || normalized === 'completed';
}

export function findProjectCategoryEntry(rawCategory: string): ProjectCategoryEntry | null {
  const cleaned = String(rawCategory || '').replace(/[\[\]\s]/g, '').trim();
  if (!cleaned) return null;

  for (const c of PROJECT_ROOT_CATEGORIES) {
    if (c.folderName === cleaned || c.prefix === cleaned) return c;
  }
  for (const c of PROJECT_ROOT_CATEGORIES) {
    if (cleaned.includes(c.prefix) || (c.prefix.includes(cleaned) && cleaned.length >= 2)) {
      return c;
    }
  }
  return null;
}

export function resolveProjectRootCategory(rawCategory: string): ProjectCategoryEntry {
  return findProjectCategoryEntry(rawCategory) || PROJECT_ROOT_CATEGORIES[3];
}

function formatYymm(now: Date = new Date()): string {
  const d = toJstDate(now);
  return `${String(d.getUTCFullYear()).slice(-2)}${pad2(d.getUTCMonth() + 1)}`;
}

function normalizeProjectFolderName(rawName: string): string {
  const name = String(rawName || '').trim().replace(/[\/\\:*?"<>|]/g, '_');
  const yymm = formatYymm();
  if (!name) return `${yymm}_新規プロジェクト`;
  if (/^\d{4}_/.test(name)) return name;
  return `${yymm}_${name}`;
}

export function parseDriveResourceUrl(url: string): { type: 'doc' | 'folder' | 'unknown'; id: string } {
  const u = String(url || '').trim();
  if (!u) return { type: 'unknown', id: '' };

  const docMatch = u.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (docMatch) return { type: 'doc', id: docMatch[1] };

  const folderMatch = u.match(
    /drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/|open\?id=)([a-zA-Z0-9_-]+)/
  );
  if (folderMatch) return { type: 'folder', id: folderMatch[1] };

  return { type: 'unknown', id: '' };
}

export function parseProjectFoldersIndex(rawText: string): ProjectFolderEntry[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const entries: ProjectFolderEntry[] = [];

  for (const line of lines) {
    const m = line.match(/^\[([^\]]+)\]\s*([^|]+)(.*)$/);
    if (!m) continue;

    const categoryFolderName = m[1].trim();
    const projectName = m[2].trim();
    const rest = m[3] || '';

    const folderMatch = rest.match(/folder:([a-zA-Z0-9_-]+)/);
    const docMatch = rest.match(/doc:([a-zA-Z0-9_-]+)/);

    entries.push({
      categoryFolderName,
      projectName,
      folderId: folderMatch ? folderMatch[1] : '',
      docId: docMatch ? docMatch[1] : ''
    });
  }
  return entries;
}

export function serializeProjectFoldersIndex(entries: ProjectFolderEntry[]): string {
  if (!entries || !Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .map((e) => {
      let line = `[${e.categoryFolderName}] ${e.projectName} | folder:${e.folderId}`;
      if (e.docId) line += ` | doc:${e.docId}`;
      return line;
    })
    .join('\n');
}

export function findProjectEntry(entries: ProjectFolderEntry[], query: string): ProjectFolderEntry | null {
  if (!entries || entries.length === 0 || !query) return null;
  const q = String(query).trim();
  const qNoDate = q.replace(/^\d{4}_/, '').trim();
  if (
    !qNoDate ||
    qNoDate.toLowerCase() === 'outputs' ||
    /^(仕事|制作・創作|家事・環境|実務・手続|趣味・文化|身体・ケア|お出かけ)$/.test(qNoDate)
  ) {
    return null;
  }

  const candidates = entries.filter(
    (e) => e && e.projectName && e.projectName.toLowerCase() !== 'outputs' && !isArchiveProjectFolderName(e.projectName)
  );

  for (const c of candidates) {
    if (c.projectName === q) return c;
  }
  for (const c of candidates) {
    const pNoDate = c.projectName.replace(/^\d{4}_/, '').trim();
    if (pNoDate === qNoDate) return c;
  }

  let best: ProjectFolderEntry | null = null;
  let bestScore = 0;
  for (const c of candidates) {
    const pName = c.projectName;
    const pNoDate = pName.replace(/^\d{4}_/, '').trim();
    if (pName.includes(q) || q.includes(pName) || pNoDate.includes(qNoDate) || qNoDate.includes(pNoDate)) {
      const score = Math.min(qNoDate.length, pNoDate.length);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  return best;
}

export function getProjectEntryResourceUrl(entry: ProjectFolderEntry | null | undefined): string {
  if (!entry) return '';
  if (entry.docId) return `https://docs.google.com/document/d/${entry.docId}/edit`;
  if (entry.folderId) return `https://drive.google.com/drive/folders/${entry.folderId}`;
  return '';
}

async function googleApiFetch<T>(token: string, url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {})
    }
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google API failed (${res.status}): ${errText.slice(0, 400)}`);
  }
  return (await res.json()) as T;
}

async function isDriveFolderActive(token: string, folderId: string): Promise<boolean> {
  if (!folderId) return false;
  try {
    const data = await googleApiFetch<{ id?: string; trashed?: boolean }>(
      token,
      `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(folderId)}?fields=id,trashed`
    );
    return Boolean(data && data.id && !data.trashed);
  } catch {
    return false;
  }
}

async function findDriveFolderByName(token: string, parentId: string, name: string): Promise<string> {
  const escaped = String(name).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const q = `'${parentId}' in parents and name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `${DRIVE_FILES_ENDPOINT}?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`;
  const data = await googleApiFetch<{ files?: Array<{ id?: string }> }>(token, url);
  const first = data.files && data.files[0];
  return first && first.id ? first.id : '';
}

async function createDriveFolder(token: string, parentId: string, name: string): Promise<string> {
  const data = await googleApiFetch<{ id?: string }>(token, `${DRIVE_FILES_ENDPOINT}?fields=id`, {
    method: 'POST',
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId]
    })
  });
  if (!data.id) throw new Error(`Drive folder creation returned no id: ${name}`);
  return data.id;
}

async function getOrCreateRootCategoryFolderId(
  token: string,
  folderName: string,
  rootIdsMap: Record<string, string>
): Promise<{ folderId: string; updated: boolean }> {
  const cachedId = rootIdsMap[folderName];
  if (cachedId && (await isDriveFolderActive(token, cachedId))) {
    return { folderId: cachedId, updated: false };
  }

  let foundId = await findDriveFolderByName(token, 'root', folderName);
  if (!foundId) {
    foundId = await createDriveFolder(token, 'root', folderName);
  }
  rootIdsMap[folderName] = foundId;
  return { folderId: foundId, updated: true };
}

async function createGoogleDocInFolder(
  token: string,
  folderId: string,
  docTitle: string,
  initialContent?: string
): Promise<{ docId: string; docUrl: string }> {
  const created = await googleApiFetch<{ id?: string }>(token, `${DRIVE_FILES_ENDPOINT}?fields=id`, {
    method: 'POST',
    body: JSON.stringify({
      name: docTitle,
      mimeType: 'application/vnd.google-apps.document',
      parents: [folderId]
    })
  });
  if (!created.id) {
    throw new Error(`Google Doc creation returned no id: ${docTitle}`);
  }
  const docId = created.id;

  const nowStr = formatJstDateTime().slice(0, 16);
  const segments: Array<{ text: string; isHeading?: boolean; isBullet?: boolean }> = [
    { text: `${docTitle}\n`, isHeading: true },
    { text: `作成日時: ${nowStr}\n` },
    { text: '────────────────────\n' }
  ];

  if (initialContent && String(initialContent).trim() !== '') {
    const lines = String(initialContent).trim().split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^[-・*]\s*/.test(line)) {
        segments.push({ text: `${line.replace(/^[-・*]\s*/, '')}\n`, isBullet: true });
      } else {
        segments.push({ text: `${line}\n` });
      }
    }
  }

  const fullText = segments.map((s) => s.text).join('');
  const requests: any[] = [
    {
      insertText: {
        location: { index: 1 },
        text: fullText
      }
    }
  ];

  let cursor = 1;
  for (const seg of segments) {
    const startIndex = cursor;
    const endIndex = cursor + seg.text.length;
    if (seg.isHeading) {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex, endIndex },
          paragraphStyle: { namedStyleType: 'HEADING_1' },
          fields: 'namedStyleType'
        }
      });
    } else if (seg.isBullet) {
      requests.push({
        createParagraphBullets: {
          range: { startIndex, endIndex },
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE'
        }
      });
    }
    cursor = endIndex;
  }

  await googleApiFetch(token, `${DOCS_ENDPOINT}/${encodeURIComponent(docId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ requests })
  });

  return {
    docId,
    docUrl: `https://docs.google.com/document/d/${docId}/edit`
  };
}

async function appendTextToGoogleDoc(
  token: string,
  docId: string,
  content: string
): Promise<{ docTitle: string; docUrl: string }> {
  const doc = await googleApiFetch<{
    title?: string;
    body?: { content?: Array<{ endIndex?: number }> };
  }>(token, `${DOCS_ENDPOINT}/${encodeURIComponent(docId)}?fields=title,body.content`);

  const docTitle = doc.title || '関連資料';
  const bodyElements = doc.body?.content || [];
  const lastEnd = bodyElements.length > 0 ? bodyElements[bodyElements.length - 1].endIndex || 1 : 1;
  const insertAt = Math.max(1, lastEnd - 1);

  const nowStamp = formatJstDateTime().slice(0, 16).replace(/-/g, '/');
  const lines = String(content || '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return {
      docTitle,
      docUrl: `https://docs.google.com/document/d/${docId}/edit`
    };
  }

  const bulletText = lines
    .map((l) => `[${nowStamp}] ${l.replace(/^[-・*]\s*/, '')}\n`)
    .join('');

  const prefixNewline = insertAt > 1 ? '\n' : '';
  const textToInsert = prefixNewline + bulletText;
  const bulletStart = insertAt + prefixNewline.length;
  const bulletEnd = bulletStart + bulletText.length;

  await googleApiFetch(token, `${DOCS_ENDPOINT}/${encodeURIComponent(docId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          insertText: {
            location: { index: insertAt },
            text: textToInsert
          }
        },
        {
          createParagraphBullets: {
            range: { startIndex: bulletStart, endIndex: bulletEnd },
            bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE'
          }
        }
      ]
    })
  });

  return {
    docTitle,
    docUrl: `https://docs.google.com/document/d/${docId}/edit`
  };
}

async function linkResourceUrlToTask(
  env: Env,
  taskId: string | undefined,
  taskTitle: string | undefined,
  resourceUrl: string
): Promise<string> {
  if (!resourceUrl || (!taskId && !taskTitle)) return '';

  const { results } = await env.DB.prepare(
    `SELECT id, title FROM tasks WHERE status = '未完了' ORDER BY rowid ASC`
  ).all<{ id: string; title: string }>();

  for (const t of results) {
    const matchId = Boolean(taskId && t.id === taskId);
    const matchTitle = Boolean(
      taskTitle && (t.title.includes(taskTitle) || taskTitle.includes(t.title))
    );
    if (matchId || matchTitle) {
      await env.DB.prepare('UPDATE tasks SET doc_url = ? WHERE id = ?')
        .bind(resourceUrl, t.id)
        .run();
      return t.title;
    }
  }
  return '';
}

export interface ProjectActionResult {
  notices: string[];
  createdUrlMap: Record<string, string>;
  updatedMemoryPairs: Array<{ key: string; value: string }>;
  dbMutated: boolean;
}

export async function applyProjectActions(
  env: Env,
  actions: any[],
  memory: MemoryMap
): Promise<ProjectActionResult> {
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    return { notices: [], createdUrlMap: {}, updatedMemoryPairs: [], dbMutated: false };
  }

  const token = await getGoogleAccessToken(env);
  const notices: string[] = [];
  const createdUrlMap: Record<string, string> = {};
  const entries = parseProjectFoldersIndex(memory[MEMORY_KEY_PROJECT_FOLDERS] || '');
  let rootIdsMap: Record<string, string> = {};
  try {
    rootIdsMap = memory[MEMORY_KEY_PROJECT_ROOT_IDS]
      ? (JSON.parse(memory[MEMORY_KEY_PROJECT_ROOT_IDS]) as Record<string, string>)
      : {};
  } catch {
    rootIdsMap = {};
  }

  let indexDirty = false;
  let rootCacheDirty = false;
  let dbMutated = false;

  for (const act of actions) {
    if (!act || !act.action) continue;

    if (act.action === 'create_project') {
      const catInfo = resolveProjectRootCategory(String(act.category || ''));
      const rootRes = await getOrCreateRootCategoryFolderId(token, catInfo.folderName, rootIdsMap);
      if (rootRes.updated) rootCacheDirty = true;

      const projFolderName = normalizeProjectFolderName(
        String(act.project_name || act.doc_title || '新規プロジェクト')
      );
      let folderId = await findDriveFolderByName(token, rootRes.folderId, projFolderName);
      if (!folderId) {
        folderId = await createDriveFolder(token, rootRes.folderId, projFolderName);
      }

      const folderUrl = `https://drive.google.com/drive/folders/${folderId}`;
      let docId = '';
      let docUrl = '';

      if (act.create_doc !== false) {
        const docTitle = String(act.doc_title || projFolderName.replace(/^\d{4}_/, '')).trim();
        const docRes = await createGoogleDocInFolder(
          token,
          folderId,
          docTitle,
          act.initial_content ? String(act.initial_content) : ''
        );
        docId = docRes.docId;
        docUrl = docRes.docUrl;
      }

      const existingEntry = findProjectEntry(entries, projFolderName);
      if (existingEntry) {
        existingEntry.categoryFolderName = catInfo.folderName;
        existingEntry.folderId = folderId;
        if (docId) existingEntry.docId = docId;
      } else {
        entries.unshift({
          categoryFolderName: catInfo.folderName,
          projectName: projFolderName,
          folderId,
          docId
        });
      }
      indexDirty = true;

      const primaryUrl = docUrl || folderUrl;
      createdUrlMap[projFolderName] = primaryUrl;
      if (act.project_name) createdUrlMap[String(act.project_name).trim()] = primaryUrl;

      notices.push(`📁 フォルダ作成: [${catInfo.folderName}] ${projFolderName}`);
      if (docUrl) {
        notices.push(
          `📄 資料作成: ${String(act.doc_title || projFolderName.replace(/^\d{4}_/, '')).trim()} (${docUrl})`
        );
      }

      if (act.task_id || act.target_task_title) {
        const linkedTitle = await linkResourceUrlToTask(
          env,
          act.task_id ? String(act.task_id) : undefined,
          act.target_task_title ? String(act.target_task_title) : undefined,
          primaryUrl
        );
        if (linkedTitle) {
          dbMutated = true;
          notices.push(`🔗 タスク紐付: ${linkedTitle}`);
        }
      }
    } else if (act.action === 'add_doc') {
      let entry = findProjectEntry(entries, String(act.project_name || ''));
      if (!entry && (act.task_id || act.target_task_title)) {
        const { results } = await env.DB.prepare(
          `SELECT id, title, doc_url FROM tasks WHERE status = '未完了' ORDER BY rowid ASC`
        ).all<{ id: string; title: string; doc_url: string }>();
        const t = results.find(
          (tk) =>
            (act.task_id && tk.id === act.task_id) ||
            (act.target_task_title && tk.title.includes(String(act.target_task_title)))
        );
        if (t && t.doc_url) {
          const parsed = parseDriveResourceUrl(t.doc_url);
          if (parsed.type === 'folder') {
            entry = entries.find((e) => e.folderId === parsed.id) || {
              folderId: parsed.id,
              projectName: t.title,
              categoryFolderName: '',
              docId: ''
            };
          } else if (parsed.type === 'doc') {
            entry = entries.find((e) => e.docId === parsed.id) || null;
          }
        }
      }

      if (entry && entry.folderId) {
        const docTitle = String(act.doc_title || 'メモ').trim();
        const docRes = await createGoogleDocInFolder(
          token,
          entry.folderId,
          docTitle,
          act.initial_content ? String(act.initial_content) : ''
        );
        entry.docId = docRes.docId;
        indexDirty = true;

        createdUrlMap[entry.projectName] = docRes.docUrl;
        notices.push(`📄 資料追加 (${entry.projectName}): ${docTitle} (${docRes.docUrl})`);

        if (act.task_id || act.target_task_title) {
          const linkedTitle = await linkResourceUrlToTask(
            env,
            act.task_id ? String(act.task_id) : undefined,
            act.target_task_title ? String(act.target_task_title) : undefined,
            docRes.docUrl
          );
          if (linkedTitle) {
            dbMutated = true;
            notices.push(`🔗 タスク紐付: ${linkedTitle}`);
          }
        }
      }
    } else if (act.action === 'append_doc' && act.content) {
      let targetDocId = '';
      let fallbackEntry: ProjectFolderEntry | null = null;

      if (act.task_id || act.target_task_title) {
        const { results } = await env.DB.prepare(
          `SELECT id, title, doc_url FROM tasks WHERE status = '未完了' ORDER BY rowid ASC`
        ).all<{ id: string; title: string; doc_url: string }>();
        const t = results.find(
          (tk) =>
            (act.task_id && tk.id === act.task_id) ||
            (act.target_task_title && tk.title.includes(String(act.target_task_title)))
        );
        if (t && t.doc_url) {
          const parsed = parseDriveResourceUrl(t.doc_url);
          if (parsed.type === 'doc') {
            targetDocId = parsed.id;
          } else if (parsed.type === 'folder') {
            fallbackEntry = entries.find((e) => e.folderId === parsed.id) || null;
          }
        }
      }

      if (!targetDocId && act.project_name) {
        const entry = findProjectEntry(entries, String(act.project_name));
        if (entry) {
          if (entry.docId) targetDocId = entry.docId;
          else fallbackEntry = entry;
        }
      }

      if (!targetDocId && fallbackEntry && fallbackEntry.folderId) {
        const docTitle = fallbackEntry.projectName.replace(/^\d{4}_/, '');
        const docRes = await createGoogleDocInFolder(
          token,
          fallbackEntry.folderId,
          docTitle,
          String(act.content)
        );
        fallbackEntry.docId = docRes.docId;
        indexDirty = true;
        notices.push(`📄 資料作成＆追記 (${docTitle}): ${docRes.docUrl}`);
        if (act.task_id || act.target_task_title) {
          const linkedTitle = await linkResourceUrlToTask(
            env,
            act.task_id ? String(act.task_id) : undefined,
            act.target_task_title ? String(act.target_task_title) : undefined,
            docRes.docUrl
          );
          if (linkedTitle) dbMutated = true;
        }
        continue;
      }

      if (targetDocId) {
        const appRes = await appendTextToGoogleDoc(token, targetDocId, String(act.content));
        notices.push(
          `📄 資料追記 (${appRes.docTitle}): ${String(act.content).trim().substring(0, 40)}`
        );
      }
    }
  }

  const updatedMemoryPairs: Array<{ key: string; value: string }> = [];
  const nowIso = new Date().toISOString();

  if (rootCacheDirty) {
    const val = JSON.stringify(rootIdsMap);
    await env.DB.prepare(
      `INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(MEMORY_KEY_PROJECT_ROOT_IDS, val, nowIso)
      .run();
    updatedMemoryPairs.push({ key: MEMORY_KEY_PROJECT_ROOT_IDS, value: val });
  }

  if (indexDirty) {
    const val = serializeProjectFoldersIndex(entries);
    await env.DB.prepare(
      `INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(MEMORY_KEY_PROJECT_FOLDERS, val, nowIso)
      .run();
    updatedMemoryPairs.push({ key: MEMORY_KEY_PROJECT_FOLDERS, value: val });
  }

  return { notices, createdUrlMap, updatedMemoryPairs, dbMutated };
}

/**
 * 7大親フォルダ直下（進行中プロジェクト階層のみ）をスキャンし、
 * D1 の memory.project_root_ids / memory.project_folders を最新同期する。
 */
export async function syncProjectFoldersIndex(
  env: Env
): Promise<{ entries: ProjectFolderEntry[]; updatedMemoryPairs: Array<{ key: string; value: string }> }> {
  const token = await getGoogleAccessToken(env);
  const [rootRow, foldersRow] = await Promise.all([
    env.DB.prepare('SELECT value FROM memory WHERE key = ?')
      .bind(MEMORY_KEY_PROJECT_ROOT_IDS)
      .first<{ value?: string }>(),
    env.DB.prepare('SELECT value FROM memory WHERE key = ?')
      .bind(MEMORY_KEY_PROJECT_FOLDERS)
      .first<{ value?: string }>()
  ]);

  let rootIdsMap: Record<string, string> = {};
  try {
    rootIdsMap = rootRow?.value ? (JSON.parse(rootRow.value) as Record<string, string>) : {};
  } catch {
    rootIdsMap = {};
  }

  let rootDirty = false;
  const entries: ProjectFolderEntry[] = [];

  for (const cat of PROJECT_ROOT_CATEGORIES) {
    const rootRes = await getOrCreateRootCategoryFolderId(token, cat.folderName, rootIdsMap);
    if (rootRes.updated) rootDirty = true;

    const qFolders = `'${rootRes.folderId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const folderUrl = `${DRIVE_FILES_ENDPOINT}?q=${encodeURIComponent(qFolders)}&fields=files(id,name)&pageSize=100`;
    const folderData = await googleApiFetch<{ files?: Array<{ id?: string; name?: string }> }>(
      token,
      folderUrl
    );
    const subFolders = (folderData.files || []).filter(
      (f) => f?.id && f?.name && !isArchiveProjectFolderName(f.name)
    );

    const catEntries: ProjectFolderEntry[] = [];
    for (const sub of subFolders) {
      const subId = String(sub.id);
      const subName = String(sub.name);
      const subNameCore = subName.replace(/^\d{4}_/, '');

      const qDocs = `'${subId}' in parents and mimeType = 'application/vnd.google-apps.document' and trashed = false`;
      const docUrl = `${DRIVE_FILES_ENDPOINT}?q=${encodeURIComponent(qDocs)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=20`;
      const docData = await googleApiFetch<{
        files?: Array<{ id?: string; name?: string; modifiedTime?: string }>;
      }>(token, docUrl);

      const docs = (docData.files || []).filter((d) => d?.id);
      let bestDocId = '';
      for (const d of docs) {
        const dName = String(d.name || '');
        if (dName.includes(subNameCore) || dName.includes(subName)) {
          bestDocId = String(d.id);
          break;
        }
      }
      if (!bestDocId && docs.length > 0) {
        bestDocId = String(docs[0].id);
      }

      catEntries.push({
        categoryFolderName: cat.folderName,
        projectName: subName,
        folderId: subId,
        docId: bestDocId
      });
    }

    catEntries.sort((a, b) => b.projectName.localeCompare(a.projectName));
    entries.push(...catEntries);
  }

  const updatedMemoryPairs: Array<{ key: string; value: string }> = [];
  const nowIso = new Date().toISOString();

  if (rootDirty) {
    const val = JSON.stringify(rootIdsMap);
    await env.DB.prepare(
      `INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(MEMORY_KEY_PROJECT_ROOT_IDS, val, nowIso)
      .run();
    updatedMemoryPairs.push({ key: MEMORY_KEY_PROJECT_ROOT_IDS, value: val });
  }

  const serializedFolders = serializeProjectFoldersIndex(entries);
  if (serializedFolders !== String(foldersRow?.value || '')) {
    await env.DB.prepare(
      `INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(MEMORY_KEY_PROJECT_FOLDERS, serializedFolders, nowIso)
      .run();
    updatedMemoryPairs.push({ key: MEMORY_KEY_PROJECT_FOLDERS, value: serializedFolders });
  }

  return { entries, updatedMemoryPairs };
}
