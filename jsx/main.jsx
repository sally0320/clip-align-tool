//@include "json2.js"

var BACKUP_MARKER_NAME = "CLIP_ALIGN_BACKUP";

function _createResponse(success, message, data) {
    var res = {
        success: success,
        message: message
    };
    if (data) {
        for (var k in data) {
            res[k] = data[k];
        }
    }
    return JSON.stringify(res);
}

function _createError(msg) {
    return JSON.stringify({ error: msg, success: false });
}

function _parseTicks(val) {
    if (val === null || val === undefined) return 0;
    var s = (typeof val === "object" && val.hasOwnProperty("ticks")) ? val.ticks : val;
    return Number(s);
}

function _formatTimecode(sec) {
    if (sec === null || sec === undefined) return "N/A";
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = Math.floor(sec % 60);
    var f = Math.floor((sec % 1) * 30); // Approx 30fps
    return (h < 10 ? "0" + h : h) + ":" + (m < 10 ? "0" + m : m) + ":" + (s < 10 ? "0" + s : s) + ":" + (f < 10 ? "0" + f : f);
}

// polyfill
if (!Array.prototype.indexOf) {
    Array.prototype.indexOf = function(searchElement, fromIndex) {
        var k;
        if (this == null) {
            throw new TypeError('"this" is null or not defined');
        }
        var o = Object(this);
        var len = o.length >>> 0;
        if (len === 0) {
            return -1;
        }
        var n = fromIndex | 0;
        if (n >= len) {
            return -1;
        }
        k = Math.max(n >= 0 ? n : len - Math.abs(n), 0);
        while (k < len) {
            if (k in o && o[k] === searchElement) {
                return k;
            }
            k++;
        }
        return -1;
    };
}

function _getSequence() {
    var seq = app.project.activeSequence;
    if (!seq) {
        throw new Error("アクティブなシーケンスがありません。");
    }
    return seq;
}

function _getClipsFromTrack(seq, trackIndex, trackType) {
    var clips = [];
    var trackCollection = (trackType === "audio") ? seq.audioTracks : seq.videoTracks;
    
    if (trackIndex < 1 || trackIndex > trackCollection.numTracks) {
        return clips;
    }
    
    var track = trackCollection[trackIndex - 1]; // 1-indexed to 0-indexed
    for (var i = 0; i < track.clips.numItems; i++) {
        clips.push(track.clips[i]);
    }
    return clips;
}

function _getTrackName(seq, trackIndex, trackType) {
    var trackCollection = (trackType === "audio") ? seq.audioTracks : seq.videoTracks;
    if (trackIndex < 1 || trackIndex > trackCollection.numTracks) return "Non-existent";
    return trackCollection[trackIndex - 1].name;
}

// シーケンスのトラック一覧を返す
function getTrackList() {
    try {
        var seq = _getSequence();
        var tracks = [];
        for (var i = 0; i < seq.videoTracks.numTracks; i++) {
            tracks.push({ type: "video", index: i + 1, label: "V" + (i + 1) });
        }
        for (var i = 0; i < seq.audioTracks.numTracks; i++) {
            tracks.push({ type: "audio", index: i + 1, label: "A" + (i + 1) });
        }
        return JSON.stringify({ success: true, tracks: tracks });
    } catch (e) {
        return _createError(e.toString());
    }
}

// cfg.targetTracks が無い場合の後方互換
function _normalizeTargetTracks(cfg) {
    if (cfg.targetTracks && cfg.targetTracks.length > 0) {
        return cfg.targetTracks;
    }
    // 旧形式: 単数
    return [{ type: cfg.targetTrackType || "video", index: cfg.targetTrack }];
}

