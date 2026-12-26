(function () {
  'use strict';
  if (window.parent === window) return;
  const params = new URLSearchParams(location.search);
  if (params.get('mojanEmbed') !== '1') return;

  const TOKEN = params.get('mojanToken') || '';
  const PARENT_ORIGIN = (() => {
    try { return document.referrer ? new URL(document.referrer).origin : location.origin; } catch { return '*'; }
  })();
  const SAFE_ORIGIN = (PARENT_ORIGIN && PARENT_ORIGIN !== 'null') ? PARENT_ORIGIN : '*';
  const REVISION = window.__MOJAN_RPHUB_REVISION__ || '';
  let compactMode = params.get('mojanCompact') !== '0';
  let vm = null;
  let readySent = false;
  let lastStateSig = '';
  let currentProjectTag = '';

  const unwrap = v => (v && typeof v === 'object' && v.__v_isRef === true ? v.value : v);
  const post = (type, payload) => {
    try {
      window.parent.postMessage(Object.assign({ type, token: TOKEN, revision: REVISION }, payload || {}), SAFE_ORIGIN);
    } catch (_) {}
  };

  const compactStyle = document.createElement('style');
  compactStyle.id = 'mojan-rphub-compact-style';
  compactStyle.textContent = [
    'html.mojan-compact aside, html.mojan-compact [class*="sidebar"], html.mojan-compact nav.fixed { display: none !important; }',
    'html.mojan-compact main, html.mojan-compact .md\\:ml-64, html.mojan-compact .lg\\:ml-64, html.mojan-compact .md\\:pl-64 { margin-left: 0 !important; padding-left: 0 !important; width: 100% !important; max-width: 100% !important; }'
  ].join('\n');
  document.head.appendChild(compactStyle);

  function applyCompact(on) {
    compactMode = !!on;
    document.documentElement.classList.toggle('mojan-compact', compactMode);
  }
  applyCompact(compactMode);

  let stateTimer = null;

  function ensureStateTimer() {
    if (!stateTimer) stateTimer = setInterval(() => pushState(false), 600);
  }

  function getRootComponent(el) {
    if (!el) return null;
    const app = el.__vue_app__;
    return (app && (app._instance || (app._container && app._container._vnode && app._container._vnode.component)))
      || (el._vnode && el._vnode.component)
      || null;
  }

  function getVm() {
    const el = document.querySelector('#app');
    const appInst = getRootComponent(el);
    const proxy = appInst && appInst.proxy;
    if (proxy && proxy.settings && (Array.isArray(proxy.characters) || Array.isArray(proxy.characters?.value))) return proxy;
    const setup = appInst && appInst.setupState;
    if (setup && setup.settings && (Array.isArray(setup.characters) || Array.isArray(setup.characters?.value))) return setup;
    return null;
  }

  function uuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'mj-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function parseCardForRphub(rawCard, avatarUrl) {
    if (typeof window.cardUtils?.parseImportedCharacterCard === 'function') {
      const imported = window.cardUtils.parseImportedCharacterCard(rawCard);
      const normWi = typeof window.normalizeWorldInfoEntry === 'function'
        ? (e => window.normalizeWorldInfoEntry(Object.assign({}, e, { scope: 'character' })))
        : (e => Object.assign({}, e, { scope: 'character' }));
      const normRx = typeof window.cardUtils.normalizeImportedRegexScript === 'function'
        ? (s => window.cardUtils.normalizeImportedRegexScript(Object.assign({}, s, { scope: 'character' }), { fallbackScope: 'character' }))
        : (s => Object.assign({}, s, { scope: 'character' }));
      const normUi = typeof window.normalizeUiTemplate === 'function'
        ? (t => window.normalizeUiTemplate(Object.assign({}, t, { id: t.id || uuid(), scope: 'character' })))
        : (t => Object.assign({}, t, { id: t.id || uuid(), scope: 'character' }));
      const hasExplicitName = imported.hasExplicitName !== undefined
        ? Boolean(imported.hasExplicitName)
        : Boolean(String(rawCard?.data?.name || rawCard?.data?.char_name || rawCard?.name || rawCard?.char_name || '').trim());
      return {
        name: imported.name || '未命名角色',
        hasExplicitName,
        description: imported.description || '',
        first_mes: imported.first_mes || '',
        avatar: avatarUrl || '',
        personality: imported.personality || '',
        scenario: imported.scenario || '',
        mes_example: imported.mes_example || '',
        creator_notes: imported.creator_notes || '',
        tags: Array.isArray(imported.tags) ? imported.tags : [],
        alternate_greetings: Array.isArray(imported.alternate_greetings) ? imported.alternate_greetings : [],
        system_prompt: imported.system_prompt || '',
        post_history_instructions: imported.post_history_instructions || '',
        creator: imported.creator || '',
        character_version: imported.character_version || '',
        worldInfo: (imported.worldInfoEntries || []).map(normWi).filter(e => e.scope !== 'global'),
        regexScripts: (imported.regexScripts || []).map(normRx).filter(s => s.scope !== 'global'),
        uiTemplates: (imported.uiTemplates || []).map(normUi)
      };
    }
    const d = rawCard?.data || rawCard || {};
    const book = d.character_book?.entries || [];
    const ext = d.extensions || {};
    const rx = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
    const ui = Array.isArray(d.uiTemplates) && d.uiTemplates.length ? d.uiTemplates : (Array.isArray(ext.rp_hub_ui_templates) ? ext.rp_hub_ui_templates : []);
    const rawFallbackName = String(d.name || d.char_name || rawCard?.name || rawCard?.char_name || '').trim();
    return {
      name: rawFallbackName || '未命名角色',
      hasExplicitName: Boolean(rawFallbackName),
      description: d.description || '',
      first_mes: d.first_mes || '',
      avatar: avatarUrl || '',
      personality: d.personality || '',
      scenario: d.scenario || '',
      mes_example: d.mes_example || '',
      creator_notes: d.creator_notes || '',
      tags: Array.isArray(d.tags) ? d.tags : [],
      alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings : [],
      system_prompt: d.system_prompt || '',
      post_history_instructions: d.post_history_instructions || '',
      creator: d.creator || '',
      character_version: d.character_version || '',
      worldInfo: book.map(e => Object.assign({}, e, { scope: 'character' })),
      regexScripts: rx.map(s => Object.assign({}, s, { scope: 'character' })),
      uiTemplates: ui.map(t => Object.assign({}, t, { id: t.id || uuid(), scope: 'character' }))
    };
  }

  function applyApiConfig(cfg) {
    if (!vm || !vm.settings || !cfg) return { applied: false };
    const apiUrl = String(cfg.base || cfg.apiUrl || '').trim();
    const apiKey = String(cfg.key || cfg.apiKey || '').trim();
    const model = String(cfg.model || '').trim();
    if (!apiUrl || !apiKey) return { applied: false, reason: 'no-key' };
    try {
      if ('apiProviderId' in vm.settings) vm.settings.apiProviderId = 'custom';
      if ('customApiUrl' in vm.settings) vm.settings.customApiUrl = apiUrl;
      vm.settings.apiUrl = apiUrl;
      vm.settings.apiKey = apiKey;
      if (model) vm.settings.model = model;
      return { applied: true, model };
    } catch (err) {
      return { applied: false, error: String(err?.message || err) };
    }
  }

  async function loadOrUpdateCard(payload) {
    if (!vm) return;
    const rawCard = payload.card;
    if (!rawCard) return;
    const projectId = String(payload.projectId || 'default');
    const tag = 'mojan:' + projectId;
    currentProjectTag = tag;
    const parsed = parseCardForRphub(rawCard, payload.avatar || '');
    const list = unwrap(vm.characters);
    const curChar = unwrap(vm.currentCharacter);
    const chatArr = unwrap(vm.chatHistory);
    let idx = list.findIndex(c => c && c.mojanProjectId === tag);
    const isSameActive = idx >= 0 && curChar && curChar.mojanProjectId === tag;

    if (idx >= 0) {
      const target = list[idx];
      const existingName = String(target.name || '').trim();
      const incomingName = String(parsed.name || '').trim();
      const incomingIsPlaceholderUnknown = incomingName.toLowerCase() === 'unknown';
      const existingIsRealName = Boolean(existingName && existingName.toLowerCase() !== 'unknown');
      if (parsed.hasExplicitName && incomingName && !(incomingIsPlaceholderUnknown && existingIsRealName)) {
        target.name = incomingName;
      }
      target.description = parsed.description;
      target.first_mes = parsed.first_mes;
      target.personality = parsed.personality;
      target.scenario = parsed.scenario;
      target.mes_example = parsed.mes_example;
      target.creator_notes = parsed.creator_notes;
      target.tags = parsed.tags;
      target.alternate_greetings = parsed.alternate_greetings;
      target.system_prompt = parsed.system_prompt;
      target.post_history_instructions = parsed.post_history_instructions;
      target.creator = parsed.creator;
      target.character_version = parsed.character_version;
      if (parsed.avatar) target.avatar = parsed.avatar;
      target.worldInfo = parsed.worldInfo;
      target.regexScripts = parsed.regexScripts;
      target.uiTemplates = parsed.uiTemplates;
      if (isSameActive && Array.isArray(chatArr) && chatArr.length === 1 && chatArr[0]?.role === 'assistant' && parsed.first_mes) {
        chatArr[0].content = parsed.first_mes;
      }
      if (!isSameActive && typeof vm.selectCharacter === 'function') {
        await vm.selectCharacter(idx, false);
      }
      if (payload.resetChat) {
        await resetCurrentChat(parsed.first_mes);
      }
    } else {
      const charObj = Object.assign({}, parsed, {
        avatar: parsed.avatar || (list[0]?.avatar || ''),
        recentGenerationTimes: [],
        uuid: uuid(),
        createdAt: Date.now(),
        mojanProjectId: tag
      });
      list.push(charObj);
      idx = list.length - 1;
      if (typeof vm.selectCharacter === 'function') {
        await vm.selectCharacter(idx, false);
      }
    }
    post('MOJAN_RPHUB_IMPORTED', {
      name: parsed.name,
      hotUpdated: isSameActive && !payload.resetChat,
      worldInfoCount: parsed.worldInfo.length,
      regexCount: parsed.regexScripts.length,
      uiCount: parsed.uiTemplates.length
    });
    pushState(true);
  }

  async function resetCurrentChat(firstMesOverride) {
    if (!vm) return;
    if (unwrap(vm.isGenerating)) {
      post('MOJAN_RPHUB_NOTICE', { message: 'AI 正在生成中，请稍候再重置对话。' });
      return;
    }
    const curChar = unwrap(vm.currentCharacter);
    const chatArr = unwrap(vm.chatHistory);
    const firstMes = firstMesOverride != null ? firstMesOverride : (curChar?.first_mes || '');
    if (Array.isArray(chatArr)) {
      chatArr.splice(0, chatArr.length);
      if (firstMes) {
        chatArr.push({
          id: uuid(),
          role: 'assistant',
          content: firstMes,
          timestamp: Date.now()
        });
      }
    }
    post('MOJAN_RPHUB_RESET_DONE', { count: Array.isArray(chatArr) ? chatArr.length : 0 });
    pushState(true);
  }

  async function regenerateLast() {
    const chatArr = unwrap(vm?.chatHistory);
    if (!vm || typeof vm.regenerateMessage !== 'function' || !Array.isArray(chatArr)) return;
    if (unwrap(vm.isGenerating)) return;
    let idx = -1;
    for (let i = chatArr.length - 1; i >= 0; i--) {
      if (chatArr[i]?.role === 'assistant') { idx = i; break; }
    }
    if (idx <= 0) {
      post('MOJAN_RPHUB_NOTICE', { message: '请先发一条消息，再重抽 AI 回复。' });
      return;
    }
    await vm.regenerateMessage(idx);
    pushState(true);
  }

  function snapshotState() {
    if (!vm) return null;
    const rawMsgs = Array.isArray(unwrap(vm.chatHistory)) ? unwrap(vm.chatHistory) : [];
    const messages = rawMsgs.slice(-12).map(m => ({
      role: m?.role || 'assistant',
      content: String(m?.content || '').slice(0, 4000)
    }));
    const rawWi = Array.isArray(unwrap(vm.lastTriggeredWorldInfos)) ? unwrap(vm.lastTriggeredWorldInfos) : [];
    const triggered = rawWi.map(w => ({
      name: String(w?.comment || w?.title || w?.name || w?.entry?.comment || '未命名条目'),
      constant: !!(w?.constant || w?.entry?.constant),
      matchedKeys: Array.isArray(w?.matchedKeys) ? w.matchedKeys.slice(0, 8) : (w?.matchedKey ? [String(w.matchedKey)] : []),
      chars: String(w?.content || w?.entry?.content || '').length,
      position: String(w?.position || w?.entry?.position || '')
    }));
    const curChar = unwrap(vm.currentCharacter);
    return {
      characterName: String(curChar?.name || ''),
      totalMessages: rawMsgs.length,
      isGenerating: !!unwrap(vm.isGenerating),
      lastContextTotalLength: Number(unwrap(vm.lastContextTotalLength) || 0),
      triggered,
      messages
    };
  }

  function pushState(force) {
    const snap = snapshotState();
    if (!snap) return;
    const sig = JSON.stringify([snap.characterName, snap.totalMessages, snap.isGenerating, snap.lastContextTotalLength, snap.triggered.length, snap.messages.at(-1)?.content?.length || 0]);
    if (!force && sig === lastStateSig) return;
    lastStateSig = sig;
    post('MOJAN_RPHUB_STATE', snap);
  }

  window.addEventListener('message', async (event) => {
    if (PARENT_ORIGIN !== '*' && PARENT_ORIGIN !== 'null' && event.origin && event.origin !== 'null' && event.origin !== PARENT_ORIGIN) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
    if (!TOKEN || data.token !== TOKEN) return;
    if (!vm) vm = getVm();
    if (!vm) {
      if (data.type === 'MOJAN_RPHUB_PING') post('MOJAN_RPHUB_NOTICE', { message: 'RP-Hub 仍在初始化，请稍候几秒再试' });
      return;
    }
    ensureStateTimer();
    if (!readySent) {
      readySent = true;
      post('MOJAN_RPHUB_READY', { revision: REVISION, compact: compactMode });
    }
    try {
      if (data.type === 'MOJAN_RPHUB_CONFIG') {
        const res = applyApiConfig(data.config);
        post('MOJAN_RPHUB_CONFIGURED', res);
      } else if (data.type === 'MOJAN_RPHUB_LOAD_CARD') {
        await loadOrUpdateCard(data);
      } else if (data.type === 'MOJAN_RPHUB_RESET') {
        await resetCurrentChat();
      } else if (data.type === 'MOJAN_RPHUB_REGENERATE') {
        await regenerateLast();
      } else if (data.type === 'MOJAN_RPHUB_MODE') {
        applyCompact(data.compact !== false);
      } else if (data.type === 'MOJAN_RPHUB_PING') {
        post('MOJAN_RPHUB_READY', { revision: REVISION, compact: compactMode });
        pushState(true);
      }
    } catch (err) {
      post('MOJAN_RPHUB_ERROR', { message: String(err?.message || err) });
    }
  });

  const bootTimer = setInterval(() => {
    vm = getVm();
    if (vm) {
      clearInterval(bootTimer);
      if (!readySent) {
        readySent = true;
        post('MOJAN_RPHUB_READY', { revision: REVISION, compact: compactMode });
      }
      ensureStateTimer();
    }
  }, 180);
  setTimeout(() => {
    if (!readySent) {
      post('MOJAN_RPHUB_SLOW', { message: 'RP-Hub 资源加载较慢，仍在等待就绪…' });
    }
  }, 20000);
})();
