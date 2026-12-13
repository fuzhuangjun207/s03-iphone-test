/* key-store.js — S01 自带 API Key 安全存储（唯一入口，D4）
 * 所有 Key 状态写入/删除/迁移/恢复统一经本文件验证原语；其他模块禁止绕过。
 * 模式：session（默认，sessionStorage，关闭浏览器后失效）/ memory（仅内存）/ encrypted
 * （PBKDF2-SHA256 21万次 + AES-GCM-256，密文存 localStorage，解锁后仅驻内存）。
 * 非敏感设置存 localStorage，永不写 apiKey 明文；旧版明文（含已废弃 persistentKey）启动迁移：
 * 先写会话并回读逐字一致，才删明文；任一步失败保留明文权威+常驻警告（D1）。
 * 导入 journal 不含 Key（D2）；存储不可用清除明确失败（D3）。
 * 同源脚本在解锁/会话期间仍可能读到 Key：防长期落盘，不防 XSS。
 * 本站不内置共享 Key。 */
(function (global) {
  'use strict';
  var LS_SETTINGS = 'proai.settings.v1';
  var SS_KEY = 'proai.sessionKey.v1';
  var LS_ENC = 'proai.key.enc.v1';
  var LS_PERSIST = 'proai.persistentKey.v1';
  var LS_JOURNAL = 'proai.import.journal.v1';
  var memoryKey = '';
  var verifiedEncryptedKey = null;
  var migratedLegacy = false;
  var importRecovery = { state: 'none', detail: '' };
  var queue = Promise.resolve();

  function enqueue(fn) {
    var run = queue.then(fn, fn);
    queue = run.then(function () {}, function () {});
    return run;
  }
  function storeOf(kind) {
    try { return kind === 'session' ? global.sessionStorage : global.localStorage; }
    catch (e) { return null; }
  }
  /* ---- 验证原语：统一结果，Key 路径禁用空 catch ---- */
  function readStrict(kind, key) {
    var st = storeOf(kind);
    if (!st) return { status: 'unavailable', value: null, detail: kind + 'Storage 不可用' };
    try {
      var v = st.getItem(key);
      return v == null ? { status: 'absent', value: null } : { status: 'ok', value: v };
    } catch (e) { return { status: 'unavailable', value: null, detail: String(e && e.message || e) }; }
  }
  function writeVerified(kind, key, value) {
    var st = storeOf(kind);
    if (!st) return { ok: false, code: 'unavailable', detail: kind + 'Storage 不可用，未写入 ' + key };
    try { st.setItem(key, value); }
    catch (e) { return { ok: false, code: 'write-failed', detail: '写入 ' + key + ' 失败：' + (e && e.message || e) }; }
    var back = readStrict(kind, key);
    if (back.status !== 'ok' || back.value !== value)
      return { ok: false, code: 'verify-failed', detail: '写入 ' + key + ' 后回读不一致（状态 ' + back.status + '）' };
    return { ok: true };
  }
  function removeVerified(kind, key) {
    var st = storeOf(kind);
    if (!st) return { ok: false, code: 'unavailable', detail: kind + 'Storage 不可用，无法确认删除 ' + key };
    try { st.removeItem(key); }
    catch (e) { return { ok: false, code: 'remove-failed', detail: '删除 ' + key + ' 失败：' + (e && e.message || e) }; }
    var back = readStrict(kind, key);
    if (back.status !== 'absent')
      return { ok: false, code: 'verify-failed', detail: '删除 ' + key + ' 后回读仍存在（状态 ' + back.status + '）' };
    return { ok: true };
  }
  function restoreRaw(kind, key, raw) {
    return raw == null ? removeVerified(kind, key) : writeVerified(kind, key, raw);
  }
  function normalizeMode(m) { return (m === 'memory' || m === 'encrypted' || m === 'session') ? m : 'session'; }
  function cleanSettings(s) {
    return {
      provider: s.provider || 'free', baseURL: String(s.baseURL || ''),
      model: String(s.model || ''), freeEnabled: s.freeEnabled !== false,
      keyStorageMode: normalizeMode(s.keyStorageMode)
    };
  }
  function parseSettingsRaw(raw) {
    if (raw == null) return { status: 'absent', settings: cleanSettings({}), legacyKey: null };
    var obj;
    try { obj = JSON.parse(raw); } catch (e) { return { status: 'corrupt', settings: cleanSettings({}), legacyKey: null }; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { status: 'corrupt', settings: cleanSettings({}), legacyKey: null };
    var legacy = ('apiKey' in obj) ? String(obj.apiKey || '') : null;
    return { status: 'ok', settings: cleanSettings(obj), legacyKey: legacy };
  }
  function snapshotStrict() {
    var set = readStrict('local', LS_SETTINGS);
    var enc = readStrict('local', LS_ENC);
    var ses = readStrict('session', SS_KEY);
    var per = readStrict('local', LS_PERSIST);
    var bad = [];
    if (set.status === 'unavailable') bad.push('设置存储不可用');
    if (enc.status === 'unavailable') bad.push('加密记录存储不可用');
    if (ses.status === 'unavailable') bad.push('会话存储不可用');
    if (per.status === 'unavailable') bad.push('长期 Key 存储不可用');
    var parsed = set.status === 'ok' ? parseSettingsRaw(set.value) : parseSettingsRaw(null);
    if (parsed.status === 'corrupt') bad.push('设置数据损坏（已保留原数据，未覆盖）');
    return {
      ok: bad.length === 0, readFailed: (set.status==='unavailable'||enc.status==='unavailable'||ses.status==='unavailable'||per.status==='unavailable'), detail: bad.join('；'),
      settingsRaw: set.status === 'ok' ? set.value : null,
      encRaw: enc.status === 'ok' ? enc.value : null,
      sessionRaw: ses.status === 'ok' ? ses.value : null,
      persistRaw: per.status === 'ok' ? per.value : null,
      parsed: parsed, memoryKey: memoryKey, verifiedEncryptedKey: verifiedEncryptedKey
    };
  }
  function rollback(snap) {
    var fails = [];
    var r1 = restoreRaw('local', LS_SETTINGS, snap.settingsRaw); if (!r1.ok) fails.push(r1.detail);
    var r2 = restoreRaw('local', LS_ENC, snap.encRaw); if (!r2.ok) fails.push(r2.detail);
    var r3 = restoreRaw('session', SS_KEY, snap.sessionRaw); if (!r3.ok) fails.push(r3.detail);
    var r4 = restoreRaw('local', LS_PERSIST, snap.persistRaw); if (!r4.ok) fails.push(r4.detail);
    if (!fails.length) { memoryKey = snap.memoryKey; verifiedEncryptedKey = snap.verifiedEncryptedKey; }
    return fails;
  }
  function writeSettings(s) {
    var serialized = JSON.stringify(cleanSettings(s));
    var r = writeVerified('local', LS_SETTINGS, serialized);
    if (!r.ok) return r;
    var back = parseSettingsRaw(serialized);
    if (back.legacyKey !== null) return { ok: false, code: 'verify-failed', detail: '设置回读仍含 apiKey 字段' };
    return { ok: true };
  }

  /* ---- 状态推导（警告不依赖内存标记，D1） ---- */
  function deriveState() {
    var set = readStrict('local', LS_SETTINGS);
    var enc = readStrict('local', LS_ENC);
    var ses = readStrict('session', SS_KEY);
    var per = readStrict('local', LS_PERSIST);
    var jr = readStrict('local', LS_JOURNAL);
    var parsed = set.status === 'ok' ? parseSettingsRaw(set.value) : parseSettingsRaw(null);
    var warnings = [];
    var storageState = 'ok';
    if (set.status === 'unavailable' || enc.status === 'unavailable') storageState = 'unavailable';
    if (parsed.status === 'corrupt') { storageState = 'corrupt'; warnings.push('本机设置数据损坏，已保留原数据未覆盖；请清除全部设置后重新填写。'); }
    if (set.status === 'unavailable') warnings.push('localStorage 不可用，设置与加密 Key 无法确认。');
    if (ses.status === 'unavailable') warnings.push('sessionStorage 不可用，会话 Key 无法确认。');
    if (per.status === 'unavailable') warnings.push('localStorage 不可用，旧版明文 Key 无法确认。');
    var legacyKey = parsed.legacyKey;
    var migrationState = 'none';
    if (legacyKey) {
      if (ses.status === 'ok' && ses.value && ses.value !== legacyKey) {
        migrationState = 'conflict';
        warnings.push('旧版明文 Key 与会话中已有不同的 Key，两份均保留未删除，旧明文不会被使用；请确认后手动清除或重新保存。明文仍在本机设置中，勿在公用设备使用。');
      } else {
        migrationState = 'failed';
        warnings.push('旧版 API Key 明文仍保存在本机设置中（迁移未完成）。为避免丢失唯一副本已保留明文；迁移完成前不会使用该 Key（不会发送给任何服务商）；请释放存储空间或退出无痕模式后刷新重试迁移，或重新填写 Key。勿在公用设备使用。');
      }
    } else if (legacyKey === '') {
      migrationState = 'failed';
      warnings.push('旧版设置中仍有空 apiKey 字段待清理，刷新将重试迁移。');
    }
    var persistKey = (per.status === 'ok' && per.value) ? per.value : '';
    if (persistKey && !legacyKey) {
      if (ses.status === 'ok' && ses.value && ses.value !== persistKey) {
        migrationState = 'conflict';
        warnings.push('旧版长期明文 Key 与会话中已有不同的 Key，两份均保留未删除，旧明文不会被使用；请确认后手动清除或重新保存。明文仍在本机，勿在公用设备使用。');
      } else {
        migrationState = 'failed';
        warnings.push('旧版 API Key 明文仍保存在本机（迁移未完成）。为避免丢失唯一副本已保留明文；迁移完成前不会使用该 Key（不会发送给任何服务商）；请释放存储空间或退出无痕模式后刷新重试迁移，或重新填写 Key。勿在公用设备使用。');
      }
    }
    var mode = parsed.settings.keyStorageMode;
    if (!legacyKey) {
      if (mode === 'encrypted' && ses.status === 'ok' && ses.value)
        warnings.push('会话存储中残留一份 Key 副本（加密模式下不应存在），当前以加密记录为准；请重新保存或清除以消除残留。');
      if (mode !== 'encrypted' && enc.status === 'ok' && enc.value)
        warnings.push('本机残留一份加密 Key 记录（当前模式下不应存在），当前不使用它；请重新保存或清除以消除残留。');
      if (mode === 'memory' && ses.status === 'ok' && ses.value)
        warnings.push('会话存储中残留一份 Key 副本（仅内存模式下不应存在），当前不使用它；请重新保存或清除。');
    }
    if (jr.status === 'ok') warnings.push('检测到未完成的备份导入，已尝试恢复；如仍显示此提示，请重新打开数据面板处理。');
    if (importRecovery.state === 'failed') warnings.push('未完成导入的自动恢复失败：' + importRecovery.detail);
    if (importRecovery.state === 'recovered') warnings.push('检测到上次备份导入未完成，已自动回滚到导入前状态，未完成导入的数据未生效；API Key 未受影响。');
    return {
      set: set, enc: enc, ses: ses, per: per, journal: jr, parsed: parsed,
      settings: parsed.settings, mode: mode, legacyKey: legacyKey, persistKey: persistKey,
      migrationState: migrationState, storageState: storageState, warnings: warnings
    };
  }
  function currentKeyFrom(st) {
    // 旧明文（settings.apiKey / persistentKey）迁移未完成时绝不作为可用 Key 返回：
    // 只有迁移到 sessionStorage 并回读验证、且旧明文已清除后才允许使用。
    // 冲突时已有有效 session Key 仍可用（不被覆盖），旧明文不被使用。
    var pendingPlain = st.legacyKey || st.persistKey || '';
    if (pendingPlain) {
      if (st.migrationState === 'conflict' && st.mode === 'session' &&
          st.ses.status === 'ok' && st.ses.value && st.ses.value !== pendingPlain)
        return st.ses.value;
      return '';
    }
    if (st.mode === 'session') {
      if (st.ses.status === 'ok') return st.ses.value || '';
      if (st.ses.status === 'unavailable') return memoryKey;
      return '';
    }
    if (st.mode === 'memory') return memoryKey;
    return (memoryKey && verifiedEncryptedKey === memoryKey) ? memoryKey : '';
  }
  function getSettings() {
    var st = deriveState();
    return {
      provider: st.settings.provider, baseURL: st.settings.baseURL,
      model: st.settings.model, apiKey: currentKeyFrom(st),
      freeEnabled: st.settings.freeEnabled, keyStorageMode: st.mode,
      hasEncryptedKey: st.enc.status === 'ok' && !!st.enc.value,
      migratedLegacyKey: migratedLegacy,
      legacyMigrationFailed: st.migrationState === 'failed' || st.migrationState === 'conflict',
      legacyMigrationError: st.warnings.join(' '),
      migrationState: st.migrationState, storageState: st.storageState,
      warnings: st.warnings,
      importRecoveryState: st.journal.status === 'ok' ? 'pending' : importRecovery.state,
      importRecoveryDetail: importRecovery.detail,
      importRecoveryNotice: st.journal.status === 'ok'
        ? '检测到未完成的备份导入，请重新打开数据面板处理。'
        : importRecovery.state === 'recovered'
          ? '检测到上次备份导入未完成，已自动回滚到导入前状态，未完成导入的数据未生效；API Key 未受影响。'
          : importRecovery.state === 'failed'
            ? '未完成导入的自动恢复失败：' + importRecovery.detail
            : ''
    };
  }
  function hasEncryptedKey() { var r = readStrict('local', LS_ENC); return r.status === 'ok' && !!r.value; }
  function hasKey() { return !!getSettings().apiKey || hasEncryptedKey(); }

  /* ---- 迁移（D1：先验会话，再删明文；失败保留明文） ---- */
  function migrateLegacySync() {
    var st = deriveState();
    if (st.parsed.status === 'corrupt' || st.legacyKey === null) return { ok: true, migrated: false };
    var legacy = st.legacyKey;
    if (!legacy) {
      var w0 = writeSettings(Object.assign({}, st.settings, { keyStorageMode: st.mode }));
      return w0.ok ? { ok: true, migrated: false } : { ok: false, detail: w0.detail };
    }
    if (st.ses.status === 'ok' && st.ses.value && st.ses.value !== legacy)
      return { ok: false, detail: '会话中已有不同 Key，明文与会话副本均保留' };
    if (!(st.ses.status === 'ok' && st.ses.value === legacy)) {
      var w = writeVerified('session', SS_KEY, legacy);
      if (!w.ok) return { ok: false, detail: w.detail + '；旧明文已保留，未删除唯一副本' };
      var back = readStrict('session', SS_KEY);
      if (back.status !== 'ok' || back.value !== legacy)
        return { ok: false, detail: '会话回读与旧 Key 不一致；旧明文已保留' };
    }
    var w2 = writeSettings(Object.assign({}, st.settings, { keyStorageMode: 'session' }));
    if (!w2.ok) return { ok: false, detail: w2.detail + '；会话副本已验证，旧明文仍保留，下次加载自动续清理' };
    var verify = readStrict('local', LS_SETTINGS);
    var parsedBack = verify.status === 'ok' ? parseSettingsRaw(verify.value) : null;
    if (!parsedBack || parsedBack.legacyKey !== null)
      return { ok: false, detail: '删明文后回读仍含 apiKey；会话副本已验证，下次加载自动续清理' };
    migratedLegacy = true;
    memoryKey = legacy; verifiedEncryptedKey = null;
    return { ok: true, migrated: true };
  }

  /* ---- 导入 journal 恢复（D2，加载时先于消费方） ---- */
  var KEY_RELATED = {};
  KEY_RELATED[LS_SETTINGS] = 1; KEY_RELATED[SS_KEY] = 1;
  KEY_RELATED[LS_ENC] = 1; KEY_RELATED[LS_JOURNAL] = 1; KEY_RELATED[LS_PERSIST] = 1;
  function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function validateSettingsSnapshot(v) {
    /* 严格校验：batch1 实际导入始终传递完整快照，null/缺字段一律拒绝，
       不用默认值掩盖截断或损坏数据。 */
    if (v == null) return { ok: false, detail: 'settingsSnapshot 缺失（null 不允许）' };
    if (!isPlainObject(v)) return { ok: false, detail: 'settingsSnapshot 不是对象' };
    var required = ['provider', 'baseURL', 'model', 'freeEnabled', 'keyStorageMode'];
    var allowed = { provider: 1, baseURL: 1, model: 1, freeEnabled: 1, keyStorageMode: 1 };
    var bad = Object.keys(v).filter(function (k) { return !allowed[k]; });
    if (bad.length) return { ok: false, detail: 'settingsSnapshot 含未登记字段：' + bad.join(',') };
    var missing = required.filter(function (k) { return !(k in v); });
    if (missing.length) return { ok: false, detail: 'settingsSnapshot 缺少必需字段：' + missing.join(',') };
    if (typeof v.provider !== 'string' || !v.provider ||
        typeof v.baseURL !== 'string' ||
        typeof v.model !== 'string' ||
        typeof v.freeEnabled !== 'boolean' ||
        ['session', 'memory', 'encrypted'].indexOf(v.keyStorageMode) < 0)
      return { ok: false, detail: 'settingsSnapshot 字段类型无效' };
    return { ok: true, value: {
      provider: v.provider, baseURL: v.baseURL, model: v.model,
      freeEnabled: v.freeEnabled, keyStorageMode: v.keyStorageMode } };
  }
  /* 严格校验：结构/targetKeys/snapshot 必须一一对应，损坏绝不误报恢复成功 */
  function validateJournal(j) {
    if (!isPlainObject(j)) return { ok: false, detail: 'journal 不是对象' };
    var allowed = { id: 1, startedAt: 1, phase: 1, targetKeys: 1, snapshot: 1, settingsSnapshot: 1 };
    var extra = Object.keys(j).filter(function (k) { return !allowed[k]; });
    if (extra.length) return { ok: false, detail: 'journal 含未登记字段：' + extra.join(',') };
    if (typeof j.id !== 'string' || !j.id) return { ok: false, detail: 'journal.id 无效' };
    if (typeof j.startedAt !== 'string' || isNaN(Date.parse(j.startedAt))) return { ok: false, detail: 'journal.startedAt 无效' };
    if (j.phase !== 'started') return { ok: false, detail: 'journal.phase 无效：' + String(j.phase) };
    if (!Array.isArray(j.targetKeys)) return { ok: false, detail: 'journal.targetKeys 不是数组' };
    var seen = {};
    for (var i = 0; i < j.targetKeys.length; i++) {
      var k = j.targetKeys[i];
      if (typeof k !== 'string' || !k) return { ok: false, detail: 'journal.targetKeys 含无效键' };
      if (KEY_RELATED[k]) return { ok: false, detail: 'journal.targetKeys 含 Key 相关键：' + k };
      if (seen[k]) return { ok: false, detail: 'journal.targetKeys 重复：' + k };
      seen[k] = 1;
    }
    if (!isPlainObject(j.snapshot)) return { ok: false, detail: 'journal.snapshot 不是对象' };
    var snapKeys = Object.keys(j.snapshot);
    if (snapKeys.length !== j.targetKeys.length ||
        snapKeys.some(function (k) { return !seen[k]; }))
      return { ok: false, detail: 'journal.snapshot 与 targetKeys 不一一对应' };
    for (var n = 0; n < snapKeys.length; n++) {
      var v = j.snapshot[snapKeys[n]];
      if (v !== null && typeof v !== 'string')
        return { ok: false, detail: 'journal.snapshot[' + snapKeys[n] + '] 不是字符串或 null' };
    }
    if (!('settingsSnapshot' in j)) return { ok: false, detail: 'journal.settingsSnapshot 缺失' };
    var ss = validateSettingsSnapshot(j.settingsSnapshot);
    if (!ss.ok) return { ok: false, detail: 'journal.' + ss.detail };
    return { ok: true, journal: {
      id: j.id, startedAt: j.startedAt, phase: j.phase,
      targetKeys: j.targetKeys.slice(), snapshot: Object.assign({}, j.snapshot),
      settingsSnapshot: ss.value } };
  }
  function parseJournal(raw) {
    var j;
    try { j = JSON.parse(raw); } catch (e) { return { ok: false, detail: 'journal JSON 损坏：' + (e && e.message || e) }; }
    return validateJournal(j);
  }
  function rollbackJournal(j) {
    var v = validateJournal(j);
    if (!v.ok) return ['journal 校验失败，未执行恢复：' + v.detail];
    j = v.journal;
    var fails = [];
    j.targetKeys.forEach(function (k) {
      var r = restoreRaw('local', k, j.snapshot[k]);
      if (!r.ok) { fails.push(r.detail); return; }
      var back = readStrict('local', k);
      var expect = j.snapshot[k];
      if ((expect === null && back.status !== 'absent') ||
          (expect !== null && (back.status !== 'ok' || back.value !== expect)))
        fails.push('回滚后回读不一致：' + k);
    });
    if (j.settingsSnapshot) {
      var cur = deriveState();
      if (cur.legacyKey) fails.push('旧版明文 Key 未迁移，设置快照未恢复');
      else if (cur.parsed.status === 'corrupt') fails.push('本机设置损坏，设置快照未恢复');
      else {
        var merged = Object.assign({}, j.settingsSnapshot, { keyStorageMode: cur.mode });
        var r2 = writeSettings(merged);
        if (!r2.ok) fails.push(r2.detail);
        else {
          var after = deriveState();
          if (JSON.stringify(cleanSettings(after.settings)) !== JSON.stringify(cleanSettings(merged)))
            fails.push('设置快照恢复后回读不一致');
        }
      }
    }
    return fails;
  }
  function recoverJournalSync() {
    var jr = readStrict('local', LS_JOURNAL);
    if (jr.status === 'absent') { importRecovery = { state: 'none', detail: '' }; return { ok: true }; }
    if (jr.status !== 'ok') { importRecovery = { state: 'failed', detail: 'journal 存储不可用' }; return { ok: false, detail: importRecovery.detail }; }
    var parsed = parseJournal(jr.value);
    if (!parsed.ok) { importRecovery = { state: 'failed', detail: 'journal 损坏（' + parsed.detail + '），已保留待人工处理，未误报恢复成功' }; return { ok: false, detail: importRecovery.detail }; }
    var fails = rollbackJournal(parsed.journal);
    if (fails.length) { importRecovery = { state: 'failed', detail: fails.join('；') }; return { ok: false, detail: importRecovery.detail }; }
    var rm = removeVerified('local', LS_JOURNAL);
    if (!rm.ok) { importRecovery = { state: 'failed', detail: rm.detail }; return { ok: false, detail: rm.detail }; }
    importRecovery = { state: 'recovered', detail: '未完成导入已回滚到导入前状态' };
    return { ok: true, recovered: true };
  }
  /* 已废弃 persistent 明文迁移：先写会话回读逐字一致，再删明文并改 session；失败保留明文+警告 */
  function migratePersistentPlaintextSync() {
    var st = deriveState();
    if (st.parsed.status === 'corrupt' || st.legacyKey) return { ok: true, migrated: false };
    if (!st.persistKey) {
      if (st.set.status === 'ok' && st.set.value.indexOf('persistent') >= 0)
        writeSettings(Object.assign({}, st.settings, { keyStorageMode: 'session' }));
      return { ok: true, migrated: false };
    }
    var key = st.persistKey;
    if (st.ses.status === 'ok' && st.ses.value && st.ses.value !== key)
      return { ok: false, detail: '会话中已有不同 Key，旧明文与会话副本均保留' };
    if (!(st.ses.status === 'ok' && st.ses.value === key)) {
      var w = writeVerified('session', SS_KEY, key);
      if (!w.ok) return { ok: false, detail: w.detail + '；旧明文已保留，未删除唯一副本' };
      var back = readStrict('session', SS_KEY);
      if (back.status !== 'ok' || back.value !== key)
        return { ok: false, detail: '会话回读与旧 Key 不一致；旧明文已保留' };
    }
    var rm = removeVerified('local', LS_PERSIST);
    if (!rm.ok) return { ok: false, detail: rm.detail + '；会话副本已验证，旧明文仍保留，下次加载自动续清理' };
    var w2 = writeSettings(Object.assign({}, st.settings, { keyStorageMode: 'session' }));
    if (!w2.ok) return { ok: false, detail: w2.detail + '；旧明文已删除，会话副本已验证' };
    migratedLegacy = true; memoryKey = key; verifiedEncryptedKey = null;
    return { ok: true, migrated: true };
  }
  recoverJournalSync();
  migrateLegacySync();
  migratePersistentPlaintextSync();

  /* ---- 加密 ---- */
  function b64(buf) { var b = new Uint8Array(buf), s = ''; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return global.btoa(s); }
  function unb64(s) { var bin = global.atob(s), b = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; }
  function deriveKey(passphrase, salt) {
    var enc = new TextEncoder();
    return global.crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
      .then(function (km) {
        return global.crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: 210000, hash: 'SHA-256' },
          km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      });
  }
  function encryptToRecord(apiKey, passphrase) {
    if (!global.crypto || !global.crypto.subtle) return Promise.reject(new Error('当前浏览器不支持 WebCrypto，无法加密保存；请改用会话保存。'));
    if (!passphrase || passphrase.length < 8) return Promise.reject(new Error('加密口令至少 8 位。忘记口令将无法恢复 Key，只能清除后重新填写。'));
    var salt = global.crypto.getRandomValues(new Uint8Array(16));
    var iv = global.crypto.getRandomValues(new Uint8Array(12));
    return deriveKey(passphrase, salt).then(function (k) {
      return global.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, k, new TextEncoder().encode(apiKey));
    }).then(function (ct) {
      return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: 210000, cipher: 'AES-GCM-256', salt: b64(salt), iv: b64(iv), data: b64(ct) });
    });
  }
  function decryptRecord(raw, passphrase) {
    var rec;
    try { rec = JSON.parse(raw); } catch (e) { return Promise.reject(new Error('加密记录损坏（无法解析），未能解锁；原记录已保留。')); }
    if (!rec || !rec.salt || !rec.iv || !rec.data) return Promise.reject(new Error('加密记录损坏（字段缺失），未能解锁；原记录已保留。'));
    if (!global.crypto || !global.crypto.subtle) return Promise.reject(new Error('当前浏览器不支持 WebCrypto，无法解锁。'));
    var salt, iv, data;
    try { salt = unb64(rec.salt); iv = unb64(rec.iv); data = unb64(rec.data); }
    catch (e) { return Promise.reject(new Error('加密记录损坏（编码无效），未能解锁；原记录已保留。')); }
    return deriveKey(passphrase || '', salt).then(function (k) {
      return global.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, k, data);
    }).then(function (pt) { return new TextDecoder().decode(pt); },
      function () { throw new Error('口令不正确或加密数据已损坏，未能解锁。'); });
  }

  function assertNoPendingJournal() {
    var jr = readStrict('local', LS_JOURNAL);
    if (jr.status === 'ok') throw new Error('存在未完成的备份导入，请先恢复后再操作 API Key。');
    if (jr.status === 'unavailable') throw new Error('localStorage 不可用，无法确认导入状态，已拒绝操作。');
  }

  /* ---- 保存事务 ---- */
  function saveSettingsInner(s, passphrase) {
    assertNoPendingJournal();
    s = s || {};
    var mode = normalizeMode(s.keyStorageMode);
    var key = String(s.apiKey || '');
    var snap = snapshotStrict();
    if (!snap.ok) throw new Error('保存已拒绝：' + snap.detail + '。原状态未改动。');
    var st = deriveState();
    if (st.legacyKey && key && key !== st.legacyKey && mode !== 'encrypted')
      throw new Error('旧版明文 Key 尚未迁移完成，请先刷新重试迁移或手动清除后再更换 Key；明文副本已保留。');
    var preserveEncrypted = false;
    if (mode === 'encrypted') {
      if (key && !passphrase) {
        if (snap.encRaw && verifiedEncryptedKey !== null && verifiedEncryptedKey === key) preserveEncrypted = true;
        else throw new Error('加密保存或更换 API Key 必须重新输入加密口令（至少 8 位）并重新加密；已有加密记录不能跳过口令验证，本次未保存。');
      }
      if (!key && snap.encRaw) {
        if (memoryKey && verifiedEncryptedKey !== memoryKey)
          throw new Error('当前内存 Key 与加密记录对应关系未验证，拒绝保留密文保存；请先解锁或重新填写 Key 并输入口令。');
        preserveEncrypted = true;
      }
    }
    var newSettings = Object.assign({}, cleanSettings(s), { keyStorageMode: mode });
    function failWithRollback(msg) {
      var fails = rollback(snap);
      if (fails.length) throw new Error(msg + '；回滚未完全成功，状态不确定，残留位置：' + fails.join('；') + '。请勿继续操作，刷新后按警告处理。');
      throw new Error(msg + '。已回滚到保存前状态，未误报成功。');
    }
    function commitAndCleanup(cleanupFns, applyMemory) {
      var w = writeSettings(newSettings);
      if (!w.ok) failWithRollback('保存失败：' + w.detail);
      applyMemory();
      var warns = [];
      cleanupFns.forEach(function (fn) { var r = fn(); if (!r.ok) warns.push(r.detail); });
      if (warns.length) {
        /* 已提交：不回滚，残留由状态推导常驻警告 */
        return { ok: true, committedWithWarnings: warns };
      }
      return true;
    }
    if (mode === 'encrypted' && key && passphrase) {
      return encryptToRecord(key, passphrase).then(function (serialized) {
        var w = writeVerified('local', LS_ENC, serialized);
        if (!w.ok) failWithRollback('保存失败：' + w.detail);
        var back = readStrict('local', LS_ENC);
        if (back.status !== 'ok') failWithRollback('保存失败：密文回读不可用');
        return decryptRecord(back.value, passphrase).then(function (pt) {
          if (pt !== key) failWithRollback('保存失败：密文解密验证与新 Key 不一致');
          return commitAndCleanup(
            [function () { return removeVerified('session', SS_KEY); }, function () { return removeVerified('local', LS_PERSIST); }],
            function () { memoryKey = key; verifiedEncryptedKey = key; });
        }, function (e) { failWithRollback('保存失败：密文解密验证失败（' + e.message + '）'); });
      });
    }
    if (mode === 'session' && key) {
      var ws = writeVerified('session', SS_KEY, key);
      if (!ws.ok) failWithRollback('保存失败：' + ws.detail);
      return Promise.resolve(commitAndCleanup(
        [function () { return removeVerified('local', LS_ENC); },
         function () { return removeVerified('local', LS_PERSIST); }],
        function () { memoryKey = key; verifiedEncryptedKey = null; }));
    }
    /* memory / encrypted保留密文 / 空 Key：先提交设置，再清理旧副本 */
    return Promise.resolve(commitAndCleanup(
      mode === 'encrypted'
        ? [function () { return removeVerified('session', SS_KEY); },
           function () { return removeVerified('local', LS_PERSIST); }]
        : [function () { return removeVerified('session', SS_KEY); },
           function () { return removeVerified('local', LS_ENC); },
           function () { return removeVerified('local', LS_PERSIST); }],
      function () {
        if (mode === 'encrypted') { if (key) { memoryKey = key; verifiedEncryptedKey = key; } }
        else { memoryKey = key; verifiedEncryptedKey = null; }
      }));
  }
  function saveSettings(s, passphrase) { return enqueue(function () { return saveSettingsInner(s, passphrase); }); }

  function unlockInner(passphrase) {
    assertNoPendingJournal();
    var enc = readStrict('local', LS_ENC);
    if (enc.status === 'unavailable') throw new Error('localStorage 不可用，无法读取加密记录，未解锁。');
    if (enc.status === 'absent' || !enc.value) throw new Error('没有加密保存的 Key。');
    return decryptRecord(enc.value, passphrase).then(function (pt) {
      memoryKey = pt; verifiedEncryptedKey = pt;
      var rm = removeVerified('session', SS_KEY);
      if (!rm.ok) return { ok: true, committedWithWarnings: [rm.detail + '；会话残留不作为权威，刷新后仍需解锁'] };
      return true;
    });
  }
  function unlock(passphrase) { return enqueue(function () { return unlockInner(passphrase); }); }

  /* ---- 清除（D3） ---- */
  function clearInner(all) {
    assertNoPendingJournal();
    var snap = snapshotStrict();
    if (snap.ok !== true && (snap.readFailed || !all)) throw new Error('清除前无法完整读取存储，已拒绝清除，原数据未主动修改：' + snap.detail);
    /* clearAll 且仅设置损坏：快照原始字节完整，允许清除全部作为逃生路径，失败仍可按原始字节回滚 */
    var fails = [];
    var r1 = removeVerified('session', SS_KEY); if (!r1.ok) fails.push(r1.detail);
    var r2 = removeVerified('local', LS_ENC); if (!r2.ok) fails.push(r2.detail);
    var r2b = removeVerified('local', LS_PERSIST); if (!r2b.ok) fails.push(r2b.detail);
    if (all) {
      var r3 = removeVerified('local', LS_SETTINGS); if (!r3.ok) fails.push(r3.detail);
    } else if (!fails.length) {
      var st = deriveState();
      if (st.parsed.status === 'corrupt') fails.push('设置数据损坏，无法确认其中无明文 Key；请使用清除全部设置');
      else {
        var w = writeSettings(Object.assign({}, st.settings, { keyStorageMode: 'session' }));
        if (!w.ok) fails.push(w.detail);
      }
    }
    if (fails.length) {
      var rb = rollback(snap);
      var msg = '清除未确认：' + fails.join('；');
      if (rb.length) msg += '；回滚亦未完全成功，残留：' + rb.join('；');
      throw new Error(msg + '。不得视为已清除。');
    }
    memoryKey = ''; verifiedEncryptedKey = null;
    return true;
  }
  function clearKey() { return enqueue(function () { return clearInner(false); }); }
  function clearAll() { return enqueue(function () { return clearInner(true); }); }
  function retryMigration() { return enqueue(function () { assertNoPendingJournal(); var r = migrateLegacySync(); if (!r.ok) throw new Error(r.detail); var r2 = migratePersistentPlaintextSync(); if (!r2.ok) throw new Error(r2.detail); return true; }); }
  function recoverImport() { return enqueue(function () { var r = recoverJournalSync(); if (!r.ok) throw new Error(r.detail); migrateLegacySync(); return true; }); }

  /* ---- 导入专用接口（D2/D4） ---- */
  function exportNonSensitiveSettings() {
    var st = deriveState();
    return Object.assign({}, st.settings);
  }
  function applyImportedNonSensitiveSettingsInner(imp) {
    var st = deriveState();
    if (st.legacyKey) throw new Error('旧版明文 Key 未迁移完成，导入设置已拒绝，明文副本保留。');
    if (st.parsed.status === 'corrupt') throw new Error('本机设置损坏，导入设置已拒绝，原数据保留。');
    var merged = Object.assign({}, cleanSettings(imp || {}), { keyStorageMode: st.mode });
    var w = writeSettings(merged);
    if (!w.ok) throw new Error(w.detail);
    return true;
  }
  /* runImport(plan, workFn)：plan={targetKeys,snapshot(raw|null),settingsSnapshot}
   * workFn(helpers) 须返回 Promise；helpers.writeKey(k,raw) 验证写入（拒 Key 键），
   * helpers.applySettings(imp)。全程在队列内，journal 先行，失败回滚。 */
  function runImport(plan, workFn) {
    return enqueue(function () {
      assertNoPendingJournal();
      var st = deriveState();
      if (st.parsed.status === 'corrupt') throw new Error('本机设置损坏，导入已拒绝，原数据保留。');
      if (!isPlainObject(plan)) throw new Error('导入计划无效，导入未开始。');
      if (typeof workFn !== 'function') throw new Error('导入执行函数无效，导入未开始。');
      var candidate = {
        id: 'imp-' + Date.now(), startedAt: new Date().toISOString(), phase: 'started',
        targetKeys: plan.targetKeys, snapshot: plan.snapshot,
        settingsSnapshot: ('settingsSnapshot' in plan) ? plan.settingsSnapshot : null
      };
      var v = validateJournal(candidate);
      if (!v.ok) throw new Error('导入计划校验失败，导入未开始：' + v.detail);
      var journal = v.journal;
      /* 快照必须与当前真实状态一致，否则快照已过期/不完整，终止导入 */
      journal.targetKeys.forEach(function (k) {
        var cur = readStrict('local', k);
        if (cur.status === 'unavailable')
          throw new Error('导入前快照校验失败：' + k + ' 存储不可用，导入未开始。');
        var curRaw = cur.status === 'ok' ? cur.value : null;
        if (curRaw !== journal.snapshot[k])
          throw new Error('导入前快照与当前数据不一致（' + k + '），导入未开始，请重新发起导入。');
      });
      if (JSON.stringify(journal.settingsSnapshot) !== JSON.stringify(cleanSettings(st.settings)))
        throw new Error('导入前设置快照与当前设置不一致，导入未开始，请重新发起导入。');
      var wj = writeVerified('local', LS_JOURNAL, JSON.stringify(journal));
      if (!wj.ok) throw new Error('导入未开始：journal 写入失败（' + wj.detail + '）');
      var registered = {};
      journal.targetKeys.forEach(function (k) { registered[k] = 1; });
      var helpers = {
        writeKey: function (k, raw) {
          if (typeof k !== 'string' || !registered[k])
            throw new Error('禁止写入未登记、未纳入快照的键：' + String(k) + '。导入事务已中止并回滚。');
          if (typeof raw !== 'string')
            throw new Error('导入写入值必须是字符串：' + k);
          var r = writeVerified('local', k, raw);
          if (!r.ok) throw new Error(r.detail);
          return true;
        },
        applySettings: function (imp) {
          if (!journal.settingsSnapshot)
            throw new Error('导入计划设置快照不完整，禁止修改设置。导入事务已中止并回滚。');
          return applyImportedNonSensitiveSettingsInner(imp);
        }
      };
      return Promise.resolve().then(function () { return workFn(helpers); }).then(function (result) {
        var rm = removeVerified('local', LS_JOURNAL);
        if (!rm.ok) throw new Error('导入数据已写入但 journal 删除未确认：' + rm.detail + '。下次加载将按未完成导入恢复，请勿视为完成。');
        importRecovery = { state: 'none', detail: '' };
        return result;
      }, function (e) {
        var fails = rollbackJournal(journal);
        if (fails.length) {
          importRecovery = { state: 'failed', detail: fails.join('；') };
          throw new Error('导入失败且回滚未完全成功，journal 已保留待恢复：' + fails.join('；') + '（原错误：' + (e && e.message || e) + '）');
        }
        var rm2 = removeVerified('local', LS_JOURNAL);
        if (!rm2.ok) throw new Error('导入失败已回滚，但 journal 删除未确认：' + rm2.detail);
        throw e;
      });
    });
  }

  global.__keyStore = {
    getSettings: getSettings, saveSettings: saveSettings,
    clearKey: clearKey, clearAll: clearAll, hasKey: hasKey,
    hasEncryptedKey: hasEncryptedKey, unlock: unlock,
    retryMigration: retryMigration, recoverImport: recoverImport,
    exportNonSensitiveSettings: exportNonSensitiveSettings,
    runImport: runImport, BACKUP_SETTINGS_KEY: LS_SETTINGS,
    storageMode: function () { return getSettings().keyStorageMode; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