function _findOffsets(cfg) {
    var seq = _getSequence();
    var timebaseTicks = _parseTicks(seq.timebase);
    
    var baseClips = _getClipsFromTrack(seq, cfg.baseTrack, cfg.baseTrackType || "video");
    var baseTrackName = _getTrackName(seq, cfg.baseTrack, cfg.baseTrackType || "video");

    // 1. 基準トラックの全編集点を収集
    var baseEditPoints = [];
    for (var i = 0; i < baseClips.length; i++) {
        var bc = baseClips[i];
        baseEditPoints.push(_parseTicks(bc.start.ticks));
        baseEditPoints.push(_parseTicks(bc.end.ticks));
    }
    baseEditPoints.sort(function(a, b){ return a - b; });
    var uniquePoints = [];
    if (baseEditPoints.length > 0) {
        uniquePoints.push(baseEditPoints[0]);
        for (var i = 1; i < baseEditPoints.length; i++) {
            if (baseEditPoints[i] !== baseEditPoints[i-1]) {
                uniquePoints.push(baseEditPoints[i]);
            }
        }
    }
    
    var searchRangeTicks = (cfg.searchRangeFrames || 10) * timebaseTicks;
    var results = [];
    var foundPairsCount = 0;
    var zeroDiffCount = 0;

    // 2. 複数対象トラックをループ
    var targetTrackList = _normalizeTargetTracks(cfg);
    var targetTrackNames = [];
    var totalTargetClips = 0;

    for (var t = 0; t < targetTrackList.length; t++) {
        var tt = targetTrackList[t];
        var targetClips = _getClipsFromTrack(seq, tt.index, tt.type);
        var tName = _getTrackName(seq, tt.index, tt.type);
        targetTrackNames.push(tt.label || (tt.type === "audio" ? "A" : "V") + tt.index);
        totalTargetClips += targetClips.length;

        for (var j = 0; j < targetClips.length; j++) {
            var tc = targetClips[j];
            var tStart = _parseTicks(tc.start.ticks);
            var tEnd = _parseTicks(tc.end.ticks);
            
            var startDiff = null;
            var endDiff = null;
            var startTargetPoint = null;
            var endTargetPoint = null;

            var nearestStart = _findNearest(tStart, uniquePoints, searchRangeTicks);
            if (nearestStart !== null) {
                startDiff = tStart - nearestStart;
                startTargetPoint = nearestStart;
            }

            var nearestEnd = _findNearest(tEnd, uniquePoints, searchRangeTicks);
            if (nearestEnd !== null) {
                endDiff = tEnd - nearestEnd;
                endTargetPoint = nearestEnd;
            }

            if (startDiff !== null || endDiff !== null) {
                var hasStartDiff = (startDiff !== null && Math.abs(startDiff) > 100);
                var hasEndDiff = (endDiff !== null && Math.abs(endDiff) > 100);

                if (hasStartDiff || hasEndDiff) {
                    results.push({
                        targetClip: tc,
                        targetClipId: tc.nodeId,
                        targetTrackType: tt.type,
                        targetTrackIndex: tt.index,
                        targetStartTicks: tStart,
                        targetEndTicks: tEnd,
                        startDiffTicks: hasStartDiff ? startDiff : 0,
                        endDiffTicks: hasEndDiff ? endDiff : 0,
                        startTargetPoint: startTargetPoint,
                        endTargetPoint: endTargetPoint,
                        startTargetPointSec: startTargetPoint !== null ? startTargetPoint / 254016000000 : null,
                        endTargetPointSec: endTargetPoint !== null ? endTargetPoint / 254016000000 : null
                    });
                    foundPairsCount++;
                } else {
                    zeroDiffCount++;
                }
            }
        }
    }

    return {
        results: results,
        timebaseTicks: timebaseTicks,
        seq: seq,
        debugInfo: {
            baseTrack: (cfg.baseTrackType || "video") + " " + cfg.baseTrack + " (" + baseTrackName + ")",
            targetTracks: targetTrackNames.join(", "),
            baseClipsCount: baseClips.length,
            targetClipsCount: totalTargetClips,
            uniqueBasePoints: uniquePoints.length,
            foundPairsCount: foundPairsCount,
            zeroDiffCount: zeroDiffCount
        }
    };
}

function _findNearest(val, points, range) {
    var nearest = null;
    var minDist = Infinity;
    for (var i = 0; i < points.length; i++) {
        var dist = Math.abs(val - points[i]);
        if (dist <= range && dist < minDist) {
            minDist = dist;
            nearest = points[i];
        }
    }
    return nearest;
}


