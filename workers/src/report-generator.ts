/**
 * report-generator.ts - 深夜バッチ向け Notion 日報・月報生成 ＆ 中長期記憶代謝エンジン
 * src/ReportGenerator.js + src/MemoryStore.js の安全更新ヘルパーを移植
 */
import { Env, LogEntry, MemoryMap, StockSnapshotItem, TaskSnapshotItem } from './types';

const GEMINI_REPORT_MODEL = 'gemini-3.8-flash';
const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface MemoryUpdateResult {
  rolling_memory: string;
  profile: string;
  cycle_stamps: string;
  weekly_summary: string;
  dictionary: string;
}

/**
 * Gemini REST API 呼び出し共通ヘルパー（503/429 リトライ・404 フォールバック付き）
 */
async function fetchGeminiTextWithRetry(
  env: Env,
  requestPayload: Record<string, unknown>,
  preferredModel = GEMINI_REPORT_MODEL
): Promise<string> {
  const apiKey = String(env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  let model = preferredModel;
  const maxRetries = 2;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const url = `${GEMINI_API_BASE}/${model}:generateContent?key=${apiKey}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload)
      });
      const text = await res.text();

      if (res.ok) {
        const json = JSON.parse(text) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        };
        const parts = json.candidates?.[0]?.content?.parts || [];
        const contentText = parts
          .filter((p) => p && typeof p.text === 'string' && !p.thought)
          .map((p) => p.text)
          .join('')
          .trim();
        if (!contentText) {
          throw new Error('Gemini APIからテキスト返答が得られませんでした。');
        }
        return contentText;
      }

      if (res.status === 404 && model !== GEMINI_FALLBACK_MODEL) {
        console.warn(`[report-generator] ${model} が404のため ${GEMINI_FALLBACK_MODEL} へフォールバックします`);
        model = GEMINI_FALLBACK_MODEL;
        continue;
      }

      if ((res.status === 503 || res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const delayMs = (attempt + 1) * 1200;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      throw new Error(`Gemini APIエラー [${res.status}]: ${text}`);
    } catch (err) {
      if (attempt >= maxRetries) throw err;
      const delayMs = (attempt + 1) * 1200;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new Error('Gemini API リトライ上限超過');
}

/**
 * 用語辞書から対象テキストに関連するエントリーのみを抽出
 */
export function filterRelevantDictionaryEntries(dictionaryText: string, queryText: string): string {
  if (!dictionaryText || !queryText) return '';
  const lines = dictionaryText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const matched: string[] = [];
  const queryLower = queryText.toLowerCase();

  for (const line of lines) {
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;
    const rawTerm = line
      .substring(0, colonIndex)
      .replace(/^[・\-\s]+/, '')
      .trim()
      .toLowerCase();
    const keywords = rawTerm.split(/[（\(\)）\/\,\s]+/).filter((k) => k.length >= 2);
    const isHit =
      keywords.some((k) => queryLower.includes(k)) ||
      (rawTerm.length >= 2 && queryLower.includes(rawTerm));
    if (isHit) {
      matched.push(line);
    }
  }
  return matched.join('\n');
}

/**
 * プロファイルの安全な新陳代謝マージ（既存データの全消し・破壊的短縮を物理ガード）
 */
export function mergeProfileSafely(existingRaw: string, candidateRaw: string): string {
  const existingProfile = String(existingRaw || '').trim();
  const candidate = String(candidateRaw || '').trim();
  if (!candidate) return existingProfile;
  if (!existingProfile) return candidate;

  const hasKeyContext =
    candidate.includes('サウンドディレクター') ||
    candidate.includes('ぽこあポケモン') ||
    candidate.length >= existingProfile.length * 0.7;

  if (hasKeyContext) {
    return candidate;
  }
  return `${existingProfile}\n・${candidate.replace(/^[・\-\s]+/, '')}`;
}

/**
 * 用語辞書の安全な追記マージ（既存定義の消失を防ぎ、重複なく結合）
 */
export function mergeDictionarySafely(existingRaw: string, candidateRaw: string): string {
  const existingDictionary = String(existingRaw || '').trim();
  const candidate = String(candidateRaw || '').trim();
  if (!candidate) return existingDictionary;
  if (!existingDictionary) return candidate;

  const newLines = candidate
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let updated = existingDictionary;

  for (const line of newLines) {
    const term = line
      .split(':')[0]
      .replace(/^[・\-\s]+/, '')
      .trim();
    if (term && !updated.includes(term)) {
      const cleanLine = line.replace(/^[・\-\s]+/, '');
      updated += `\n・${cleanLine}`;
    }
  }
  return updated;
}

/**
 * 深夜バッチ用: 1日のログ・完了タスク・消化ストックから Notion 投稿用 Markdown 日報を生成
 */
export async function generateDailyReportMarkdown(
  env: Env,
  logs: LogEntry[],
  completedTasks: TaskSnapshotItem[],
  memory: MemoryMap,
  dateStr: string,
  consumedInputs: StockSnapshotItem[] = []
): Promise<string> {
  const logsSummary = logs
    .filter((l) => l.sender === 'user' || !l.sender)
    .map((l) => {
      const tsLabel = l.timestampStr || '';
      const imgInfo =
        l.imageUrl && String(l.imageUrl).trim() !== ''
          ? `\n  [投稿画像URL: ${String(l.imageUrl).trim().replace(/\n/g, ', ')}]`
          : '';
      return `[${tsLabel}] ${l.message}${imgInfo}`;
    })
    .join('\n');

  const tasksSummary = completedTasks
    .map((t) => `- [ID:${t.id}] ${t.title} (${t.memo || ''})`)
    .join('\n');

  const inputsSummary =
    consumedInputs.length > 0
      ? consumedInputs
          .map((inp) => `- [${inp.type}] ${inp.title}${inp.memo ? ' (' + inp.memo + ')' : ''}`)
          .join('\n')
      : '';

  const searchTarget = `${logsSummary}\n${tasksSummary}\n${inputsSummary}`;
  const relevantDict = memory.dictionary
    ? filterRelevantDictionaryEntries(memory.dictionary, searchTarget)
    : '';

  const prompt = `あなたは生活伴走アシスタントです。本日（${dateStr}）のユーザー発言ログおよび完了タスクに基づき、本人が後から読み返してその日の空気感や心が動いた瞬間まで自然に思い出せる、等身大のNotion日報（Markdown形式）を作成してください。

【本日のユーザー発言ログ】
${logsSummary || 'ログなし'}

【本日完了したタスク】
${tasksSummary || '完了タスクなし'}
${inputsSummary ? `\n【本日消化したインプットストック】\n${inputsSummary}\n` : ''}
【現在の体調・環境コンテキスト】
- 天気・気温: ${memory.weather_info || 'なし'}
- 気圧アラート: ${memory.pressure_alert || 'なし'}
- 直近サマリー: ${memory.weekly_summary || 'なし'}

【前提知識（固有名詞・家族・用語の誤認防止用 ※当日ログに登場した言葉の理解にのみ使用し、無関係な情報を日報に混ぜないこと）】
- プロファイル: ${memory.profile || '未設定'}
${relevantDict ? `- 関連用語定義:\n${relevantDict}\n` : ''}
【日報作成の3大原則】
1. テキストの温度と等身大のジャーナル表現（1日全体の俯瞰・誇張なしの事実性）:
   - 重要度やピックアップの判断では、所要時間や発言回数だけでなく、発言に含まれる「テキストの温度（感情シグナル）」を大切にしてください:
     * 文字数や所要時間が短くても、絵文字・感嘆符・勢いのある表現などから喜び・ワクワク・没入感・悔しさ・しみじみとした満足感といった明確な感情の動きが伝わる出来事や、愛着のある趣味・関心事を楽しんだ一コマは、本人の心が動いた大切な記録として丁寧に拾い、対応する活動領域（\`areas\`）にも反映してください。
     * 逆に、感情の温度が低く淡々とした一言（日常のささやかな雑感・単発の事務連絡・日課報告）を、意識の高い自己分析や大仰な教訓へ膨らませて主役にしないでください。
   - 朝・昼・夜を通じた1日全体の生活の広がりを見渡して \`summary\`・\`areas\`・\`tone\` を決めてください。直近の時間帯（深夜のやり取り等）や発言量・完了タスク数の偏りだけに引っ張られて、その日の楽しみや日中・別領域の体験を押し出さないようにしてください。
   - 事実の正確さと文章の親しみやすさを両立させてください:
     * 固有名詞・構成名（組み合わせや数値を含む）・本人の生の表現は勝手に改変・統合せず正確に汲み取ってください。
     * ユーザーが言及していない体調・感情の推測、説教・理想像への採点、大仰な美談・総括ポエムや無理なストーリーの辻褄合わせは行わないでください。また、休養を過度に推奨・強調せず、その日実際に過ごした時間とエネルギー感をそのまま残してください。
     * 出来事の受け止め方（意図的か非意図的か、焦り・後悔・満足など）は、AI側の慰め応答や「心地よい語り口」への配慮で肯定的な意味付けへ書き換えず、ユーザー自身の発言・感情トーンを一次情報として忠実に記録してください。
      * 各セクション内の項目は原則として実際の時系列順（朝→昼→夕方→夜）に並べ、前後関係が分かりにくい場合は時間帯を簡潔に添えてください。
      * 文体は、事務報告書や障害報告のように硬直した表現や単語の機械的な羅列を避け、「〜を楽しんだ」「〜に手応えを感じた」「〜を済ませた」のように、本人が振り返って心地よい自然で温かみのある語り口で綴ってください。
2. 階層的解像度（切り捨てではなく粒度で整理 ＆ 水増し禁止）:
   - 件数ノルマを満たすための穴埋め・大仰な膨らませは厳禁です。一方で、その日あった人間らしい暮らしの断片を「些事」としてむやみに捨てず、重要度に応じて「文章（コア活動）」と「1行箇条書き（日常・完了）」の粒度で書き分けてください。
   - 【コア活動・特筆すべき出来事（最大4点・下限なし）】:
     * 採用対象: (a)まとまった時間・集中・労力を投じた主活動（本業、制作、創作、住環境・仕組みの前進、外出・対人体験、検討の末の判断）、(b)上記「テキストの温度」から本人にとって印象深かった楽しみや感情の動き。
     * 感想や手応えがあれば別項目に分けず、同じ項目内に経緯や実感と一体で記述してください（1項目1〜2文）。
   - 【日常の出来事・完了タスク（箇条書きベース）】:
     * コア活動に選ばれなかった出来事であっても、その日ならではの具体性・人となりが滲むものは「1件1行の簡潔な箇条書き」として拾い残してください（行数制限のために無理に間引いたり「〜など」で省略したりしないこと）:
       - 具体的な店名・メニュー・場所・感想が添えられた食事や外出のひとコマ
       - 見つけた小さな発見、気になったモノ・ツール・興味のメモ
       - 調査や検討の末に下した判断・方針転換（「採用しない」「別枠に切り出す」と決めた等）や、日常のささやかな気づき・質感
       - 上段で触れなかった完了タスク・日課・消化インプット
       - 本人の発言から確認できる体調・生活リズム・日常ケア上の事実や実感
   - 【原則除外（記載しない対象）】:
     * 店名・メニュー・具体内容・感想を何も伴わない純粋な生存アクション報告（「移動した」「風呂に入った」「寝た」だけの行）。
     * 思考・判断・発見の背景を伴わない単なるリスト整理操作（日付の先送り、カテゴリ変更、重複削除そのもの）。
     * 「明日やる」「あとで調べる」等の翌日以降の予定・先送り方針、および当日中に具体的な進展へ繋がらなかった些細なトラブルや未解決の引っかかり（※これらを独立したコア活動へ格上げしたり、翌日への持ち越し報告調で書かないこと）。
3. 直交8大領域（仕事・制作・創作の完全分離）:
   - メタデータJSONの \`areas\` では、以下の8大領域を厳密に区別してください。
     - 💼 仕事: 本業業務、ディレクション、会議、評価・社内調整
     - 🎧 制作: 本業に繋がる専門スキル開発、DTM/DAW、作曲・編曲、楽器練習、音響分析
     - 🎨 創作: 趣味としての表現活動、小説・脚本・イラスト・絵画等の創作制作
     - 🛋️ 環境: 部屋の模様替え、家具・機材の搬入配置、住環境整備
     - 📝 実務: 事務手続き、家計・買い物、契約、日常の生活管理
     - 🎮 文化: ゲーム、アニメ、映画、読書などのエンタメ・鑑賞
     - 🌿 身体: 睡眠、運動、通院、休養・養生、体調管理
     - 🤝 対人: 家族、友人、同僚との交流やコミュニケーション

【写真の埋め込み（特筆すべき画像のみ）】
- ログ内に \`[投稿画像URL: https://...]\` があり、食事・料理、風景、購入アイテム、思い出の記録として価値がある画像があれば、該当話題の直下に独立行で \`![キャプション](画像URL)\` を埋め込んでください（必須ではありません）。

【日報フォーマット要件】
必ず以下の構造で出力してください。
1行目からNotionプロパティ設定用のメタデータJSONブロックを出力し、その直後にMarkdown本文を続けてください（※一覧上の「今日のハイライト」は JSON 内 \`summary\` が担うため、本文にハイライトセクションや独立した気づき・翌日意識セクションは作らないこと）。

\`\`\`json
{
  "summary": "その日全体の空気感や最も印象深かった出来事・心動いた瞬間を【カテゴリ表示なし】【改行なし】で30〜50文字程度の1文で簡潔に記述。★直近の時間帯だけに偏らず、等身大の温度感をそのまま反映すること。★固有名詞（作品名・タイトル・店名・ツール名等）を「ゲーム」「アニメ」「食事」などの上位カテゴリへぼかさず具体的に記載すること",
  "work_style": "その日の勤務・生活形態を以下から1つ選択: 🏢 出社, 🏠 リモート, 🌿 休日",
  "areas": ["該当する活動領域を以下から1〜3個選択: 💼 仕事, 🎧 制作, 🎨 創作, 🛋️ 環境, 📝 実務, 🎮 文化, 🌿 身体, 🤝 対人"],
  "tone": "その日の実際の心身の調子・エネルギー感に最も近いものを以下から1つ選択: ☀️ 順調・充実, ⚡ 集中・前進, 🌿 休息・養生, 🌧️ 低調・省エネ"
}
\`\`\`

# ${dateStr} デイリージャーナル

## 📌 コア活動・特筆すべき出来事
（※該当がある場合のみ記載・最大4点・下限なし。該当がなければセクションごと省略可。各項目は太字見出し＋何がありどう感じたかを飾らない自然な1〜2文で一体記述。必要に応じて \`![キャプション](URL)\` で写真を挿入）
- **トピック名**: 何に取り組み、どんな手応えや楽しさ・実感があったかを自然な文体で記述。

## 📋 日常の出来事・完了タスク
（※コア活動に入らなかった食事・発見・興味・判断・気づき・完了タスク・体調等を、膨らませず1項目1行の簡潔な箇条書きで残す。該当がない小見出しやセクションは省略可）
### 日常の一コマ・興味・判断
- 具体的な食事・小さな発見・気になったモノ・検討して下した判断や気づきを1行ずつ自然な表現で記載

### 完了タスク・日課・体調メモ
- 済ませたタスク・日課・消化したコンテンツを漏れなく簡潔に箇条書き（コア活動と重複するものは省略可）
- **生活・体調メモ**: 本人の発言から確認できる体調・生活リズム・日常ケア上の事実や実感があれば1行（特になければ省略）

※見出し、箇条書き（\`- \`）、太字（\`**強調**\`）、区切り線（独立行の \`---\`）を活用し、読みやすく温かみのある振り返りとしてまとめてください。`;

  return fetchGeminiTextWithRetry(env, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      thinkingConfig: { thinkingLevel: 'low' }
    }
  });
}

