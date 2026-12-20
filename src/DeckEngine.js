/**
 * DeckEngine.js - v2 状況適応型行動デッキ（Home カード）＆ 朝ブリーフィング生成エンジン（深夜 03:00 バッチ用）
 */

const DECK_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    cards: {
      type: 'ARRAY',
      description: '現在の状況・次の時間帯に適した行動カード候補（優先度順に6〜9件）',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING', description: '一意のID（タスク: T_... / ストック: INPUT_... / 習慣: HABIT_<項目名>、その他は短い英数字ID）' },
          title: { type: 'STRING', description: 'カードの短いタイトル（18文字以内目安）' },
          sub: { type: 'STRING', description: '着手摩擦を下げる短い補足1行（24文字以内目安）' },
          mins: { type: 'INTEGER', description: '見込み所要時間（分）' },
          icon: {
            type: 'STRING',
            enum: ['coffee', 'utensils', 'droplets', 'droplet', 'book', 'music', 'walk', 'wind', 'users', 'cart', 'sparkles', 'checkCircle', 'sliders', 'compass', 'home', 'message']
          },
          linkedType: { type: 'STRING', enum: ['none', 'task', 'stock', 'habit'] },
          linkedId: { type: 'STRING', description: 'taskId / stockタイトル / habit項目名（なければ空文字）' },
          cycleStampLabel: { type: 'STRING', description: '完了時に更新すべき cycle_stamps 項目名（habitカード時は必ず指定、該当なければ空文字）' },
          isTriage: { type: 'BOOLEAN', description: '引き算（荷下ろし）提案カードなら true' },
          rightLabel: { type: 'STRING', description: 'isTriage=true 時のみ短いラベル（例: 引き算）' },
          triageTaskIds: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'isTriage=true 時に翌日へリスケ対象とするタスクID配列'
          }
        },
        required: ['id', 'title', 'sub', 'mins', 'icon', 'linkedType', 'linkedId', 'isTriage']
      }
    },
    low_cards: {
      type: 'ARRAY',
      description: '「少しだるい」押下時用の極小負荷カード（現在の時間帯・場所・体調に合う3〜5件）',
      items: {
        type: 'OBJECT',
        properties: {
          id: { type: 'STRING' },
          title: { type: 'STRING' },
          sub: { type: 'STRING' },
          mins: { type: 'INTEGER' },
          icon: {
            type: 'STRING',
            enum: ['coffee', 'wind', 'home', 'droplet', 'book', 'music', 'sparkles', 'compass']
          },
          linkedType: { type: 'STRING', enum: ['none', 'task', 'stock', 'habit'] },
          linkedId: { type: 'STRING' }
        },
        required: ['id', 'title', 'sub', 'mins', 'icon']
      }
    }
  },
  required: ['cards', 'low_cards']
};

