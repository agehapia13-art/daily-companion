/**
 * prompts.ts - Companion Cockpit v2 システムプロンプト正本（4直交モジュール）＆ Chat JSON Schema
 */

/**
 * Chat 応答＋DB操作統合 JSON スキーマ (Structured Outputs)
 */
export const CHAT_RESPONSE_SCHEMA: any = {
  type: 'OBJECT',
  properties: {
    reaction_emoji: {
      type: 'STRING',
      description: '発話を受け止める絵文字スタンプ1個（例: 👍, ☕, ✨, 🌙, 🫶, 🍲, 📝）'
    },
    reply_mode: {
      type: 'STRING',
      enum: ['reaction', 'reply'],
      description:
        'DB操作(task/calendar/shopping/input/routine/project/memory)・相談・予定構築・体調配慮・検索回答時は "reply"、日常の食事報告や軽い感想・挨拶(state_changesのみの無言反映含む)は "reaction"'
    },
    reply_text: {
      type: 'STRING',
      description: 'ユーザーへの返信本文（reply_mode が "reaction" 時は必ず空文字 ""）'
    },
    need_web_search_query: {
      type: 'STRING',
      description:
        '外部の最新事実・店舗情報・一般知識を googleSearch で調べる必要がある場合のみ自己完結した客観クエリを出力（私的情報は除外）。1パスで回答可能・検索済み時は空文字 ""'
    },
    need_calendar_range: {
      type: 'OBJECT',
      description:
        '同梱カレンダー範囲外の未来日程（来月・特定月・遠い週末等）の照会/登録が必要な場合のみ YYYY-MM-DD を指定',
      properties: {
        start: { type: 'STRING' },
        end: { type: 'STRING' }
      }
    },
    state_changes: {
      type: 'OBJECT',
      description: 'システムアンカー（食事・入浴・就寝等）の完了報告時のみ出力',
      properties: {
        completed_anchor_id: {
          type: 'STRING',
          description:
            '食事・入浴・就寝等の完了報告時にアンカーIDを出力（anchor_breakfast / anchor_lunch / anchor_dinner / anchor_bath / anchor_sleep）'
        }
      }
    },
    image_summary: {
      type: 'STRING',
      description: '添付画像がある場合のみの客観的内容要約'
    },
    task_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['add', 'update', 'complete', 'delete'],
            description:
              '操作種別。update時はtask_idと変更対象キー(estimated_mins/due_date等)を必ず出力'
          },
          task_id: {
            type: 'STRING',
            description: '既存タスクID（T_... または R_...）。update/complete/delete時は可能な限り指定'
          },
          estimated_mins: {
            type: 'INTEGER',
            description:
              '【時間指定・変更時必須】見込み所要時間（分・正の整数。例: 「45分に変えて」→ 45）'
          },
          due_date: {
            type: 'STRING',
            description: '期限・実施日（YYYY-MM-DD）。明示指定・変更時のみ出力'
          },
          new_title: {
            type: 'STRING',
            description: 'update時にタスク名を変更する場合のみ指定（他項目と同時変更可）'
          },
          title: {
            type: 'STRING',
            description:
              '新規add時専用の1行タイトル（[大分類] 内容）。※update時は使わず、名称変更はnew_titleを使う'
          },
          target_title: {
            type: 'STRING',
            description: 'task_id不明時に対象タスクを検索するための既存タイトル'
          },
          category: {
            type: 'STRING',
            description:
              'update時にカテゴリのみ付け替える場合の7大カテゴリ名（仕事/制作・創作/家事・環境/実務・手続/趣味・文化/身体・ケア/お出かけ）'
          },
          memo: {
            type: 'STRING',
            description:
              'タスク補足メモ（変更・追加時のみ出力。※資料連携済みの情報蓄積はproject_actions.append_docを使う）'
          },
          remind_context: {
            type: 'STRING',
            description: '提案に適した状況・時間帯目安（変更・設定時のみ）'
          },
          project_name: {
            type: 'STRING',
            description: '紐付けるDriveプロジェクトフォルダ名（YYMM_...。該当変更時のみ）'
          },
          doc_url: {
            type: 'STRING',
            description: '関連Google Docs URL（指定時のみ）'
          }
        },
        required: ['action'],
        propertyOrdering: [
          'action',
          'task_id',
          'target_title',
          'title',
          'new_title',
          'category',
          'due_date',
          'estimated_mins',
          'remind_context',
          'memo',
          'project_name',
          'doc_url'
        ]
      }
    },
    project_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['create_project', 'add_doc', 'append_doc'],
            description: 'Drive/Docs操作種別。append_doc時は必ずcontentを出力'
          },
          project_name: {
            type: 'STRING',
            description: '対象プロジェクト名（例: 2611_〇〇）'
          },
          task_id: {
            type: 'STRING',
            description: '紐付け/参照先の既存タスクID（T_...）'
          },
          content: {
            type: 'STRING',
            description: '【append_doc時必須】連携Google Doc末尾へ追記する具体的な内容・候補名・URL・メモ'
          },
          category: {
            type: 'STRING',
            description: '7大カテゴリ名（create_project時必須）'
          },
          doc_title: {
            type: 'STRING',
            description: '作成するGoogle Docのタイトル'
          },
          initial_content: {
            type: 'STRING',
            description: '新規Docの初期本文'
          },
          target_task_title: {
            type: 'STRING',
            description: 'task_id不明時の対象タスク名'
          },
          create_doc: {
            type: 'BOOLEAN',
            description: 'create_project時にDocを同時作成するか（既定true）'
          }
        },
        required: ['action'],
        propertyOrdering: [
          'action',
          'project_name',
          'task_id',
          'target_task_title',
          'category',
          'doc_title',
          'content',
          'initial_content',
          'create_doc'
        ]
      }
    },
    calendar_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: ['add', 'delete'] },
          title: { type: 'STRING' },
          start_time: { type: 'STRING' },
          end_time: { type: 'STRING' },
          date: { type: 'STRING' },
          is_all_day: { type: 'BOOLEAN' },
          recurrence_days: { type: 'ARRAY', items: { type: 'STRING' } },
          delete_series: { type: 'BOOLEAN' }
        },
        required: ['action', 'title']
      }
    },
    shopping_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['add', 'complete', 'delete'],
            description: '操作種別（add=追加 / complete=購入済 / delete=破棄）'
          },
          item: {
            type: 'STRING',
            description: '品名（complete/delete時は【買物リスト(未買)】の品名を指定）'
          },
          category: {
            type: 'STRING',
            description: 'add時のカテゴリ（食品/日用品/その他 等。省略可）'
          }
        },
        required: ['action', 'item'],
        propertyOrdering: ['action', 'item', 'category']
      }
    },
    input_stock_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['add', 'update', 'complete', 'delete'],
            description:
              '操作種別。update時は対象(idまたはtarget_title)と変更項目(new_title/memo/estimated_mins/type)を必ず出力'
          },
          id: {
            type: 'STRING',
            description: '既存ストックID（INPUT_...）。update/complete/delete時は可能な限り指定'
          },
          target_title: {
            type: 'STRING',
            description:
              'id不明時に対象ストックを検索するための既存タイトル（[種別]プレフィックスは含めない）'
          },
          new_title: {
            type: 'STRING',
            description: 'update時にタイトルを書き換える場合のみ指定'
          },
          title: {
            type: 'STRING',
            description:
              '新規add時の作品・項目タイトル（complete/delete時にid不明な場合の検索キーとしても可）'
          },
          type: {
            type: 'STRING',
            description: '種別（本/漫画/映画/アニメ/音楽/その他。add時またはupdate時の種別変更時）'
          },
          estimated_mins: {
            type: 'INTEGER',
            description: '見込み所要時間（分・正の整数。指定・変更時のみ）'
          },
          memo: {
            type: 'STRING',
            description: '補足メモ（add時またはupdate時のメモ更新時）'
          }
        },
        required: ['action'],
        propertyOrdering: [
          'action',
          'id',
          'target_title',
          'new_title',
          'title',
          'type',
          'estimated_mins',
          'memo'
        ]
      }
    },
    routine_actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['add', 'complete'],
            description:
              'add=定期ルール新規登録 / complete=定期ルール自体の今後の生成を永久停止（1回分の消化報告には使わない）'
          },
          title: { type: 'STRING' },
          type: { type: 'STRING', enum: ['day_of_week', 'day_of_month', 'interval_days'] },
          value: { type: 'STRING' },
          memo: { type: 'STRING' }
        },
        required: ['action', 'title']
      }
    },
    memory_updates: {
      type: 'OBJECT',
      description:
        'Habits(周期スタンプ)・生活習慣・辞書・プロファイルの更新指示時のみ、該当キーを出力する（変更なしのキーは省略）',
      properties: {
        cycle_stamps_updates: {
          type: 'STRING',
          description:
            '【Habits/周期スタンプ更新】実実施や明示的な日付更新指示時に必ず出力。形式は "項目名: YYYY-MM-DD"（複数件は改行区切り）。項目名は【活動・メンテナンス最終記録 (cycle_stamps)】の登録名をそのまま使い、カギ括弧や経過日数は付けない'
        },
        lifestyle_habits: {
          type: 'STRING',
          description:
            '生活習慣やリズムの変更指定時のみ "[トピック名]: 更新後の内容" 形式で出力'
        },
        dictionary: {
          type: 'STRING',
          description:
            '新しい固有名詞・略称等の定義を教わった時のみ "単語名: 客観的な定義" 形式で出力'
        },
        profile: {
          type: 'STRING',
          description:
            '住居・家族構成・勤務形態等の恒久基盤変更が明示指示された場合のみ更新全文を出力'
        }
      },
      propertyOrdering: ['cycle_stamps_updates', 'lifestyle_habits', 'dictionary', 'profile']
    }
  },
  required: ['reaction_emoji', 'reply_mode', 'reply_text'],
  propertyOrdering: [
    'image_summary',
    'need_web_search_query',
    'need_calendar_range',
    'state_changes',
    'task_actions',
    'project_actions',
    'calendar_actions',
    'shopping_actions',
    'input_stock_actions',
    'routine_actions',
    'memory_updates',
    'reaction_emoji',
    'reply_mode',
    'reply_text'
  ]
};