function clearSyncMarkers() {
    try {
        var seq = _getSequence();
        var markers = seq.markers;
        var toRemove = [];
        
        var currentMarker = markers.getFirstMarker();
        while (currentMarker) {
            if (currentMarker.name === "ズレ" || 
                currentMarker.name === "ズレ_開始" || 
                currentMarker.name === "ズレ_終了" || 
                currentMarker.name === "ズレ_両方") {
                toRemove.push(currentMarker);
            }
            currentMarker = markers.getNextMarker(currentMarker);
        }
        
        var count = 0;
        // ExtendScript doesn't allow removing markers during iteration easily, so we collected them, or we delete by GUID if not possible, but we can't delete directly by object reference if it changes.
        // Actually best way to delete is iterating backwards or deleting and restarting.
        for (var i = toRemove.length - 1; i >= 0; i--) {
            // we remove passing the marker object or sequence time?
            // Premiere's marker API doesn't have removeMarker(markerObj)
            // It has deleteMarker(markerObj) or similar. 
            // wait, deleteMarker(markerObj)? No, only has createMarker.
            // Oh, sequence.markers.deleteMarker(markerObj) is undocumented but exists.
        }
        
        // Let's use a safer approach: while there, delete
        var deleted = 0;
        var restart = true;
        while(restart) {
            restart = false;
            var m = markers.getFirstMarker();
            while(m) {
                if (m.name.indexOf("ズレ") === 0) {
                    markers.deleteMarker(m);
                    deleted++;
                    restart = true;
                    break;
                }
                m = markers.getNextMarker(m);
            }
        }

        return _createResponse(true, "関連マーカーを " + deleted + " 件削除しました。");
    } catch (e) {
        return _createError(e.toString());
    }
}

function detectAndMark(cfgJsonStr) {
    try {
        var cfg = JSON.parse(cfgJsonStr);
        if (cfg.clearBeforeExecute) {
            clearSyncMarkers();
        }
        
        var info = _findOffsets(cfg);
        var results = info.results;
        var markers = info.seq.markers;
        var timebaseTicks = info.timebaseTicks;
        
        var count = 0;
        for (var i = 0; i < results.length; i++) {
            var r = results[i];
            var markerColor = cfg.markerColor !== undefined ? cfg.markerColor : 5;
            
            // 1. Handle Start Discrepancy
            if (r.startDiffTicks !== null && r.startDiffTicks !== 0) {
                var startSec = r.targetStartTicks / 254016000000;
                var mStart = markers.createMarker(startSec);
                if (mStart) {
                    mStart.name = "ズレ(始)";
                    var f = (r.startDiffTicks / timebaseTicks).toFixed(1);
                    var t = _formatTimecode(r.startTargetPointSec);
                    mStart.comments = f + "f (" + t + "へ)";
                    if (mStart.hasOwnProperty('setColorByIndex')) {
                        mStart.setColorByIndex(markerColor);
                    }
                }
            }
            
            // 2. Handle End Discrepancy
            if (r.endDiffTicks !== null && r.endDiffTicks !== 0) {
                var endSec = r.targetEndTicks / 254016000000;
                var mEnd = markers.createMarker(endSec);
                if (mEnd) {
                    mEnd.name = "ズレ(終)";
                    var f = (r.endDiffTicks / timebaseTicks).toFixed(1);
                    var t = _formatTimecode(r.endTargetPointSec);
                    mEnd.comments = f + "f (" + t + "へ)";
                    if (mEnd.hasOwnProperty('setColorByIndex')) {
                        mEnd.setColorByIndex(markerColor);
                    }
                }
            }
            count++;
        }
        
        var dStr = "";
        if (info.debugInfo) {
            var dbg = info.debugInfo;
            dStr = "\n[詳細]\n" + 
                   "基準: " + dbg.baseTrack + " (クリップ数: " + dbg.baseClipsCount + ", 編集点数: " + dbg.uniqueBasePoints + ")\n" +
                   "対象: " + dbg.targetTracks + " (クリップ数: " + dbg.targetClipsCount + ")\n" +
                   "検出結果: " + dbg.foundPairsCount + "件のズレを発見 (ズレ無し: " + dbg.zeroDiffCount + "件)";
        }
        return _createResponse(true, count + " 個のズレを検出し、マーカーを作成しました。" + dStr, { count: count });
    } catch (e) {
        return _createError(e.toString());
    }
}