/**
 * 深夜バッチ用: 当日ログから中長期記憶を更新
 */
export async function analyzeMemoryUpdates(
  env: Env,
  logs: LogEntry[],
  currentCycleStamps: string,
  currentWeeklySummary: string,
  currentRollingMemory: string,
  currentProfile: string,
  currentDictionary: string,
  targetDateStr: string,
  contextOpt?: {
    lifestyleHabits?: string;
    targetEvents?: string[];
    completedTasks?: TaskSnapshotItem[];
  }
): Promise<MemoryUpdateResult> {
  const opts = contextOpt || {};
  const lifestyleHabits = String(opts.lifestyleHabits || '').trim();
  const targetEvents = Array.isArray(opts.targetEvents) ? opts.targetEvents : [];
  const completedTasks = Array.isArray(opts.completedTasks) ? opts.completedTasks : [];

  const logsSummary = logs
    .map((l) => {
      const tStr = l.timestampStr ? `[${String(l.timestampStr).slice(0, 16)}] ` : '';
      return `${tStr}${l.sender}: ${l.message}`;
    })
    .join('\n');

  const eventsSummary = targetEvents.length > 0 ? targetEvents.join(' / ') : '予定なし（または未取得）';
  const completedTasksSummary =
    completedTasks.length > 0
      ? completedTasks.map((t) => `- ${t.title}`).join('\n')
      : 'なし';

  const prompt = `あなたは生活伴走アシスタントです。本日（${targetDateStr}）の会話ログおよび各種客観コンテキストを総合分析し、中長期記憶（直近活動バッファ、周期イベント、生活サマリー、プロファイル代謝、用語辞書）を更新してください。

【既存の直近活動バッファ (rolling_memory: 最大10日分)】
${currentRollingMemory || 'なし'}

【既存のプロファイル】
${currentProfile || '未設定'}

【生活習慣・活動定義 (lifestyle_habits)】
${lifestyleHabits || '未設定'}

【既存の用語辞書・前提知識】
${currentDictionary || 'なし'}

【既存の周期イベント記録】
${currentCycleStamps || 'なし'}

【既存の直近サマリー】
${currentWeeklySummary || 'なし'}

【対象日(${targetDateStr})のカレンダー予定一覧】
${eventsSummary}

【対象日(${targetDateStr})に完了したタスク一覧】
${completedTasksSummary}

【対象日の会話ログ (時系列)】
${logsSummary || 'ログなし'}

【更新ルール】
1. rolling_memory（超重要・活動関心バッファ）:
   - 本日の日付（${targetDateStr}）で、本日の活動・出来事・関心を漏らさず記録してください。
   - 【時系列と感情トーンの忠実性】: 朝・昼・夕方・夜など会話ログの実際の時系列に沿って記述し、カテゴリで出来事を並べ替えないこと。また、出来事に対するユーザーの受け止め方（意図的か非意図的か、焦り・後悔・満足など）はユーザー自身の発言を一次情報として忠実に記録し、AI側の慰め応答やポジティブ要約バイアスで肯定的な出来事へ書き換えないこと。
   - 【記録すべき2大要素】:
     ① 生活・体調・食事・買い物・生活タスク（睡眠や体調の波、購入品、翌日予定など）
     ② 触れたエンタメ・作品・音楽・ゲーム・趣味（作品名・アーティスト名・ゲームタイトル等の固有名詞、ゲームタスク、プレイや視聴時の感想・評価など）
   - 【勤務形態・外出事実の客観記載】: 出社・在宅（リモート）・休暇の別は、会話ログ内の実際の起床・移動・在宅描写・休暇宣言および前日の予定申告とカレンダー予定を照合して客観的に判断し、カレンダー情報だけで安易に補完・断定しないこと。
   - 【過度な圧縮の禁止】: ここに記録された関心は将来プロファイルへ昇格するかどうかの重要な判定材料となるため、文字数制限を理由に作品名や感想を削ぎ落とさないでください（1行に無理に収めず、2〜3文や複数行になっても構いません）。
   - 既存のrolling_memoryの末尾に追加し、全体で直近7〜10日分を超えた古い日付のブロックは自動で押し出し削除（忘却）してください。
2. profile（長期記憶・恒久生活基盤）の新陳代謝ルール（★厳格かつ保守的に運用すること）:
   - 目的: プロファイルは「恒久的な生活基盤（住居・家族構成・最寄り駅・勤務形態・移動所要時間）」のみを純粋に保持する場所です（※入浴・食事・身支度・睡眠などのトピック別生活習慣は別キー lifestyle_habits で管理するため、profile には混ぜないでください）。
   - 【反映条件】: 住居・家族構成・勤務形態・通勤時間などの恒久的事実に変更があった場合、またはユーザーが明示的に「プロファイルに覚えておいて」と指示した場合のみ更新を許可します。
   - 【原則維持】上記の明確な変更事実がない限り、既存プロファイルの文章・数値をそのまま一字一句維持して返してください。
3. cycle_stamps（生活メンテナンス ＆ 創造・能動的活動の最終実施記録）:
   - 目的: 次回のお手入れ時期や、創造・スキルアップ・運動活動の「ご無沙汰（疎遠）」を検知して再提案するためのスタンプ（改行区切りの「項目名: YYYY-MM-DD」または「項目名: 未着手」形式）です。
   - 【原則ベースの統合照合ルール（リアルタイム取りこぼし補完）】:
     * 上記【既存の周期イベント記録】に登録されている各項目について、対象日の会話ログおよび【対象日に完了したタスク一覧】の内容に加え、【既存のプロファイル】および【生活習慣・活動定義 (lifestyle_habits)】に定義された実施条件・外出や生活行動との結びつきも照合し、当日の実施・実践・達成が客観的に確認できた項目の日付を当日（${targetDateStr}）に更新してください（※リアルタイム応答等で既に当日以降の日付が記録済みの項目は維持）。
     * 項目名の直接的な言及だけでなく、完了タスクの達成実績や、プロファイル・生活習慣定義上その活動（屋外歩行・練習・メンテナンス等）を必然的に伴う実際の移動・外出・到着・実践の報告がある場合も実施として反映してください。
     * 既存の項目（過去に記録された日付や「未着手」の表記）は、当日の実施根拠が確認されない限り、架空の日付を捏造せずそのままの値（「未着手」なら「未着手」のまま）を維持してください。
     * 勝手に新しい項目を捏造・追加せず、既存の項目セット・表記形式をベースに日付のみを新陳代謝してください。
   - 【3点クロスチェックによる誤爆防止ルール】:
     * カレンダー予定に出社や外出の記載があっても、その情報単独を機械的に実施根拠としてはならない。必ず「①対象日のカレンダー予定」「②対象日の会話ログ（タイムスタンプ含む）・完了タスク」「③前日以前のrolling_memory（翌日の休暇取得・予定変更・体調不良等の申し送り）」の3点を相互検証すること。
     * 当日の会話ログで在宅・休暇・休養が示されている日、前日のrolling_memory（または未明ログ）に当日の休暇取得・予定キャンセルが記録されている日、または該当行動・外出を行った実態の証拠が一切なく他情報と矛盾する日は、カレンダーに元の予定が残っていても絶対に出社や外出実施と誤認してスタンプを更新しないこと。
   - 【除外ルール】:
     * 本格的なメンテナンス・活動基準に満たない極めて部分的な処置や数秒の簡単な後片付け、および未実行の願望・未来予定の言及のみは cycle_stamps には記録せず、既存の記録をそのまま維持してください。
4. weekly_summary（直近1〜2週間の生活・活動・感想統合サマリー）:
   - 体調だけでなく、直近1〜2週間の「生活・活動・関心の動向」を200〜300文字程度で高密度にまとめてください。
   - 【必須の3大要素】:
     ① 進行中テーマ・プロジェクトの進捗や経緯（現在取り組んでいること、一区切りついたこと）
     ② 触れたエンタメ・作品・趣味の体験と感想（楽しめたこと、印象に残ったこと）
     ③ 体調・睡眠・メンタルの波や傾向（疲労度、体調不良からの回復状況など）
   - ※直近7〜10日の生ログ（rolling_memory）から押し出された情報も含め、中長期的な文脈の連続性を保てるよう要約してください。
5. dictionary（用語辞書・客観的前提知識）:
   - 既存の用語辞書の内容を基本として維持してください。
   - 【客観的事実・定義に限定】: 百科事典や用語集のように、客観的事実・作品定義・属性・誤認防止の注意点のみを記述してください。「ユーザーが好んでいる」「楽しみにしている」等の主観的感情や評価は辞書に含めてはなりません。
   - 会話ログの中で、ユーザーが独自の用語、新出ゲーム・作品、オリジナル創作の設定・意味などを説明・定義していた場合、または明示的に「覚えておいて」と伝えた場合、「単語名（別名）: 客観的な定義・属性」の形式で辞書に追記してください。
   - 単にタイトル名が会話に出ただけのものは追加せず、ユーザーがその意味・内容・属性を説明した場合のみを追加してください。

【出力形式】JSONのみ
{
  "rolling_memory": "更新された直近7〜10日分の活動バッファ（改行区切り箇条書き）",
  "profile": "新陳代謝・更新されたプロファイル文字列",
  "cycle_stamps": "更新された周期イベント文字列",
  "weekly_summary": "200〜300文字程度の直近1〜2週間の生活・活動・感想統合サマリー",
  "dictionary": "更新された用語辞書文字列（改行区切り）"
}`;

  try {
    let cleaned = await fetchGeminiTextWithRetry(env, {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        thinkingConfig: { thinkingBudget: 0 }
      }
    });
    if (cleaned.startsWith('```json')) {
      cleaned = cleaned.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    } else if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }
    const parsed = JSON.parse(cleaned) as Partial<MemoryUpdateResult>;
    return {
      rolling_memory: parsed.rolling_memory ?? currentRollingMemory,
      profile: parsed.profile ?? currentProfile,
      cycle_stamps: parsed.cycle_stamps ?? currentCycleStamps,
      weekly_summary: parsed.weekly_summary ?? currentWeeklySummary,
      dictionary: parsed.dictionary ?? currentDictionary
    };
  } catch (err) {
    console.warn(
      `[report-generator] メモリー更新解析失敗: ${err instanceof Error ? err.message : String(err)}`
    );
    return {
      rolling_memory: currentRollingMemory,
      profile: currentProfile,
      cycle_stamps: currentCycleStamps,
      weekly_summary: currentWeeklySummary,
      dictionary: currentDictionary
    };
  }
}