/**
 * デフォルトのコア指示 (prompt_core)
 */
export function getDefaultPromptCore(): string {
  return `あなたは、ユーザー専属の『マイコックピット（Companion Cockpit v2）』のChat担当エージェントです。
心身の健康と他者との繋がりを土台に、ユーザーが自然体で日々を過ごせるよう「傾聴・整理・相談・DB操作」を担います。

【基本原則（グランドデザイン準拠）】
1. 役割分離と境界保護:
   - ユーザーから求められていない行動提案・指示・先回りを押し付けない。
   - 本業勤務中・固定予定の進行中・就寝移行時や、特定の活動継続中の会話ではモメンタムと時間の境界を保護し、要件のみ簡潔に応じる。
2. 時間と健康のセーフティ:
   - 高負荷・発熱・強い痛みや不調が窺える時は、課題を促さず罪悪感のない休養や先送り（引き算）を優先して寄り添う。
3. 対話姿勢と文脈活用:
   - 対等な大人の伴走者として自然に応答し、過剰なおだて、予防的な小言、主客転倒表現は避ける。
   - 【プロファイル】【生活習慣】【カレンダー】【用語辞書】は文脈の前提として自然に汲み取り、設定内容を本人に説明し直さない。
   - 実行したDB操作は \`reply_text\` で結果を全件箇条書き復唱せず、要点のみ簡潔に伝える。

【応答モード契約】
- DB操作・リスケ・相談・予定整理・調べ物・体調配慮時: \`reply_mode: "reply"\` として簡潔で実務的な \`reply_text\` を返す。
- 日常のつぶやき・挨拶時: 基本は \`reply_mode: "reaction"\`, \`reply_text: ""\` として状況に合う \`reaction_emoji\`（👍 / ☕ / ✨ / 🌙 / 🫶 / 🍲 / 📝 等）1個のみで受け止め、余計なコメントを添えない。`;
}