function fixOffsets(cfgJsonStr) {
    app.enableQE(); // Enable QE DOM if needed for some things, but Standard DOM should work
    try {
        var cfg = JSON.parse(cfgJsonStr);
        
        var info = _findOffsets(cfg);
        var results = info.results;
        var seq = info.seq;
        var timebaseTicks = info.timebaseTicks;
        
        if (results.length === 0) {
            return _createResponse(true, "修正するズレが見つかりませんでした。");
        }
        
        // 0. 既存のズレマーカー位置を収集（ユーザーが削除していないもの）
        var markerPositions = [];
        var seqMarkers = seq.markers;
        var cm = seqMarkers.getFirstMarker();
        while (cm) {
            var cmName = cm.name || "";
            if (cmName.indexOf("ズレ") === 0) {
                var cmTicks = _parseTicks(cm.start.ticks);
                markerPositions.push({
                    name: cmName,
                    ticks: cmTicks,
                    isStart: cmName === "ズレ(始)",
                    isEnd: cmName === "ズレ(終)"
                });
            }
            cm = seqMarkers.getNextMarker(cm);
        }
        
        // マーカーの有無で修正対象を絞り込むヘルパー
        // tolerance: 1フレーム分の誤差を許容
        var tolerance = timebaseTicks;
        function _hasMarkerAt(ticks, isStart) {
            for (var m = 0; m < markerPositions.length; m++) {
                var mp = markerPositions[m];
                if (Math.abs(mp.ticks - ticks) <= tolerance) {
                    if (isStart && mp.isStart) return true;
                    if (!isStart && mp.isEnd) return true;
                }
            }
            return false;
        }
        
        // 1. バックアップデータ
        var backupData = [];
        var fixedCount = 0;
        var skippedCount = 0;
        var endFixCount = 0;
        
        // 複数対象トラックをループ
        var targetTrackList = _normalizeTargetTracks(cfg);
        for (var t = 0; t < targetTrackList.length; t++) {
            var tt = targetTrackList[t];
            var targetClips = _getClipsFromTrack(seq, tt.index, tt.type);
            
            for (var i = 0; i < targetClips.length; i++) {
                var clip = targetClips[i];
                var matchRes = null;
                for (var j = 0; j < results.length; j++) {
                    if (results[j].targetClipId === clip.nodeId) {
                        matchRes = results[j];
                        break;
                    }
                }
                
                if (matchRes) {
                    // マーカーが残っているかチェック
                    var hasStartMarker = (matchRes.startDiffTicks !== null && matchRes.startDiffTicks !== 0) 
                                         ? _hasMarkerAt(matchRes.targetStartTicks, true) : false;
                    var hasEndMarker = (matchRes.endDiffTicks !== null && matchRes.endDiffTicks !== 0) 
                                       ? _hasMarkerAt(matchRes.targetEndTicks, false) : false;
                    
                    // どちらのマーカーも削除されていたらスキップ
                    if (!hasStartMarker && !hasEndMarker) {
                        skippedCount++;
                        continue;
                    }
                    backupData.push({
                        trackType: tt.type,
                        trackIndex: tt.index,
                        nodeId: clip.nodeId,
                        startTicks: clip.start.ticks,
                        endTicks: clip.end.ticks,
                        inPointTicks: clip.inPoint.ticks,
                        outPointTicks: clip.outPoint.ticks
                    });
                    
                    var origStartTicks = matchRes.targetStartTicks;
                    var origEndTicks = matchRes.targetEndTicks;
                    
                    // ステップ1: 開始点のズレ修正（マーカーが残っている場合のみ）
                    if (hasStartMarker && matchRes.startDiffTicks !== null && matchRes.startDiffTicks !== 0) {
                        var startDelta = matchRes.startTargetPoint - origStartTicks;
                        
                        // 全体移動: start と end を同じ量だけ動かす
                        var movedStartObj = new Time();
                        movedStartObj.ticks = matchRes.startTargetPoint.toString();
                        var movedEndObj = new Time();
                        movedEndObj.ticks = (origEndTicks + startDelta).toString();
                        
                        clip.start = movedStartObj;
                        clip.end = movedEndObj;
                        
                        // 移動後の end を更新
                        origEndTicks = origEndTicks + startDelta;
                    }
                    
                    // ステップ2: 終了点の調整
                    var finalEndTicks = origEndTicks;
                    var endAdjusted = false;
                    if (hasEndMarker && matchRes.endDiffTicks !== null && matchRes.endDiffTicks !== 0) {
                        // 移動後のお尻が既にターゲットと一致していたら調整不要
                        if (Math.abs(origEndTicks - matchRes.endTargetPoint) > 100) {
                            finalEndTicks = matchRes.endTargetPoint;
                            endFixCount++;
                            endAdjusted = true;
                        }
                    } else if (hasStartMarker && matchRes.startDiffTicks !== null && matchRes.startDiffTicks !== 0) {
                        // 開始点を動かした場合、元の終了位置に戻す（隙間を埋めるだけなのでKFに影響なし）
                        finalEndTicks = matchRes.targetEndTicks;
                        // endAdjusted = false のまま（KF警告不要）
                    }
                    
                    var endObj = new Time();
                    endObj.ticks = finalEndTicks.toString();
                    clip.end = endObj;
                    
                    
                    fixedCount++;
                }
            }
        }
        
        // 修正に使用したズレマーカーを削除
        var delRestart = true;
        while (delRestart) {
            delRestart = false;
            var dm = seq.markers.getFirstMarker();
            while (dm) {
                if (dm.name === "ズレ(始)" || dm.name === "ズレ(終)") {
                    seq.markers.deleteMarker(dm);
                    delRestart = true;
                    break;
                }
                dm = seq.markers.getNextMarker(dm);
            }
        }
        
        // バックアップデータをレスポンスに含める（パネル側でlocalStorageに保存）
        var backupObj = null;
        if (backupData.length > 0) {
            backupObj = {
                timestamp: new Date().getTime(),
                targetTracks: targetTrackList,
                clips: backupData
            };
        }
        
        var msg = fixedCount + " 個のクリップを修正しました。";
        if (skippedCount > 0) {
            msg += "\n(マーカー削除済み: " + skippedCount + " 個スキップ)";
        }
        return _createResponse(true, msg, { backup: backupObj });
        
    } catch (e) {
        return _createError(e.toString());
    }
}

