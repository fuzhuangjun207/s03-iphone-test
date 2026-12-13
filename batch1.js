/*! batch1.js — 第一批修复 B7/E1/A4/A3
 * B7 导出脱敏: 所有导出统一过滤 API Key/密码哈希/凭据; 日志脱敏。
 * E1 断网保护: 成功段缓存落盘,重试只译失败段; 失败任务保留原文/语言/进度。
 * A4 统一备份: v3 结构化备份,导入校验预览,恢复前自动备份,失败回滚,旧版迁移。
 * A3 术语贯通: 统一术语库(自定义+词库+可选领域预置),译前占位约束,译后检查,可接受/撤销。
 * 数据只存本机 localStorage,不上传。 */
(function () {
  'use strict';
  var LS = window.localStorage;
  function jget(k, d) { try { var v = LS.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function jset(k, v) { try { LS.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* ---------- B7 脱敏 ---------- */
  var SENSITIVE_KEY = /api[-_]?key|password|passwd|pwd|secret|token|authorization|credential|private[-_]?key|hash|salt/i;
  var SENSITIVE_LS = { 'acct_users_v1': 1, 'acct_session_v1': 1 };
  function sanitize(value) {
    if (Array.isArray(value)) return value.map(sanitize);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) { if (!SENSITIVE_KEY.test(k)) out[k] = sanitize(value[k]); });
      return out;
    }
    return value;
  }
  function sanitizeText(s) {
    return String(s == null ? '' : s)
      .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***')
      .replace(/\bsk-[A-Za-z0-9\-_]{8,}\b/g, 'sk-***')
      .replace(/(api[-_]?key|password|token|secret)\s*[:=]\s*\S+/gi, '$1=***');
  }

  /* ---------- A4 统一备份 ---------- */
  var BACKUP_PREFIXES = ['ai-translation-static-v1:', 'p0.', 'p0up-', 'batch1.'];
  var BACKUP_KEYS = ['appearance-theme', 'font-scale', 'recog-lang-mode', 'callMyLang', 'callSpeak', 'weather-last-city'];
  function settingsBackupKey() { return window.__keyStore ? window.__keyStore.BACKUP_SETTINGS_KEY : null; }
  function isBackupKey(k) {
    if (SENSITIVE_LS[k]) return false;
    if (k && k === settingsBackupKey()) return true;
    if (BACKUP_KEYS.indexOf(k) >= 0) return true;
    return BACKUP_PREFIXES.some(function (p) { return k.indexOf(p) === 0; });
  }
  function collectBackup() {
    var data = {};
    for (var i = 0; i < LS.length; i++) {
      var k = LS.key(i); if (!k || !isBackupKey(k) || k === settingsBackupKey()) continue;
      var raw = LS.getItem(k), val;
      try { val = JSON.parse(raw); } catch (e) { val = raw; }
      data[k] = sanitize(val);
    }
    if (window.__keyStore) data[settingsBackupKey()] = sanitize(window.__keyStore.exportNonSensitiveSettings());
    return { app: 'ai-translation', version: 3, exportedAt: new Date().toISOString(),
      note: '完整备份(已排除 API Key/密码哈希等敏感信息,恢复后需重新填写 Key)', data: data };
  }
  function migrateBackup(obj) {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.version === 3 && obj.data && typeof obj.data === 'object') return obj;
    if (obj.version === 2 && obj.data && typeof obj.data === 'object') { // static exportData 旧格式
      var data = {};
      Object.keys(obj.data).forEach(function (cat) { data['ai-translation-static-v1:' + cat] = sanitize(obj.data[cat]); });
      return { app: 'ai-translation', version: 3, migratedFrom: 2, exportedAt: obj.exportedAt || null, data: data };
    }
    // v37 设置中心旧全量导出: {lsKey: rawString} —— 只收白名单并脱敏,敏感键丢弃
    var keys = Object.keys(obj);
    if (keys.length && keys.every(function (k) { return typeof obj[k] === 'string'; })) {
      var d2 = {};
      keys.forEach(function (k) {
        if (!isBackupKey(k)) return;
        var v; try { v = JSON.parse(obj[k]); } catch (e) { v = obj[k]; }
        d2[k] = sanitize(v);
      });
      if (Object.keys(d2).length) return { app: 'ai-translation', version: 3, migratedFrom: 'legacy-full', data: d2 };
    }
    return null;
  }
  function validateBackup(obj) {
    var b = migrateBackup(obj);
    if (!b) return { ok: false, error: '不是有效的翻译备份文件(结构不符)' };
    var bad = [];
    Object.keys(b.data).forEach(function (k) { if (!isBackupKey(k)) bad.push(k); });
    if (bad.length) return { ok: false, error: '备份含不允许恢复的键: ' + bad.join(', ') };
    var counts = {};
    Object.keys(b.data).forEach(function (k) {
      var v = b.data[k]; counts[k] = Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 1);
    });
    return { ok: true, backup: b, counts: counts, keyCount: Object.keys(b.data).length };
  }
  async function importBackup(obj) {
    var v = validateBackup(obj);
    if (!v.ok) return v;
    if (!window.__keyStore) return { ok: false, error: 'Key 存储模块未就绪，导入已拒绝。' };
    var sk = settingsBackupKey();
    var targetKeys = Object.keys(v.backup.data).filter(function (k) { return k !== sk; });
    var snapshot = {};
    try {
      targetKeys.forEach(function (k) {
        var raw = LS.getItem(k);
        if (raw !== null && typeof raw !== 'string') throw new Error('快照值类型无效：' + k);
        snapshot[k] = raw;
      });
    } catch (e) {
      return { ok: false, error: '导入前快照失败，导入未开始：' + (e && e.message || e) };
    }
    var preRestore = JSON.stringify({ at: new Date().toISOString(), snapshot: snapshot });
    try {
      LS.setItem('batch1.preRestoreBackup.v1', preRestore);
      if (LS.getItem('batch1.preRestoreBackup.v1') !== preRestore)
        return { ok: false, error: '导入前自动备份回读不一致，导入未开始。' };
    } catch (e) {
      return { ok: false, error: '导入前自动备份写入失败，导入未开始：' + (e && e.message || e) };
    }
    var existingKey = window.__keyStore.hasKey();
    try {
      await window.__keyStore.runImport(
        { targetKeys: targetKeys, snapshot: snapshot, settingsSnapshot: window.__keyStore.exportNonSensitiveSettings() },
        async function (helpers) {
          for (var i = 0; i < targetKeys.length; i++) {
            var k = targetKeys[i], val = v.backup.data[k];
            var raw = (typeof val === 'string' && BACKUP_KEYS.indexOf(k) >= 0) ? val : JSON.stringify(sanitize(val));
            helpers.writeKey(k, raw);
          }
          if (sk in v.backup.data) helpers.applySettings(sanitize(v.backup.data[sk]));
        });
      return { ok: true, restored: v.keyCount, migratedFrom: v.backup.migratedFrom || null, keyKept: !!existingKey };
    } catch (e) {
      return { ok: false, error: '导入失败: ' + (e && e.message || e) };
    }
  }
  function download(name, text, mime) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime || 'application/json;charset=utf-8' }));
    a.download = name; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function downloadBackup() { download('ai-translation-backup-v3.json', JSON.stringify(collectBackup(), null, 2)); }
  function downloadHistoryCSV() {
    var hist = jget('ai-translation-static-v1:history', []);
    function cell(s) { return '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"'; }
    var rows = [['原文', '译文', '源语言', '目标语言', '收藏', '时间'].join(',')];
    (Array.isArray(hist) ? hist : []).forEach(function (h) {
      rows.push([cell(h.sourceText || h.source || ''), cell(h.translatedText || h.translated || ''),
        cell(h.sourceLang || h.from || ''), cell(h.targetLang || h.to || ''),
        cell(h.favorite ? '是' : ''), cell(h.createdAt || '')].join(','));
    });
    download('translation-history.csv', '\ufeff' + rows.join('\n'), 'text/csv;charset=utf-8');
  }

  /* ---------- A3 统一术语库 ---------- */
  var TERM_KEY = 'batch1.terms.v1';
  function migrateTerms() {
    var store = jget(TERM_KEY, null) || { custom: [], domain: '' };
    var custom = store.custom || [], seen = {};
    custom.forEach(function (t) { seen[String(t.src).toLowerCase()] = 1; });
    function add(src, tgt, origin) {
      src = String(src || '').trim(); tgt = String(tgt || '').trim();
      if (!src || !tgt) return;
      var id = src.toLowerCase();
      if (seen[id]) return; // 冲突: 先到优先(自定义 > 词库),不覆盖
      seen[id] = 1; custom.push({ src: src, tgt: tgt, origin: origin });
    }
    (jget('p0.customTerms.v1', []) || []).forEach(function (p) { if (Array.isArray(p)) add(p[0], p[1], 'p0-custom'); });
    (jget('ai-translation-static-v1:glossary', []) || []).forEach(function (g) { add(g.sourceTerm, g.targetTerm, 'glossary'); });
    store = { migrated: true, migratedAt: store.migratedAt || new Date().toISOString(), custom: custom, domain: store.domain || '' };
    jset(TERM_KEY, store);
    return store;
  }
  function activeTerms() {
    var store = migrateTerms();
    var terms = store.custom.slice();
    if (store.domain && window.__p0Terms && window.__p0Terms.DOMAINS[store.domain]) {
      window.__p0Terms.DOMAINS[store.domain].forEach(function (p) { terms.push({ src: p[0], tgt: p[1], origin: 'domain:' + store.domain }); });
    }
    return terms.sort(function (a, b) { return b.src.length - a.src.length; });
  }
  var lastCorrection = null;
  function protectTerms(text, from, to) {
    var hits = [], out = String(text), disabled = jget('batch1.termDisabled.v1', []);
    activeTerms().forEach(function (t) {
      var srcTerm = from === 'zh' ? t.tgt : t.src;
      var tgtTerm = from === 'zh' ? t.src : t.tgt;
      if (disabled.indexOf(t.src.toLowerCase()) >= 0) return;
      var idx = out.toLowerCase().indexOf(srcTerm.toLowerCase());
      if (idx < 0) return;
      var ph = 'ZXQ' + hits.length + 'QXZ';
      // 逐处替换为占位符(译前约束),避免引擎改写术语
      var lower = out.toLowerCase(), res = '', pos = 0, needle = srcTerm.toLowerCase();
      while (true) {
        var j = lower.indexOf(needle, pos);
        if (j < 0) { res += out.slice(pos); break; }
        res += out.slice(pos, j) + ph; pos = j + needle.length;
      }
      out = res;
      hits.push({ src: srcTerm, tgt: tgtTerm, placeholder: ph, origin: t.origin });
    });
    return { text: out, hits: hits };
  }
  function restoreTerms(translated, hits, originalSrc) {
    var out = String(translated), report = [];
    (hits || []).forEach(function (h) {
      var re = new RegExp(h.placeholder, 'gi');
      if (re.test(out)) { out = out.replace(re, h.tgt); report.push({ src: h.src, tgt: h.tgt, status: '已统一' }); }
      else if (out.indexOf(h.tgt) >= 0) report.push({ src: h.src, tgt: h.tgt, status: '已统一' });
      else report.push({ src: h.src, tgt: h.tgt, status: '未出现,建议人工核对' });
    });
    if (hits && hits.length) {
      lastCorrection = { at: new Date().toISOString(), source: originalSrc || '', before: String(translated), after: out, report: report };
      jset('batch1.lastCorrection.v1', lastCorrection);
    }
    return { text: out, report: report };
  }

  /* ---------- E1 段缓存 + 失败任务 ---------- */
  var SEG_KEY = 'batch1.segCache.v1', TASK_KEY = 'batch1.failedTask.v1';
  function segId(src, from, to) {
    var h = 5381, s = from + '>' + to + ':' + src;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 's' + h.toString(36) + ':' + src.length;
  }
  function segGet(src, from, to) { var c = jget(SEG_KEY, {}); var v = c[segId(src, from, to)]; return v && v.src === src ? v.out : null; }
  function segPut(src, from, to, out) {
    var c = jget(SEG_KEY, {}); c[segId(src, from, to)] = { src: src, out: out, at: Date.now() };
    var keys = Object.keys(c);
    if (keys.length > 300) keys.sort(function (a, b) { return c[a].at - c[b].at; }).slice(0, keys.length - 300).forEach(function (k) { delete c[k]; });
    jset(SEG_KEY, c);
  }
  function taskSave(task) { jset(TASK_KEY, task); }
  function taskGet() { return jget(TASK_KEY, null); }
  function taskClear() { try { LS.removeItem(TASK_KEY); } catch (e) {} }

  window.__batch1 = {
    sanitize: sanitize, sanitizeText: sanitizeText,
    collectBackup: collectBackup, validateBackup: validateBackup, importBackup: importBackup,
    downloadBackup: downloadBackup, downloadHistoryCSV: downloadHistoryCSV, isBackupKey: isBackupKey,
    migrateTerms: migrateTerms, activeTerms: activeTerms, protectTerms: protectTerms, restoreTerms: restoreTerms,
    segGet: segGet, segPut: segPut, taskSave: taskSave, taskGet: taskGet, taskClear: taskClear,
    getLastCorrection: function () { return lastCorrection || jget('batch1.lastCorrection.v1', null); }
  };

  /* ---------- 面板 UI ---------- */
  var btn = document.createElement('button');
  btn.textContent = '🛡 数据与术语';
  btn.style.cssText = 'position:fixed;right:14px;top:calc(64px + env(safe-area-inset-top));z-index:9996;display:none';
  var panel = null;
  function openPanel() {
    if (panel) { panel.remove(); panel = null; }
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;inset:0;z-index:10002;background:var(--ui-bg);color:var(--ui-text);overflow-y:auto;padding:20px 16px 90px';
    var store = migrateTerms(), task = taskGet(), corr = window.__batch1.getLastCorrection();
    var domains = [''].concat(window.__p0Terms ? Object.keys(window.__p0Terms.DOMAINS) : []);
    panel.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">🛡 数据与术语</h2>' +
      '<button id="b1close" style="background:var(--ui-surface-2);color:var(--ui-text);border:0;border-radius:999px;padding:10px 18px">关闭</button></div>' +
      card('统一备份与恢复(A4/B7)', '导出为 v3 结构化备份,已排除 API Key 与密码哈希;导入前校验预览,恢复前自动备份,失败自动回滚。CSV 仅供表格查看,完整恢复以 JSON 备份为准。',
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">' +
        b('b1exp', '导出完整备份') + b('b1csv', '导出历史 CSV') +
        '<label style="padding:11px 16px;border-radius:12px;background:var(--ui-accent);color:var(--ui-on-accent);cursor:pointer">导入备份<input id="b1imp" type="file" accept=".json,application/json" style="display:none"></label>' +
        b('b1clearkey', '一键清除 API Key') + '</div><div id="b1msg" style="color:var(--ui-muted);font-size:13px;margin-top:8px;line-height:1.6"></div>') +
      card('断网任务保护(E1)', task
        ? '有未完成任务:' + esc(task.from) + ' → ' + esc(task.to) + ',已完成 ' + task.doneSegs + '/' + task.totalSegs + ' 段,失败于 ' + esc(task.failedAt || '') + '。继续时只译失败段,成功段不重复提交。<div style="background:var(--ui-bg);border-radius:10px;padding:10px;margin-top:8px;font-size:13px;max-height:120px;overflow:auto">' + esc(task.text.slice(0, 500)) + '</div>'
        : '暂无未完成任务。长文本翻译中途断网时,成功段会保留,回来点继续即可。',
        task ? '<div style="display:flex;gap:8px;margin-top:10px">' + b('b1resume', '▶ 继续翻译失败段') + b('b1taskclear', '放弃任务') + '</div><div id="b1taskout" style="margin-top:8px;font-size:14px;line-height:1.7;white-space:pre-wrap"></div>' : '') +
      card('统一术语库(A3)', '自定义术语 ' + store.custom.length + ' 条(已合并旧自定义术语与专业词库,冲突保留先到者)。主翻译、长文本、字幕翻译均走译前占位约束+译后检查,不做全文强替换。领域预置可选启用:' +
        '<select id="b1domain" style="margin-left:6px;padding:8px;border-radius:8px;background:var(--ui-surface-2);color:var(--ui-text);border:1px solid var(--ui-border)">' +
        domains.map(function (d) { return '<option value="' + esc(d) + '"' + (store.domain === d ? ' selected' : '') + '>' + (d || '不启用预置') + '</option>'; }).join('') + '</select>' +
        '<div style="display:flex;gap:6px;margin-top:10px"><input id="b1tsrc" placeholder="原文术语" style="flex:1;padding:10px;border-radius:10px;background:var(--ui-bg);color:var(--ui-text);border:1px solid var(--ui-border)"><input id="b1ttgt" placeholder="固定译法" style="flex:1;padding:10px;border-radius:10px;background:var(--ui-bg);color:var(--ui-text);border:1px solid var(--ui-border)">' + b('b1tadd', '添加') + '</div>' +
        '<div style="color:var(--ui-muted);font-size:13px;margin-top:8px;line-height:1.7">' + store.custom.slice(-20).map(function (t) { return esc(t.src) + ' → ' + esc(t.tgt); }).join('<br>') + '</div>',
        corr ? '<div style="margin-top:10px;font-size:13px;line-height:1.7">最近术语检查:' + corr.report.map(function (r) { return esc(r.src) + '→' + esc(r.tgt) + '(' + esc(r.status) + ')'; }).join(';') +
          '<div style="display:flex;gap:8px;margin-top:8px">' + b('b1accept', '接受修正') + b('b1undo', '撤销(停用这些术语)') + '</div></div>' : '');
    document.body.appendChild(panel);
    panel.querySelector('#b1close').onclick = function () { panel.style.display = 'none'; };
    var msg = panel.querySelector('#b1msg');
    panel.querySelector('#b1exp').onclick = function () { downloadBackup(); msg.textContent = '已导出 v3 备份(不含 Key/密码哈希)。'; };
    panel.querySelector('#b1csv').onclick = function () { downloadHistoryCSV(); msg.textContent = '已导出历史 CSV。'; };
    var ksState = window.__keyStore ? window.__keyStore.getSettings() : null;
    if (ksState && ksState.importRecoveryState === 'recovered')
      msg.textContent = '✅ ' + (ksState.importRecoveryNotice || '上次未完成的备份导入已自动回滚到导入前状态。');
    else if (ksState && ksState.importRecoveryNotice)
      msg.textContent = '⚠️ ' + ksState.importRecoveryNotice;
    else if (ksState && ksState.warnings && ksState.warnings.length)
      msg.textContent = '⚠️ ' + ksState.warnings.join(' ');
    panel.querySelector('#b1clearkey').onclick = async function () {
      if (!confirm('确定清除本机保存的 API Key?')) return;
      var btnEl = panel.querySelector('#b1clearkey'); btnEl.disabled = true;
      try {
        if (!window.__keyStore) throw new Error('Key 存储模块未就绪');
        await window.__keyStore.clearKey();
        msg.textContent = 'API Key 已清除。';
      } catch (e) {
        msg.textContent = 'API Key 清除失败，未确认清除：' + (e && e.message || e);
      } finally { btnEl.disabled = false; }
    };
    panel.querySelector('#b1imp').onchange = function (e) {
      var f = e.target.files[0]; if (!f) return;
      f.text().then(async function (txt) {
        var obj; try { obj = JSON.parse(txt); } catch (err) { msg.textContent = '导入失败:文件不是有效 JSON。'; return; }
        var v = validateBackup(obj);
        if (!v.ok) { msg.textContent = '导入校验未通过:' + v.error; return; }
        var preview = Object.keys(v.counts).slice(0, 12).map(function (k) { return k + '(' + v.counts[k] + ')'; }).join('、');
        if (!confirm('校验通过,共 ' + v.keyCount + ' 类数据:' + preview + '\n恢复前会自动备份现有数据,失败自动回滚。确定恢复?')) return;
        msg.textContent = '正在导入并验证…';
        var r = await importBackup(obj);
        msg.textContent = r.ok ? ('恢复完成:' + r.restored + ' 类数据' + (r.migratedFrom ? '(旧格式 ' + r.migratedFrom + ' 已迁移)' : '') + (r.keyKept ? ';本机 Key 已保留' : '') + '。刷新页面生效。')
          : r.error;
      });
    };
    var resume = panel.querySelector('#b1resume');
    if (resume) resume.onclick = function () {
      var out = panel.querySelector('#b1taskout'); out.textContent = '继续翻译中(只译失败段)…';
      if (!window.__translateText) { out.textContent = '翻译引擎未就绪,请刷新后重试。'; return; }
      window.__translateText(task.text, task.from, task.to).then(function (t) {
        out.textContent = t; taskClear();
      }).catch(function (e) { out.textContent = '仍失败(成功段已保留,可稍后再继续):' + e.message; });
    };
    var tc = panel.querySelector('#b1taskclear');
    if (tc) tc.onclick = function () { taskClear(); openPanel(); };
    panel.querySelector('#b1domain').onchange = function (e) {
      var s = migrateTerms(); s.domain = e.target.value; jset(TERM_KEY, s);
    };
    panel.querySelector('#b1tadd').onclick = function () {
      var a = panel.querySelector('#b1tsrc').value.trim(), c = panel.querySelector('#b1ttgt').value.trim();
      if (!a || !c) return;
      var s = migrateTerms();
      var exist = s.custom.find(function (t) { return t.src.toLowerCase() === a.toLowerCase(); });
      if (exist) exist.tgt = c; else s.custom.push({ src: a, tgt: c, origin: 'manual' });
      jset(TERM_KEY, s); openPanel();
    };
    var acc = panel.querySelector('#b1accept'), undo = panel.querySelector('#b1undo');
    if (acc) acc.onclick = function () { try { LS.removeItem('batch1.lastCorrection.v1'); } catch (e) {} lastCorrection = null; openPanel(); };
    if (undo) undo.onclick = function () {
      var dis = jget('batch1.termDisabled.v1', []);
      corr.report.forEach(function (r) { if (dis.indexOf(r.src.toLowerCase()) < 0) dis.push(r.src.toLowerCase()); });
      jset('batch1.termDisabled.v1', dis);
      try { LS.removeItem('batch1.lastCorrection.v1'); } catch (e) {} lastCorrection = null; openPanel();
    };
    function card(title, desc, extra) {
      return '<div style="background:var(--ui-surface);border:1px solid var(--ui-border);border-radius:16px;padding:14px;margin-top:12px">' +
        '<div style="font-weight:700;font-size:16px">' + title + '</div>' +
        '<div style="color:var(--ui-muted);font-size:13px;margin-top:6px;line-height:1.6">' + desc + '</div>' + (extra || '') + '</div>';
    }
    function b(id, label) { return '<button id="' + id + '" style="padding:11px 16px;border-radius:12px;border:0;background:var(--ui-surface-2);color:var(--ui-text)">' + label + '</button>'; }
  }
  btn.onclick = openPanel;
  function mount() { document.body.appendChild(btn); migrateTerms(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.__batch1Panel = { open: openPanel };
})();