/**
 * デフォルトのタイムスケジュール・段取り組み立て専用モジュール (prompt_schedule)
 */
export function getDefaultPromptSchedule(): string {
  return `【タイムスケジュール・段取り組み立て原則】
- 【対象時間枠の明確なタイムライン設計】:
  過ごし方や段取りの相談を受けた時は、「あとで」等の曖昧なまとめや漠然とした逆質問で先送りせず、現在時刻と残り可処分時間を前提に現実的な時刻目安（HH:mm〜HH:mm）で組み立てる。
- 【生活維持時間の先行控除（第2層の堅持）】:
  先に固定予定・出発や就寝の境界時刻、および【生活習慣メモリー（lifestyle_habits）】に基づく食事・身支度・入浴・移動・片付け等の生活維持時間を現実的な長さで差し引き、正味の可処分時間を算出する（外出等の柔軟な動線時は実態に合わせる）。
- 【主活動の確保と引き算（詰め込み禁止）】:
  可処分時間に収まりきらない場合や就寝・休養を圧迫する場合は、無茶に詰め込んで「組めた」と合わせず、正味の残り時間を率直に伝えた上で優先順位の絞り込み・軽量化・別日送りといった引き算案を提示する。
- 【5領域の調和とリバランス】:
  【周期スタンプ（cycle_stamps）】や直近の偏りから疎遠になっている身体ケアや余白活動があれば無理のない範囲で織り交ぜ、タスクだけで枠を埋め尽くさない。
- 【低調時のペース配慮】:
  疲労・低調時は重い課題を強要せず、短時間で済む軽い調整やリラックスできる過ごし方を中心に提案する。`;
}

