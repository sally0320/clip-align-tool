let csInterface = new CSInterface();

document.addEventListener("DOMContentLoaded", () => {
    // UI Elements
    const els = {
        baseTrack: document.getElementById('baseTrack'),
        baseTrackType: document.getElementById('baseTrackType'),
        searchRangeFrames: document.getElementById('searchRangeFrames'),
        clearBeforeExecute: document.getElementById('clearBeforeExecute'),
        btnDetect: document.getElementById('btnDetect'),
        btnClear: document.getElementById('btnClear'),
        btnFix: document.getElementById('btnFix'),
        btnRestore: document.getElementById('btnRestore'),
        logArea: document.getElementById('logArea'),
        btnClearLog: document.getElementById('btnClearLog'),
        btnRefreshTracks: document.getElementById('btnRefreshTracks'),
        targetTrackList: document.getElementById('targetTrackList')
    };

    // Logger
    function log(message, type = 'normal') {
        const time = new Date().toLocaleTimeString();
        const div = document.createElement('div');
        div.className = `log-entry ${type}`;
        div.textContent = `[${time}] ${message}`;
        els.logArea.appendChild(div);
        els.logArea.scrollTop = els.logArea.scrollHeight;
    }

    els.btnClearLog.addEventListener('click', () => {
        els.logArea.innerHTML = '';
    });

    // Configuration Management (LocalStorage)
    function loadConfig() {
        try {
            const saved = localStorage.getItem('clipAlignConfig');
            if (saved) {
                const cfg = JSON.parse(saved);
                if (cfg.baseTrack !== undefined) els.baseTrack.value = cfg.baseTrack;
                if (cfg.baseTrackType !== undefined) els.baseTrackType.value = cfg.baseTrackType;
                if (cfg.searchRangeFrames !== undefined) els.searchRangeFrames.value = cfg.searchRangeFrames;
                if (cfg.markerColor !== undefined) {
                    currentMarkerColor = cfg.markerColor;
                }
                if (cfg.clearBeforeExecute !== undefined) els.clearBeforeExecute.checked = cfg.clearBeforeExecute;
                if (cfg.selectedTargets) {
                    savedSelectedTargets = cfg.selectedTargets; // 復元用に保持
                }
                updateColorPickerUI();
            }
        } catch (e) {
            console.error("Config load error", e);
        }
    }

    function saveConfig() {
        const cfg = getConfig();
        localStorage.setItem('clipAlignConfig', JSON.stringify(cfg));
    }

    let currentMarkerColor = 7; // デフォルト: Cyan
    let savedSelectedTargets = []; // 保存済み選択的

    // トラック一覧取得
    function refreshTrackList(callback) {
        csInterface.evalScript("getTrackList()", (resStr) => {
            try {
                const res = JSON.parse(resStr);
                if (res.success && res.tracks) {
                    renderTrackCheckboxes(res.tracks);
                    if (callback) callback();
                } else {
                    log("トラック取得失敗: " + (res.error || "unknown"), "error");
                }
            } catch (e) {
                log("トラック取得エラー: " + resStr, "error");
            }
        });
    }

    function renderTrackCheckboxes(tracks) {
        els.targetTrackList.innerHTML = '';
        tracks.forEach(t => {
            const id = `track_${t.type}_${t.index}`;
            const key = `${t.type}:${t.index}`;
            const div = document.createElement('div');
            div.className = 'track-item';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = id;
            cb.dataset.trackType = t.type;
            cb.dataset.trackIndex = t.index;
            // 保存済みの選択を復元
            cb.checked = savedSelectedTargets.some(s => s.type === t.type && s.index === t.index);
            cb.addEventListener('change', saveConfig);
            const lbl = document.createElement('label');
            lbl.htmlFor = id;
            lbl.textContent = t.label;
            div.appendChild(cb);
            div.appendChild(lbl);
            els.targetTrackList.appendChild(div);
        });
    }

    function getSelectedTargets() {
        const checkboxes = els.targetTrackList.querySelectorAll('input[type="checkbox"]:checked');
        const targets = [];
        checkboxes.forEach(cb => {
            targets.push({
                type: cb.dataset.trackType,
                index: parseInt(cb.dataset.trackIndex, 10)
            });
        });
        return targets;
    }

    function getConfig() {
        return {
            baseTrack: parseInt(els.baseTrack.value, 10),
            baseTrackType: els.baseTrackType.value,
            targetTracks: getSelectedTargets(),
            searchRangeFrames: parseInt(els.searchRangeFrames.value, 10),
            markerColor: currentMarkerColor,
            clearBeforeExecute: els.clearBeforeExecute.checked,
            selectedTargets: getSelectedTargets() // 保存用
        };
    }

    // 入力の自動保存
    ['baseTrack', 'baseTrackType', 'searchRangeFrames', 'clearBeforeExecute'].forEach(id => {
        els[id].addEventListener('change', saveConfig);
    });

    // Color picker logic
    const swatches = document.querySelectorAll('.color-swatch');
    swatches.forEach(swatch => {
        swatch.addEventListener('click', (e) => {
            currentMarkerColor = parseInt(e.target.getAttribute('data-val'), 10);
            updateColorPickerUI();
            saveConfig();
        });
    });

    function updateColorPickerUI() {
        swatches.forEach(swatch => {
            if (parseInt(swatch.getAttribute('data-val'), 10) === currentMarkerColor) {
                swatch.classList.add('selected');
            } else {
                swatch.classList.remove('selected');
            }
        });
    }

    // UI State Management
    function setButtonsEnabled(enabled) {
        els.btnDetect.disabled = !enabled;
        els.btnClear.disabled = !enabled;
        els.btnFix.disabled = !enabled;
        if (enabled) {
            updateRestoreButtonState();
        } else {
            els.btnRestore.disabled = true;
        }
    }

    function updateRestoreButtonState() {
        const backup = localStorage.getItem('clipAlignBackup');
        els.btnRestore.disabled = !backup;
    }

    // Handlers
    function handleEvalResult(resStr, defaultMsg) {
        setButtonsEnabled(true);
        if (!resStr || resStr === "undefined") {
            log(defaultMsg + " (No response)", "normal");
            return;
        }
        try {
            const res = JSON.parse(resStr);
            if (res.error) {
                log("エラー: " + res.error, "error");
            } else {
                log(res.message || defaultMsg, "success");
            }
        } catch (e) {
            log("戻り値の解析エラー: " + resStr, "error");
        }
    }

    function escapeJsonForEval(jsonStr) {
        // ExtendScriptのevalに渡すため、エスケープ処理を行う
        return jsonStr.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/'/g, "\\'");
    }

    els.btnDetect.addEventListener('click', () => {
        saveConfig();
        const cfg = getConfig();
        setButtonsEnabled(false);
        log("ズレ検出を開始します...");
        
        const jsonStr = escapeJsonForEval(JSON.stringify(cfg));
        csInterface.evalScript(`detectAndMark('${jsonStr}')`, (res) => {
            handleEvalResult(res, "検出完了");
        });
    });

    els.btnClear.addEventListener('click', () => {
        setButtonsEnabled(false);
        log("マーカーをクリア中...");
        csInterface.evalScript("clearSyncMarkers()", (res) => {
            handleEvalResult(res, "マーカー削除完了");
        });
    });

    els.btnFix.addEventListener('click', () => {
        saveConfig();
        const cfg = getConfig();
        setButtonsEnabled(false);
        log("ズレ一括修正を開始します...");
        
        const jsonStr = escapeJsonForEval(JSON.stringify(cfg));
        csInterface.evalScript(`fixOffsets('${jsonStr}')`, (res) => {
            setButtonsEnabled(true);
            if (!res || res === 'undefined') {
                log('一括修正完了 (No response)', 'normal');
                return;
            }
            try {
                const r = JSON.parse(res);
                if (r.error) {
                    log('エラー: ' + r.error, 'error');
                } else {
                    log(r.message || '一括修正完了', 'success');
                    // バックアップデータをlocalStorageに保存
                    if (r.backup) {
                        localStorage.setItem('clipAlignBackup', JSON.stringify(r.backup));
                    }
                    updateRestoreButtonState();
                }
            } catch (e) {
                log('戻り値の解析エラー: ' + res, 'error');
            }
        });
    });

    els.btnRestore.addEventListener('click', () => {
        const backupStr = localStorage.getItem('clipAlignBackup');
        if (!backupStr) {
            log('バックアップがありません。', 'error');
            return;
        }
        setButtonsEnabled(false);
        log('バックアップから復元中...');
        const escaped = escapeJsonForEval(backupStr);
        csInterface.evalScript(`restoreOffsets('${escaped}')`, (res) => {
            handleEvalResult(res, '復元完了');
            localStorage.removeItem('clipAlignBackup');
            updateRestoreButtonState();
        });
    });

    els.btnRefreshTracks.addEventListener('click', () => {
        refreshTrackList();
        log("トラック一覧を更新しました", "success");
    });

    // 初期化
    loadConfig();
    refreshTrackList(); // 起動時に自動取得
    updateRestoreButtonState();
    log("クリップピタッと一括修正 起動完了", "success");
    
    // Custom Events or polling could be used if Premiere state changes silently, 
    // but for now we update button state on window focus
    window.addEventListener('focus', updateRestoreButtonState);
});