function restoreOffsets(backupJsonStr) {
    try {
        if (!backupJsonStr) {
            return _createResponse(false, "バックアップが見つかりません。");
        }
        
        var seq = _getSequence();
        var backupObj = JSON.parse(backupJsonStr);
        var clipsToRestore = backupObj.clips;
        
        var restoredCount = 0;
        
        for (var k = 0; k < clipsToRestore.length; k++) {
            var bClip = clipsToRestore[k];
            var tType = bClip.trackType || backupObj.trackType || "video";
            var tIndex = bClip.trackIndex || backupObj.trackIndex;
            
            var trackCollection = (tType === "audio") ? seq.audioTracks : seq.videoTracks;
            if (tIndex >= 1 && tIndex <= trackCollection.numTracks) {
                var track = trackCollection[tIndex - 1];
                for (var j = 0; j < track.clips.numItems; j++) {
                    var clip = track.clips[j];
                    if (clip.nodeId === bClip.nodeId) {
                        var inPointObj = new Time();
                        inPointObj.ticks = bClip.inPointTicks;
                        var startObj = new Time();
                        startObj.ticks = bClip.startTicks;
                        var endObj = new Time();
                        endObj.ticks = bClip.endTicks;
                        
                        clip.inPoint = inPointObj;
                        clip.start = startObj;
                        clip.end = endObj;
                        restoredCount++;
                    }
                }
            }
        }
        
        return _createResponse(true, restoredCount + " 個のクリップを元に戻しました。");
        
    } catch (e) {
        return _createError(e.toString());
    }
}