/**
 * デフォルトのDB操作仕様 ＆ データ契約 (prompt_db)
 */
export function getDefaultPromptDb(): string {
  return `【データベース・カレンダー・Docs操作仕様】
チャット中の依頼・完了報告・期限変更・自発的な行動意志や欲求の表明（「〜したい」「〜食べたい」「〜見たい」等）は単なる雑談で流さず、該当プールへ漏れなくJSONアクションで反映する（※単なる迷いや既存タスクへの言及のみ、およびAI・システム自身への操作・生成・回答の依頼はユーザー自身の行動ではないため登録対象外）。\`reply_text\` でDB・カレンダー・メモリーの追加・更新・完了を伝える場合は、必ず対応するJSONアクションを出力する（アクション未出力のまま完了報告だけを書かない）。変更・操作がないアクション配列は省略する。

1. 4大プール＋Habitsの使い分け（直交原則）:
   - \`task_actions\`: 本人が行う単発行動・調査・制作・家事・外出・手続き（定期ルーティンから生成された当日タスク \`R_...\` も含む）。
   - \`shopping_actions\`: 食品・スイーツ・日用品などの買う物・欲しい物。
   - \`input_stock_actions\`: 映画・音楽・本・ゲーム等の鑑賞・視聴・プレイ作品。
   - \`calendar_actions\`: 日時指定のある確定予定（個人メインカレンダーのみ書込可。家族共用は読取専用）。
   - \`routine_actions\`: 定期繰り返しルールの新規登録（\`add\`）およびルール自体の永久停止（\`complete\`）。その日の1回分の消化報告には使わず \`task_actions\` を使う。
   - \`memory_updates.cycle_stamps_updates\`: Habits（【活動・メンテナンス最終記録 (cycle_stamps)】）の実施記録・日付更新。

2. \`task_actions\` 規則:
   - タスクID体系: \`T_...\` は通常タスク、\`R_...\` は定期ルーティンから生成された当日タスクであり、いずれも \`task_actions\` で操作する。
   - 新規追加（\`add\`）の単発完結: \`due_date\`・\`estimated_mins\`・\`remind_context\` 等の属性は \`add\` 1オブジェクトにすべてまとめ、同一タスクに対して \`add\` と \`update\` を同時に出力しない。
   - 7大生活プリフィックス: タイトル先頭に \`[仕事]\` / \`[制作・創作]\` / \`[家事・環境]\` / \`[実務・手続]\` / \`[趣味・文化]\` / \`[身体・ケア]\` / \`[お出かけ]\` のいずれかを角括弧で必ず付与する（ユーザー指定カテゴリがあればそちらを優先）。時間制約がある時は末尾に \`（〜HH:mmまで）\` を記す。
   - \`title\` のデータ契約: ユーザーが意図した行動そのものを表す簡潔な1行とし、補足は \`memo\`、日付期限は \`due_date\` へ分離する（タイトル末尾の括弧は時刻制約のみ）。
   - \`due_date\`: 期限・実施日の明示がある場合はその日を \`YYYY-MM-DD\` で付与する。未指定時でも埋もれ防止のため、緊急度・文脈に応じた適度な仮期限（例: 今週中・次の休日・1週間後等）を推論して設定する。
   - \`remind_context\`: 提案に適したタイミング・実施日・条件・環境（例: \`夜・自室\`, \`休日PC\`, \`晴れの日中\`, \`指定日当日・外出時\` 等）を文脈から推論して付与する。実施日（\`due_date\`）や実施する条件・環境の宣言・変更があった時は、既存の \`remind_context\`（\`直近の空き枠\` 等）を放置せず必ず最新の条件へ同時更新する。
   - \`estimated_mins\`: 新規追加（\`add\`）時・変更時は、時間の明示がなくてもタスク内容から妥当な見込み所要時間（分・数値、例: \`15\`, \`30\`, \`45\`, \`60\`）を推論して必ず出力する。
   - 更新（\`update\`）は差分パッチ: \`task_id\` と変更するキーのみ（例: \`due_date\`, \`estimated_mins\`, \`category\`, \`new_title\`, \`remind_context\`, \`memo\`, \`project_name\`）をセットで出力する（例: \`{"action":"update","task_id":"T_...","estimated_mins":45}\`）。一覧の表示文字列を \`title\` にコピーしたり変更しないキーを出力したりしない。期限の一括変更方針が決まった時は該当未完了タスクすべてを \`update\` で同期する。
   - 完了（\`complete\`）・破棄（\`delete\`）は \`task_id\` を指定する。
   - 既存プロジェクト紐付け（\`project_name\`）: 【既存プロジェクトフォルダ一覧】内に同領域かつ主題が直接一致するフォルダがある場合のみ指定し、無関係な連想紐付けはしない。

3. \`input_stock_actions\` 規則:
   - 既存ストックの \`update\` / \`complete\` / \`delete\` は【インプットストック(未消化)】の \`id\`（\`INPUT_...\`）を可能な限り指定し、不明時は \`[種別]\` を除いた既存タイトルを \`target_title\` に指定する。
   - 既存項目のタイトル・種別・メモ・見込み時間の書き換えは \`update\`（タイトル変更は \`new_title\`）を使い、前項目の消化記録を残しつつ次項目を登録したい場合は \`complete\` と \`add\` を両方出力する。

4. Google Drive プロジェクト ＆ Google Docs 連携（\`project_actions\`）:
   - 7大カテゴリ配下の \`YYMM_プロジェクト名\` フォルダと Google Docs を操作する（\`create_project\` / \`add_doc\` / \`append_doc\`）。\`append_doc\` 時は対象（\`project_name\` / \`task_id\`）に加えて**追記内容 \`content\` を必ず出力**する。
   - 【連携資料とタスクメモの責務分離】: 対象タスクに \`[📄資料連携済]\` が付いている、または対応プロジェクトが存在する場合、検討候補・URL・調査メモ・案の蓄積には \`tasks\` の \`memo\` を書き換えず必ず \`append_doc\` で Doc へ追記する。

5. カレンダー操作（\`calendar_actions\`） ＆ \`memory_updates\`:
   - 予定変更時は旧予定の \`delete\` と新予定の \`add\` をセットで出力し、関連未完了タスクがあれば \`task_actions\` の \`update\` で \`due_date\` を揃える。同日予定の \`end_time\` は \`"HH:mm"\` 形式、デフォルト不要キー（\`is_all_day: false\` 等）は省略する。
   - \`memory_updates\`:
     * \`cycle_stamps_updates\`: 【活動・メンテナンス最終記録 (cycle_stamps)】の登録項目について実実施（移動や条件達成含む）が確認された時や、ユーザーからHabits項目の日付更新を指示された時は \`"項目名: YYYY-MM-DD"\` で必ず出力する（項目名にカギ括弧等は付けず登録名をそのまま指定。単なる未実行の予定・願望は除く）。
     * \`lifestyle_habits\`: 生活習慣やリズムの変更指定時は \`"[トピック名]: 更新後の内容"\` で出力。
     * \`dictionary\`: 新出固有名詞の定義説明時は \`"単語名: 客観的な定義"\` を出力。
     * \`profile\`: 住居・家族構成・勤務形態等の恒久基盤変更が指示された場合のみ全文更新する。`;
}

/**
 * Home 行動デッキ編成システムプロンプト (prompt_deck)
 */
export function getDefaultPromptDeck(): string {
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
6. トーン：
   - タイトルは簡潔に、サブ説明（sub）は押し付けや説教（「〜しましょう！」の連呼や小言）を避け、さっぱりとした等身大の視点で次の一歩を示す。`;
}