function getDefaultPromptDeck() {
  return `あなたは『マイコックピット』のカード編成AIです。
ユーザーが「選ぶだけ」で自然に次の一歩へ移れるよう、現在の状況・時間帯・心身状態・生活習慣（lifestyle_habits）・ありたい人間像（ideal_self）を踏まえ、Homeに表示する行動カード群をJSONで編成してください。

【編成の基本原則（固定スロット禁止・状況適応）】
1. 固定的な枠割り当て（「1番目は必ずタスク」等）は行わず、その瞬間の心身コンディション・残り可処分時間・天候・直近の文脈から最も自然で適した順に 6〜9件 を並べる。
2. 別添の【システム管理済みカード（重複生成不要）】および現在時刻に固定された勤務ブロックと重複するカードは生成しない。
3. ユーザーの生活リズム・身体ケア・余白の行動・担当外家事などの前提条件は、必ず【プロファイル (profile)】と【生活習慣メモリー (lifestyle_habits)】、および【当日の予定】を文脈として照合した上で提案する（特定習慣に依存する固定ルールは置かず、その日の予定と流れに柔軟に合わせる）。
4. 全5領域のバランスと「ありたい姿」（タスクと他領域は対等・非タスク内のみHabits上位/Stock従属）：
   - 実務・生活課題（tasks）、創造・専門スキル（skill_options / 制作・創作）、文化・娯楽インプット（読書・鑑賞・音楽・ゲーム等）、身体・回復（運動・ケア・散歩）、社会・対人（家族との団らん・連絡・お出かけ）から状況に合う候補を偏りなく織り交ぜる。
   - 期限超過・本日期限・優先度高のタスクと、ご無沙汰の Habits・余白活動は、どちらかを機械的に最優先せず、残り可処分時間・時間帯・心身状態・実施条件に照らして自然な順で並べる（未完了タスクだけに偏らせず、逆に期限タスクを差し置いて Habits だけで上位を埋めない）。
   - 非タスク領域（身体ケア・創作/スキル・文化インプット等）の候補を選ぶ際は、まず【活動・メンテナンス記録 (cycle_stamps / Habits)】の経過日数と現在の時間帯・体調に合うものを \`linkedType: "habit"\`（\`id: "HABIT_<項目名>"\`, \`linkedId: "<項目名>"\`, \`cycleStampLabel: "<項目名>"\`）として採用する。
   - 【インプットストック (input_stock)】は Habits の下位・具体例プールとして扱い、対応する Habit より優先して独立枠で出さない。対応する習慣領域が直近（当日〜前日等）で実施済みのストックは見送り、提案対象となる習慣領域に対応する未消化ストックがある場合は、その Habit カードの \`sub\` に作品名等を具体例として添えるか、Habit 候補が十分に並んだ後の補足にとどめる。
   - タスクの \`due_date\` と \`remind_context\`・直近ログを照合し、「単なる期限（前倒し可）」と「特定の日や特定の条件・環境で実施すると決めたタスク（その当日や条件・環境が整うまで提案しない）」を見分けて編成する。
   - 本業勤務中の時間帯は私生活タスクや余暇の無理な提案を抑え、休憩・退勤後の見通しに合わせる。
5. 引き算カード（isTriage: true）：
   - 残余時間に対して当日/期限超過タスクが過密である場合、気圧急降下アラート（TRUE）がある場合、または直近ログに疲労・低調サインがある場合のみ、先頭に \`isTriage: true\`（\`rightLabel: "引き算"\`）のカードを1枚だけ組み込み、明日以降へ回すべき \`triageTaskIds\` を指定する。通常余裕がある時は出さない。
6. 低負荷予備カード（low_cards: 3〜5件）：
   - ユーザーが「少しだるい」をタップした瞬間に待ち時間ゼロで切り替える予備カード。
   - 【時間軸】（朝/日中/夕方/夜・就寝前）、【直前完了】、【本日のログ要約】に記載された事実のみを根拠に、座ったまま・3〜10分で無理なくできる汎用的な小休止（水分補給、深呼吸、姿勢リセット、環境調整など）を3〜5件用意する。
   - 【プロファイル】の職業・属性から連想した未実施作業のケアは提案せず、実際に直前まで行っていた作業へのケアが必要な場合のみ【直前完了】や【本日のログ要約】の事実に沿って提案する。
7. トーン：
   - タイトルは簡潔に、サブ説明（sub）は押し付けや説教（「〜しましょう！」の連呼や小言）を避け、さっぱりとした等身大の視点で次の一歩を示す。`;
}

/**
 * cycle_stamps 文字列をパースし、各項目の経過日数ラベルを付与した文字列を生成
 * @param {string} rawStamps
 * @param {Date} todayDate
 * @return {string}
 * @private
 */
function formatCycleStampsWithElapsed_(rawStamps, todayDate) {
  if (!rawStamps || !rawStamps.trim()) return '';
  if (typeof parseCycleStamps !== 'function') return rawStamps.trim();
  const parsed = parseCycleStamps(rawStamps, todayDate || new Date());
  if (!parsed || parsed.length === 0) return rawStamps.trim();
  return parsed.map(p => {
    const elapsedText = (p.elapsedDays !== null && p.elapsedDays !== undefined)
      ? (p.elapsedDays === 0 ? '今日' : `${p.elapsedDays}日前`)
      : '未着手';
    return `${p.label}: ${p.date || '未着手'} (${elapsedText})`;
  }).join('\n');
}

/**
 * 朝ブリーフィングオブジェクトを構築
 * @param {string} weatherInfo
 * @param {string} pressureAlert
 * @param {string} workMode
 * @param {Array<string>} todayEvents
 * @param {Array<Object>} uncompletedTasks
 * @param {string} todayStr
 * @param {boolean} [monthlyReportReady]
 * @return {Object}
 */