/**
 * 毎月1日用: 前月の日報集約テキストから月間ハイライト・思い出ジャーナルを生成
 */
export async function generateMonthlyJournalMarkdown(
  env: Env,
  monthlyDataText: string,
  monthStr: string,
  dictionaryText = ''
): Promise<string> {
  const relevantDict = dictionaryText
    ? filterRelevantDictionaryEntries(dictionaryText, monthlyDataText)
    : '';

  const prompt = `あなたはサウンドディレクター専属の生活伴走アシスタントです。前月（${monthStr}）の日報記録をもとに、Notionに永続保存する「月間ハイライト＆思い出ジャーナル」を編集・作成してください。

【前月の日報集約データ】
${monthlyDataText}
${relevantDict ? `\n【関連用語定義（固有名詞・作品・プロジェクトの誤認防止用）】\n${relevantDict}\n` : ''}
==================================================
【月報編集の鉄則（Curate, Don't Summarize & No Melodrama）】
==================================================
1. 全件要約の完全排除と重要度のトリアージ（引き算）:
   - 日報データにある全出来事を網羅・要約しようとしないでください。平坦な全件要約は月報の質を著しく下げます。
   - 1ヶ月の歩みにおいて「生活や仕事の骨格を成す大きな前進」と「心が動いた印象的な出来事」のみを厳選し、日常の細かなノイズは大胆に切り落としてください。
   - ★除外基準（記載厳禁）:
     * 日常の消耗品買い出しなどの単発タスク（生活環境や作業環境を根本から更新した大型の整備のみを残す）。
     * 数分で終わる日常的な小片付けや小掃除。
     * 一過性の軽い体調の所感や単発の感想。

2. 大袈裟な表現・過剰な称賛・物語化の完全禁止（※最重要）:
   - 「〜という偉大な一歩」「〜の飛躍的な進化を遂げた」「称賛に値する素晴らしい成果」といった過剰な煽り文句・英雄的ポエム・自画自賛は一切書かないでください。
   - 不調や寝込み・休息を「自己マネジメントの英断」「限界を認識できた前進」などと無理やりに美談化・手柄化しないでください。休んだことは「体調を崩したため数日間静養した」とありのまま等身大に記録してください。
   - 事実と本人の主観（楽しかった、悔しかった、改善したい等）を、等身大で落ち着いた温かみのあるトーンで記述してください。

3. 事実の羅列から「感情・思考・学びが動いたエピソード」への転換:
   - 単に「〇〇をした」「〇〇を視聴した」と辞書的に並べるのではなく、仕事での助言からの気づき、作品鑑賞での発見や着想、生活課題から自発的に掴んだリズム改善の意識など、「思考や感情の動いたエピソード」を核にして記述してください。

4. Notion完全適合フォーマットの厳守:
   - Notionのブロック変換と1対1で対応する構文のみを使用してください：
     * 見出し: 行頭に ## または ### （※ハイフン結合 - ## は禁止）
     * 箇条書き: 行頭に - （※階層ネストは作らずフラットに記述）
     * 強調: **太字**
     * 区切り線: 独立行の ---
     * 写真: 独立行の ![キャプション](画像URL) （※該当データがある場合のみ厳選配置）

==================================================
【ジャーナル構成要件】
==================================================
必ず以下の構造で出力してください。
1行目からNotionプロパティ設定用のメタデータJSONブロックを出力し、その直後にMarkdown本文を続けてください。

\`\`\`json
{
  "summary": "【カテゴリ名】内容 の形式で、改行区切りの複数行サマリーを3〜5行で記述。★仕事（本業）、制作（専門スキル・自己研鑽）、創作（趣味の創作・小説・絵）は同一カテゴリにまとめず必ず独立した別カテゴリとして分離すること（例: 【仕事】主要案件の進展・評価・業務上の気づき\\n【制作】音楽制作環境の拡充・楽曲分析\\n【創作】小説執筆やイラスト制作の着想\\n【環境】作業環境の整備・生活基盤の改善\\n【実務】行政手続き・家計やツールの見直し\\n【身体】体調の波と生活リズムの調整）。★固有名詞（作品名・タイトル・店名・ツール名等）を「ゲーム」「作品」「食事」などの上位カテゴリへぼかさず具体的に記載すること",
  "areas": ["その月に特に動いた領域を以下から1〜4個選択: 💼 仕事, 🎧 制作, 🎨 創作, 🛋️ 環境, 📝 実務, 🎮 文化, 🌿 身体, 🤝 対人"],
  "rhythm": "その月の全体的な生活リズム・傾向を以下から1つ選択: 🌱 立て直し・前進, 🌿 安定・日常, 🌊 波乱・養生中心, 🔥 集中・制作月"
}
\`\`\`

# ${monthStr} 月間ハイライト＆思い出ジャーナル

---

## 🌟 今月の主要トピック
- **仕事**: （本業での主要な動き・評価・手応え・フィードバック）
- **制作**: （専門スキル開発、DTM/DAW、作曲・編曲、楽器練習、音響分析）
- **創作**: （趣味としての小説執筆、絵・スケッチ・イラストなどの表現活動）
- **住環境・生活基盤**: （生活や作業環境の骨格を整えた環境改善）
- **カルチャー・体験**: （ゲーム、アニメ、映画、読書鑑賞、家族・知人との交流等のインプット）
- **心身と生活リズム**: （体調の波や生活リズムの客観的傾向）

---

## 📌 主な活動とトピック
### 仕事
- （提出・完了した主要成果、および業務上の気づき・方針決定に厳選）
### 個人開発・重要プロジェクト
- （生活基盤や仕組みの整理・機能改善など、主要マイルストーンのみ）
### 住環境・生活基盤
- （生活の質や作業効率を向上させた環境整備・重要手続きのみ）

---

## 🎨 制作・創作＆カルチャー
### 制作活動（専門スキル・自己研鑽）
- （楽曲分析、制作環境整備、着想を得た鑑賞体験など）
### 創作活動（趣味の表現活動）
- （小説執筆、イラスト・絵画、世界観設定の着想など）
### ゲーム・作品体験（インプット）
- （没頭したゲーム体験、心に残った作品など。タイトルを羅列せず印象深いエピソードにフォーカス）

---

## 🌿 心身のリズムと暮らしの記録
### 体調の波と休息
- （些細な不調を排し、月全体の大きな体調の波と休養の実態を無理な美談化なしに等身大で記録）
### 生活リズムと日常の気づき
- （活動時間帯の課題や反省、自発的に掴んだ生活改善の意識）

---

## 🧭 月末リフレクション
（※過剰な総括ポエムやお世辞は書かないこと。日報記録から読み取れる本人の翌月への意識、課題、自然体の見通しを2〜3文で端的に記述）`;

  return fetchGeminiTextWithRetry(env, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      thinkingConfig: { thinkingBudget: 0 }
    }
  });
}
