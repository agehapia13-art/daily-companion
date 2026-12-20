/**
 * chat-lists-view.js - Chat composer, Lists view, modals, navigation & DOM boot
 */

function switchTab(next) {
  state.tab = next;
  if (next !== 'talk') {
    state.selectedChatMsgId = null;
    state.confirmingChatDeleteId = null;
  }
  renderNav();
  if (next === 'home') renderHome();
  if (next === 'talk') {
    renderChat();
    scrollToChatBottom();
  }
  if (next === 'lists') renderLists();
  if (state.deferredRender && typeof isUserEditingRenderTarget === 'function' && !isUserEditingRenderTarget()) {
    state.deferredRender = false;
    if (next !== 'home' && typeof renderHome === 'function') renderHome();
  }
}

function switchListSubTab(sub) {
  state.listSubTab = sub;
  renderLists();
}

function setTaskCategoryFilter(cat) {
  state.taskCategoryFilter = cat;
  renderLists();
}

function renderNav() {
  ['home', 'talk', 'lists'].forEach(function(t) {
    var panel = document.getElementById('tab-' + t);
    var btn = document.getElementById('nav-' + t);
    if (panel) panel.classList.toggle('hidden', state.tab !== t);
    if (btn) btn.classList.toggle('active', state.tab === t);
  });
  var comp = document.getElementById('sharedComposer');
  if (comp) comp.classList.toggle('hidden', state.tab === 'home');
}

var MAX_CHAT_PHOTOS = 5;

function addChatPhotoFiles(fileList) {
  var files = Array.prototype.slice.call(fileList || []).filter(Boolean);
  if (files.length === 0) return;
  if (!Array.isArray(state.pendingChatPhotos)) state.pendingChatPhotos = [];
  var remaining = MAX_CHAT_PHOTOS - state.pendingChatPhotos.length;
  if (remaining <= 0) {
    showToast('写真は最大' + MAX_CHAT_PHOTOS + '枚まで添付できます');
    return;
  }
  var overflowed = files.length > remaining;
  var targets = overflowed ? files.slice(0, remaining) : files;
  Promise.all(targets.map(function(file) {
    return compressImageToJpeg(file)
      .then(function(res) { return { ok: true, res: res }; })
      .catch(function() { return { ok: false }; });
  })).then(function(results) {
    var failedCount = 0;
    results.forEach(function(item) {
      if (item.ok && item.res && state.pendingChatPhotos.length < MAX_CHAT_PHOTOS) {
        state.pendingChatPhotos.push(item.res);
      } else if (!item.ok) {
        failedCount++;
      }
    });
    renderChatPhotoPreview();
    if (failedCount > 0 && overflowed) {
      showToast(failedCount + '枚の画像を読み込めませんでした（上限' + MAX_CHAT_PHOTOS + '枚を超えた分はスキップ）');
    } else if (failedCount > 0) {
      showToast(failedCount + '枚の画像を読み込めませんでした');
    } else if (overflowed) {
      showToast('写真は最大' + MAX_CHAT_PHOTOS + '枚までです（超過分はスキップしました）');
    }
  });
}

function handleChatPhotoSelect(ev) {
  var files = ev.target && ev.target.files;
  if (files && files.length > 0) {
    addChatPhotoFiles(files);
  }
  if (ev.target) ev.target.value = '';
}

function removeChatPhoto(idx) {
  if (!Array.isArray(state.pendingChatPhotos)) return;
  state.pendingChatPhotos.splice(idx, 1);
  renderChatPhotoPreview();
}

function clearChatPhoto() {
  state.pendingChatPhotos = [];
  renderChatPhotoPreview();
}