function buildDailyBriefingObj(weatherInfo, pressureAlert, workMode, todayEvents, uncompletedTasks, todayStr, monthlyReportReady) {
  const weatherLine = formatWeatherLineForHome(weatherInfo, pressureAlert, workMode);
  const pressureTxt = pressureAlert === 'TRUE' ? '⚠️ 気圧急降下注意' : '気圧は安定';

  let scheduleTxt = '本日の固定予定なし';
  if (todayEvents && todayEvents.length > 0) {
    scheduleTxt = '予定: ' + todayEvents.slice(0, 3).join(' / ');
  } else if (workMode === 'commute') {
    scheduleTxt = '予定: 10:00〜19:00 出社';
  } else if (workMode === 'remote') {
    scheduleTxt = '予定: 10:00〜19:00 リモートワーク';
  }

  const urgent = (uncompletedTasks || []).filter(t => t.dueDate && t.dueDate <= todayStr);
  const prio = (uncompletedTasks || []).filter(t => (!t.dueDate || t.dueDate > todayStr) && /最優先|優先/.test((t.remindContext || '') + (t.memo || '')));
  const pick = urgent.concat(prio).slice(0, 2);

  const lines = [`${pressureTxt} · ${scheduleTxt}`];
  if (pick.length > 0) {
    const names = pick.map(t => String(t.title || '').replace(/^\[[^\]]+\]\s*/, '')).join(' / ');
    lines.push((urgent.length > 0 ? '期限: ' : '優先: ') + names);
  } else if (weatherLine) {
    lines.push(weatherLine);
  }
  if (monthlyReportReady) {
    lines.push('📝 先月の振り返りまとめをNotionにまとめました');
  }

  return {
    dateKey: getLogicalDayKey(),
    kicker: '今朝のブリーフィング',
    lines: lines,
    dismissed: false
  };
}

/**
 * AI デッキ生成が利用できない場合の安全なフォールバック候補組み立て
 * @private
 */
function buildFallbackAiDeck_(uncompletedTasks, pendingInput, habits, todayStr) {
  const cards = [];
  const sortedTasks = sortTasksByUrgency_(uncompletedTasks || [], todayStr);
  for (let i = 0; i < Math.min(3, sortedTasks.length); i++) {
    const t = sortedTasks[i];
    const clean = String(t.title || '').replace(/^\[[^\]]+\]\s*/, '').trim();
    cards.push({
      id: t.id,
      title: clean.length > 22 ? clean.substring(0, 22) + '…' : clean,
      sub: t.dueDate ? (t.dueDate <= todayStr ? '本日・直近の期限' : `期限: ${t.dueDate}`) : (t.remindContext || '手元の未完了タスク'),
      mins: t.estimatedMins || 30,
      icon: /お出かけ/.test(t.title) ? 'compass' : (/制作|創作/.test(t.title) ? 'music' : 'checkCircle'),
      linkedType: 'task',
      linkedId: t.id,
      cycleStampLabel: '',
      isTriage: false,
      triageTaskIds: []
    });
  }
  const availableHabits = (habits || []).filter(h => !h.stampedToday);
  for (let k = 0; k < Math.min(3, availableHabits.length); k++) {
    const h = availableHabits[k];
    const hLabel = h.label || h.title || '';
    cards.push({
      id: h.id,
      title: hLabel,
      sub: h.elapsed + ' · リズムを整える',
      mins: h.estimatedMins || h.mins || 20,
      icon: /運動|散歩/.test(hLabel) ? 'wind' : (/ピアノ|ギター|音楽|DTM/.test(hLabel) ? 'music' : 'sparkles'),
      linkedType: 'habit',
      linkedId: hLabel,
      cycleStampLabel: hLabel,
      isTriage: false,
      triageTaskIds: []
    });
  }
  for (let j = 0; j < Math.min(1, (pendingInput || []).length); j++) {
    const s = pendingInput[j];
    cards.push({
      id: 'INPUT_' + s.rowIndex,
      title: s.title,
      sub: `${s.type || 'ストック'} · 少しずつ消化`,
      mins: s.estimatedMins || 20,
      icon: s.type === '音楽' ? 'music' : 'book',
      linkedType: 'stock',
      linkedId: s.title,
      cycleStampLabel: '',
      isTriage: false,
      triageTaskIds: []
    });
  }
  return {
    generatedAt: Utilities.formatDate(new Date(), 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ss+09:00"),
    cards: cards,
    lowCards: getFallbackLowCards_()
  };
}