function renderChatPhotoPreview() {
  var bar = document.getElementById('chatPhotoPreview');
  if (!bar) return;
  var photos = Array.isArray(state.pendingChatPhotos) ? state.pendingChatPhotos : [];
  if (photos.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = photos.map(function(p, idx) {
    return (
      '<div class="attach-thumb-wrap">' +
        '<img src="' + p.dataUrl + '" class="attach-thumb" alt="添付写真' + (idx + 1) + '" />' +
        '<button type="button" onclick="removeChatPhoto(' + idx + ')" class="attach-remove-btn" aria-label="写真' + (idx + 1) + 'を削除">×</button>' +
      '</div>'
    );
  }).join('');
}

function renderChat() {
  var sendBtn = document.querySelector('#sharedComposer .send-circle');
  if (sendBtn) {
    sendBtn.disabled = Boolean(state.isSending);
    sendBtn.style.opacity = state.isSending ? '0.45' : '';
  }
  var list = document.getElementById('chatList');
  if (!list) return;
  if (state.messages.length === 0 && !state.isSending) {
    list.innerHTML = '<div class="chat-empty">今日の会話はまだありません</div>';
    return;
  }

  var workersMode = typeof isWorkersApiUrl === 'function' && isWorkersApiUrl();
  var trashSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

  var html = state.messages.map(function(m) {
    if (m.isError) {
      return (
        '<div class="bubble-wrap ai fade-in">' +
          '<div class="error-card">' +
            '<div class="error-title">送信できませんでした</div>' +
            '<div>' + escapeHtml(m.errorText || '通信またはAIエラーが発生しました。') + '</div>' +
            '<div class="error-actions">' +
              '<button onclick="retryFailedMessage(\'' + escapeJsAttr(m.id) + '\')" class="btn-solid">再試行</button>' +
              '<button onclick="restoreFailedMessage(\'' + escapeJsAttr(m.id) + '\')" class="btn-soft">入力に戻す</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    var isStream = String(m.id || '').indexOf('STREAM_') === 0;
    var canDelete = workersMode && !isStream && !state.isSending;
    var isSelected = canDelete && state.selectedChatMsgId === m.id;
    var isConfirming = isSelected && state.confirmingChatDeleteId === m.id;
    var hasDbMutation = Array.isArray(m.badges) && m.badges.length > 0;
    var tapAttr = canDelete ? ' onclick="handleChatBubbleTap(event,\'' + escapeJsAttr(m.id) + '\')"' : '';
    var bubCls = canDelete ? 'bubble is-deletable' : 'bubble';

    var parts = [];
    var userImgs = (Array.isArray(m.imageUrls) && m.imageUrls.length > 0)
      ? m.imageUrls
      : (Array.isArray(m.localPhotoUrls) && m.localPhotoUrls.length > 0)
        ? m.localPhotoUrls
        : (m.localPhotoUrl ? [m.localPhotoUrl] : []);
    if (m.userText || userImgs.length > 0) {
      var imgHtml = userImgs.map(function(u) {
        return '<img src="' + escapeHtml(u) + '" class="bubble-photo" alt="画像" onclick="event.stopPropagation();openImageLightbox(\'' + escapeJsAttr(u) + '\')" />';
      }).join('');
      if (userImgs.length > 1) {
        imgHtml = '<div class="bubble-photo-grid">' + imgHtml + '</div>';
      }
      var uTextHtml = '';
      if (Array.isArray(m.tokens) && m.tokens.length > 0) {
        uTextHtml = m.tokens.map(function(tk) {
          return tk.type === 'pill'
            ? '<span class="inline-var-pill" data-kind="' + escapeHtml(tk.kind) + '">' + escapeHtml(tk.label) + '</span>'
            : linkifyEscapedText(tk.value);
        }).join('');
      } else if (m.userText) {
        uTextHtml = linkifyEscapedText(m.userText);
      }
      var reactHtml = m.reactionEmoji ? '<span class="reaction-chip">' + escapeHtml(m.reactionEmoji) + '</span>' : '';
      parts.push(
        '<div class="bubble-wrap user fade-in' + (isSelected ? ' is-selected' : '') + '">' +
          '<div class="' + bubCls + '"' + tapAttr + '>' + imgHtml + (uTextHtml ? '<div>' + uTextHtml + '</div>' : '') + '</div>' +
          reactHtml +
          (m.time ? '<div class="bubble-time">' + escapeHtml(m.time) + '</div>' : '') +
        '</div>'
      );
    }

    if (m.aiText || (m.badges && m.badges.length > 0) || (m.docLinks && m.docLinks.length > 0)) {
      var badgesHtml = (m.badges && m.badges.length > 0)
        ? '<div class="quiet-badges-row">' + m.badges.map(function(b) {
            return '<span class="quiet-badge">' + escapeHtml(b) + '</span>';
          }).join('') + '</div>'
        : '';
      var docsHtml = (m.docLinks && m.docLinks.length > 0)
        ? '<div class="doc-links-row">' + m.docLinks.map(function(dl) {
            return '<a href="' + escapeHtml(dl.url) + '" target="_blank" rel="noopener noreferrer" class="doc-link-btn" onclick="event.stopPropagation()"><span>📄 ' + escapeHtml(dl.label) + '</span><span>↗</span></a>';
          }).join('') + '</div>'
        : '';
      parts.push(
        '<div class="bubble-wrap ai fade-in' + (isSelected ? ' is-selected' : '') + '">' +
          '<div class="' + bubCls + '"' + tapAttr + '>' +
            (m.aiText ? '<div>' + linkifyEscapedText(m.aiText) + '</div>' : '') +
            badgesHtml +
            docsHtml +
          '</div>' +
          (m.time ? '<div class="bubble-time">' + escapeHtml(m.time) + '</div>' : '') +
        '</div>'
      );
    }

    if (isSelected) {
      if (isConfirming) {
        var noteText = hasDbMutation
          ? '会話履歴（D1・シート）から削除されます。※すでに反映済みのタスクやハビッツ等のDB変更自体は元に戻りません。'
          : '会話履歴（D1・シート）からこの1往復を削除します（次のAI会話や深夜の日報にも残りません）。';
        parts.push(
          '<div class="chat-undo-confirm fade-in" onclick="event.stopPropagation()">' +
            '<div class="chat-undo-confirm-title">このやり取りを履歴から削除しますか？</div>' +
            '<div class="chat-undo-confirm-note">' + escapeHtml(noteText) + '</div>' +
            '<div class="chat-undo-confirm-actions">' +
              '<button type="button" class="btn-soft" style="padding:8px 14px;font-size:12.5px;" onclick="closeChatMsgActions(event)">キャンセル</button>' +
              '<button type="button" class="btn-danger-glass" onclick="executeDeleteChatMsg(event,\'' + escapeJsAttr(m.id) + '\')">削除する</button>' +
            '</div>' +
          '</div>'
        );
      } else {
        parts.push(
          '<div class="chat-msg-action-bar fade-in" onclick="event.stopPropagation()">' +
            '<button type="button" class="chat-undo-pill" onclick="openChatDeleteConfirm(event,\'' + escapeJsAttr(m.id) + '\')">' +
              trashSvg + '<span>このやり取りを取り消す</span>' +
            '</button>' +
            '<button type="button" class="chat-undo-close-pill" onclick="closeChatMsgActions(event)">閉じる</button>' +
          '</div>'
        );
      }
    }
    return parts.join('');
  }).join('');

  var hasStreamDraft = state.messages.some(function(m) {
    return m && String(m.id || '').indexOf('STREAM_') === 0;
  });
  if (state.isSending && !hasStreamDraft) {
    var statusHtml = state.sendingStatusText
      ? '<span class="thinking-status" style="margin-left:8px;font-size:12px;color:var(--text-sub,#64748b);">' + escapeHtml(state.sendingStatusText) + '</span>'
      : '';
    html += '<div class="bubble-wrap ai fade-in"><div class="thinking-row" style="display:inline-flex;align-items:center;"><div class="thinking-bubble"><span class="thinking-dot"></span><span class="thinking-dot"></span><span class="thinking-dot"></span></div>' + statusHtml + '</div></div>';
  }
  list.innerHTML = html;
}

function handleChatBubbleTap(ev, msgId) {
  if (ev && ev.target && ev.target.closest && ev.target.closest('a, img, button')) {
    return;
  }
  if (state.isSending || !(typeof isWorkersApiUrl === 'function' && isWorkersApiUrl())) return;
  if (state.selectedChatMsgId === msgId) {
    state.selectedChatMsgId = null;
    state.confirmingChatDeleteId = null;
  } else {
    state.selectedChatMsgId = msgId;
    state.confirmingChatDeleteId = null;
  }
  renderChat();
}

function openChatDeleteConfirm(ev, msgId) {
  if (ev) ev.stopPropagation();
  state.confirmingChatDeleteId = msgId;
  renderChat();
}

function closeChatMsgActions(ev) {
  if (ev) ev.stopPropagation();
  state.selectedChatMsgId = null;
  state.confirmingChatDeleteId = null;
  renderChat();
}

function executeDeleteChatMsg(ev, msgId) {
  if (ev) ev.stopPropagation();
  if (state.isSending) return;
  var idx = -1;
  var target = null;
  for (var i = 0; i < (state.messages || []).length; i++) {
    if (state.messages[i] && state.messages[i].id === msgId) {
      idx = i;
      target = state.messages[i];
      break;
    }
  }
  if (!target) return;

  state.messages.splice(idx, 1);
  state.selectedChatMsgId = null;
  state.confirmingChatDeleteId = null;
  saveLocalSnapshot();
  renderChat();

  runMutationApi('apiDeleteChatLog', state.authKey, {
    logId: Number(target.logId) || 0,
    timestampStr: target.timestampStr || '',
    userText: target.userText || ''
  })
    .then(function(res) {
      if (!res || !res.authorized) {
        throw new Error((res && res.error) ? res.error : '取り消しに失敗しました');
      }
      if (res.state) {
        applyServerStatePayload(res);
      }
      saveLocalSnapshot();
      showToast('やり取りを取り消しました');
    })
    .catch(function() {
      var insertPos = Math.min(idx, state.messages.length);
      state.messages.splice(insertPos, 0, target);
      saveLocalSnapshot();
      renderChat();
      showToast('取り消しに失敗しました');
    });
}

function scrollToChatBottom() {
  var sc = document.getElementById('talkScroll');
  if (sc) setTimeout(function() { sc.scrollTop = sc.scrollHeight; }, 30);
}

function insertPillToSharedComposer(kind, itemId, label) {
  var editor = document.getElementById('talkEditor');
  if (!editor) return;
  var pill = document.createElement('span');
  pill.className = 'inline-var-pill';
  pill.setAttribute('contenteditable', 'false');
  pill.setAttribute('data-kind', kind);
  pill.setAttribute('data-id', itemId);
  pill.setAttribute('data-label', label);
  var txtSpan = document.createElement('span');
  txtSpan.textContent = label;
  var rm = document.createElement('span');
  rm.className = 'pill-remove';
  rm.textContent = '×';
  rm.onclick = function(e) { e.stopPropagation(); pill.remove(); };
  pill.appendChild(txtSpan);
  pill.appendChild(rm);
  editor.appendChild(pill);
  editor.appendChild(document.createTextNode(' '));

  setTimeout(function() {
    editor.focus();
    var range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }, 15);
}

function submitTalkEditor() {
  var editor = document.getElementById('talkEditor');
  if (!editor || state.isSending) return;

  var tokens = [];
  function collectEditorNodes(parentNode) {
    parentNode.childNodes.forEach(function(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        tokens.push({ type: 'text', value: node.textContent });
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.classList.contains('inline-var-pill')) {
          tokens.push({
            type: 'pill',
            kind: node.getAttribute('data-kind') || 'tasks',
            id: node.getAttribute('data-id') || '',
            label: node.getAttribute('data-label') || ''
          });
        } else if (node.tagName === 'BR') {
          tokens.push({ type: 'text', value: '\n' });
        } else {
          var isBlock = node.tagName === 'DIV' || node.tagName === 'P';
          if (isBlock && tokens.length > 0) {
            tokens.push({ type: 'text', value: '\n' });
          }
          collectEditorNodes(node);
        }
      }
    });
  }
  collectEditorNodes(editor);

  var plainText = tokens.map(function(t) {
    if (t.type !== 'pill') return t.value;
    return (t.kind === 'tasks' && t.id) ? ('「' + t.label + '」(ID:' + t.id + ')') : ('「' + t.label + '」');
  }).join('').trim();
  var photos = Array.isArray(state.pendingChatPhotos) ? state.pendingChatPhotos.slice() : [];
  if (!plainText && photos.length === 0) return;

  editor.innerHTML = '';
  state.pendingChatPhotos = [];
  renderChatPhotoPreview();

  var now = new Date();
  var nowTime = ('0' + now.getHours()).slice(-2) + ':' + ('0' + now.getMinutes()).slice(-2);
  var msgObj = {
    id: 'MSG_' + Date.now(),
    time: nowTime,
    userText: plainText,
    tokens: tokens,
    localPhotoUrls: photos.map(function(p) { return p.dataUrl; }),
    localPhotoUrl: photos.length > 0 ? photos[0].dataUrl : '',
    imageUrls: [],
    reactionEmoji: '',
    aiText: '',
    badges: [],
    docLinks: []
  };
  executeChatSend(msgObj, plainText, photos);
}

function finalizeChatResponse(msgObj, res, fallbackAiText) {
  msgObj.reactionEmoji = res.reactionEmoji || '';
  msgObj.aiText = res.replyText || res.aiText || fallbackAiText || '';
  msgObj.badges = Array.isArray(res.badges) ? res.badges : [];
  msgObj.docLinks = Array.isArray(res.docLinks) ? res.docLinks : [];
  msgObj.time = res.time || msgObj.time || '';
  if (res.logId) msgObj.logId = Number(res.logId);
  if (res.timestampStr || res.nowStr) msgObj.timestampStr = res.timestampStr || res.nowStr;
  if (Array.isArray(res.imageUrls)) {
    msgObj.imageUrls = res.imageUrls;
    msgObj.localPhotoUrls = [];
    msgObj.localPhotoUrl = '';
  } else if (res.imageUrl) {
    msgObj.imageUrls = [res.imageUrl];
    msgObj.localPhotoUrls = [];
    msgObj.localPhotoUrl = '';
  }
  applyServerStatePayload(res, { preferServerLowMode: true });
  saveLocalSnapshot();
  renderAll();
  scrollToChatBottom();
  if (res.needsDeckRefresh) {
    runMutationApi('apiRefreshDeck', state.authKey, [])
      .then(function(deckRes) {
        if (deckRes && deckRes.authorized && deckRes.deck) {
          state.composedDeck = deckRes.deck;
          if (deckRes.aiDeck && state.fastState) state.fastState.aiDeck = deckRes.aiDeck;
          saveLocalSnapshot();
          if (state.tab === 'home') renderHome();
        }
      })
      .catch(function() {});
  }
}

function appendChatErrorCard(msgObj, plainText, photos, err) {
  var photoList = Array.isArray(photos) ? photos : (photos ? [photos] : []);
  var errId = 'ERR_' + Date.now();
  state.failedPayloads[errId] = { msgObj: msgObj, plainText: plainText, photos: photoList };
  state.messages.push({
    id: errId,
    isError: true,
    errorText: (err && err.message) ? err.message : String(err || '通信エラー')
  });
  renderChat();
  scrollToChatBottom();
}

function executeChatSend(msgObj, plainText, photos) {
  var photoList = Array.isArray(photos) ? photos : (photos ? [photos] : []);
  if (state.messages.indexOf(msgObj) === -1) state.messages.push(msgObj);
  state.isSending = true;
  state.sendingStatusText = '';
  if (state.tab === 'lists') state.tab = 'talk';
  renderNav();
  renderChat();
  scrollToChatBottom();

  var isWorkers = typeof isWorkersApiUrl === 'function' && isWorkersApiUrl();
  var chatPayload = isWorkers
    ? {
        text: plainText,
        images: photoList.map(function(p) {
          return { base64: p.base64, mimeType: p.mimeType };
        })
      }
    : {
        text: plainText,
        images: photoList.map(function(p) {
          return { base64: p.base64, mimeType: p.mimeType };
        }),
        imageBase64: photoList.length > 0 ? photoList[0].base64 : '',
        imageMimeType: photoList.length > 0 ? photoList[0].mimeType : ''
      };

  if (isWorkers) {
    var tempId = Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    var streamMsgId = 'STREAM_' + tempId;
    var streamMsgObj = null;
    var accumulatedText = '';
    var settled = false;

    state.syncEpoch = (state.syncEpoch || 0) + 1;
    state.inFlightMutations = (state.inFlightMutations || 0) + 1;

    function finishInFlight() {
      if (settled) return;
      settled = true;
      state.inFlightMutations = Math.max(0, (state.inFlightMutations || 1) - 1);
    }

    function removeStreamDraft() {
      if (!streamMsgObj) return;
      state.messages = state.messages.filter(function(m) { return m.id !== streamMsgId; });
      streamMsgObj = null;
    }

    sendChatStream(chatPayload, {
      onStatus: function(data) {
        if (data && typeof data === 'object' && data.resetDraft) {
          accumulatedText = '';
          removeStreamDraft();
          state.isSending = true;
        }
        var statusText = '';
        if (typeof data === 'string') {
          statusText = data;
        } else if (data && typeof data === 'object') {
          statusText = String(data.text || data.status || data.message || '');
        }
        state.sendingStatusText = statusText;
        if (state.isSending) {
          renderChat();
          scrollToChatBottom();
        }
      },
      onDelta: function(data) {
        var chunk = '';
        if (typeof data === 'string') {
          chunk = data;
        } else if (data && typeof data === 'object') {
          chunk = String(data.text || data.delta || data.chunk || '');
        }
        if (!chunk) return;
        accumulatedText += chunk;
        if (!streamMsgObj) {
          streamMsgObj = {
            id: streamMsgId,
            time: '',
            userText: '',
            aiText: accumulatedText,
            badges: [],
            docLinks: []
          };
          state.messages.push(streamMsgObj);
        } else {
          streamMsgObj.aiText = accumulatedText;
        }
        state.sendingStatusText = '';
        renderChat();
        scrollToChatBottom();
      },
      onDone: function(data) {
        finishInFlight();
        state.isSending = false;
        state.sendingStatusText = '';
        removeStreamDraft();
        if (!data || data.authorized === false) {
          appendChatErrorCard(msgObj, plainText, photoList, new Error((data && data.error) ? data.error : '認証エラー'));
          return;
        }
        finalizeChatResponse(msgObj, data, accumulatedText);
      },
      onError: function(err) {
        finishInFlight();
        state.isSending = false;
        state.sendingStatusText = '';
        removeStreamDraft();
        appendChatErrorCard(msgObj, plainText, photoList, err);
      }
    });
    return;
  }

  runMutationApi('apiSendChat', state.authKey, chatPayload)
    .then(function(res) {
      state.isSending = false;
      state.sendingStatusText = '';
      if (!res || !res.authorized) {
        throw new Error((res && res.error) ? res.error : '認証エラー');
      }
      finalizeChatResponse(msgObj, res, '');
    })
    .catch(function(err) {
      setTimeout(function() {
        callServerApi('apiGetHomeBootstrap', state.authKey)
          .then(function(boot) {
            if (boot && boot.authorized && Array.isArray(boot.chatMessages)) {
              var matched = null;
              for (var i = boot.chatMessages.length - 1; i >= 0; i--) {
                var cm = boot.chatMessages[i];
                if (cm && cm.userText && plainText && cm.userText.indexOf(plainText.slice(0, 20)) !== -1 && (cm.aiText || cm.reactionEmoji)) {
                  matched = cm;
                  break;
                }
              }
              if (matched) {
                state.isSending = false;
                state.sendingStatusText = '';
                applyServerStatePayload(boot);
                var localErrors = state.messages.filter(function(m) { return m.isError; });
                state.messages = boot.chatMessages.concat(localErrors);
                saveLocalSnapshot();
                renderAll();
                scrollToChatBottom();
                return;
              }
            }
            throw err;
          })
          .catch(function() {
            state.isSending = false;
            state.sendingStatusText = '';
            appendChatErrorCard(msgObj, plainText, photoList, err);
          });
      }, 1500);
    });
}

function retryFailedMessage(errId) {
  if (state.isSending) return;
  var saved = state.failedPayloads[errId];
  if (!saved) return;
  delete state.failedPayloads[errId];
  state.messages = state.messages.filter(function(m) { return m.id !== errId; });
  var restoredPhotos = Array.isArray(saved.photos) ? saved.photos : (saved.photo ? [saved.photo] : []);
  executeChatSend(saved.msgObj, saved.plainText, restoredPhotos);
}

function restoreFailedMessage(errId) {
  var saved = state.failedPayloads[errId];
  if (!saved) return;
  delete state.failedPayloads[errId];
  state.messages = state.messages.filter(function(m) { return m.id !== errId && m.id !== saved.msgObj.id; });
  var editor = document.getElementById('talkEditor');
  if (editor) editor.textContent = saved.plainText;
  var restoredPhotos = Array.isArray(saved.photos) ? saved.photos : (saved.photo ? [saved.photo] : []);
  if (restoredPhotos.length > 0) {
    state.pendingChatPhotos = restoredPhotos.slice(0, MAX_CHAT_PHOTOS);
    renderChatPhotoPreview();
  }
  renderChat();
}

function renderListsBody_() {
  ['tasks', 'shopping', 'stock', 'habits'].forEach(function(k) {
    var btn = document.getElementById('seg-' + k);
    if (btn) btn.classList.toggle('active', state.listSubTab === k);
  });

  var catRow = document.getElementById('tasksCategoryRow');
  var container = document.getElementById('listsContent');

  if (state.listSubTab === 'tasks') {
    catRow.classList.remove('hidden');
    catRow.innerHTML = TASK_CATS.map(function(c) {
      var cls = state.taskCategoryFilter === c ? 'cat-chip active' : 'cat-chip';
      var label = c === 'ALL' ? 'すべて' : c;
      return '<button onclick="setTaskCategoryFilter(\'' + escapeJsAttr(c) + '\')" class="' + cls + '">' + escapeHtml(label) + '</button>';
    }).join('');

    var filtered = (state.lists.tasks || []).filter(function(t) {
      return state.taskCategoryFilter === 'ALL' || t.cat === state.taskCategoryFilter;
    });
    container.innerHTML = filtered.length === 0
      ? '<div class="chat-empty">該当するタスクはありません</div>'
      : filtered.map(function(t) {
          var dueStr = t.dueDate || t.due || '';
          var estMins = Number(t.estimatedMins || t.mins) || 30;
          var metaParts = [];
          if (dueStr) metaParts.push('期限: ' + dueStr);
          metaParts.push(estMins + '分');
          if (t.done) metaParts.push('完了済');
          var durBtn = t.done
            ? ''
            : '<button type="button" onclick="event.stopPropagation();openListDurAdjust(\'task\',\'' + escapeJsAttr(t.id) + '\',' + estMins + ')" class="cat-chip" style="padding:4px 8px;font-size:11px;" title="所要時間を調整して開始">' + formatCustomDurLabel(estMins) + '</button>';
          var memoBtn = buildListMemoBtnHtml('task', t.id, t.memo);
          var docBtn = t.docUrl
            ? '<a href="' + escapeHtml(t.docUrl) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="circle-action-btn" aria-label="資料を開く" title="資料を開く" style="text-decoration:none;">' + getIconSvg('fileText', 14) + '</a>'
            : '';
          var playBtn = t.done
            ? ''
            : '<button type="button" onclick="event.stopPropagation();startFromList(\'task\',\'' + escapeJsAttr(t.id) + '\')" class="circle-action-btn" aria-label="今すぐ始める">' + getIconSvg('play', 14) + '</button>';
          return (
            '<div class="list-item ' + (t.done ? 'done' : '') + '" onclick="insertPillToSharedComposer(\'tasks\',\'' + escapeJsAttr(t.id) + '\',\'' + escapeJsAttr(t.cleanTitle || t.title) + '\')">' +
              '<div class="list-item-main">' +
                '<div class="list-item-title">' + escapeHtml(t.title) + '</div>' +
                '<div class="list-item-meta">' + escapeHtml(metaParts.join(' · ') || t.cat) + '</div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' + durBtn + memoBtn + docBtn + playBtn + '</div>' +
            '</div>' +
            renderListMemoCard('task', t.id, t.cleanTitle || t.title, t.memo) +
            renderListDurAdjustCard('task', t.id, t.cleanTitle || t.title)
          );
        }).join('');
    return;
  }

  catRow.classList.add('hidden');

  if (state.listSubTab === 'shopping') {
    var shops = state.lists.shopping || [];
    container.innerHTML = shops.length === 0
      ? '<div class="chat-empty">買い物リストは空です</div>'
      : shops.map(function(s) {
          return (
            '<div class="list-item ' + (s.done ? 'done' : '') + '" onclick="insertPillToSharedComposer(\'shopping\',\'' + escapeJsAttr(s.id) + '\',\'' + escapeJsAttr(s.item) + '\')">' +
              '<div class="list-item-main">' +
                '<div class="list-item-title">' + escapeHtml(s.item) + '</div>' +
                '<div class="list-item-meta">' + escapeHtml(s.category || s.cat || '日用品') + (s.done ? ' · 購入済' : '') + '</div>' +
              '</div>' +
              '<button type="button" onclick="event.stopPropagation();toggleShoppingDone(\'' + escapeJsAttr(s.id) + '\')" class="circle-action-btn" aria-label="購入済を切替">' + getIconSvg('check', 15) + '</button>' +
            '</div>'
          );
        }).join('');
    return;
  }

  if (state.listSubTab === 'stock') {
    var stocks = state.lists.stock || [];
    container.innerHTML = stocks.length === 0
      ? '<div class="chat-empty">インプットストックはありません</div>'
      : stocks.map(function(st) {
          var estMins = Number(st.estimatedMins || st.mins) || 30;
          var durBtn = st.done
            ? ''
            : '<button type="button" onclick="event.stopPropagation();openListDurAdjust(\'stock\',\'' + escapeJsAttr(st.id) + '\',' + estMins + ')" class="cat-chip" style="padding:4px 8px;font-size:11px;" title="所要時間を調整して開始">' + formatCustomDurLabel(estMins) + '</button>';
          var memoBtn = buildListMemoBtnHtml('stock', st.id, st.memo);
          var playBtn = st.done
            ? ''
            : '<button type="button" onclick="event.stopPropagation();startFromList(\'stock\',\'' + escapeJsAttr(st.id) + '\')" class="circle-action-btn" aria-label="今すぐ始める">' + getIconSvg('play', 14) + '</button>';
          return (
            '<div class="list-item ' + (st.done ? 'done' : '') + '" onclick="insertPillToSharedComposer(\'stock\',\'' + escapeJsAttr(st.id) + '\',\'' + escapeJsAttr(st.title) + '\')">' +
              '<div class="list-item-main">' +
                '<div class="list-item-title">[' + escapeHtml(st.type) + '] ' + escapeHtml(st.title) + '</div>' +
                '<div class="list-item-meta">' + (st.done ? '消化済' : estMins + '分') + '</div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' + durBtn + memoBtn + playBtn + '</div>' +
            '</div>' +
            renderListMemoCard('stock', st.id, st.title, st.memo) +
            renderListDurAdjustCard('stock', st.id, st.title)
          );
        }).join('');
    return;
  }

  var habits = state.lists.habits || [];
  container.innerHTML = habits.length === 0
    ? '<div class="chat-empty">周期・習慣記録はありません</div>'
    : habits.map(function(h) {
          var habitTitle = h.label || h.title || '';
          var estMins = Number(h.estimatedMins || h.mins) || 20;
          var durBtn = '<button type="button" onclick="event.stopPropagation();openListDurAdjust(\'habits\',\'' + escapeJsAttr(h.id) + '\',' + estMins + ')" class="cat-chip" style="padding:4px 8px;font-size:11px;" title="所要時間を調整して開始">' + formatCustomDurLabel(estMins) + '</button>';
          return (
          '<div class="list-item" onclick="insertPillToSharedComposer(\'habits\',\'' + escapeJsAttr(h.id) + '\',\'' + escapeJsAttr(habitTitle) + '\')">' +
            '<div class="list-item-main">' +
              '<div class="list-item-title">' + escapeHtml(habitTitle) + '</div>' +
              '<div class="list-item-meta">' + escapeHtml(h.elapsed || '') + ' · ' + estMins + '分</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' + durBtn +
            '<button type="button" onclick="event.stopPropagation();startFromList(\'habits\',\'' + escapeJsAttr(h.id) + '\')" class="circle-action-btn" aria-label="今すぐ始める">' + getIconSvg('play', 14) + '</button></div>' +
          '</div>' +
          renderListDurAdjustCard('habits', h.id, habitTitle)
        );
      }).join('');
}

function flushDeferredRenderAfterLists_() {
  if (!state.deferredRender) return;
  if (typeof isUserEditingRenderTarget === 'function' && isUserEditingRenderTarget()) return;
  state.deferredRender = false;
  if (typeof renderNav === 'function') renderNav();
  if (typeof renderHome === 'function') renderHome();
  if (state.tab === 'talk' && typeof renderChat === 'function') renderChat();
}

function renderLists() {
  renderListsBody_();
  flushDeferredRenderAfterLists_();
}

function getListMemoCardId(kind, itemId) {
  return 'list-memo-card-' + kind + '-' + String(itemId).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function buildListMemoBtnHtml(kind, itemId, memo) {
  if (!memo || !String(memo).trim()) return '';
  var k = escapeJsAttr(kind);
  var id = escapeJsAttr(itemId);
  return '<button type="button"' +
    ' onclick="event.stopPropagation()"' +
    ' onpointerdown="event.stopPropagation();event.preventDefault();showListMemoPeek(\'' + k + '\',\'' + id + '\',this)"' +
    ' onpointerup="event.stopPropagation();hideListMemoPeek(\'' + k + '\',\'' + id + '\',this)"' +
    ' onpointercancel="event.stopPropagation();hideListMemoPeek(\'' + k + '\',\'' + id + '\',this)"' +
    ' onpointerleave="hideListMemoPeek(\'' + k + '\',\'' + id + '\',this)"' +
    ' oncontextmenu="event.preventDefault();event.stopPropagation()"' +
    ' onblur="hideListMemoPeek(\'' + k + '\',\'' + id + '\',this)"' +
    ' class="circle-action-btn" aria-label="長押しでメモを確認" title="押している間メモを表示"' +
    ' style="touch-action:none;user-select:none;-webkit-user-select:none;">' +
    getIconSvg('message', 14) + '</button>';
}

function showListMemoPeek(kind, itemId, btn) {
  var card = document.getElementById(getListMemoCardId(kind, itemId));
  if (card) card.style.display = 'block';
  if (btn) {
    btn.style.borderColor = 'var(--accent)';
    btn.style.color = 'var(--accent)';
  }
}

function hideListMemoPeek(kind, itemId, btn) {
  var card = document.getElementById(getListMemoCardId(kind, itemId));
  if (card) card.style.display = 'none';
  if (btn) {
    btn.style.borderColor = '';
    btn.style.color = '';
  }
}

function renderListMemoCard(kind, itemId, title, memo) {
  if (!memo || !String(memo).trim()) return '';
  return (
    '<div id="' + escapeHtml(getListMemoCardId(kind, itemId)) + '" class="custom-create-card glass-surface fade-in" style="margin:6px 0 10px;display:none;" onclick="event.stopPropagation()">' +
      '<div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:6px;">メモ · ' + escapeHtml(title) + '</div>' +
      '<div style="font-size:13px;line-height:1.55;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;">' + escapeHtml(String(memo).trim()) + '</div>' +
    '</div>'
  );
}

function renderListDurAdjustCard(kind, itemId, title) {
  if (!state.adjustingListItem || state.adjustingListItem.kind !== kind || state.adjustingListItem.id !== itemId) return '';
  return (
    '<div class="custom-create-card glass-surface fade-in" style="margin:6px 0 10px;">' +
      '<div style="font-size:13px;font-weight:600;color:var(--text-primary);">「' + escapeHtml(title) + '」の見込み時間を調整</div>' +
      renderDurSliderHtml('listDurSlider', 'listDurDisplay', 'setListDurStep', state.adjustingListMins || 30) +
      '<div class="custom-btns">' +
        '<button type="button" onclick="confirmListDurStart()" class="btn-solid">この時間で始める</button>' +
        '<button type="button" onclick="cancelListDurAdjust()" class="btn-ghost">キャンセル</button>' +
      '</div>' +
    '</div>'
  );
}

function openListDurAdjust(kind, itemId, currentMins) {
  if (state.adjustingListItem && state.adjustingListItem.kind === kind && state.adjustingListItem.id === itemId) {
    state.adjustingListItem = null;
  } else {
    state.adjustingListItem = { kind: kind, id: itemId };
    state.adjustingListMins = currentMins || 30;
  }
  renderLists();
}

function setListDurStep(stepIdx) {
  var idx = Math.max(0, Math.min(CUSTOM_DUR_STEPS.length - 1, Number(stepIdx) || 0));
  state.adjustingListMins = CUSTOM_DUR_STEPS[idx];
  var disp = document.getElementById('listDurDisplay');
  if (disp) disp.textContent = formatCustomDurLabel(state.adjustingListMins);
}

function cancelListDurAdjust() {
  state.adjustingListItem = null;
  renderLists();
}

function confirmListDurStart() {
  var item = state.adjustingListItem;
  state.adjustingListItem = null;
  if (!item) { renderLists(); return; }
  startFromList(item.kind, item.id, state.adjustingListMins);
}

function startFromList(kind, itemId, overrideMins) {
  var card = null;
  if (kind === 'task') {
    var t = (state.lists.tasks || []).find(function(x) { return x.id === itemId; });
    if (!t) return;
    card = { id: t.id, linkedType: 'task', linkedId: t.id, icon: 'checkCircle', title: t.cleanTitle || t.title, sub: t.memo || 'タスク', mins: overrideMins || Number(t.estimatedMins || t.mins) || 30 };
  } else if (kind === 'stock') {
    var st = (state.lists.stock || []).find(function(x) { return x.id === itemId; });
    if (!st) return;
    card = { id: st.id, linkedType: 'stock', linkedId: st.title, icon: st.type === '音楽' ? 'music' : 'book', title: st.title, sub: st.type, mins: overrideMins || Number(st.estimatedMins || st.mins) || 30 };
  } else if (kind === 'habits') {
    var h = (state.lists.habits || []).find(function(x) { return x.id === itemId; });
    if (!h) return;
    var habitTitle = h.label || h.title || '';
    card = { id: h.id, linkedType: 'habit', linkedId: habitTitle, cycleStampLabel: habitTitle, icon: 'wind', title: habitTitle, sub: h.elapsed || '習慣ケア', mins: overrideMins || Number(h.estimatedMins || h.mins) || 20 };
  }
  if (!card) return;
  state.pendingSessionLockUntil = Date.now() + 8000;
  switchTab('home');
  startAction(card);
}

function toggleShoppingDone(itemId) {
  var s = (state.lists.shopping || []).find(function(x) { return x.id === itemId; });
  if (!s) return;
  s.done = !s.done;
  saveLocalSnapshot();
  renderLists();
  showToast(s.done ? '「' + s.item + '」を購入済にしました' : '「' + s.item + '」を未買に戻しました');
  runMutationApi('apiMutateListItem', state.authKey, {
    listType: 'shopping',
    action: 'toggle',
    rowIndex: s.rowIndex,
    done: s.done
  }).then(function(res) {
    if (res && res.authorized && !res._stale && res.lists) {
      state.lists = res.lists;
      saveLocalSnapshot();
    }
  }).catch(function() {});
}

function openSettingsModal(errMsg) {
  var modal = document.getElementById('settingsModal');
  var errEl = document.getElementById('settingsError');
  document.getElementById('apiUrlFieldGroup').classList.toggle('hidden', isGasEnvironment());
  document.getElementById('inputApiUrl').value = state.apiUrl || '';
  document.getElementById('inputAuthKey').value = state.authKey || '';
  var importBtn = document.getElementById('importSheetsBtn');
  if (importBtn) {
    var showImport = typeof isWorkersApiUrl === 'function' && isWorkersApiUrl();
    var importWrap = importBtn.parentElement || importBtn;
    importWrap.classList.toggle('hidden', !showImport);
  }
  if (errMsg) {
    errEl.textContent = errMsg;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  renderSettingsDiagnostics();
  modal.classList.remove('hidden');
}

function renderSettingsDiagnostics() {
  var countEl = document.getElementById('errorLogCount');
  var previewEl = document.getElementById('settingsErrorLogPreview');
  var discardBtn = document.getElementById('discardOutboxBtn');
  var logs = (state && Array.isArray(state.errorLogs)) ? state.errorLogs : [];
  if (countEl) countEl.textContent = String(logs.length);
  if (previewEl) {
    if (logs.length === 0 && !state.outboxLastError) {
      previewEl.textContent = 'エラーログはありません';
    } else {
      previewEl.textContent = buildDiagnosticReportText();
    }
  }
  if (discardBtn) {
    var pendingCount = (state && state.pendingOutbox) ? state.pendingOutbox.length : 0;
    discardBtn.classList.toggle('hidden', pendingCount === 0);
    if (pendingCount > 0) {
      discardBtn.textContent = '未同期(' + pendingCount + '件)を破棄';
    }
  }
}

function copyDiagnosticLogs() {
  var text = buildDiagnosticReportText();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(function() { showToast('診断ログをコピーしました'); })
      .catch(function() { fallbackCopyText_(text); });
  } else {
    fallbackCopyText_(text);
  }
}

function runImportFromSheets() {
  if (!confirm('スプレッドシートの最新データを D1 データベースへ取り込みますか？')) return;
  var btn = document.getElementById('importSheetsBtn');
  if (btn) btn.disabled = true;
  importFromSheets()
    .then(function(res) {
      if (btn) btn.disabled = false;
      if (res && res.error) {
        showToast('取り込みに失敗しました: ' + res.error);
        return;
      }
      showToast('シートからデータを取り込みました');
      syncFromServer(true);
    })
    .catch(function(err) {
      if (btn) btn.disabled = false;
      showToast('取り込みに失敗しました: ' + (err && err.message ? err.message : String(err || '不明なエラー')));
    });
}

function fallbackCopyText_(text) {
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('診断ログをコピーしました');
  } catch (e) {
    showToast('コピーに失敗しました');
  }
}

function clearDiagnosticLogs() {
  if (typeof clearErrorLogs === 'function') clearErrorLogs();
  state.outboxLastError = '';
  renderSettingsDiagnostics();
  showToast('エラーログをクリアしました');
}

function confirmDiscardOutbox() {
  var cnt = (state && state.pendingOutbox) ? state.pendingOutbox.length : 0;
  if (cnt === 0) return;
  if (confirm('未同期の記録 ' + cnt + '件 を破棄してサーバーと再同期しますか？')) {
    closeSettingsModal();
    if (typeof discardPendingOutbox === 'function') discardPendingOutbox();
  }
}

function closeSettingsModal() {
  document.getElementById('settingsModal').classList.add('hidden');
}

function saveSettings() {
  var apiVal = (document.getElementById('inputApiUrl').value || '').trim();
  var keyVal = (document.getElementById('inputAuthKey').value || '').trim();
  state.apiUrl = apiVal;
  state.authKey = keyVal;
  try {
    localStorage.setItem('companion_api_url', apiVal);
    localStorage.setItem('companion_auth_key', keyVal);
  } catch (e) {}
  closeSettingsModal();
  syncFromServer(true);
}

function openImageLightbox(src) {
  if (!src) return;
  document.getElementById('lightboxImg').src = src;
  document.getElementById('imageLightbox').classList.remove('hidden');
}

function closeImageLightbox() {
  document.getElementById('imageLightbox').classList.add('hidden');
}

function renderAll() {
  state.deferredRender = false;
  renderNav();
  renderHome();
  if (state.tab === 'talk') renderChat();
  if (state.tab === 'lists') renderLists();
}

function showToast(msg) {
  var el = document.getElementById('toastBar');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(function() { el.classList.add('hidden'); }, 2200);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkifyEscapedText(rawStr) {
  var escaped = escapeHtml(rawStr);
  return escaped.replace(/(https?:\/\/[^\s<>"']+)/g, function(url) {
    return '<a href="' + url + '" target="_blank" rel="noopener noreferrer" class="dc-url-text">' + url + '</a>';
  });
}

function escapeJsAttr(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '');
}

function bindComposerListeners() {
  var editor = document.getElementById('talkEditor');
  if (!editor) return;
  editor.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      submitTalkEditor();
      return;
    }
    if (e.key === 'Backspace') {
      var sel = window.getSelection();
      if (sel && sel.isCollapsed && sel.rangeCount > 0) {
        var range = sel.getRangeAt(0);
        var node = range.startContainer;
        var offset = range.startOffset;
        if (node === editor && offset > 0) {
          var prev = editor.childNodes[offset - 1];
          if (prev && prev.nodeType === 1 && prev.classList.contains('inline-var-pill')) {
            e.preventDefault();
            prev.remove();
          }
        } else if (node.nodeType === 3 && offset === 0 && node.previousSibling) {
          var prevSib = node.previousSibling;
          if (prevSib.nodeType === 1 && prevSib.classList.contains('inline-var-pill')) {
            e.preventDefault();
            prevSib.remove();
          }
        }
      }
    }
  });

  editor.addEventListener('paste', function(e) {
    var items = (e.clipboardData && e.clipboardData.items) ? Array.from(e.clipboardData.items) : [];
    var imgFiles = items.filter(function(it) { return it.type && it.type.indexOf('image/') === 0; })
      .map(function(it) { return it.getAsFile(); })
      .filter(Boolean);
    if (imgFiles.length > 0) {
      e.preventDefault();
      addChatPhotoFiles(imgFiles);
    }
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function() {
      var comp = document.getElementById('sharedComposer');
      if (!comp) return;
      var kbHeight = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
      comp.style.bottom = kbHeight > 80
        ? Math.max(0, kbHeight - 66) + 'px'
        : '';
    });
  }
}