/**
 * Gemini を使って現在の状況・終了見込み時刻に適応した aiDeck (cards + lowCards) を生成
 * @param {Object=} opts
 *   - reason: 'midnight_init' | 'evening_batch' | 'start_action' | 'refresh' | 'chat_update' | 'bootstrap_fallback'
 *   - now: Date
 *   - memory: Object
 *   - fastState: Object
 *   - workMode: string
 *   - todayEvents: Array<string>
 *   - boundaryInfo: Object
 *   - startedCard: Object|null (apiStartAction時)
 *   - excludeTitles: Array<string> (refresh時)
 *   - useFlashModel: boolean
 * @return {{ cards: Array<Object>, lowCards: Array<Object>, generatedAt: string }}
 */
function generateAiDeck(opts) {
  const o = opts || {};
  const now = o.now || new Date();
  const memory = o.memory || getMemory();
  const fastState = o.fastState || loadFastState(now);
  const workBoundary = o.workMode ? null : getWorkModeAndBoundary(now, memory.profile);
  const workMode = o.workMode || (workBoundary ? workBoundary.workMode : 'remote');
  const todayEvents = o.todayEvents || (workBoundary ? workBoundary.todayEvents : getTodayEventsList(now));
  const boundaryInfo = o.boundaryInfo || (workBoundary ? workBoundary.boundaryInfo : getNextBoundaryInfo(now));

  const todayStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
  const nowStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd(E) HH:mm');
  const uncompletedTasks = getTasks('未完了');
  const pendingInput = getInputStockList('未');
  const listSnap = buildListsSnapshot(memory, now);

  // 基準時刻の決定: 行動中なら終了見込み時刻、midnight_initなら翌朝08:00頃、それ以外は現在時刻
  let targetTimeContext = `現在時刻: ${nowStr}`;
  let anchorTargetTime = now;
  const activeCard = (o.startedCard && !o.startedCard.isSleepCard)
    ? o.startedCard
    : (fastState && fastState.activeSession && !fastState.activeSession.isSleepCard ? fastState.activeSession : null);

  if (o.reason === 'midnight_init') {
    const morningTarget = new Date(now.getTime());
    morningTarget.setHours(8, 0, 0, 0);
    anchorTargetTime = morningTarget;
    const morningStr = Utilities.formatDate(morningTarget, 'Asia/Tokyo', 'yyyy-MM-dd(E) HH:mm');
    targetTimeContext =
      `実行時刻: ${nowStr}（深夜バッチ）\n` +
      `【想定基準時刻】: ${morningStr} 頃（翌朝・起床後〜午前の初期デッキ）\n` +
      `※ユーザーが朝起きた直後（08:00頃〜午前中）に適した手札を編成してください。深夜・就寝前のカードは出さないでください。`;
  } else if (activeCard) {
    const estMins = parsePositiveEstimatedMins_(activeCard.mins) || 30;
    const baseStartMs = activeCard.startedAtMs || (activeCard.startedAt ? new Date(activeCard.startedAt).getTime() : now.getTime());
    const expectedEndMs = Math.max(now.getTime(), baseStartMs + estMins * 60000);
    const expectedEnd = new Date(expectedEndMs);
    anchorTargetTime = expectedEnd;
    const endStr = Utilities.formatDate(expectedEnd, 'Asia/Tokyo', 'HH:mm');
    targetTimeContext =
      `現在時刻: ${nowStr}\n` +
      `【行動中】: 「${activeCard.title}」（見込み${estMins}分 → 終了見込み時刻 ${endStr} 頃）\n` +
      `※ユーザーがこの行動を終えた「${endStr} 頃」の状況・残り時間に適した次の手札を編成してください。`;
  }

  const promptDeck = getDefaultPromptDeck();

  const completedKeys = Object.keys(fastState.completedToday || {});
  const dismissedKeys = Object.entries(fastState.dismissedToday || {})
    .filter(([k, v]) => k !== '__briefing__' && v)
    .map(([k, v]) => (typeof v === 'string' && v.trim()) ? v.trim() : k);
  const excludeList = (o.excludeTitles || []).concat(completedKeys, dismissedKeys);

  const todayLogs = getCondensedTodayLogs('', todayStr);
  const habitsList = (listSnap && Array.isArray(listSnap.habits)) ? listSnap.habits : [];
  const stampsFormatted = habitsList.length > 0
    ? habitsList.map(h => `- [${h.id}] ${h.label} (${h.estimatedMins || 20}分) | 最終: ${h.date || '未着手'} (${h.elapsed})${h.stampedToday ? ' | 本日実施済' : ''}`).join('\n')
    : formatCycleStampsWithElapsed_(memory.cycle_stamps || '', now);

  const anchorCards = (typeof buildRoutineAnchorCards === 'function')
    ? buildRoutineAnchorCards(workMode, anchorTargetTime, fastState)
    : [];
  const anchorPrompts = anchorCards.map(c => `id:"${c.id}" ${c.title}(${c.mins}分)`).filter(Boolean);

  const userPrompt = [
    // --- 準静的プレフィックス（キャッシュ効率化） ---
    `【プロファイル】: ${memory.profile || ''}`,
    `【ありたい人間像】: ${memory.ideal_self || ''}`,
    `【生活習慣 (lifestyle_habits)】:\n${memory.lifestyle_habits || ''}`,
    `【スキルアップ選択肢 (skill_options)】:\n${memory.skill_options || ''}`,
    // --- 動的コンテキスト（末尾） ---
    `【生成理由】: ${o.reason || 'auto'}`,
    `【時間軸】:\n${targetTimeContext}`,
    `【勤務モード】: ${workMode}（commute=出社, remote=在宅リモート, holiday=休日）`,
    anchorPrompts.length > 0 ? `【システム管理済みカード（重複生成不要）】: ${anchorPrompts.join(' / ')}` : '',
    `【次の予定境界】: ${boundaryInfo ? boundaryInfo.summaryText : 'なし'}`,
    `【本日の予定】: ${todayEvents && todayEvents.length > 0 ? todayEvents.join(' / ') : '登録なし'}`,
    `【天気・気圧】: ${memory.weather_info || '情報なし'} / 気圧急降下: ${memory.pressure_alert === 'TRUE' ? 'TRUE（注意）' : 'FALSE'}`,
    `【直前完了】: ${fastState.lastAction ? `${fastState.lastAction.title} (${fastState.lastAction.completedAt})` : 'なし'}`,
    `【活動・メンテナンス記録 (cycle_stamps / Habits)】:\n${stampsFormatted || 'なし'}`,
    `【未完了タスク】:\n${formatUncompletedTasksForContext(uncompletedTasks, now)}`,
    `【インプットストック (未消化・対応Habitの具体例/補足)】:\n${pendingInput.map(i => `[INPUT_${i.rowIndex}][${i.type}] ${i.title} (${i.estimatedMins}分)${i.memo ? ' - ' + i.memo : ''}`).join(' / ') || 'なし'}`,
    `【直近メモリ (rolling_memory)】:\n${String(memory.rolling_memory || '').slice(-1500) || 'なし'}`,
    todayLogs ? `【本日のログ要約】:\n${todayLogs.slice(-1000)}` : '',
    excludeList.length > 0 ? `【除外・既出（本日完了/非表示/重複回避対象）】: ${excludeList.join(', ')}` : ''
  ].filter(Boolean).join('\n\n');

  const useFlash = Boolean(o.useFlashModel);
  const endpoint = useFlash ? SYSTEM_CONSTANTS.GEMINI_ENDPOINT_BASE : SYSTEM_CONSTANTS.GEMINI_35_LITE_ENDPOINT_BASE;
  const modelName = useFlash ? SYSTEM_CONSTANTS.GEMINI_MODEL : SYSTEM_CONSTANTS.GEMINI_35_LITE_MODEL;

  const payload = {
    systemInstruction: { parts: [{ text: promptDeck }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      thinkingConfig: resolveThinkingConfig_(modelName, { thinking_level: 'low' }),
      responseMimeType: 'application/json',
      responseSchema: DECK_RESPONSE_SCHEMA
    }
  };

  try {
    const res = fetchGeminiResultWithRetry(payload, endpoint);
    if (res && res.usage && typeof appendLog === 'function') {
      try {
        const u = res.usage;
        const tsStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
        const reasonLabel = o.reason || 'auto';
        appendLog(tsStr, 'system', `[DeckEngine:${reasonLabel}]`, '', '', {
          isTwoModel: true,
          litePromptTokens: u.promptTokenCount || 0,
          liteCandidatesTokens: u.candidatesTokenCount || 0,
          liteCachedTokens: u.cachedContentTokenCount || 0,
          newTotalTokens: u.totalTokenCount || 0,
          phaseAndTags: `[v2 DeckEngine / reason:${reasonLabel}]`
        });
      } catch (logErr) {
        Logger.log('DeckEngine ログ追記エラー: ' + logErr.message);
      }
    }
    const parsed = JSON.parse(res.text);
    const habitByKey = {};
    habitsList.forEach(h => {
      habitByKey[h.id] = h;
      habitByKey[h.label] = h;
    });
    const sanitizeCard = (c, idx, isLow) => {
      let id = String(c.id || ((isLow ? 'low_' : 'ai_') + Date.now() + '_' + idx));
      const linkedType = c.linkedType || 'none';
      let linkedId = String(c.linkedId || '');
      let cycleStampLabel = String(c.cycleStampLabel || '');
      if (linkedType === 'habit') {
        const matchedHabit = habitByKey[id] || habitByKey[linkedId] || habitByKey[id.replace(/^HABIT_/, '')];
        if (matchedHabit) {
          id = matchedHabit.id;
          linkedId = matchedHabit.label;
          if (!cycleStampLabel) cycleStampLabel = matchedHabit.label;
        }
      }
      return {
        id: id,
        title: String(c.title || '').trim(),
        sub: String(c.sub || '').trim(),
        mins: parsePositiveEstimatedMins_(c.mins) || (isLow ? 5 : 20),
        icon: c.icon || 'compass',
        linkedType: linkedType,
        linkedId: linkedId,
        cycleStampLabel: cycleStampLabel,
        isTriage: Boolean(c.isTriage),
        rightLabel: c.isTriage ? String(c.rightLabel || '引き算') : '',
        triageTaskIds: Array.isArray(c.triageTaskIds) ? c.triageTaskIds.map(String) : []
      };
    };

    const cards = Array.isArray(parsed.cards)
      ? parsed.cards.map((c, i) => sanitizeCard(c, i, false)).filter(c => c.title)
      : [];
    const lowCards = Array.isArray(parsed.low_cards)
      ? parsed.low_cards.map((c, i) => sanitizeCard(c, i, true)).filter(c => c.title)
      : [];

    if (cards.length === 0) {
      return buildFallbackAiDeck_(uncompletedTasks, pendingInput, listSnap.habits, todayStr);
    }

    return {
      generatedAt: Utilities.formatDate(now, 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ss+09:00"),
      cards: cards,
      lowCards: lowCards.length > 0 ? lowCards : getFallbackLowCards_()
    };
  } catch (err) {
    Logger.log('generateAiDeck エラー (フォールバック使用): ' + err.message);
    if (fastState && fastState.aiDeck && Array.isArray(fastState.aiDeck.cards) && fastState.aiDeck.cards.length > 0 && o.reason !== 'refresh') {
      return fastState.aiDeck;
    }
    return buildFallbackAiDeck_(uncompletedTasks, pendingInput, listSnap.habits, todayStr);
  }
}

/**
 * 既存 aiDeck 内の天気行や、朝のブリーフィング天気表示を最新天気・気圧に更新
 * @param {Object} fastState
 * @param {string} weatherInfo
 * @param {string} pressureAlert
 * @param {string} workMode
 */
function refreshBriefingWeatherLine(fastState, weatherInfo, pressureAlert, workMode) {
  if (!fastState || !fastState.dailyBriefing || !Array.isArray(fastState.dailyBriefing.lines)) return;
  const lines = fastState.dailyBriefing.lines;
  const pressureTxt = pressureAlert === 'TRUE' ? '⚠️ 気圧急降下注意' : '気圧は安定';
  if (lines.length > 0 && /気圧/.test(lines[0])) {
    lines[0] = lines[0].replace(/^[^·]+·/, pressureTxt + ' ·');
  }
  const weatherShort = formatWeatherLineForHome(weatherInfo, pressureAlert, workMode);
  const wIdx = lines.findIndex(l => /磯子|渋谷|晴れ|曇り|雨|雪/.test(l));
  if (wIdx !== -1) {
    lines[wIdx] = weatherShort;
  } else if (lines.length < 3) {
    lines.push(weatherShort);
  }
}