window.addEventListener('DOMContentLoaded', function() {
  applyTheme();
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onSchemeChange = function(ev) {
      if (state.themeMode === 'auto') {
        state.isDark = Boolean(ev.matches);
        applyTheme();
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
    else if (mq.addListener) mq.addListener(onSchemeChange);
  }
  initStaticIcons();
  bindComposerListeners();
  startMistCanvas();
  startLiveClocks();

  if (!isGasEnvironment() && 'serviceWorker' in navigator && window.location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(function() {});
  }

  if (urlParams.key) {
    try { localStorage.setItem('companion_auth_key', urlParams.key.trim()); } catch (e) {}
  }
  if (urlParams.api) {
    try { localStorage.setItem('companion_api_url', urlParams.api.trim()); } catch (e) {}
  }

  var hasSnap = loadLocalSnapshot();
  renderAll();

  var needsApi = !isGasEnvironment() && !state.apiUrl;
  var needsKey = !state.authKey;
  if (needsApi || needsKey) {
    openSettingsModal();
  } else {
    syncFromServer(!hasSnap);
  }
});

document.addEventListener('visibilitychange', function() {
  if (document.hidden) {
    state.hiddenTransitionCount = (state.hiddenTransitionCount || 0) + 1;
    return;
  }
  if (document.visibilityState === 'visible' && state.authKey && (isGasEnvironment() || state.apiUrl)) {
    if (state.pendingOutbox && state.pendingOutbox.length > 0) {
      if (typeof flushOutbox === 'function') flushOutbox();
      return;
    }
    if (Date.now() - state.lastFetchedAt > 15000) {
      syncFromServer(false);
    }
  }
});
