// ==UserScript==
// @name         VECTOR Chess Analyzer (Local Stockfish)
// @namespace    vector-chess-local
// @version      3.1.1
// @description  Chess analysis overlay with Advanced Natural Behavior Engine, Local Stockfish (127.0.0.1:8787), Auto Move, and Auto Play
// @match        https://www.chess.com/*
// @match        https://chess.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @connect      www.chessdb.cn
// @connect      lichess.org
// @connect      stockfish.online
// @run-at       document-idle
// ==/UserScript==

/**
 * VECTOR Chess Analysis Overlay — v2.8.0
 *
 * Updates in v2.2.0:
 *  - Removed separate VECTOR badge text button; profile pill now toggles the popup
 *    (supports both smooth drag AND tap/click detection with 6px threshold).
 *  - Smooth morph/scale popup open/close animation.
 *  - Split popup into 2 views via Settings gear icon:
 *      * Main (Stats): Mini board preview, live move history (SAN/UCI), top-3 move cards,
 *        status/API pill, and client-side Human Check score (1–100) with sub-metrics.
 *      * Settings: Elo/Strength, Title Badge, Opacity, Thickness, Arrow Colors, Human Timing.
 *  - Honest disclaimer in code & UI: Human Check is a local heuristic based on observed
 *    move accuracy/ACPL/timing variance, NOT Chess.com's proprietary server anti-cheat.
 *
 * Preserved from v2.1.x:
 *  - Online API race (ChessDB + StockfishOnline) with validation & AbortController
 *  - Strict chess.js validator + automatic CDN loader
 *  - Zero-leak CleanupManager, centralized ErrorHandler, scoped BoardDetector, FenManager
 */
(() => {
  'use strict';

  if (window.__cv && typeof window.__cv.stop === 'function') {
    window.__cv.stop();
    return;
  }

  // =========================================================================
  // CONSTANTS & PRESETS
  // =========================================================================
  const LEVELS = Object.freeze([
    { name: 'Low', elo: 600, desc: 'Pemula' },
    { name: 'Medium', elo: 1300, desc: 'Club player' },
    { name: 'Hard', elo: 2000, desc: 'Kuat' },
    { name: 'Max', elo: 2700, desc: 'Near-perfect' }
  ]);

  const BADGES = Object.freeze(['AUTO', 'NONE', 'NM', 'CM', 'FM', 'IM', 'GM', 'WGM', 'WIM', 'WFM', 'WCM']);

  const BADGE_STYLES = Object.freeze({
    GM:  { bg: 'linear-gradient(135deg,#dc2626,#7f1d1d)', fg: '#fff' },
    IM:  { bg: 'linear-gradient(135deg,#f97316,#b45309)', fg: '#fff' },
    FM:  { bg: 'linear-gradient(135deg,#facc15,#a16207)', fg: '#1e1b18' },
    CM:  { bg: 'linear-gradient(135deg,#a855f7,#6b21a8)', fg: '#fff' },
    NM:  { bg: 'linear-gradient(135deg,#06b6d4,#0e7490)', fg: '#fff' },
    WGM: { bg: 'linear-gradient(135deg,#ec4899,#9d174d)', fg: '#fff' },
    WIM: { bg: 'linear-gradient(135deg,#f472b6,#be185d)', fg: '#fff' },
    WFM: { bg: 'linear-gradient(135deg,#fbcfe8,#f472b6)', fg: '#831843' },
    WCM: { bg: 'linear-gradient(135deg,#fce7f3,#fbcfe8)', fg: '#831843' }
  });

  const PERSONA_LABELS = Object.freeze({
    aggressive: 'Agresif',
    positional: 'Posisional',
    tactical: 'Taktikal',
    balanced: 'Seimbang'
  });

  const DEFAULT_SETTINGS = Object.freeze({
    levelIdx: 1,
    elo: 1300,
    autoElo: true,
    badgeChoice: 'AUTO',
    arrowColors: ['#38bdf8', '#fbbf24', '#f87171'],
    overlayOpacity: 0.92,
    arrowThickness: 1.0,
    humanTiming: true,
    autoMove: false,
    autoPlay: false,
    autoMoveVariety: true,
    autoMoveAltChance: 0.22,
    autoMoveMaxWinDrop: 7.5,
    autoMoveImperfect: true,
    autoMoveScaleByElo: true,
    autoMoveInaccuracyChance: 0.26,
    autoMoveMistakeChance: 0.017,
    autoMoveBlunderChance: 0.0100,
    autoMoveMinSafeWinPct: 58,
    autoMoveMinSafeCp: 80,
    autoMoveTargetAccMin: 73,
    autoMoveTargetAccMax: 83,
    autoMoveGambit: true,
    personality: 'tactical'
  });

  const STORAGE_KEY = 'vector_chess_settings_v22';
  const START_PLACEMENT = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

  // Curated opening traps & gambits matched against UCI move history prefix.
  // Priority is checked in order; every move is strictly validated for legality via chess.js.
  const GAMBIT_BOOK = Object.freeze([
    // --- WHITE: Alien Gambit (Caro-Kann) ---
    { prefix: 'e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 g8f6 e4g5 h7h6', move: 'g5f7', name: 'Alien Gambit!' },
    { prefix: 'e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 g8f6', move: 'e4g5', name: 'Alien Gambit setup' },
    { prefix: 'e2e4 c7c6 d2d4 d7d5 b1c3 d5e4', move: 'c3e4', name: 'Caro-Kann (Alien line)' },
    { prefix: 'e2e4 c7c6 d2d4 d7d5', move: 'b1c3', name: 'Caro-Kann (Alien line)' },

    // --- WHITE: Fried Liver / Knight Attack ---
    { prefix: 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 d7d5 e4d5 f6d5', move: 'g5f7', name: 'Fried Liver!' },
    { prefix: 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6', move: 'f3g5', name: 'Fried Liver setup' },

    // --- WHITE: Legal Trap (vs Philidor) ---
    { prefix: 'e2e4 e7e5 g1f3 d7d6 f1c4 c8g4 b1c3 g7g6', move: 'f3e5', name: 'Legal Trap!' },
    { prefix: 'e2e4 e7e5 g1f3 d7d6 f1c4 c8g4 b1c3 h7h6', move: 'f3e5', name: 'Legal Trap!' },
    { prefix: 'e2e4 e7e5 g1f3 d7d6 f1c4 c8g4', move: 'b1c3', name: 'Legal Trap setup' },

    // --- WHITE: Smith-Morra Gambit (vs Sicilian) ---
    { prefix: 'e2e4 c7c5 d2d4 c5d4', move: 'c2c3', name: 'Smith-Morra Gambit' },
    { prefix: 'e2e4 c7c5', move: 'd2d4', name: 'Smith-Morra setup' },

    // --- WHITE: Vienna Gambit (vs e5) ---
    { prefix: 'e2e4 e7e5 b1c3 g8f6', move: 'f2f4', name: 'Vienna Gambit' },
    { prefix: 'e2e4 e7e5 b1c3 b8c6 f1c4 g8f6 d2d3 f8c5', move: 'f2f4', name: 'Vienna Attack' },

    // --- WHITE: Danish / Center Gambit ---
    { prefix: 'e2e4 e7e5 d2d4 e5d4 c2c3 d4c3 f1c4 c3b2', move: 'c1b2', name: 'Danish Gambit' },
    { prefix: 'e2e4 e7e5 d2d4 e5d4 c2c3 d4c3', move: 'f1c4', name: 'Danish Gambit' },

    // --- WHITE: Scholar/Sharp e4 opening mix ---
    { prefix: 'e2e4 e7e5 g1f3 b8c6', move: 'f1c4', name: 'Italian (Sharp)' },

    // --- BLACK: Stafford Gambit (vs 1.e4 e5 2.Nf3) ---
    { prefix: 'e2e4 e7e5 g1f3 g8f6 f3e5 b8c6 e5c6 d7c6 d2d3 f8c5', move: 'f6g4', name: 'Stafford Trap!' },
    { prefix: 'e2e4 e7e5 g1f3 g8f6 f3e5 b8c6 e5c6', move: 'd7c6', name: 'Stafford Gambit' },
    { prefix: 'e2e4 e7e5 g1f3 g8f6 f3e5', move: 'b8c6', name: 'Stafford Gambit!' },

    // --- BLACK: Traxler Counterattack (vs Fried Liver) ---
    { prefix: 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5', move: 'f8c5', name: 'Traxler Gambit!' },
    { prefix: 'e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 f8c5 g5f7', move: 'c5f2', name: 'Traxler Trap!' },

    // --- BLACK: Rousseau Gambit (vs Italian) ---
    { prefix: 'e2e4 e7e5 g1f3 b8c6 f1c4', move: 'f7f5', name: 'Rousseau Gambit' },

    // --- BLACK: Budapest Gambit (vs 1.d4 Nf6 2.c4) ---
    { prefix: 'd2d4 g8f6 c2c4 e7e5 d4e5', move: 'f6g4', name: 'Budapest Gambit' },
    { prefix: 'd2d4 g8f6 c2c4', move: 'e7e5', name: 'Budapest Gambit!' },

    // --- BLACK: Englund Gambit (vs 1.d4) ---
    { prefix: 'd2d4 e7e5 d4e5 b8c6 g1f3', move: 'd8e7', name: 'Englund Trap' },
    { prefix: 'd2d4', move: 'e7e5', name: 'Englund Gambit' }
  ]);

  function findGambitBookMove(moveHistory, chessCore, fen) {
    if (!Array.isArray(moveHistory) || moveHistory.length > 14 || !chessCore || !fen) return null;
    const seq = moveHistory.map(m => (m && m.uci ? String(m.uci).toLowerCase() : '')).filter(Boolean).join(' ');
    for (let i = 0; i < GAMBIT_BOOK.length; i++) {
      const entry = GAMBIT_BOOK[i];
      if (entry.prefix !== seq) continue;
      const legal = chessCore.filterLegalMoves(fen, [{ move: entry.move, cp: 80 }]);
      if (legal && legal.length) {
        return { move: entry.move, name: entry.name };
      }
    }
    return null;
  }

  // =========================================================================
  // 1. CleanupManager — Zero-leak resource registry
  // =========================================================================
  class CleanupManager {
    constructor() {
      this._listeners = [];
      this._observers = new Set();
      this._timeouts = new Set();
      this._intervals = new Set();
      this._rafs = new Set();
      this._abortControllers = new Set();
      this._nodes = new Set();
      this._disposables = new Set();
      this._stopped = false;
    }

    get stopped() { return this._stopped; }

    addListener(target, type, handler, options) {
      if (!target || typeof target.addEventListener !== 'function') return () => {};
      target.addEventListener(type, handler, options);
      const entry = { target, type, handler, options };
      this._listeners.push(entry);
      return () => {
        const idx = this._listeners.indexOf(entry);
        if (idx !== -1) {
          this._listeners.splice(idx, 1);
          try { target.removeEventListener(type, handler, options); } catch (_) {}
        }
      };
    }

    trackObserver(observer) {
      if (observer && typeof observer.disconnect === 'function') this._observers.add(observer);
      return observer;
    }

    setTimeout(fn, ms) {
      if (this._stopped) return 0;
      const id = window.setTimeout(() => {
        this._timeouts.delete(id);
        if (!this._stopped) fn();
      }, ms);
      this._timeouts.add(id);
      return id;
    }

    clearTimeout(id) {
      if (id) {
        window.clearTimeout(id);
        this._timeouts.delete(id);
      }
    }

    clearInterval(id) {
      if (id) {
        window.clearInterval(id);
        this._intervals.delete(id);
      }
    }

    unregisterObserver(observer) {
      if (observer) {
        try { observer.disconnect(); } catch (_) {}
        this._observers.delete(observer);
      }
    }

    requestAnimationFrame(fn) {
      if (this._stopped) return 0;
      const id = window.requestAnimationFrame((ts) => {
        this._rafs.delete(id);
        if (!this._stopped) fn(ts);
      });
      this._rafs.add(id);
      return id;
    }

    createAbortController() {
      const controller = new AbortController();
      this._abortControllers.add(controller);
      return controller;
    }

    releaseAbortController(controller) {
      if (controller) this._abortControllers.delete(controller);
    }

    abortAll() {
      for (const c of this._abortControllers) {
        try { c.abort(); } catch (_) {}
      }
      this._abortControllers.clear();
    }

    trackNode(node) {
      if (node) this._nodes.add(node);
      return node;
    }

    onDispose(fn) {
      if (typeof fn === 'function') this._disposables.add(fn);
    }

    cleanup() {
      this._stopped = true;
      this.abortAll();
      for (const id of this._timeouts) { try { window.clearTimeout(id); } catch (_) {} }
      this._timeouts.clear();
      for (const id of this._intervals) { try { window.clearInterval(id); } catch (_) {} }
      this._intervals.clear();
      for (const id of this._rafs) { try { window.cancelAnimationFrame(id); } catch (_) {} }
      this._rafs.clear();
      for (const obs of this._observers) { try { obs.disconnect(); } catch (_) {} }
      this._observers.clear();
      for (const { target, type, handler, options } of this._listeners) {
        try { target.removeEventListener(type, handler, options); } catch (_) {}
      }
      this._listeners.length = 0;
      for (const dispose of this._disposables) { try { dispose(); } catch (_) {} }
      this._disposables.clear();
      for (const node of this._nodes) {
        try { if (node && node.parentNode) node.parentNode.removeChild(node); } catch (_) {}
      }
      this._nodes.clear();
    }

    stats() {
      return {
        listeners: this._listeners.length,
        observers: this._observers.size,
        timeouts: this._timeouts.size,
        intervals: this._intervals.size,
        rafs: this._rafs.size,
        abortControllers: this._abortControllers.size,
        nodes: this._nodes.size
      };
    }
  }

  // =========================================================================
  // 2. ErrorHandler — Centralized non-fatal error handling
  // =========================================================================
  class ErrorHandler {
    constructor(maxHistory = 50) {
      this._history = [];
      this._maxHistory = maxHistory;
      this._lastLogged = new Map();
      this._throttleMs = 4000;
    }

    capture(code, error, meta = {}) {
      const message = error instanceof Error ? error.message : String(error || code);
      const entry = { code, message, meta, time: Date.now() };
      this._history.push(entry);
      if (this._history.length > this._maxHistory) this._history.shift();
      const key = `${code}:${message}`;
      const now = Date.now();
      if (now - (this._lastLogged.get(key) || 0) >= this._throttleMs) {
        this._lastLogged.set(key, now);
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn(`[VECTOR:${code}]`, message, meta);
        }
      }
      return entry;
    }

    getHistory() { return this._history.slice(); }
  }

  // =========================================================================
  // 3. SettingsManager — Validated config + safe localStorage persistence
  // =========================================================================
  class SettingsManager {
    constructor(errorHandler) {
      this._errors = errorHandler;
      this._data = { ...DEFAULT_SETTINGS, arrowColors: DEFAULT_SETTINGS.arrowColors.slice() };
      this.load();
    }

    _clamp(v, min, max, fallback) {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
    }

    _sanitizeColor(c, fallback) {
      return (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)) ? c : fallback;
    }

    load() {
      try {
        if (typeof window.localStorage === 'undefined') return;
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') this.update(parsed, false);
      } catch (e) {
        this._errors.capture('SETTINGS_LOAD', e);
      }
    }

    save() {
      try {
        if (typeof window.localStorage === 'undefined') return;
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this._data));
      } catch (e) {
        this._errors.capture('SETTINGS_SAVE', e);
      }
    }

    get() {
      return { ...this._data, arrowColors: this._data.arrowColors.slice() };
    }

    update(patch, persist = true) {
      if (!patch || typeof patch !== 'object') return this.get();
      const next = { ...this._data, arrowColors: this._data.arrowColors.slice() };
      if (patch.levelIdx !== undefined) next.levelIdx = Math.round(this._clamp(patch.levelIdx, 0, LEVELS.length - 1, next.levelIdx));
      if (patch.elo !== undefined) next.elo = Math.round(this._clamp(patch.elo, 100, 4000, next.elo));
      if (patch.autoElo !== undefined) next.autoElo = Boolean(patch.autoElo);
      if (patch.badgeChoice !== undefined && BADGES.includes(patch.badgeChoice)) next.badgeChoice = patch.badgeChoice;
      if (Array.isArray(patch.arrowColors) && patch.arrowColors.length === 3) {
        next.arrowColors = patch.arrowColors.map((c, i) => this._sanitizeColor(c, DEFAULT_SETTINGS.arrowColors[i]));
      }
      if (patch.overlayOpacity !== undefined) next.overlayOpacity = this._clamp(patch.overlayOpacity, 0.25, 1.0, next.overlayOpacity);
      if (patch.arrowThickness !== undefined) next.arrowThickness = this._clamp(patch.arrowThickness, 0.5, 2.0, next.arrowThickness);
      if (patch.humanTiming !== undefined) next.humanTiming = Boolean(patch.humanTiming);
      if (patch.autoMove !== undefined) next.autoMove = Boolean(patch.autoMove);
      if (patch.autoPlay !== undefined) next.autoPlay = Boolean(patch.autoPlay);
      if (patch.autoMoveVariety !== undefined) next.autoMoveVariety = Boolean(patch.autoMoveVariety);
      if (patch.autoMoveAltChance !== undefined) next.autoMoveAltChance = this._clamp(patch.autoMoveAltChance, 0, 0.7, next.autoMoveAltChance);
      if (patch.autoMoveMaxWinDrop !== undefined) next.autoMoveMaxWinDrop = this._clamp(patch.autoMoveMaxWinDrop, 0, 25, next.autoMoveMaxWinDrop);
      if (patch.autoMoveImperfect !== undefined) next.autoMoveImperfect = Boolean(patch.autoMoveImperfect);
      if (patch.autoMoveInaccuracyChance !== undefined) next.autoMoveInaccuracyChance = this._clamp(patch.autoMoveInaccuracyChance, 0, 0.6, next.autoMoveInaccuracyChance);
      if (patch.autoMoveMistakeChance !== undefined) next.autoMoveMistakeChance = this._clamp(patch.autoMoveMistakeChance, 0, 0.4, next.autoMoveMistakeChance);
      if (patch.autoMoveBlunderChance !== undefined) next.autoMoveBlunderChance = this._clamp(patch.autoMoveBlunderChance, 0, 0.25, next.autoMoveBlunderChance);
      if (patch.autoMoveMinSafeWinPct !== undefined) next.autoMoveMinSafeWinPct = this._clamp(patch.autoMoveMinSafeWinPct, 55, 90, next.autoMoveMinSafeWinPct);
      if (patch.autoMoveMinSafeCp !== undefined) next.autoMoveMinSafeCp = Math.round(this._clamp(patch.autoMoveMinSafeCp, 50, 400, next.autoMoveMinSafeCp));
      if (patch.autoMoveTargetAccMin !== undefined) next.autoMoveTargetAccMin = Math.round(this._clamp(patch.autoMoveTargetAccMin, 45, 92, next.autoMoveTargetAccMin));
      if (patch.autoMoveTargetAccMax !== undefined) next.autoMoveTargetAccMax = Math.round(this._clamp(patch.autoMoveTargetAccMax, 55, 98, next.autoMoveTargetAccMax));
      if (patch.autoMoveGambit !== undefined) next.autoMoveGambit = Boolean(patch.autoMoveGambit);
      if (patch.autoMoveScaleByElo !== undefined) next.autoMoveScaleByElo = Boolean(patch.autoMoveScaleByElo);
      if (patch.personality !== undefined && ['AUTO', 'positional', 'tactical', 'aggressive', 'balanced'].includes(patch.personality)) {
        next.personality = patch.personality;
      }
      this._data = next;
      if (persist) this.save();
      return this.get();
    }
  }

  // =========================================================================
  // 4. ChessCore — Strict chess.js wrapper + CDN auto-loader
  // =========================================================================
  class ChessCore {
    constructor(ChessCtor, errorHandler) {
      this._Chess = ChessCtor || window.__CV_CHESS_CTOR__ || window.Chess || null;
      this._errors = errorHandler;
      this._game = null;
      if (typeof this._Chess === 'function') this.setConstructor(this._Chess);
    }

    isReady() { return typeof this._Chess === 'function' && this._game !== null; }

    setConstructor(ChessCtor) {
      if (typeof ChessCtor !== 'function') return false;
      try {
        this._Chess = ChessCtor;
        this._game = new ChessCtor();
        return true;
      } catch (e) {
        this._errors.capture('CHESSJS_INIT', e);
        return false;
      }
    }

    async autoLoad(onStatus) {
      if (this.isReady()) return true;
      const existing = window.__CV_CHESS_CTOR__ || window.Chess;
      if (typeof existing === 'function') return this.setConstructor(existing);

      const umdUrls = [
        'https://cdnjs.cloudflare.com/ajax/libs/chess.js/0.10.3/chess.min.js',
        'https://cdn.jsdelivr.net/npm/chess.js@0.12.1/chess.min.js',
        'https://unpkg.com/chess.js@0.12.1/chess.js'
      ];
      if (onStatus) onStatus('Memuat chess.js…');

      for (const url of umdUrls) {
        const ok = await new Promise((resolve) => {
          try {
            const sc = document.createElement('script');
            sc.src = url;
            sc.async = true;
            const timer = window.setTimeout(() => { sc.remove(); resolve(false); }, 4500);
            sc.onload = () => { window.clearTimeout(timer); resolve(typeof window.Chess === 'function'); };
            sc.onerror = () => { window.clearTimeout(timer); sc.remove(); resolve(false); };
            (document.head || document.documentElement).appendChild(sc);
          } catch (_) {
            resolve(false);
          }
        });
        if (ok && this.setConstructor(window.Chess)) return true;
      }

      try {
        const mod = await import('https://cdn.jsdelivr.net/npm/chess.js@1.0.0-beta.8/+esm');
        if (mod && typeof mod.Chess === 'function' && this.setConstructor(mod.Chess)) {
          window.Chess = mod.Chess;
          return true;
        }
      } catch (e) {
        this._errors.capture('CHESSJS_AUTOLOAD_ESM', e);
      }
      this._errors.capture('CHESSJS_AUTOLOAD_FAILED', 'Gagal memuat chess.js dari CDN (CSP/offline)');
      return false;
    }

    _createInstance(fen) {
      if (typeof this._Chess !== 'function') return null;
      try { return fen ? new this._Chess(fen) : new this._Chess(); } catch (_) { return null; }
    }

    validateFen(fen) {
      if (!this.isReady() || typeof fen !== 'string') return { valid: false, error: 'chess.js unavailable' };
      const trimmed = fen.trim();
      try {
        if (typeof this._game.validate_fen === 'function') {
          const res = this._game.validate_fen(trimmed);
          return { valid: !!res.valid, error: res.error || null };
        }
        if (typeof this._Chess.validateFen === 'function') {
          const res = this._Chess.validateFen(trimmed);
          return { valid: !!res.ok, error: res.error || null };
        }
        const inst = new this._Chess();
        inst.load(trimmed);
        return { valid: true, error: null };
      } catch (e) {
        return { valid: false, error: e.message || 'Invalid FEN' };
      }
    }

    loadFen(fen) {
      if (!this.isReady()) return false;
      const check = this.validateFen(fen);
      if (!check.valid) return false;
      try { return this._game.load(fen.trim()) !== false; } catch (_) { return false; }
    }

    getFen() { return this.isReady() ? this._game.fen() : null; }
    getTurn() { return this.isReady() ? this._game.turn() : null; }
    reset() { if (this.isReady()) this._game.reset(); }

    findMoveLeadingToPlacement(prevFen, targetPlacement) {
      if (!this.isReady() || !prevFen || !targetPlacement) return null;
      const inst = this._createInstance(prevFen);
      if (!inst) return null;
      let legal;
      try { legal = inst.moves({ verbose: true }) || []; } catch (_) { return null; }
      for (let i = 0; i < legal.length; i++) {
        const mv = legal[i];
        try {
          const applied = inst.move({ from: mv.from, to: mv.to, promotion: mv.promotion });
          if (!applied) continue;
          const afterFen = inst.fen();
          if (afterFen.split(' ')[0] === targetPlacement) {
            return {
              move: applied,
              newFen: afterFen,
              uci: applied.from + applied.to + (applied.promotion || '')
            };
          }
          inst.undo();
        } catch (_) {
          try { inst.undo(); } catch (__) {}
        }
      }
      return null;
    }

    getLegalMovesVerbose(fen) {
      if (!this.isReady() || !fen) return [];
      const inst = this._createInstance(fen);
      if (!inst) return [];
      try { return inst.moves({ verbose: true }) || []; } catch (_) { return []; }
    }

    filterLegalMoves(fen, moves) {
      if (!this.isReady() || !Array.isArray(moves) || !moves.length) return [];
      const inst = this._createInstance(fen);
      if (!inst) return [];
      let legal;
      try { legal = inst.moves({ verbose: true }) || []; } catch (_) { return []; }
      if (!legal.length) return [];
      const legalSet = new Set(legal.map(m => m.from + m.to + (m.promotion || '')));
      return moves.filter(m => m && typeof m.move === 'string' && legalSet.has(m.move.toLowerCase()));
    }

    getGameStatus(fen) {
      const inst = fen ? this._createInstance(fen) : this._game;
      if (!inst) return { ready: false, inCheck: false, checkmate: false, stalemate: false, draw: false, gameOver: false };
      const call = (v1, v0) => {
        if (typeof inst[v1] === 'function') return !!inst[v1]();
        if (typeof inst[v0] === 'function') return !!inst[v0]();
        return false;
      };
      return {
        ready: true,
        inCheck: call('isCheck', 'in_check'),
        checkmate: call('isCheckmate', 'in_checkmate'),
        stalemate: call('isStalemate', 'in_stalemate'),
        draw: call('isDraw', 'in_draw'),
        gameOver: call('isGameOver', 'game_over'),
        turn: inst.turn()
      };
    }
  }

  // =========================================================================
  // 5. BoardDetector — Scoped DOM board/piece reader & stability tracking
  // =========================================================================
  class BoardDetector {
    constructor(errorHandler) {
      this._errors = errorHandler;
      this._cachedBoard = null;
      this._lastColors = null;
      this._lastProfile = { username: null, elo: null, avatar: null, title: null };
      this._lastProfileAt = 0;
    }

    getBoard() {
      if (this._cachedBoard && this._cachedBoard.isConnected) return this._cachedBoard;
      try {
        this._cachedBoard =
          document.querySelector('wc-chess-board') ||
          document.querySelector('.board') ||
          document.querySelector('[class*="board-layout-chessboard"] [class*="board"]') ||
          document.querySelector('[class*="board"]');
      } catch (e) {
        this._errors.capture('BOARD_QUERY', e);
        this._cachedBoard = null;
      }
      return this._cachedBoard;
    }

    getBoardRect() {
      const b = this.getBoard();
      if (!b) return null;
      try {
        const rect = b.getBoundingClientRect();
        return (rect && rect.width >= 40 && rect.height >= 40) ? rect : null;
      } catch (_) { return null; }
    }

    isFlipped() {
      const b = this.getBoard();
      if (!b) return false;
      const cls = typeof b.className === 'string' ? b.className : '';
      return Boolean(
        cls.includes('flipped') ||
        b.getAttribute('flipped') === 'true' ||
        (typeof b.closest === 'function' && b.closest('.flipped, [class*="flipped"]'))
      );
    }

    readPieces() {
      const map = Object.create(null);
      const b = this.getBoard();
      if (!b) return { map, count: 0, ok: false, reason: 'BOARD_NOT_FOUND' };
      try {
        const nodes = b.querySelectorAll('.piece');
        let count = 0;
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          const cls = typeof el.className === 'string' ? el.className : '';
          if (el.style && el.style.display === 'none') continue;
          const m = cls.match(/\b([wb])([kqrbnp])\b/);
          const sq = cls.match(/\bsquare-([1-8])([1-8])\b/);
          if (m && sq) {
            const file = parseInt(sq[1], 10) - 1;
            const rank = parseInt(sq[2], 10) - 1;
            map[rank * 8 + file] = m[1] === 'w' ? m[2].toUpperCase() : m[2];
            count++;
          }
        }
        return { map, count, ok: count > 0, reason: count > 0 ? null : 'NO_PIECES' };
      } catch (e) {
        this._errors.capture('READ_PIECES', e);
        return { map, count: 0, ok: false, reason: 'DOM_ERROR' };
      }
    }

    mapToPlacement(map) {
      const rows = [];
      for (let r = 7; r >= 0; r--) {
        let row = '';
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = map[r * 8 + f];
          if (!p) empty++;
          else {
            if (empty) { row += empty; empty = 0; }
            row += p;
          }
        }
        if (empty) row += empty;
        rows.push(row);
      }
      return rows.join('/');
    }

    /**
     * Parse clock text like "7:24", "0:08.4", "1:02:10", or "8.2" into seconds.
     */
    parseClockSeconds(txt) {
      if (!txt || typeof txt !== 'string') return null;
      const clean = txt.trim();
      let m = clean.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
      if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
      m = clean.match(/\b(\d{1,3}):(\d{2})(?:\.(\d+))?\b/);
      if (m) return (+m[1]) * 60 + (+m[2]) + (m[3] ? parseFloat('0.' + m[3]) : 0);
      m = clean.match(/^(\d{1,2})\.(\d)$/);
      if (m) return (+m[1]) + parseFloat('0.' + m[2]);
      return null;
    }

    /**
     * Read the user's own bottom clock timer in seconds (returns null if unavailable).
     */
    readMyClockSeconds() {
      try {
        const selectors = [
          '.clock-bottom .clock-time-monospace',
          '.clock-bottom',
          '[class*="clock-bottom"]',
          '[data-cy="clock-bottom"]',
          '.player-bottom [class*="clock"]',
          '[class*="player-bottom"] [class*="clock"]'
        ];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (!el) continue;
          const sec = this.parseClockSeconds(el.textContent || '');
          if (sec !== null && sec >= 0 && sec <= 86400) return sec;
        }
        // Fallback: look for bottom-right clock element near/below board
        const bRect = this.getBoardRect();
        if (bRect) {
          const clocks = document.querySelectorAll('[class*="clock"]');
          for (let i = 0; i < clocks.length; i++) {
            const el = clocks[i];
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (r.top < bRect.bottom - 18) continue;
            const sec = this.parseClockSeconds(el.textContent || '');
            if (sec !== null && sec >= 0 && sec <= 86400) return sec;
          }
        }
      } catch (e) {
        this._errors.capture('READ_CLOCK', e);
      }
      return null;
    }

    /**
     * Detect game-over states rendered in DOM (resignation flag, modal text, timeout, draw).
     * Returns { over: true, reason: 'resign'|'timeout'|'checkmate'|'stalemate'|'draw'|'abandoned', label } or null.
     */
    /**
     * Read opponent's top clock timer in seconds (returns null if unavailable).
     */
    readOpponentClockSeconds() {
      try {
        const selectors = [
          '.clock-top .clock-time-monospace',
          '.clock-top',
          '[class*="clock-top"]',
          '[data-cy="clock-top"]',
          '.player-top [class*="clock"]',
          '[class*="player-top"] [class*="clock"]'
        ];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (!el) continue;
          const sec = this.parseClockSeconds(el.textContent || '');
          if (sec !== null && sec >= 0 && sec <= 86400) return sec;
        }
        const bRect = this.getBoardRect();
        if (bRect) {
          const clocks = document.querySelectorAll('[class*="clock"]');
          for (let i = 0; i < clocks.length; i++) {
            const el = clocks[i];
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (r.bottom > bRect.top + 18) continue;
            const sec = this.parseClockSeconds(el.textContent || '');
            if (sec !== null && sec >= 0 && sec <= 86400) return sec;
          }
        }
      } catch (e) {
        this._errors.capture('READ_OPP_CLOCK', e);
      }
      return null;
    }

    /**
     * Returns true once either player's clock has started ticking or carries an active-turn class.
     */
    isAnyClockRunning(mySec, oppSec) {
      const my = mySec !== undefined ? mySec : this.readMyClockSeconds();
      const opp = oppSec !== undefined ? oppSec : this.readOpponentClockSeconds();

      // Check active clock class in DOM (e.g., Chess.com clock-player-turn)
      try {
        const active = document.querySelector(
          '.clock-player-turn, [class*="clock-player-turn"], [class*="clock-active"]'
        );
        if (active && (my !== null || opp !== null)) {
          // If clocks actually differ from initial equal value or have ticked, definitely running
          if (this._clockTrack && (
            (my !== null && this._clockTrack.my !== null && my !== this._clockTrack.my) ||
            (opp !== null && this._clockTrack.opp !== null && opp !== this._clockTrack.opp)
          )) {
            this._clockStarted = true;
          }
        }
      } catch (_) {}

      if (this._clockTrack) {
        const myChanged = my !== null && this._clockTrack.my !== null && my < this._clockTrack.my;
        const oppChanged = opp !== null && this._clockTrack.opp !== null && opp < this._clockTrack.opp;
        if (myChanged || oppChanged) {
          this._clockStarted = true;
        }
      }

      if (my !== null || opp !== null) {
        this._clockTrack = { my, opp };
      }

      // If both clocks exist and differ from each other mid-game, timer has started
      if (my !== null && opp !== null && Math.abs(my - opp) >= 1) {
        this._clockStarted = true;
      }

      return Boolean(this._clockStarted);
    }

    /**
     * Strict gate: returns true ONLY when the user's own (bottom) clock is actively running.
     * Prevents analysis and auto-move when the timer is stopped, paused, not started, or
     * when the opponent's clock is running.
     */
    isMyClockRunning(mySec, oppSec) {
      const now = Date.now();
      const my = mySec !== undefined ? mySec : this.readMyClockSeconds();
      const opp = oppSec !== undefined ? oppSec : this.readOpponentClockSeconds();

      if (!this._myClockState) {
        this._myClockState = {
          lastMy: null,
          lastMyDropAt: 0,
          lastOpp: null,
          lastOppDropAt: 0,
          turnOnAt: 0,
          lastClockTurn: null
        };
      }
      const st = this._myClockState;

      // Track real clock decrements for both players
      if (my !== null && Number.isFinite(my)) {
        if (st.lastMy !== null) {
          if (my < st.lastMy - 0.01) {
            st.lastMyDropAt = now;
          } else if (my > st.lastMy + 0.01) {
            // Increment added or new game reset
            st.lastMyDropAt = 0;
          }
        }
        st.lastMy = my;
      }

      if (opp !== null && Number.isFinite(opp)) {
        if (st.lastOpp !== null) {
          if (opp < st.lastOpp - 0.01) {
            st.lastOppDropAt = now;
          } else if (opp > st.lastOpp + 0.01) {
            st.lastOppDropAt = 0;
          }
        }
        st.lastOpp = opp;
      }

      // No valid bottom clock or timer already hit zero
      if (my === null || !Number.isFinite(my) || my <= 0) {
        st.turnOnAt = 0;
        st.lastClockTurn = false;
        return false;
      }

      const clockTurn = this.isMyTurnByClock();
      if (clockTurn !== st.lastClockTurn) {
        st.lastClockTurn = clockTurn;
        st.turnOnAt = clockTurn === true ? now : 0;
      }

      // Explicitly opponent's turn on DOM clock -> never analyze/move
      if (clockTurn === false) {
        return false;
      }

      const myRecentlyDropped = st.lastMyDropAt > 0 && (now - st.lastMyDropAt) <= 2400;
      const oppRecentlyDropped = st.lastOppDropAt > 0 && (now - st.lastOppDropAt) <= 1800;

      // DOM explicitly highlights our bottom clock as active turn
      if (clockTurn === true) {
        // Immediate response on a fresh turn switch (<= 1.3s grace before first integer tick),
        // then require actual clock decrement so frozen/paused/ended timers never trigger moves.
        const withinFreshGrace = st.turnOnAt > 0 && (now - st.turnOnAt) <= 1300;
        return myRecentlyDropped || withinFreshGrace;
      }

      // Fallback when active-turn CSS class is unavailable:
      // only allow if OUR clock is actively ticking down and opponent's is not ticking more recently
      if (myRecentlyDropped && (!oppRecentlyDropped || st.lastMyDropAt >= st.lastOppDropAt)) {
        return true;
      }
      return false;
    }

    resetClockTracking() {
      this._clockTrack = null;
      this._clockStarted = false;
      this._myClockState = {
        lastMy: null,
        lastMyDropAt: 0,
        lastOpp: null,
        lastOppDropAt: 0,
        turnOnAt: 0,
        lastClockTurn: null
      };
    }

    /**
     * Detect active turn directly from Chess.com clock turn highlight.
     * Returns true (my turn), false (opponent's turn), or null (unknown).
     */
    isMyTurnByClock() {
      try {
        const mySel = [
          '.clock-bottom.clock-player-turn',
          '.clock-bottom [class*="clock-player-turn"]',
          '[class*="clock-bottom"][class*="clock-player-turn"]',
          '.player-bottom [class*="clock-player-turn"]',
          '.player-bottom [class*="clock-active"]'
        ];
        const oppSel = [
          '.clock-top.clock-player-turn',
          '.clock-top [class*="clock-player-turn"]',
          '[class*="clock-top"][class*="clock-player-turn"]',
          '.player-top [class*="clock-player-turn"]',
          '.player-top [class*="clock-active"]'
        ];
        for (const s of mySel) { if (document.querySelector(s)) return true; }
        for (const s of oppSel) { if (document.querySelector(s)) return false; }
      } catch (_) {}
      return null;
    }

    /**
     * Detect game increment in seconds from visible time control labels (e.g. "3 + 2", "1+1").
     * Returns a non-negative integer (or null when unavailable).
     */
    detectTimeControlIncrement() {
      try {
        const selectors = [
          '[data-cy="game-time-control"]',
          '.game-header-component',
          '.live-game-header-component',
          '[class*="time-control"]',
          '.game-over-buttons-component'
        ];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (!el) continue;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          const m = txt.match(/\b\d{1,3}\s*\+\s*(\d{1,2})\b/);
          if (m) {
            const inc = parseInt(m[1], 10);
            if (Number.isFinite(inc) && inc >= 0 && inc <= 180) return inc;
          }
        }
      } catch (e) {
        this._errors.capture('DETECT_INCREMENT', e);
      }
      return null;
    }

    formatClock(sec) {
      if (sec === null || !Number.isFinite(sec) || sec < 0) return '—';
      if (sec < 10) return '0:0' + sec.toFixed(1);
      const total = Math.floor(sec);
      const h = Math.floor(total / 3600);
      const m = Math.floor((total % 3600) / 60);
      const s = total % 60;
      if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      return `${m}:${String(s).padStart(2, '0')}`;
    }

    /**
     * Detect game-over states + win/lose/draw outcome.
     * Returns { over: true, outcome: 'win'|'lose'|'draw'|null, reason, label } or null.
     */
    detectGameResult() {
      try {
        // 1. Check game-over modal / header text first (most explicit win/lose/draw signal)
        const textSelectors = [
          '.game-over-modal-content',
          '.game-over-header-component',
          '[data-cy="game-over-modal"]',
          '.board-modal-component',
          '.live-game-over-modal'
        ];
        for (const sel of textSelectors) {
          const el = document.querySelector(sel);
          if (!el) continue;
          const t = (el.textContent || '').toLowerCase();
          if (!t) continue;
          let outcome = null;
          if (/you won|kamu menang|anda menang|victory|won by/.test(t)) outcome = 'win';
          else if (/you lost|kamu kalah|anda kalah|defeat|lost by/.test(t)) outcome = 'lose';
          else if (/draw|seri|remis|stalemate|pengulangan|repetition/.test(t)) outcome = 'draw';

          if (/resign|menyerah|gave up/.test(t)) {
            const label = outcome === 'lose' ? 'LOSE • Menyerah' : (outcome === 'win' ? 'WIN • Lawan menyerah' : 'Lawan menyerah');
            return { over: true, outcome: outcome || 'win', reason: 'resign', label };
          }
          if (/on time|waktu habis|timeout|flagged/.test(t)) {
            const label = outcome === 'lose' ? 'LOSE • Waktu habis' : (outcome === 'win' ? 'WIN • Menang waktu' : 'Waktu habis');
            return { over: true, outcome, reason: 'timeout', label };
          }
          if (/abandon|meninggalkan/.test(t)) {
            const label = outcome === 'win' ? 'WIN • Lawan keluar' : (outcome === 'lose' ? 'LOSE • Keluar' : 'Game selesai');
            return { over: true, outcome, reason: 'abandoned', label };
          }
          if (/checkmate|skakmat/.test(t)) {
            const label = outcome === 'win' ? 'WIN • Checkmate' : (outcome === 'lose' ? 'LOSE • Checkmate' : 'Checkmate');
            return { over: true, outcome, reason: 'checkmate', label };
          }
          if (/stalemate|pat|draw|seri|remis/.test(t)) {
            return { over: true, outcome: 'draw', reason: 'draw', label: 'DRAW • Seri' };
          }
          if (outcome) {
            return { over: true, outcome, reason: 'ended', label: outcome === 'win' ? 'WIN' : (outcome === 'lose' ? 'LOSE' : 'DRAW') };
          }
        }

        // 2. Fallback: board resignation flag icon (red flag on king in Chess.com)
        const bd = this.getBoard();
        if (bd) {
          const flagEl = bd.querySelector(
            '[class*="resign"], [class*="icon-flag"], [class*="white-flag"], [class*="red-flag"], .game-over-icon-resign, [data-cy*="resign"]'
          );
          if (flagEl) {
            // Check whether flag sits in the bottom half (my king) or top half (opponent king)
            let outcome = null;
            try {
              const bRect = bd.getBoundingClientRect();
              const fRect = flagEl.getBoundingClientRect();
              if (bRect.height > 0 && fRect.height > 0) {
                outcome = (fRect.top + fRect.height / 2) < (bRect.top + bRect.height / 2) ? 'win' : 'lose';
              }
            } catch (_) {}
            const label = outcome === 'lose' ? 'LOSE • Menyerah' : 'WIN • Lawan menyerah';
            return { over: true, outcome: outcome || 'win', reason: 'resign', label };
          }
        }
      } catch (e) {
        this._errors.capture('DETECT_GAME_RESULT', e);
      }
      return null;
    }

    /**
     * Find and click Chess.com's "New <time control>" button on the game-over modal
     * (e.g. "1 + 1 Baru", "1 min Baru", "New 1 + 1", "New 10 min").
     * Explicitly avoids clicking "Tanding Ulang" / "Rematch" or "Ulasan Permainan" / "Review".
     */
    clickNewGameButton() {
      try {
        const isVisible = (el) => {
          if (!el || el.disabled) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const dispatchFullClick = (el) => {
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2;
          const y = r.top + r.height / 2;
          const pageWin = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
          const PtrCtor = pageWin.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : null);
          const MouseCtor = pageWin.MouseEvent || MouseEvent;
          const base = { bubbles: true, cancelable: true, composed: true, view: pageWin, clientX: x, clientY: y, button: 0 };
          try {
            if (PtrCtor) {
              el.dispatchEvent(new PtrCtor('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1, which: 1 }));
            }
            el.dispatchEvent(new MouseCtor('mousedown', { ...base, buttons: 1, which: 1 }));
            if (PtrCtor) {
              el.dispatchEvent(new PtrCtor('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0, which: 1 }));
            }
            el.dispatchEvent(new MouseCtor('mouseup', { ...base, buttons: 0, which: 1 }));
            el.dispatchEvent(new MouseCtor('click', base));
            if (typeof el.click === 'function') el.click();
          } catch (_) {
            try { if (typeof el.click === 'function') el.click(); } catch (__) {}
          }
          return true;
        };

        // 1. Direct Chess.com data-cy / class selectors
        const directSelectors = [
          '[data-cy="game-over-new-game-button"]',
          '[data-cy="new-game-button"]',
          '[data-cy*="new-game"] button',
          '.game-over-modal-content [data-cy*="new-game"]',
          '.game-over-buttons-component button[class*="new-game"]'
        ];
        for (const sel of directSelectors) {
          const el = document.querySelector(sel);
          if (isVisible(el)) return dispatchFullClick(el);
        }

        // 2. Text-based match inside game-over modal (supports Indonesian & English)
        const modalSelectors = [
          '.game-over-modal-content',
          '[data-cy="game-over-modal"]',
          '.live-game-over-modal',
          '.board-modal-component',
          '.game-over-buttons-component'
        ];
        const excludeRe = /tanding ulang|rematch|ulasan|review|bagikan|share|analisis|analysis|batal|cancel|tutup|close/i;
        const newGameRe = /(\bbaru\b|\bnew\b|\bmain lagi\b|\bplay again\b)/i;
        const timeCtrlRe = /\d+\s*(\+\s*\d+|min|menit|sec|detik|jam|hr|\bm\b)/i;

        for (const mSel of modalSelectors) {
          const modals = document.querySelectorAll(mSel);
          for (let i = 0; i < modals.length; i++) {
            const modal = modals[i];
            if (!isVisible(modal)) continue;
            const btns = modal.querySelectorAll('button, a, [role="button"]');
            // Pass A: exact match with both time control + Baru/New (e.g. "1 + 1 Baru", "1 min Baru")
            for (let j = 0; j < btns.length; j++) {
              const btn = btns[j];
              if (!isVisible(btn)) continue;
              const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
              if (!txt || excludeRe.test(txt)) continue;
              if (newGameRe.test(txt) && timeCtrlRe.test(txt)) return dispatchFullClick(btn);
            }
            // Pass B: fallback to any "Baru" / "New" button inside the game-over modal
            for (let j = 0; j < btns.length; j++) {
              const btn = btns[j];
              if (!isVisible(btn)) continue;
              const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
              if (!txt || excludeRe.test(txt)) continue;
              if (newGameRe.test(txt) || timeCtrlRe.test(txt)) return dispatchFullClick(btn);
            }
          }
        }

        // 3. Global fallback for custom modal wrappers (requires both time control AND Baru/New)
        const allBtns = document.querySelectorAll('button, a, [role="button"]');
        for (let k = 0; k < allBtns.length; k++) {
          const btn = allBtns[k];
          if (!isVisible(btn)) continue;
          if (btn.closest && btn.closest('#cv-panel')) continue;
          const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt || txt.length > 40 || excludeRe.test(txt)) continue;
          if (newGameRe.test(txt) && timeCtrlRe.test(txt)) return dispatchFullClick(btn);
        }
      } catch (e) {
        this._errors.capture('AUTO_PLAY_CLICK', e);
      }
      return false;
    }

    sampleBoardColors() {
      if (this._lastColors) return this._lastColors;
      try {
        const l = document.querySelector('[class*="square"][class*="light"], .light-square, .square.light');
        const d = document.querySelector('[class*="square"][class*="dark"], .dark-square, .square.dark');
        if (l && d) {
          const lc = getComputedStyle(l).backgroundColor;
          const dc = getComputedStyle(d).backgroundColor;
          if (lc && dc && lc !== 'rgba(0, 0, 0, 0)' && dc !== 'rgba(0, 0, 0, 0)' && lc !== dc) {
            this._lastColors = { light: lc, dark: dc };
            return this._lastColors;
          }
        }
      } catch (_) {}
      return { light: '#eadcba', dark: '#a97c50' };
    }

    parseRating(txt) {
      if (!txt || typeof txt !== 'string') return null;
      const m = txt.match(/\((\d{3,4})\)/) || txt.match(/\b(\d{3,4})\b/);
      if (!m) return null;
      const v = parseInt(m[1], 10);
      return (v >= 100 && v <= 4000) ? v : null;
    }

    detectProfile(force = false) {
      const now = Date.now();
      if (!force && now - this._lastProfileAt < 1200) return this._lastProfile;
      this._lastProfileAt = now;
      let elo = null, username = null, avatar = null, title = null;
      try {
        const bRect = this.getBoardRect();
        const extractFrom = (c) => {
          if (!c) return false;
          const r = c.querySelector('.user-tagline-rating,[class*="rating"],[class*="Rating"]');
          if (r) elo = this.parseRating(r.textContent) || elo;
          const u = c.querySelector('[data-username],.user-tagline-username,[class*="username"],[class*="Username"]');
          if (u) username = u.getAttribute('data-username') || (u.textContent || '').trim();
          const t = c.querySelector('.user-title,[class*="title-badge"],[class*="user-title"]');
          if (t) {
            const v = (t.textContent || '').trim().toUpperCase();
            if (/^(GM|IM|FM|CM|NM|WGM|WIM|WFM|WCM)$/.test(v)) title = v;
          }
          const img = c.querySelector('img');
          if (img && img.src && /^https?:\/\//i.test(img.src)) avatar = img.src;
          if (!elo) elo = this.parseRating(c.textContent || '');
          return Boolean(elo || username);
        };
        for (const sel of ['.player-bottom', '[class*="player-bottom"]', '[class*="bottom-player"]', '.board-player-bottom']) {
          const el = document.querySelector(sel);
          if (el && extractFrom(el)) break;
        }
        if ((!elo || !username) && bRect) {
          const cands = Array.from(document.querySelectorAll('div,span,a,p,section')).filter(el => {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return false;
            if (r.top < bRect.bottom - 15 || r.top > window.innerHeight) return false;
            const txt = (el.textContent || '').trim();
            return /\(\d{3,4}\)/.test(txt) && txt.length < 90;
          });
          cands.sort((a, b) => {
            const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
            return (ra.width * ra.height) - (rb.width * rb.height);
          });
          for (const cand of cands) {
            let box = cand;
            for (let up = 0; up < 3 && box && box.parentElement; up++) {
              const rb = box.getBoundingClientRect();
              if (rb.height > 160 || rb.width > window.innerWidth) break;
              if (extractFrom(box)) break;
              box = box.parentElement;
            }
            if (elo && username) break;
          }
        }
      } catch (e) {
        this._errors.capture('DETECT_PROFILE', e);
      }
      if (username) username = username.replace(/\(\d{3,4}\)/g, '').replace(/^@/, '').replace(/\.+$/, '').trim();
      this._lastProfile = {
        username: username || this._lastProfile.username,
        elo: elo || this._lastProfile.elo,
        avatar: avatar || this._lastProfile.avatar,
        title: title || this._lastProfile.title
      };
      return this._lastProfile;
    }
  }

  // =========================================================================
  // 6. FenManager — Accurate history-tracked FEN + Move History
  // =========================================================================
  class FenManager {
    constructor(chessCore, errorHandler) {
      this._core = chessCore;
      this._errors = errorHandler;
      this._syncedFen = null;
      this._historyTracked = false;
      this._uncertainMetadata = false;
      this._moveHistory = []; // [{ san, uci, color, timeMs }]
    }

    reset() {
      this._syncedFen = null;
      this._historyTracked = false;
      this._uncertainMetadata = false;
      this._moveHistory = [];
      if (this._core.isReady()) this._core.reset();
    }

    getMoveHistory() {
      return this._moveHistory.slice();
    }

    getLastMove() {
      return this._moveHistory.length ? { ...this._moveHistory[this._moveHistory.length - 1] } : null;
    }

    buildFen(placement, turn = 'w', castling = '-', epSquare = '-', halfmove = 0, fullmove = 1) {
      return `${placement} ${turn} ${castling || '-'} ${epSquare || '-'} ${halfmove} ${fullmove}`;
    }

    _homeSquareCastling(map) {
      let c = '';
      if (map[4] === 'K') {
        if (map[7] === 'R') c += 'K';
        if (map[0] === 'R') c += 'Q';
      }
      if (map[60] === 'k') {
        if (map[63] === 'r') c += 'k';
        if (map[56] === 'r') c += 'q';
      }
      return c || '-';
    }

    syncPlacement(placement, map, inferredTurnIfBootstrap = 'w') {
      if (!this._core.isReady()) return { fen: null, error: 'CHESSJS_NOT_READY' };

      if (placement === START_PLACEMENT) {
        const hadMoves = this._moveHistory.length > 0;
        this._core.reset();
        this._syncedFen = this._core.getFen();
        this._historyTracked = true;
        this._uncertainMetadata = false;
        if (hadMoves) this._moveHistory = [];
        return {
          fen: this._syncedFen,
          turn: this._core.getTurn(),
          moveApplied: null,
          historyTracked: true,
          uncertainMetadata: false,
          status: this._core.getGameStatus(this._syncedFen),
          error: null
        };
      }

      if (this._syncedFen) {
        if (this._syncedFen.split(' ')[0] === placement) {
          return {
            fen: this._syncedFen,
            turn: this._core.getTurn(),
            moveApplied: null,
            historyTracked: this._historyTracked,
            uncertainMetadata: this._uncertainMetadata,
            status: this._core.getGameStatus(this._syncedFen),
            error: null
          };
        }

        const matched = this._core.findMoveLeadingToPlacement(this._syncedFen, placement);
        if (matched) {
          this._core.loadFen(matched.newFen);
          this._syncedFen = matched.newFen;
          this._moveHistory.push({
            san: matched.move.san || matched.uci,
            uci: matched.uci,
            color: matched.move.color || (this._core.getTurn() === 'w' ? 'b' : 'w'),
            ts: Date.now()
          });
          return {
            fen: this._syncedFen,
            turn: this._core.getTurn(),
            moveApplied: matched.move,
            uci: matched.uci,
            historyTracked: this._historyTracked,
            uncertainMetadata: this._uncertainMetadata,
            status: this._core.getGameStatus(this._syncedFen),
            error: null
          };
        }

        const parts = this._syncedFen.split(' ');
        const altTurn = parts[1] === 'w' ? 'b' : 'w';
        const altFen = `${parts[0]} ${altTurn} ${parts[2]} - ${parts[4]} ${parts[5]}`;
        if (this._core.validateFen(altFen).valid) {
          const altMatch = this._core.findMoveLeadingToPlacement(altFen, placement);
          if (altMatch) {
            this._core.loadFen(altMatch.newFen);
            this._syncedFen = altMatch.newFen;
            this._uncertainMetadata = true;
            this._moveHistory.push({
              san: altMatch.move.san || altMatch.uci,
              uci: altMatch.uci,
              color: altMatch.move.color || (this._core.getTurn() === 'w' ? 'b' : 'w'),
              ts: Date.now()
            });
            return {
              fen: this._syncedFen,
              turn: this._core.getTurn(),
              moveApplied: altMatch.move,
              uci: altMatch.uci,
              historyTracked: false,
              uncertainMetadata: true,
              status: this._core.getGameStatus(this._syncedFen),
              error: null
            };
          }
        }
      }

      const castling = this._homeSquareCastling(map);
      const turn = inferredTurnIfBootstrap === 'b' ? 'b' : 'w';
      const candidateFen = this.buildFen(placement, turn, castling, '-', 0, 1);
      const check = this._core.validateFen(candidateFen);
      if (!check.valid) {
        const safeFen = this.buildFen(placement, turn, '-', '-', 0, 1);
        const safeCheck = this._core.validateFen(safeFen);
        if (!safeCheck.valid) {
          this._errors.capture('FEN_SYNC_FAILED', safeCheck.error, { placement });
          return { fen: null, error: safeCheck.error || 'INVALID_POSITION' };
        }
        this._core.loadFen(safeFen);
      } else {
        this._core.loadFen(candidateFen);
      }

      this._syncedFen = this._core.getFen();
      this._historyTracked = false;
      this._uncertainMetadata = true;
      this._moveHistory = [];
      return {
        fen: this._syncedFen,
        turn: this._core.getTurn(),
        moveApplied: null,
        historyTracked: false,
        uncertainMetadata: true,
        status: this._core.getGameStatus(this._syncedFen),
        error: null
      };
    }

    forceTurn(turn) {
      if (!this._core.isReady() || !this._syncedFen || (turn !== 'w' && turn !== 'b')) return null;
      const parts = this._syncedFen.split(' ');
      if (parts[1] === turn) return this._syncedFen;
      const candidate = `${parts[0]} ${turn} ${parts[2] || '-'} - 0 ${parts[5] || '1'}`;
      if (!this._core.validateFen(candidate).valid) return null;
      if (!this._core.loadFen(candidate)) return null;
      this._syncedFen = this._core.getFen();
      this._uncertainMetadata = true;
      return this._syncedFen;
    }

    getCurrentFen() { return this._syncedFen; }
    isMetadataUncertain() { return this._uncertainMetadata; }
  }

  // =========================================================================
  // 7. HumanCheckAnalyzer — Local game-quality, accuracy, ACPL & timing stats
  //    NOTE: Observational statistics only (NOT Chess.com detection prediction).
  // =========================================================================
  class HumanCheckAnalyzer {
    constructor() {
      this._records = []; // { uci, top1, top3, cpLoss, timeMs }
    }

    reset() {
      this._records = [];
    }

    recordPlayedMove({ uci, lastEngineLines, timeMs }) {
      if (!uci || typeof uci !== 'string') return;
      const normUci = uci.toLowerCase();
      let top1 = null;
      let top3 = null;
      let cpLoss = null;
      // Only score move quality when we have real engine evaluations for comparison
      if (Array.isArray(lastEngineLines) && lastEngineLines.length >= 2) {
        const best = lastEngineLines[0];
        const bestCp = Number(best.cp) || 0;
        top1 = best.move === normUci;
        const idx = lastEngineLines.findIndex(l => l.move === normUci);
        top3 = idx !== -1 && idx < 3;
        if (idx !== -1) {
          cpLoss = Math.max(0, bestCp - (Number(lastEngineLines[idx].cp) || 0));
        } else {
          // Move was outside evaluated MultiPV lines: record conservatively only as a lower-bound unknown
          cpLoss = Math.max(30, bestCp - (Number(lastEngineLines[lastEngineLines.length - 1].cp) || 0));
        }
      } else if (Array.isArray(lastEngineLines) && lastEngineLines.length === 1) {
        const best = lastEngineLines[0];
        if (best.move === normUci) {
          top1 = true;
          top3 = true;
          cpLoss = 0;
        } else {
          top1 = false;
          top3 = false;
          cpLoss = null; // Single-PV response cannot measure exact cp loss of an alternative
        }
      }
      this._records.push({
        uci: normUci,
        top1,
        top3,
        cpLoss,
        timeMs: Number.isFinite(timeMs) && timeMs > 0 ? timeMs : null
      });
      if (this._records.length > 100) this._records.shift();
    }

    getSummary() {
      const total = this._records.length;
      const evalRecords = this._records.filter(r => r.top1 !== null);
      const cpRecords = this._records.filter(r => r.cpLoss !== null && Number.isFinite(r.cpLoss));
      const timeSamples = this._records.filter(r => r.timeMs !== null).map(r => r.timeMs);

      const MIN_EVAL_SAMPLES = 5;
      const BLUNDER_CP = 200;
      const MISTAKE_CP = 100;
      const evalCount = evalRecords.length;
      const cpCount = cpRecords.length;
      const timeCount = timeSamples.length;
      const confidence = evalCount >= 15 ? 'tinggi' : (evalCount >= 8 ? 'sedang' : 'rendah');
      const disclaimer = 'Statistik lokal bersifat observasional (kualitas & konsistensi langkah). Bukan prediktor deteksi bot.';

      if (total < 1) {
        return {
          score: null,
          label: 'Belum ada data',
          color: '#94a3b8',
          samples: 0,
          evalSamples: 0,
          cpSamples: 0,
          timeSamples: 0,
          confidence: 'rendah',
          top1Pct: null,
          top3Pct: null,
          acpl: null,
          rawAcpl: null,
          blunderRatePct: null,
          consistencyScore: null,
          timeCv: null,
          accuracy: { top1Pct: null, top3Pct: null, samples: 0 },
          blunderRate: { count: 0, pct: null, mistakesCount: 0, mistakesPct: null, thresholdCp: BLUNDER_CP, mistakeThresholdCp: MISTAKE_CP, samples: 0 },
          consistency: { score: null, spreadCp: null, cv: null, samples: 0 },
          quality: { score: null, label: 'Belum ada data', acpl: null, samples: 0 },
          timing: { samples: 0, meanMs: null, medianMs: null, cv: null },
          disclaimer
        };
      }

      const top1Pct = evalCount
        ? Math.round((evalRecords.filter(r => r.top1).length / evalCount) * 100)
        : null;
      const top3Pct = evalCount
        ? Math.round((evalRecords.filter(r => r.top3).length / evalCount) * 100)
        : null;

      // Robust ACPL (winsorized at 180 cp) + raw ACPL reported separately
      const acpl = cpCount
        ? Math.round(cpRecords.reduce((a, r) => a + Math.min(180, r.cpLoss), 0) / cpCount)
        : null;
      const rawAcpl = cpCount
        ? Math.round(cpRecords.reduce((a, r) => a + r.cpLoss, 0) / cpCount)
        : null;

      // Separate Blunder & Mistake rates
      const blundersCount = cpCount ? cpRecords.filter(r => r.cpLoss >= BLUNDER_CP).length : 0;
      const mistakesCount = cpCount ? cpRecords.filter(r => r.cpLoss >= MISTAKE_CP && r.cpLoss < BLUNDER_CP).length : 0;
      const blunderRatePct = cpCount ? Math.round((blundersCount / cpCount) * 100) : null;
      const mistakeRatePct = cpCount ? Math.round((mistakesCount / cpCount) * 100) : null;

      // Separate Move-Quality Consistency (spread of centipawn loss across evaluated moves)
      let spreadCp = null;
      let cpCv = null;
      let consistencyScore = null;
      if (cpCount >= 3) {
        const capped = cpRecords.map(r => Math.min(250, r.cpLoss));
        const meanCp = capped.reduce((a, b) => a + b, 0) / capped.length;
        const varCp = capped.reduce((a, b) => a + Math.pow(b - meanCp, 2), 0) / capped.length;
        spreadCp = Math.round(Math.sqrt(varCp));
        cpCv = meanCp > 0 ? Number((spreadCp / meanCp).toFixed(2)) : 0;
        consistencyScore = Math.max(0, Math.min(100, Math.round(100 * Math.exp(-spreadCp / 95))));
      }

      // Separate descriptive timing statistics (informational only; never drives quality score)
      let meanMs = null;
      let medianMs = null;
      let timeCv = null;
      if (timeCount >= 1) {
        const sorted = timeSamples.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        medianMs = Math.round(sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]);
        meanMs = Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length);
        if (timeCount >= 2 && meanMs > 0) {
          const cap = Math.max(medianMs * 3, 2500);
          const trimmed = sorted.map(v => Math.min(v, cap));
          const tMean = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
          const variance = trimmed.reduce((a, b) => a + Math.pow(b - tMean, 2), 0) / trimmed.length;
          timeCv = tMean > 0 ? Math.sqrt(variance) / tMean : 0;
        }
      }

      // Compute quality score ONLY when enough evaluated samples exist (never fabricate score)
      let score = null;
      let label = `Sampel belum cukup (${evalCount}/${MIN_EVAL_SAMPLES})`;
      let color = '#94a3b8';

      if (evalCount >= MIN_EVAL_SAMPLES) {
        const accFromTop = (top1Pct !== null && top3Pct !== null)
          ? (top1Pct * 0.55 + top3Pct * 0.45)
          : (top1Pct !== null ? top1Pct : 0);

        const acplQuality = acpl !== null
          ? Math.max(10, Math.min(100, Math.round(100 * Math.exp(-acpl / 110))))
          : accFromTop;

        score = Math.max(1, Math.min(100, Math.round(accFromTop * 0.45 + acplQuality * 0.55)));

        if (score >= 85) {
          label = 'Sangat presisi';
          color = '#4ade80';
        } else if (score >= 65) {
          label = 'Baik & stabil';
          color = '#38bdf8';
        } else {
          label = 'Bervariasi';
          color = '#fbbf24';
        }
      }

      return {
        score,
        label,
        color,
        samples: total,
        evalSamples: evalCount,
        cpSamples: cpCount,
        timeSamples: timeCount,
        confidence,
        top1Pct,
        top3Pct,
        acpl,
        rawAcpl,
        blunderRatePct,
        consistencyScore,
        timeCv,
        accuracy: { top1Pct, top3Pct, samples: evalCount },
        blunderRate: {
          count: blundersCount,
          pct: blunderRatePct,
          mistakesCount,
          mistakesPct: mistakeRatePct,
          thresholdCp: BLUNDER_CP,
          mistakeThresholdCp: MISTAKE_CP,
          samples: cpCount
        },
        consistency: { score: consistencyScore, spreadCp, cv: cpCv, samples: cpCount },
        quality: { score, label, acpl, samples: evalCount },
        timing: { samples: timeCount, meanMs, medianMs, cv: timeCv },
        disclaimer
      };
    }
  }

  // =========================================================================
  // 7b. OpponentCheckAnalyzer — Local observational opponent timing & pace
  //     NOTE: Heuristic estimate only (NOT definitive bot detection).
  // =========================================================================
  class OpponentCheckAnalyzer {
    constructor() {
      this._times = []; // ms per opponent move
      this._lastMoveMs = null;
    }

    reset() {
      this._times = [];
      this._lastMoveMs = null;
    }

    recordOpponentMove(timeMs) {
      if (!Number.isFinite(timeMs) || timeMs < 80 || timeMs > 600000) return;
      this._lastMoveMs = Math.round(timeMs);
      this._times.push(this._lastMoveMs);
      if (this._times.length > 60) this._times.shift();
    }

    getLastMoveMs() {
      return this._lastMoveMs;
    }

    getSummary() {
      const n = this._times.length;
      if (n < 1) {
        return {
          samples: 0,
          label: 'Menunggu data',
          color: '#94a3b8',
          avgMs: null,
          lastMs: null,
          cv: null,
          riskScore: null
        };
      }
      const avgMs = Math.round(this._times.reduce((a, b) => a + b, 0) / n);
      let cv = null;
      let stdMs = 0;
      if (n >= 2 && avgMs > 0) {
        const variance = this._times.reduce((a, b) => a + Math.pow(b - avgMs, 2), 0) / n;
        stdMs = Math.sqrt(variance);
        cv = stdMs / avgMs;
      }

      // Local heuristic score (0..100) from timing flatness & robotic fast consistency
      let risk = null;
      let label = `Mengumpulkan data (${n}/4)`;
      let color = '#94a3b8';

      if (n >= 4 && cv !== null) {
        // Humans typically have higher timing variance (CV >= 0.45)
        // Very flat, uniform sub-2.5s pacing looks more automated
        let r = 20;
        if (cv < 0.22) r += 45;
        else if (cv < 0.35) r += 25;
        else if (cv >= 0.55) r -= 12;

        if (avgMs < 1100 && cv < 0.35) r += 22;
        else if (avgMs < 2000 && cv < 0.28) r += 15;

        const fastRatio = this._times.filter(t => t >= 250 && t <= 1600).length / n;
        if (fastRatio >= 0.75 && cv < 0.30) r += 12;

        risk = Math.max(5, Math.min(95, Math.round(r)));

        if (risk >= 68) {
          label = 'Indikasi pola bot?';
          color = '#f87171';
        } else if (risk >= 45) {
          label = 'Cepat & konsisten';
          color = '#fbbf24';
        } else {
          label = 'Tampak murni';
          color = '#4ade80';
        }
      }

      return {
        samples: n,
        label,
        color,
        avgMs,
        lastMs: this._lastMoveMs,
        cv,
        riskScore: risk
      };
    }
  }

  // =========================================================================
  // 8. EngineManager — Online API Race (ChessDB + StockfishOnline)
  // =========================================================================
  class EngineError extends Error {
    constructor(code, message, meta = {}) {
      super(message);
      this.name = 'EngineError';
      this.code = code;
      this.status = meta.status || null;
      this.retryAfterMs = meta.retryAfterMs || 0;
    }
  }

  function parseRetryAfterMs(res) {
    try {
      const h = res && res.headers ? res.headers.get('Retry-After') : null;
      if (!h) return 0;
      const secs = Number(h);
      if (Number.isFinite(secs) && secs > 0) return Math.max(3000, Math.min(60000, Math.round(secs * 1000)));
      const dateMs = Date.parse(h);
      if (Number.isFinite(dateMs)) {
        const diff = dateMs - Date.now();
        if (diff > 0) return Math.max(3000, Math.min(60000, diff));
      }
    } catch (_) {}
    return 0;
  }

  function fetchWithTimeout(url, timeoutMs, externalSignal, options = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => controller.abort(new EngineError('TIMEOUT', `Request timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
    const onAbort = () => controller.abort(externalSignal.reason || new DOMException('Aborted', 'AbortError'));
    if (externalSignal) {
      if (externalSignal.aborted) onAbort();
      else externalSignal.addEventListener('abort', onAbort, { once: true });
    }
    return fetch(url, { ...options, signal: controller.signal }).finally(() => {
      window.clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    });
  }

  function isValidUciString(uci) {
    return typeof uci === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(uci);
  }

  /**
   * Normalize centipawn score to side-to-move perspective.
   * perspective: 'white' (scores from White's POV) | 'stm' (already side-to-move).
   */
  function normalizeCpToSideToMove(cp, perspective, turn) {
    const num = Number(cp);
    if (!Number.isFinite(num)) return 0;
    if (perspective === 'white' && turn === 'b') return -num;
    return num;
  }

  class ChessDbAdapter {
    constructor() { this.name = 'ChessDB'; }
    async query(fen, signal, timeoutMs = 3200) {
      const url = 'https://www.chessdb.cn/cdb.php?action=queryall&board=' + encodeURIComponent(fen) + '&json=1';
      let res;
      try { res = await fetchWithTimeout(url, timeoutMs, signal); } catch (e) {
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        if (e && e.name === 'AbortError') throw new EngineError('TIMEOUT', 'ChessDB timeout');
        throw new EngineError('NETWORK', e.message || 'Network error');
      }
      if (!res.ok) {
        if (res.status === 429) {
          throw new EngineError('RATE_LIMIT', 'ChessDB HTTP 429', { status: 429, retryAfterMs: parseRetryAfterMs(res) });
        }
        throw new EngineError('HTTP_ERROR', `ChessDB HTTP ${res.status}`, { status: res.status });
      }
      let json;
      try { json = await res.json(); } catch (_) { throw new EngineError('INVALID_RESPONSE', 'ChessDB invalid JSON'); }
      if (!json || !Array.isArray(json.moves) || !json.moves.length) throw new EngineError('EMPTY_RESPONSE', 'ChessDB empty moves');
      const seen = new Set();
      const moves = [];
      for (const m of json.moves) {
        if (!m || !isValidUciString(m.uci) || !Number.isFinite(Number(m.score))) continue;
        const uci = m.uci.toLowerCase();
        if (seen.has(uci)) continue;
        seen.add(uci);
        moves.push({ move: uci, cp: Math.max(-10000, Math.min(10000, Number(m.score))) });
      }
      moves.sort((a, b) => b.cp - a.cp);
      if (!moves.length) throw new EngineError('INVALID_RESPONSE', 'ChessDB moves failed validation');
      return { source: this.name, depth: 12, moves, perspective: 'stm' };
    }
  }

  class StockfishOnlineAdapter {
    constructor(depth = 12) { this.name = 'StockfishOnline'; this.depth = depth; }
    async query(fen, signal, timeoutMs = 4800, options = {}) {
      const depth = (options && Number.isFinite(Number(options.depth)))
        ? Math.max(6, Math.min(15, Math.round(Number(options.depth))))
        : this.depth;
      const url = 'https://stockfish.online/api/s/v2.php?fen=' + encodeURIComponent(fen) + '&depth=' + depth;
      let res;
      try { res = await fetchWithTimeout(url, timeoutMs, signal); } catch (e) {
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        if (e && e.name === 'AbortError') throw new EngineError('TIMEOUT', 'StockfishOnline timeout');
        throw new EngineError('NETWORK', e.message || 'Network error');
      }
      if (!res.ok) {
        if (res.status === 429) {
          throw new EngineError('RATE_LIMIT', 'StockfishOnline HTTP 429', { status: 429, retryAfterMs: parseRetryAfterMs(res) });
        }
        throw new EngineError('HTTP_ERROR', `StockfishOnline HTTP ${res.status}`, { status: res.status });
      }
      let json;
      try { json = await res.json(); } catch (_) { throw new EngineError('INVALID_RESPONSE', 'StockfishOnline invalid JSON'); }
      if (!json || typeof json.bestmove !== 'string') throw new EngineError('EMPTY_RESPONSE', 'StockfishOnline missing bestmove');
      const match = json.bestmove.match(/bestmove\s+(\S+)/);
      if (!match || !isValidUciString(match[1])) throw new EngineError('INVALID_RESPONSE', 'StockfishOnline invalid bestmove');
      const turn = fen.split(' ')[1];
      let cp = 0;
      if (json.mate !== null && json.mate !== undefined && Number.isFinite(Number(json.mate))) {
        const m = Number(json.mate);
        cp = m > 0 ? 10000 - Math.abs(m) * 10 : -10000 + Math.abs(m) * 10;
      } else if (Number.isFinite(Number(json.evaluation))) {
        cp = Math.round(Number(json.evaluation) * 100);
      }
      cp = Math.max(-10000, Math.min(10000, normalizeCpToSideToMove(cp, 'white', turn)));
      return { source: this.name, depth, moves: [{ move: match[1].toLowerCase(), cp }], perspective: 'stm' };
    }
  }

  class LichessCloudEvalAdapter {
    constructor(multiPv = 3) { this.name = 'LichessEval'; this.multiPv = multiPv; }
    async query(fen, signal, timeoutMs = 1800, options = {}) {
      const multiPv = (options && Number.isFinite(Number(options.multiPv)))
        ? Math.max(1, Math.min(5, Math.round(Number(options.multiPv))))
        : this.multiPv;
      const url = 'https://lichess.org/api/cloud-eval?fen=' + encodeURIComponent(fen) + '&multiPv=' + multiPv;
      let res;
      try { res = await fetchWithTimeout(url, timeoutMs, signal); } catch (e) {
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        if (e && e.name === 'AbortError') throw new EngineError('TIMEOUT', 'LichessEval timeout');
        throw new EngineError('NETWORK', e.message || 'Network error');
      }
      if (!res.ok) {
        if (res.status === 429) {
          throw new EngineError('RATE_LIMIT', 'LichessEval HTTP 429', { status: 429, retryAfterMs: parseRetryAfterMs(res) });
        }
        // 404 simply means position is not in Lichess cloud cache (no heavy cooldown)
        if (res.status === 404) {
          throw new EngineError('EMPTY_RESPONSE', 'LichessEval cache miss', { status: 404 });
        }
        throw new EngineError('HTTP_ERROR', `LichessEval HTTP ${res.status}`, { status: res.status });
      }
      let json;
      try { json = await res.json(); } catch (_) { throw new EngineError('INVALID_RESPONSE', 'LichessEval invalid JSON'); }
      if (!json || !Array.isArray(json.pvs) || !json.pvs.length) {
        throw new EngineError('EMPTY_RESPONSE', 'LichessEval empty pvs');
      }
      const turn = fen.split(' ')[1];
      const moves = [];
      const seen = new Set();
      for (const pv of json.pvs) {
        if (!pv || typeof pv.moves !== 'string') continue;
        const firstUci = pv.moves.trim().split(/\s+/)[0];
        if (!isValidUciString(firstUci)) continue;
        const uci = firstUci.toLowerCase();
        if (seen.has(uci)) continue;
        seen.add(uci);
        let cp = 0;
        if (pv.mate !== null && pv.mate !== undefined && Number.isFinite(Number(pv.mate))) {
          const m = Number(pv.mate);
          cp = m > 0 ? 10000 - Math.abs(m) * 10 : -10000 + Math.abs(m) * 10;
        } else if (Number.isFinite(Number(pv.cp))) {
          cp = Number(pv.cp);
        }
        // Lichess cloud-eval is from White's perspective -> convert to side-to-move
        const pvTokens = pv.moves.trim().split(/\s+/).filter(isValidUciString).map(t => t.toLowerCase()).slice(0, 6);
        cp = Math.max(-10000, Math.min(10000, normalizeCpToSideToMove(cp, 'white', turn)));
        moves.push({ move: uci, cp, pv: pvTokens });
      }
      moves.sort((a, b) => b.cp - a.cp);
      if (!moves.length) throw new EngineError('INVALID_RESPONSE', 'LichessEval moves failed validation');
      return { source: this.name, depth: Number(json.depth) || 14, moves, perspective: 'stm' };
    }
  }

  // Zero-latency local fallback using chess.js (only used when all online APIs are cooling down/failing)
  class LocalFallbackEngine {
    constructor() {
      this.name = 'Local';
      this._core = null;
      this._val = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };
      this._pst = {
        p: [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,27,27,10,5,5, 0,0,0,22,22,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
        n: [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30, -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30, -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
        b: [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10, -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10, -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
        r: [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
        q: [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5, 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
        k: [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10, 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20]
      };
    }

    setChessCore(core) { this._core = core; }

    _evalBoard(inst) {
      const board = inst.board();
      let score = 0;
      for (let r = 0; r < 8; r++) {
        for (let f = 0; f < 8; f++) {
          const sq = board[r][f];
          if (!sq) continue;
          const base = this._val[sq.type] || 0;
          const pstIdx = sq.color === 'w' ? (r * 8 + f) : ((7 - r) * 8 + f);
          const pos = (this._pst[sq.type] && this._pst[sq.type][pstIdx]) || 0;
          score += sq.color === 'w' ? (base + pos) : -(base + pos);
        }
      }
      return inst.turn() === 'w' ? score : -score;
    }

    _orderMoves(moves) {
      return moves.slice().sort((a, b) => {
        const capA = a.captured ? ((this._val[a.captured] || 100) * 10 - (this._val[a.piece] || 100)) : 0;
        const capB = b.captured ? ((this._val[b.captured] || 100) * 10 - (this._val[b.piece] || 100)) : 0;
        const sa = capA + (a.promotion ? 800 : 0) + (a.san && a.san.includes('+') ? 120 : 0);
        const sb = capB + (b.promotion ? 800 : 0) + (b.san && b.san.includes('+') ? 120 : 0);
        return sb - sa;
      });
    }

    _negamax(inst, depth, alpha, beta, state) {
      state.nodes++;
      if (state.nodes >= state.maxNodes || Date.now() >= state.deadline) {
        state.aborted = true;
        return this._evalBoard(inst);
      }
      const isCheckmate = (typeof inst.isCheckmate === 'function' ? inst.isCheckmate() : (typeof inst.in_checkmate === 'function' ? inst.in_checkmate() : false));
      if (isCheckmate) return -9900 - depth * 10;
      const isDraw = (typeof inst.isDraw === 'function' ? inst.isDraw() : (typeof inst.in_draw === 'function' ? inst.in_draw() : false));
      if (isDraw) return 0;
      if (depth <= 0) return this._evalBoard(inst);

      const moves = this._orderMoves(inst.moves({ verbose: true }) || []);
      if (!moves.length) return 0;
      let best = -Infinity;
      for (let i = 0; i < moves.length; i++) {
        inst.move(moves[i]);
        const val = -this._negamax(inst, depth - 1, -beta, -alpha, state);
        inst.undo();
        if (val > best) best = val;
        if (val > alpha) alpha = val;
        if (alpha >= beta || state.aborted) break;
      }
      return best;
    }

    query(fen, options = {}) {
      if (!this._core || !this._core.isReady() || !fen) return null;
      const inst = this._core._createInstance(fen);
      if (!inst) return null;
      const legal = this._orderMoves(inst.moves({ verbose: true }) || []);
      if (!legal.length) return null;

      // Forced move shortcut: zero search overhead
      if (legal.length === 1) {
        const mv = legal[0];
        return {
          source: this.name,
          depth: 1,
          moves: [{ move: (mv.from + mv.to + (mv.promotion || '')).toLowerCase(), cp: Math.round(this._evalBoard(inst)) }],
          perspective: 'stm',
          isLocal: true
        };
      }

      // Strict non-blocking budget so local fallback never freezes UI
      const maxMs = Math.max(18, Math.min(80, Number(options.budgetMs) || 45));
      const state = { nodes: 0, maxNodes: 1600, deadline: Date.now() + maxMs, aborted: false };
      const depth = legal.length > 34 ? 0 : 1;
      const scored = [];
      for (let i = 0; i < legal.length; i++) {
        const mv = legal[i];
        inst.move(mv);
        const cp = state.aborted
          ? -this._evalBoard(inst)
          : -this._negamax(inst, depth, -30000, 30000, state);
        inst.undo();
        scored.push({ move: (mv.from + mv.to + (mv.promotion || '')).toLowerCase(), cp: Math.round(cp) });
      }
      scored.sort((a, b) => b.cp - a.cp);
      return { source: this.name, depth: state.aborted ? 1 : (depth + 1), moves: scored.slice(0, 5), perspective: 'stm', isLocal: true };
    }
  }

  function gmFetchJson(url, timeoutMs, signal) {
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          return reject(new DOMException('aborted', 'AbortError'));
        }
        let settled = false;
        let req = null;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          try { if (req && typeof req.abort === 'function') req.abort(); } catch (_) {}
          reject(new DOMException('aborted', 'AbortError'));
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          if (signal) signal.removeEventListener('abort', onAbort);
          fn(val);
        };

        try {
          req = GM_xmlhttpRequest({
            method: 'GET',
            url,
            timeout: timeoutMs,
            headers: { Accept: 'application/json' },
            onload: (res) => {
              if (res.status < 200 || res.status >= 300) {
                return finish(reject, new EngineError('HTTP_ERROR', `LocalStockfish HTTP ${res.status}`, { status: res.status }));
              }
              try {
                finish(resolve, JSON.parse(res.responseText));
              } catch (_) {
                finish(reject, new EngineError('INVALID_RESPONSE', 'LocalStockfish invalid JSON'));
              }
            },
            ontimeout: () => finish(reject, new EngineError('TIMEOUT', 'LocalStockfish timeout')),
            onerror: () => finish(reject, new EngineError('NETWORK', 'LocalStockfish offline')),
            onabort: () => finish(reject, new DOMException('aborted', 'AbortError'))
          });
        } catch (e) {
          finish(reject, new EngineError('NETWORK', e.message || 'GM_xmlhttpRequest error'));
        }
      });
    }
    return fetchWithTimeout(url, timeoutMs, signal).then(async (res) => {
      if (!res.ok) throw new EngineError('HTTP_ERROR', `LocalStockfish HTTP ${res.status}`, { status: res.status });
      try { return await res.json(); } catch (_) { throw new EngineError('INVALID_RESPONSE', 'LocalStockfish invalid JSON'); }
    });
  }

  class LocalStockfishAdapter {
    constructor(baseUrl = 'http://127.0.0.1:8787') {
      this.name = 'LocalStockfish';
      this.baseUrl = baseUrl;
    }
    async query(fen, signal, timeoutMs = 1500, options = {}) {
      const fastMode = Boolean(options && options.fastMode);
      const turbo = Boolean(options && options.turbo);
      const multipv = (options && Number.isFinite(Number(options.multiPv)))
        ? Math.max(1, Math.min(6, Math.round(Number(options.multiPv))))
        : (fastMode ? 4 : 6);
      const movetime = (options && Number.isFinite(Number(options.movetime)))
        ? Math.max(35, Math.min(2400, Math.round(Number(options.movetime))))
        : (turbo ? 45 : (fastMode ? 110 : 260));
      const depthParam = (options && Number.isFinite(Number(options.depth)))
        ? `&depth=${Math.max(6, Math.min(20, Math.round(Number(options.depth))))}`
        : '';
      const elo = (options && Number.isFinite(Number(options.elo))) ? Math.round(Number(options.elo)) : '';
      const url = `${this.baseUrl}/eval?fen=${encodeURIComponent(fen)}&multipv=${multipv}&movetime=${movetime}${depthParam}` + (elo ? `&elo=${elo}` : '');
      let json;
      try { json = await gmFetchJson(url, timeoutMs, signal); } catch (e) {
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        if (e instanceof EngineError) throw e;
        if (e && e.name === 'AbortError') throw new EngineError('TIMEOUT', 'LocalStockfish timeout');
        throw new EngineError('NETWORK', e.message || 'LocalStockfish offline');
      }
      if (!json || !Array.isArray(json.moves) || !json.moves.length) {
        throw new EngineError('EMPTY_RESPONSE', 'LocalStockfish empty moves');
      }
      const seen = new Set();
      const moves = [];
      for (let i = 0; i < json.moves.length; i++) {
        const m = json.moves[i];
        if (!m || !isValidUciString(m.move) || !Number.isFinite(Number(m.cp))) continue;
        const uci = m.move.toLowerCase();
        if (seen.has(uci)) continue;
        seen.add(uci);
        const pv = Array.isArray(m.pv) ? m.pv.filter(isValidUciString).slice(0, 6)
          : (typeof m.pv === 'string' ? m.pv.trim().split(/\s+/).filter(isValidUciString).slice(0, 6) : undefined);
        moves.push({ move: uci, cp: Math.max(-10000, Math.min(10000, Number(m.cp))), ...(pv && pv.length ? { pv } : {}) });
      }
      moves.sort((a, b) => b.cp - a.cp);
      if (!moves.length) throw new EngineError('INVALID_RESPONSE', 'LocalStockfish invalid moves');
      return { source: this.name, depth: Number(json.depth) || 10, moves, perspective: 'stm' };
    }
  }

  class EngineManager {
    constructor() {
      this._localSf = new LocalStockfishAdapter('http://127.0.0.1:8787');
      this._chessDb = new ChessDbAdapter();
      this._lichess = new LichessCloudEvalAdapter(3);
      this._stockfishOnline = new StockfishOnlineAdapter(12);
      this._local = new LocalFallbackEngine();
      this._adapters = [this._chessDb, this._lichess, this._stockfishOnline];
      this._cooldownUntil = new Map();
      this._failStreak = new Map();
      this.connectionState = 'idle';
      this.lastSource = 'ChessDB + Lichess + SF';
      this.lastDepth = 12;
      this.lastLatency = 0;
      this.lastError = null;
    }

    setChessCore(core) {
      this._local.setChessCore(core);
    }

    _isCoolingDown(name) {
      const until = this._cooldownUntil.get(name) || 0;
      return Date.now() < until;
    }

    _recordSuccess(name) {
      this._failStreak.set(name, 0);
      this._cooldownUntil.delete(name);
    }

    _recordFailure(name, err) {
      const streak = (this._failStreak.get(name) || 0) + 1;
      this._failStreak.set(name, streak);
      // Respect HTTP 429 rate limits with cooldown instead of hammering the API
      if (err && (err.code === 'RATE_LIMIT' || err.status === 429)) {
        const cd = err.retryAfterMs > 0 ? err.retryAfterMs : 18000;
        this._cooldownUntil.set(name, Date.now() + cd);
      } else if (err && err.status === 404) {
        // Cache miss on Lichess cloud-eval is normal; don't penalize heavily
        this._failStreak.set(name, 0);
      } else if (streak >= 2) {
        this._cooldownUntil.set(name, Date.now() + 6000);
      }
    }

    _tryLocalFallback(fen, t0, reason, budgetMs = 45) {
      const localRes = this._local.query(fen, { budgetMs });
      if (localRes && localRes.moves && localRes.moves.length) {
        this.connectionState = 'fallback';
        this.lastSource = 'Local (fallback)';
        this.lastDepth = localRes.depth || 2;
        this.lastLatency = Date.now() - t0;
        this.lastError = reason || null;
        return localRes;
      }
      return null;
    }

    async query(fen, signal, options = {}) {
      const t0 = Date.now();
      this.connectionState = 'connecting';
      this.lastError = null;

      const fastMode = Boolean(options && options.fastMode);
      const customTimeout = (options && Number.isFinite(Number(options.timeoutMs))) ? Math.round(Number(options.timeoutMs)) : null;

      // 0-delay priority: local Termux Stockfish API (http://127.0.0.1:8787)
      if (!this._isCoolingDown(this._localSf.name)) {
        try {
          const sfTimeout = customTimeout
            ? Math.max(450, Math.min(3500, customTimeout))
            : (fastMode ? 1400 : 2800);
          const sfRes = await this._localSf.query(fen, signal, sfTimeout, options);
          if (sfRes && sfRes.moves && sfRes.moves.length) {
            this._recordSuccess(this._localSf.name);
            this.connectionState = 'online';
            this.lastSource = sfRes.source;
            this.lastDepth = sfRes.depth || 10;
            this.lastLatency = Date.now() - t0;
            this.lastError = null;
            return sfRes;
          }
        } catch (err) {
          if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
          const streak = (this._failStreak.get(this._localSf.name) || 0) + 1;
          this._failStreak.set(this._localSf.name, streak);
          this.lastError = `LocalSF: ${(err && err.message) || 'offline'}`;
          // Progressive backoff (2s -> 4s -> 8s -> max 15s) to avoid repeated stalls when local server is down
          const backoffMs = Math.min(15000, 2000 * Math.pow(2, Math.min(3, streak - 1)));
          this._cooldownUntil.set(this._localSf.name, Date.now() + backoffMs);
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[VECTOR:LOCAL_SF]', this.lastError, `(retry in ${Math.round(backoffMs / 1000)}s)`);
          }
        }
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const fb = this._tryLocalFallback(fen, t0, 'Offline', fastMode ? 25 : 45);
        if (fb) return fb;
        this.connectionState = 'error';
        this.lastSource = 'Offline';
        this.lastError = 'Tidak ada koneksi internet';
        throw new EngineError('OFFLINE', this.lastError);
      }

      const scale = customTimeout ? Math.max(0.45, Math.min(1.4, customTimeout / 2000)) : 1;
      const timeouts = {
        ChessDB: Math.round((fastMode ? 1100 : 1700) * scale),
        LichessEval: Math.round((fastMode ? 1000 : 1600) * scale),
        StockfishOnline: Math.round((fastMode ? 1500 : 2400) * scale)
      };

      const activeAdapters = this._adapters.filter(a => !this._isCoolingDown(a.name));
      if (!activeAdapters.length) {
        const fb = this._tryLocalFallback(fen, t0, 'All APIs cooling down', fastMode ? 25 : 45);
        if (fb) return fb;
        this.connectionState = 'error';
        this.lastSource = 'Rate Limit';
        this.lastError = 'Semua API sedang cooldown';
        throw new EngineError('RATE_LIMIT', this.lastError);
      }

      const controllers = [];
      const listenerCleanups = [];
      let graceTimer = 0;
      const abortAll = () => {
        if (graceTimer) { window.clearTimeout(graceTimer); graceTimer = 0; }
        for (const cleanupFn of listenerCleanups) { try { cleanupFn(); } catch (_) {} }
        listenerCleanups.length = 0;
        for (const c of controllers) { try { c.abort(); } catch (_) {} }
      };

      const runTask = (adapter) => {
        const c = new AbortController();
        controllers.push(c);
        if (signal) {
          const onExternalAbort = () => { try { c.abort(); } catch (_) {} };
          if (signal.aborted) c.abort();
          else {
            signal.addEventListener('abort', onExternalAbort, { once: true });
            listenerCleanups.push(() => signal.removeEventListener('abort', onExternalAbort));
          }
        }
        return adapter.query(fen, c.signal, timeouts[adapter.name] || 1800, options)
          .then(res => {
            this._recordSuccess(adapter.name);
            return res;
          })
          .catch(err => {
            if (!(signal && signal.aborted) && err && err.name !== 'AbortError') {
              this._recordFailure(adapter.name, err);
            }
            throw err;
          });
      };

      const tasks = activeAdapters.map(runTask);
      tasks.forEach(p => p.catch(() => {}));

      try {
        let result = null;
        if (fastMode) {
          // Bullet / short clock: pure speed race across healthy APIs
          result = await Promise.any(tasks);
        } else {
          // Standard / rapid: first valid response wins, short grace for MultiPV variety
          const first = await Promise.any(tasks);
          if (first && first.moves && first.moves.length >= 3 && (first.depth || 0) >= 12) {
            result = first;
          } else {
            const graceMs = Math.min(280, Math.max(120, Math.round(240 * scale)));
            const grace = new Promise(resolve => {
              graceTimer = window.setTimeout(() => { graceTimer = 0; resolve(null); }, graceMs);
            });
            const multi = await Promise.race([
              Promise.allSettled(tasks).then(rs => {
                let best = first;
                for (const r of rs) {
                  if (r.status !== 'fulfilled' || !r.value || !r.value.moves || !r.value.moves.length) continue;
                  const cand = r.value;
                  const candScore = (cand.moves.length >= 2 ? 100 : 0) + Math.min(30, cand.depth || 0) + Math.min(10, cand.moves.length);
                  const bestScore = (best.moves.length >= 2 ? 100 : 0) + Math.min(30, best.depth || 0) + Math.min(10, best.moves.length);
                  if (candScore > bestScore) best = cand;
                }
                return best;
              }),
              grace
            ]);
            result = multi || first;
          }
        }
        if (!result || !result.moves || !result.moves.length) {
          throw new EngineError('API_FAILED', 'No valid moves from online engines');
        }
        this.connectionState = 'online';
        this.lastSource = result.source;
        this.lastDepth = result.depth || 12;
        this.lastLatency = Date.now() - t0;
        return result;
      } catch (e) {
        if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
        const fb = this._tryLocalFallback(fen, t0, e && e.message, fastMode ? 25 : 45);
        if (fb) return fb;
        this.connectionState = 'error';
        this.lastSource = 'API Error';
        this.lastError = (e && e.message) || 'API request failed';
        throw new EngineError('API_FAILED', this.lastError);
      } finally {
        abortAll();
      }
    }

    getStatusSummary() {
      const lat = this.lastLatency ? ` • ${this.lastLatency}ms` : '';
      return `${this.lastSource} • d${this.lastDepth}${lat}`;
    }

    getStateLabel() {
      return { idle: 'Siap', connecting: 'Sinkron…', online: 'Online', fallback: 'Fallback', error: 'Terputus' }[this.connectionState] || 'Online';
    }
  }

  // =========================================================================
  // 9. PositionContextAnalyzer, AdaptiveTimeManager & AnalysisManager
  //    Deterministic, context-aware decision quality, adaptive budgets & consistency
  // =========================================================================
  const PIECE_VALUES = Object.freeze({ p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 });
  const CENTER_SQUARES = new Set(['d4', 'e4', 'd5', 'e5']);
  const EXTENDED_CENTER = new Set(['c3', 'd3', 'e3', 'f3', 'c4', 'f4', 'c5', 'f5', 'c6', 'd6', 'e6', 'f6']);

  function winProb(cp) { return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1); }
  function formatCp(cp) {
    if (Math.abs(cp) > 5000) return cp > 0 ? '+M' : '-M';
    return (cp > 0 ? '+' : '') + (cp / 100).toFixed(1);
  }
  function sleepAbortable(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(new DOMException('aborted', 'AbortError'));
      const t = window.setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { window.clearTimeout(t); reject(new DOMException('aborted', 'AbortError')); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Explicit evaluation weights for each Decision Personality.
   * All personalities strictly preserve accuracy (never sacrifice > maxTieCp for style).
   */
  const PERSONA_PROFILES = Object.freeze({
    positional: Object.freeze({
      style: 'positional',
      maxTieCp: 28,
      weights: Object.freeze({
        kingSafety: 1.0, structure: 1.1, activity: 0.85, center: 0.65,
        safeExchange: 0.70, recapture: 0.65, tactical: 0.35, check: 0.25,
        kingPressure: 0.25, promotion: 0.85, development: 0.70
      })
    }),
    tactical: Object.freeze({
      style: 'tactical',
      maxTieCp: 32,
      weights: Object.freeze({
        kingSafety: 0.75, structure: 0.35, activity: 0.55, center: 0.35,
        safeExchange: 0.80, recapture: 0.65, tactical: 1.25, check: 0.65,
        kingPressure: 0.65, promotion: 1.05, development: 0.45
      })
    }),
    aggressive: Object.freeze({
      style: 'aggressive',
      maxTieCp: 30,
      weights: Object.freeze({
        kingSafety: 0.65, structure: 0.30, activity: 0.80, center: 0.60,
        safeExchange: 0.55, recapture: 0.55, tactical: 0.90, check: 0.85,
        kingPressure: 1.15, promotion: 0.90, development: 0.60
      })
    }),
    balanced: Object.freeze({
      style: 'balanced',
      maxTieCp: 25,
      weights: Object.freeze({
        kingSafety: 0.85, structure: 0.65, activity: 0.65, center: 0.45,
        safeExchange: 0.65, recapture: 0.65, tactical: 0.70, check: 0.45,
        kingPressure: 0.55, promotion: 0.90, development: 0.55
      })
    })
  });

  /**
   * Deterministic profile derived from Elo tier or explicit override (no random style flips).
   */
  function createPersona(elo, styleOverride = null) {
    const e = Number.isFinite(Number(elo)) ? Number(elo) : 1300;
    const t = Math.max(0, Math.min(1, (e - 400) / 2400));
    const validOverride = styleOverride && PERSONA_PROFILES[styleOverride] ? styleOverride : null;
    const style = validOverride || (e >= 2200 ? 'tactical' : (e >= 1600 ? 'positional' : (e >= 1200 ? 'balanced' : 'balanced')));
    const profile = PERSONA_PROFILES[style] || PERSONA_PROFILES.balanced;
    return {
      blunderRate: 0,
      inaccuracyRate: 0,
      style: profile.style,
      maxTieCp: profile.maxTieCp,
      weights: profile.weights,
      aggression: style === 'aggressive' ? 0.85 : (0.40 + t * 0.25),
      speed: 0.85 + t * 0.25,
      variety: 0,
      timeConsistency: 1.0
    };
  }

  function isTacticalMove(uci, map) {
    if (!uci || uci.length < 4 || !map) return false;
    const to = (uci.charCodeAt(3) - 49) * 8 + (uci.charCodeAt(2) - 97);
    return Boolean(map[to]) || uci.length >= 5;
  }

  /**
   * Kept for backward compatibility: deterministic highest-win selection.
   */
  function weightedPickByWin(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return null;
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      if ((c.win ?? winProb(c.cp || 0)) > (best.win ?? winProb(best.cp || 0))) best = c;
    }
    return best;
  }

  function computeComplexity(lines, map) {
    let c = Math.min(1, (lines ? lines.length : 0) / 20) * 0.25 + (Object.keys(map || {}).length / 32) * 0.15;
    if (lines && lines.length > 1) {
      const wins = lines.slice(0, 5).map(l => (typeof l.win === 'number' ? l.win : winProb(l.cp || 0)));
      c += Math.min(0.45, (Math.max(...wins) - Math.min(...wins)) / 12);
    }
    const tactics = (lines || []).filter(l => isTacticalMove(l.move, map)).length;
    return Math.min(1, c + Math.min(0.15, (tactics / Math.max(1, (lines || []).length)) * 0.4));
  }

  class PositionContextAnalyzer {
    constructor(chessCore) {
      this._core = chessCore || null;
    }

    _phaseFromPieceCount(pieceCount, hasQueens) {
      if (pieceCount >= 26) return 'opening';
      if (pieceCount <= 12 || (!hasQueens && pieceCount <= 16)) return 'endgame';
      return 'middlegame';
    }

    _classifyLevel(score, isForced, inCheck, hasMateThreat, evalGapCp) {
      if (isForced) return 'forced';
      if (hasMateThreat || inCheck || (score >= 0.68 && evalGapCp >= 160)) return 'critical';
      if (score >= 0.62) return 'complex';
      if (score >= 0.36) return 'moderate';
      return 'simple';
    }

    _classifyPositionType(level, tacticsSummary, capturesCount, checksCount, inCheck, hasMateThreat) {
      if (level === 'forced') return 'forced';
      if (level === 'critical' || inCheck || hasMateThreat) return 'critical';
      if (
        level === 'complex' ||
        (tacticsSummary && (tacticsSummary.pins > 0 || tacticsSummary.skewers > 0 || tacticsSummary.hangingPieces > 0)) ||
        checksCount >= 2 || capturesCount >= 4
      ) return 'tactical';
      return 'quiet';
    }

    _pieceColor(p) { return p ? (p === p.toUpperCase() ? 'w' : 'b') : null; }
    _pieceType(p) { return p ? p.toLowerCase() : null; }

    _detectPinsAndSkewers(map, turn) {
      const opp = turn === 'w' ? 'b' : 'w';
      const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
      let pins = 0;
      let skewers = 0;
      const pinnedSquares = new Set();

      for (const k of Object.keys(map || {})) {
        const sq = Number(k);
        const p = map[sq];
        if (!p || this._pieceColor(p) !== opp) continue;
        const pt = this._pieceType(p);
        if (pt !== 'r' && pt !== 'b' && pt !== 'q') continue;
        const sf = sq % 8;
        const sr = Math.floor(sq / 8);

        for (const [df, dr] of dirs) {
          const isDiag = df !== 0 && dr !== 0;
          if (pt === 'r' && isDiag) continue;
          if (pt === 'b' && !isDiag) continue;

          let f = sf + df, r = sr + dr;
          const linePieces = [];
          while (f >= 0 && f <= 7 && r >= 0 && r <= 7) {
            const idx = r * 8 + f;
            const tp = map[idx];
            if (tp) {
              linePieces.push({ sq: idx, piece: tp, color: this._pieceColor(tp), type: this._pieceType(tp) });
              if (linePieces.length === 2) break;
            }
            f += df; r += dr;
          }
          if (linePieces.length === 2 && linePieces[0].color === turn && linePieces[1].color === turn) {
            const v0 = PIECE_VALUES[linePieces[0].type] || 100;
            const v1 = PIECE_VALUES[linePieces[1].type] || 100;
            if (v1 > v0 && (linePieces[1].type === 'k' || linePieces[1].type === 'q' || linePieces[1].type === 'r')) {
              pins++;
              pinnedSquares.add(linePieces[0].sq);
            } else if (v0 > v1 && (linePieces[0].type === 'k' || linePieces[0].type === 'q' || linePieces[0].type === 'r')) {
              skewers++;
            }
          }
        }
      }
      return { pins, skewers, pinnedSquares };
    }

    _detectForkByMove(map, toSq, movedType, turn) {
      if (!movedType || toSq < 0) return 0;
      const opp = turn === 'w' ? 'b' : 'w';
      const tf = toSq % 8, tr = Math.floor(toSq / 8);
      const attacks = [];

      const pushIfOpp = (f, r) => {
        if (f < 0 || f > 7 || r < 0 || r > 7) return;
        const p = map[r * 8 + f];
        if (p && this._pieceColor(p) === opp) {
          const val = PIECE_VALUES[this._pieceType(p)] || 100;
          if (val >= (PIECE_VALUES[movedType] || 100) || this._pieceType(p) === 'k' || val >= 320) {
            attacks.push(val);
          }
        }
      };

      if (movedType === 'n') {
        for (const [df, dr] of [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]]) pushIfOpp(tf + df, tr + dr);
      } else if (movedType === 'p') {
        const dir = turn === 'w' ? 1 : -1;
        pushIfOpp(tf - 1, tr + dir);
        pushIfOpp(tf + 1, tr + dir);
      } else if (movedType === 'b' || movedType === 'r' || movedType === 'q') {
        const dirs = [];
        if (movedType !== 'b') dirs.push([1,0],[-1,0],[0,1],[0,-1]);
        if (movedType !== 'r') dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
        for (const [df, dr] of dirs) {
          let f = tf + df, r = tr + dr;
          while (f >= 0 && f <= 7 && r >= 0 && r <= 7) {
            const p = map[r * 8 + f];
            if (p) {
              if (this._pieceColor(p) === opp) pushIfOpp(f, r);
              break;
            }
            f += df; r += dr;
          }
        }
      }
      return attacks.length >= 2 ? attacks.length : 0;
    }

    _detectDiscoveredAttack(map, fromSq, toSq, turn) {
      const opp = turn === 'w' ? 'b' : 'w';
      const ff = fromSq % 8, fr = Math.floor(fromSq / 8);
      const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
      for (const [df, dr] of dirs) {
        const isDiag = df !== 0 && dr !== 0;
        // Look behind fromSq for a friendly slider
        let bf = ff - df, br = fr - dr;
        let slider = null;
        while (bf >= 0 && bf <= 7 && br >= 0 && br <= 7) {
          const p = map[br * 8 + bf];
          if (p) {
            if (this._pieceColor(p) === turn) {
              const pt = this._pieceType(p);
              if (pt === 'q' || (pt === 'r' && !isDiag) || (pt === 'b' && isDiag)) slider = p;
            }
            break;
          }
          bf -= df; br -= dr;
        }
        if (!slider) continue;
        // Look ahead of fromSq for high-value enemy target
        let af = ff + df, ar = fr + dr;
        while (af >= 0 && af <= 7 && ar >= 0 && ar <= 7) {
          const idx = ar * 8 + af;
          if (idx === toSq) break; // Still blocking the line
          const p = map[idx];
          if (p) {
            if (this._pieceColor(p) === opp) {
              const pt = this._pieceType(p);
              if (pt === 'k' || pt === 'q' || pt === 'r') return true;
            }
            break;
          }
          af += df; ar += dr;
        }
      }
      return false;
    }

    _detectPawnStructure(map, turn) {
      const myPawn = turn === 'w' ? 'P' : 'p';
      const oppPawn = turn === 'w' ? 'p' : 'P';
      const myFiles = Array(8).fill(0);
      const myRanksByFile = Array.from({ length: 8 }, () => []);
      const oppRanksByFile = Array.from({ length: 8 }, () => []);
      let centerPawns = 0;

      for (const k of Object.keys(map || {})) {
        const sq = Number(k);
        const p = map[sq];
        const f = sq % 8, r = Math.floor(sq / 8);
        if (p === myPawn) {
          myFiles[f]++;
          myRanksByFile[f].push(r);
          if ((f === 3 || f === 4) && (r >= 2 && r <= 5)) centerPawns++;
        } else if (p === oppPawn) {
          oppRanksByFile[f].push(r);
        }
      }

      let doubled = 0, isolated = 0, passed = 0;
      for (let f = 0; f < 8; f++) {
        if (myFiles[f] > 1) doubled += myFiles[f] - 1;
        if (myFiles[f] > 0) {
          const hasLeft = f > 0 && myFiles[f - 1] > 0;
          const hasRight = f < 7 && myFiles[f + 1] > 0;
          if (!hasLeft && !hasRight) isolated += myFiles[f];
          for (const r of myRanksByFile[f]) {
            let blocked = false;
            for (let df = -1; df <= 1; df++) {
              const nf = f + df;
              if (nf < 0 || nf > 7) continue;
              for (const or of oppRanksByFile[nf]) {
                if ((turn === 'w' && or > r) || (turn === 'b' && or < r)) { blocked = true; break; }
              }
              if (blocked) break;
            }
            if (!blocked) passed++;
          }
        }
      }
      return { doubled, isolated, passed, centerPawns };
    }

    _computeActivityAndPressure(map, turn, legalVerbose, oppKingSq) {
      let bishops = 0;
      let rookOpenFiles = 0;
      let rooksOnSeventh = 0;
      let kingZonePressure = 0;
      const myPawn = turn === 'w' ? 'P' : 'p';
      const myRook = turn === 'w' ? 'R' : 'r';
      const myBishop = turn === 'w' ? 'B' : 'b';
      const okf = oppKingSq >= 0 ? oppKingSq % 8 : -1;
      const okr = oppKingSq >= 0 ? Math.floor(oppKingSq / 8) : -1;

      const pawnFiles = new Set();
      for (const k of Object.keys(map || {})) {
        const sq = Number(k);
        if (map[sq] === myPawn) pawnFiles.add(sq % 8);
      }

      for (const k of Object.keys(map || {})) {
        const sq = Number(k);
        const p = map[sq];
        if (p === myBishop) bishops++;
        else if (p === myRook) {
          const f = sq % 8, r = Math.floor(sq / 8);
          if (!pawnFiles.has(f)) rookOpenFiles++;
          if ((turn === 'w' && r === 6) || (turn === 'b' && r === 1)) rooksOnSeventh++;
        }
      }

      if (okf >= 0 && Array.isArray(legalVerbose)) {
        for (const mv of legalVerbose) {
          const tf = mv.to.charCodeAt(0) - 97;
          const tr = mv.to.charCodeAt(1) - 49;
          if (Math.abs(tf - okf) <= 1 && Math.abs(tr - okr) <= 1) kingZonePressure++;
        }
      }

      return {
        bishopPair: bishops >= 2,
        rookOpenFiles,
        rooksOnSeventh,
        kingZonePressure,
        mobility: Array.isArray(legalVerbose) ? legalVerbose.length : 0
      };
    }

    evaluateFollowUp(fen, uci) {
      if (!this._core || !this._core.isReady() || !fen || !uci) return { safe: true, worstReplyCp: 0 };
      const inst = this._core._createInstance(fen);
      if (!inst) return { safe: true, worstReplyCp: 0 };
      try {
        const applied = inst.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined
        });
        if (!applied) return { safe: false, worstReplyCp: -1000 };
        const replies = inst.moves({ verbose: true }) || [];
        let worstSwing = 0;
        for (let i = 0; i < replies.length; i++) {
          const r = replies[i];
          if (r.san && r.san.includes('#')) return { safe: false, worstReplyCp: -9900 };
          if (r.captured) {
            const swing = (PIECE_VALUES[r.captured] || 100) - (PIECE_VALUES[r.piece] || 100);
            if (swing > worstSwing) worstSwing = swing;
          }
        }
        return { safe: worstSwing < 220, worstReplyCp: -worstSwing };
      } catch (_) {
        return { safe: true, worstReplyCp: 0 };
      }
    }

    _computeKingSafetyMetrics(map, turn) {
      const kingChar = turn === 'w' ? 'K' : 'k';
      const pawnChar = turn === 'w' ? 'P' : 'p';
      let kingSq = -1;
      for (const k of Object.keys(map || {})) {
        if (map[k] === kingChar) { kingSq = Number(k); break; }
      }
      if (kingSq < 0) return { kingSq: -1, shieldPawns: 0, kingExposed: false, castled: false };
      const kf = kingSq % 8;
      const kr = Math.floor(kingSq / 8);
      const castled = (turn === 'w' && kr === 0 && (kf <= 2 || kf >= 6)) ||
                      (turn === 'b' && kr === 7 && (kf <= 2 || kf >= 6));
      const dir = turn === 'w' ? 1 : -1;
      let shieldPawns = 0;
      for (let df = -1; df <= 1; df++) {
        const nf = kf + df;
        const nr = kr + dir;
        if (nf >= 0 && nf <= 7 && nr >= 0 && nr <= 7) {
          if (map[nr * 8 + nf] === pawnChar) shieldPawns++;
        }
      }
      const kingExposed = !castled && (turn === 'w' ? kr >= 1 && kr <= 4 : kr <= 6 && kr >= 3);
      return { kingSq, shieldPawns, kingExposed, castled };
    }

    analyzePosition(fen, map, lastMove = null, engineLines = null) {
      const pieceKeys = Object.keys(map || {});
      const pieceCount = pieceKeys.length;
      const hasQueens = pieceKeys.some(k => map[k] === 'Q' || map[k] === 'q');
      const phase = this._phaseFromPieceCount(pieceCount, hasQueens);
      const turn = (typeof fen === 'string' && fen.split(' ')[1] === 'b') ? 'b' : 'w';
      const lastTargetSq = (lastMove && typeof lastMove.uci === 'string' && lastMove.uci.length >= 4)
        ? lastMove.uci.slice(2, 4).toLowerCase()
        : null;

      let legalVerbose = [];
      let status = { inCheck: false, checkmate: false, stalemate: false, draw: false, gameOver: false };
      if (this._core && this._core.isReady() && fen) {
        status = this._core.getGameStatus(fen) || status;
        legalVerbose = this._core.getLegalMovesVerbose(fen) || [];
      }

      const legalCount = legalVerbose.length;
      const isForced = legalCount === 1;
      const isNarrow = legalCount > 0 && legalCount <= 3;

      let capturesCount = 0;
      let favorableCaptures = 0;
      let checksCount = 0;
      let promotionsCount = 0;
      const recaptureMoves = new Set();
      const verboseByUci = new Map();

      for (let i = 0; i < legalVerbose.length; i++) {
        const mv = legalVerbose[i];
        const uci = (mv.from + mv.to + (mv.promotion || '')).toLowerCase();
        verboseByUci.set(uci, mv);
        if (mv.captured) {
          capturesCount++;
          const gain = (PIECE_VALUES[mv.captured] || 100) - (PIECE_VALUES[mv.piece] || 100);
          if (gain >= 0) favorableCaptures++;
        }
        if (mv.promotion) promotionsCount++;
        if (mv.san && (mv.san.includes('+') || mv.san.includes('#'))) checksCount++;
        if (lastTargetSq && mv.to === lastTargetSq && mv.captured) recaptureMoves.add(uci);
      }

      const kingSafety = this._computeKingSafetyMetrics(map, turn);
      const oppKingSafety = this._computeKingSafetyMetrics(map, turn === 'w' ? 'b' : 'w');

      let score = 0;
      if (!isForced) {
        const branching = legalCount ? Math.min(1, legalCount / 36) : Math.min(1, pieceCount / 32);
        score += branching * 0.24;
        if (status.inCheck) score += 0.25;
        if (kingSafety.kingExposed) score += 0.12;
        if (oppKingSafety.kingExposed && hasQueens) score += 0.08;
        score += Math.min(0.22, (capturesCount / Math.max(1, legalCount || 16)) * 0.80);
        score += Math.min(0.14, (checksCount / Math.max(1, legalCount || 16)) * 0.65);
        if (promotionsCount > 0) score += 0.14;
        if (favorableCaptures > 0) score += 0.08;
        if (phase === 'middlegame') score += 0.08;
        if (phase === 'endgame' && pieceCount <= 8) score += 0.08;
      }

      let hasMateThreat = false;
      let evalGapCp = 0;
      let topCp = 0;
      let isSharpEval = false;
      if (Array.isArray(engineLines) && engineLines.length > 0) {
        topCp = Number(engineLines[0].cp) || 0;
        hasMateThreat = Math.abs(topCp) >= 9000;
        if (engineLines.length >= 2) {
          evalGapCp = Math.max(0, topCp - (Number(engineLines[1].cp) || 0));
          const spread = Math.max(0, topCp - (Number(engineLines[Math.min(4, engineLines.length - 1)].cp) || 0));
          if (evalGapCp >= 160) { score += 0.16; isSharpEval = true; }
          else if (spread <= 55 && engineLines.length >= 3) score += 0.08;
        }
      }

      const pinSkewer = this._detectPinsAndSkewers(map, turn);
      const pawnStructure = this._detectPawnStructure(map, turn);
      const activity = this._computeActivityAndPressure(map, turn, legalVerbose, oppKingSafety.kingSq);
      const tactics = {
        pins: pinSkewer.pins,
        skewers: pinSkewer.skewers,
        pinnedSquares: pinSkewer.pinnedSquares,
        hangingPieces: favorableCaptures
      };
      if (pinSkewer.pins > 0 || pinSkewer.skewers > 0) score += 0.08;

      score = isForced ? 0 : Math.max(0, Math.min(1, score));
      const level = this._classifyLevel(score, isForced, status.inCheck, hasMateThreat, evalGapCp);
      const positionType = this._classifyPositionType(level, tactics, capturesCount, checksCount, status.inCheck, hasMateThreat);

      return {
        phase,
        turn,
        pieceCount,
        hasQueens,
        legalCount,
        isForced,
        isNarrow,
        inCheck: Boolean(status.inCheck),
        kingSafety,
        oppKingSafety,
        tactics,
        pawnStructure,
        activity,
        capturesCount,
        favorableCaptures,
        checksCount,
        promotionsCount,
        hasMateThreat,
        isSharpEval,
        evalGapCp,
        topCp,
        hasRecapture: recaptureMoves.size > 0,
        recaptureMoves,
        verboseByUci,
        lastTargetSq,
        complexityScore: score,
        level,
        positionType
      };
    }

    enrichCandidates(lines, context, map) {
      if (!Array.isArray(lines) || !lines.length) return [];
      const bestWin = typeof lines[0].win === 'number' ? lines[0].win : winProb(lines[0].cp || 0);
      const bestCp = Number(lines[0].cp) || 0;
      return lines.map((l, i) => {
        const uci = (l.move || '').toLowerCase();
        const win = typeof l.win === 'number' ? l.win : winProb(l.cp || 0);
        const mv = context && context.verboseByUci ? context.verboseByUci.get(uci) : null;
        const fromSq = uci.slice(0, 2);
        const toSq = uci.slice(2, 4);
        const isCapture = mv ? Boolean(mv.captured) : isTacticalMove(uci, map);
        const isRecapture = Boolean(context && context.recaptureMoves && context.recaptureMoves.has(uci));
        const isCheck = mv ? Boolean(mv.san && (mv.san.includes('+') || mv.san.includes('#'))) : false;
        const isPromotion = mv ? Boolean(mv.promotion) : uci.length >= 5;
        const isCastling = mv ? Boolean(mv.flags && (mv.flags.includes('k') || mv.flags.includes('q'))) : false;
        const isDeveloping = Boolean(
          context && context.phase === 'opening' && mv &&
          (mv.piece === 'n' || mv.piece === 'b') &&
          ((mv.color === 'w' && fromSq[1] === '1') || (mv.color === 'b' && fromSq[1] === '8'))
        );
        const isCenterControl = CENTER_SQUARES.has(toSq) || (context && context.phase === 'opening' && EXTENDED_CENTER.has(toSq));
        const isKingWalkEarly = Boolean(
          context && context.phase === 'opening' && mv && mv.piece === 'k' && !isCastling && !context.inCheck
        );
        const captureGain = (mv && mv.captured)
          ? ((PIECE_VALUES[mv.captured] || 100) - (PIECE_VALUES[mv.piece] || 100))
          : 0;
        const isSafeExchange = isCapture && captureGain >= 0;

        const fromIdx = (fromSq.charCodeAt(1) - 49) * 8 + (fromSq.charCodeAt(0) - 97);
        const toIdx = (toSq.charCodeAt(1) - 49) * 8 + (toSq.charCodeAt(0) - 97);
        const forkTargets = mv ? this._detectForkByMove(map, toIdx, mv.piece, mv.color) : 0;
        const isDiscovered = mv ? this._detectDiscoveredAttack(map, fromIdx, toIdx, mv.color) : false;
        const okSq = context && context.oppKingSafety ? context.oppKingSafety.kingSq : -1;
        const isKingPressure = Boolean(
          okSq >= 0 &&
          Math.abs((toIdx % 8) - (okSq % 8)) <= 2 &&
          Math.abs(Math.floor(toIdx / 8) - Math.floor(okSq / 8)) <= 2
        );

        return {
          line: { ...l, win },
          uci,
          idx: i,
          win,
          drop: Math.max(0, bestWin - win),
          cpLoss: Math.max(0, bestCp - (Number(l.cp) || 0)),
          tactical: isCapture || isCheck || isPromotion || forkTargets >= 2 || isDiscovered,
          isCapture,
          isSafeExchange,
          isRecapture,
          isCheck,
          isPromotion,
          isDeveloping,
          isCastling,
          isCenterControl,
          isKingWalkEarly,
          isFork: forkTargets >= 2,
          forkTargets,
          isDiscovered,
          isKingPressure,
          captureGain,
          san: mv ? mv.san : uci
        };
      });
    }
  }

  class AdaptiveTimeManager {
    constructor() {
      this._initialDurationSec = null;
      this._incrementSec = 0;
      this._lastMyClockSec = null;
      this._mode = 'blitz_180';
    }

    reset() {
      this._initialDurationSec = null;
      this._incrementSec = 0;
      this._lastMyClockSec = null;
      this._mode = 'blitz_180';
    }

    _modeFromEffectiveDuration(sec) {
      if (sec <= 38) return 'bullet_30';
      if (sec <= 95) return 'bullet_60';
      if (sec <= 240) return 'blitz_180';
      if (sec <= 420) return 'blitz_300';
      return 'rapid_600';
    }

    setIncrementHint(incSec) {
      if (Number.isFinite(incSec) && incSec >= 0 && incSec <= 180) {
        this._incrementSec = Math.round(incSec);
        if (this._initialDurationSec !== null) {
          this._mode = this._modeFromEffectiveDuration(this._initialDurationSec + this._incrementSec * 15);
        }
      }
    }

    observeClock(myClockSec, oppClockSec = null, domIncrementHint = null) {
      if (domIncrementHint !== null) this.setIncrementHint(domIncrementHint);

      // Infer increment when our clock jumps upward cleanly between moves
      if (Number.isFinite(myClockSec) && Number.isFinite(this._lastMyClockSec)) {
        const jump = myClockSec - this._lastMyClockSec;
        if (jump >= 0.8 && jump <= 60 && this._incrementSec === 0) {
          const rounded = Math.round(jump);
          if (rounded >= 1 && rounded <= 30) this._incrementSec = rounded;
        }
      }
      if (Number.isFinite(myClockSec) && myClockSec >= 0) {
        this._lastMyClockSec = myClockSec;
      }

      const candidates = [];
      if (Number.isFinite(myClockSec) && myClockSec > 0) candidates.push(myClockSec);
      if (Number.isFinite(oppClockSec) && oppClockSec > 0) candidates.push(oppClockSec);
      if (!candidates.length) return this._mode;
      const peak = Math.max(...candidates);
      if (this._initialDurationSec === null || peak > this._initialDurationSec * 1.15) {
        this._initialDurationSec = peak;
        const effective = peak + this._incrementSec * 15;
        this._mode = this._modeFromEffectiveDuration(effective);
      }
      return this._mode;
    }

    getMode() { return this._mode; }
    getIncrement() { return this._incrementSec; }
    getInitialDuration() { return this._initialDurationSec; }

    getEngineBudget(clockSeconds, context, cfg = {}) {
      const hasClock = clockSeconds !== null && Number.isFinite(clockSeconds);
      if (hasClock && (this._initialDurationSec === null || clockSeconds > this._initialDurationSec * 1.15)) {
        this.observeClock(clockSeconds);
      }
      const inc = this._incrementSec || 0;
      const effectiveClock = hasClock ? (clockSeconds + inc * 12) : null;
      const mode = hasClock ? (effectiveClock <= 24 ? 'bullet_30' : this._mode) : this._mode;
      const level = (context && context.level) || 'moderate';
      const isForced = Boolean(context && context.isForced);
      const turbo = Boolean(cfg && cfg.humanTiming === false);

      const presets = {
        bullet_30: { movetime: 55,  depth: 8,  multiPv: 3, timeoutMs: 750,  fastMode: true },
        bullet_60: { movetime: 95,  depth: 10, multiPv: 4, timeoutMs: 1100, fastMode: true },
        blitz_180: { movetime: 190, depth: 12, multiPv: 5, timeoutMs: 1700, fastMode: false },
        blitz_300: { movetime: 290, depth: 13, multiPv: 5, timeoutMs: 2200, fastMode: false },
        rapid_600: { movetime: 480, depth: 15, multiPv: 6, timeoutMs: 2800, fastMode: false }
      };
      const p = { ...(presets[mode] || presets.blitz_180) };

      if (isForced) {
        return { mode, incrementSec: inc, movetime: 35, depth: 6, multiPv: 1, timeoutMs: 500, fastMode: true, turbo: true };
      }

      // Scale search effort strictly by position complexity (never waste time on simple positions)
      if (level === 'simple') {
        p.movetime = Math.max(45, Math.round(p.movetime * 0.68));
        p.depth = Math.max(8, p.depth - 2);
        p.multiPv = Math.max(3, p.multiPv - 1);
      } else if (level === 'complex') {
        p.movetime = Math.round(p.movetime * 1.25);
        p.depth = Math.min(18, p.depth + 1);
        p.multiPv = Math.min(6, p.multiPv + 1);
      } else if (level === 'critical') {
        p.movetime = Math.round(p.movetime * 1.40);
        p.depth = Math.min(18, p.depth + 2);
        p.multiPv = Math.min(6, p.multiPv + 1);
      }

      // Include increment comfort when time is low but increment provides breathing room
      if (hasClock && inc > 0 && clockSeconds > 5 && clockSeconds <= 35) {
        p.movetime = Math.min(160, p.movetime + inc * 15);
      }

      // Hard responsiveness caps when clock is running low
      if (hasClock) {
        if (clockSeconds <= 5) {
          p.movetime = 35; p.depth = 6; p.multiPv = 2; p.timeoutMs = 450; p.fastMode = true;
        } else if (clockSeconds <= 15) {
          p.movetime = Math.min(p.movetime, inc >= 2 ? 85 : 55);
          p.depth = Math.min(p.depth, inc >= 2 ? 9 : 8);
          p.multiPv = Math.min(p.multiPv, 3);
          p.timeoutMs = Math.min(p.timeoutMs, 650);
          p.fastMode = true;
        } else if (clockSeconds <= 35 && inc < 2) {
          p.movetime = Math.min(p.movetime, 95);
          p.timeoutMs = Math.min(p.timeoutMs, 950);
          p.fastMode = true;
        } else if (clockSeconds <= 60 && inc < 2) {
          p.fastMode = true;
          p.timeoutMs = Math.min(p.timeoutMs, 1300);
        }
      }

      if (turbo) {
        p.movetime = Math.max(35, Math.round(p.movetime * 0.55));
        p.fastMode = true;
        p.turbo = true;
      }

      return { mode, incrementSec: inc, ...p };
    }

    /**
     * Functional, deterministic analysis pacing budget (no random delays,
     * no artificial slowdown/speedup to mimic humans).
     */
    computeThinkDelay(context, map, persona, recentTimes, clockSeconds = null) {
      const level = (context && context.level) || 'moderate';
      const complexity = (context && typeof context.complexityScore === 'number')
        ? context.complexityScore
        : 0.4;
      const pCount = (context && context.pieceCount) || Object.keys(map || {}).length;
      const hasClock = clockSeconds !== null && Number.isFinite(clockSeconds);
      if (hasClock) this.observeClock(clockSeconds);
      const inc = this._incrementSec || 0;

      // Forced moves and critically low time return immediately for responsiveness
      if (context && context.isForced) return 0;
      if (hasClock && (clockSeconds <= 5 || (clockSeconds <= 10 && inc < 2))) return 0;

      // Modest functional pacing proportional to complexity & remaining time budget
      const baseMsByLevel = {
        forced: 0,
        simple: 90,
        moderate: 180,
        complex: 300,
        critical: 380
      };
      let target = baseMsByLevel[level] !== undefined ? baseMsByLevel[level] : 180;
      target = Math.round(target * (0.85 + complexity * 0.3));

      if (hasClock) {
        const estRemainingMoves = Math.max(12, Math.round(pCount * 0.9));
        const usablePerMoveMs = ((clockSeconds * 1000) / estRemainingMoves) * 0.25 + (inc * 250);
        target = Math.min(target, Math.max(0, Math.round(usablePerMoveMs)));
        if (clockSeconds <= 20) target = Math.min(target, 60);
        else if (clockSeconds <= 45) target = Math.min(target, 160);
      }

      return Math.max(0, Math.min(600, target));
    }
  }

  function computeThinkTime(complexity, map, persona, recentTimes, clockSeconds = null) {
    const tm = new AdaptiveTimeManager();
    if (clockSeconds !== null && Number.isFinite(clockSeconds)) tm.observeClock(clockSeconds);
    const level = complexity >= 0.72 ? 'complex' : (complexity >= 0.42 ? 'moderate' : 'simple');
    const context = {
      complexityScore: Math.max(0, Math.min(1, Number(complexity) || 0.35)),
      level,
      pieceCount: Object.keys(map || {}).length,
      legalCount: 20,
      phase: Object.keys(map || {}).length >= 26 ? 'opening' : (Object.keys(map || {}).length <= 12 ? 'endgame' : 'middlegame'),
      isForced: false,
      hasRecapture: false,
      evalGapCp: 0
    };
    return tm.computeThinkDelay(context, map, persona, recentTimes, clockSeconds);
  }

  class AnalysisManager {
    constructor(chessCore, engineManager, settingsManager, cleanupManager, errorHandler) {
      this._core = chessCore;
      this._engine = engineManager;
      this._settings = settingsManager;
      this._cleanup = cleanupManager;
      this._errors = errorHandler;
      this._contextAnalyzer = new PositionContextAnalyzer(chessCore);
      this._timeManager = new AdaptiveTimeManager();
      this._cache = new Map();
      this._cacheMax = 100;
      this._decisionMemory = new Map(); // fen -> stabilized decision for hysteresis/consistency
      this._decisionMax = 60;
      this._token = 0;
      this._activeController = null;
      this._inFlight = false;
      this._inFlightFen = null;
      this._persona = createPersona(settingsManager.get().elo, settingsManager.get().personality !== 'AUTO' ? settingsManager.get().personality : null);
      this._recentTimes = [];
      this._retryCount = 0;
      this._retryFen = null;
      this._nextRetryAt = 0;
      this._lastEngineLines = [];
      this._lastContext = null;
    }

    getPersona() { return this._persona; }
    getLastEngineLines() { return this._lastEngineLines; }
    getLastContext() { return this._lastContext; }
    getTimeMode() { return this._timeManager.getMode(); }
    getIncrement() { return this._timeManager.getIncrement(); }
    isAnalyzing() { return this._inFlight; }
    getInFlightFen() { return this._inFlightFen; }

    observeClocks(myClockSec, oppClockSec, domIncrementHint = null) {
      return this._timeManager.observeClock(myClockSec, oppClockSec, domIncrementHint);
    }

    cancelActive() {
      this._token++;
      this._inFlight = false;
      this._inFlightFen = null;
      if (this._activeController) {
        try { this._activeController.abort(); } catch (_) {}
        this._cleanup.releaseAbortController(this._activeController);
        this._activeController = null;
      }
    }

    resetCache() {
      this._cache.clear();
      this._decisionMemory.clear();
      this._timeManager.reset();
      this._recentTimes = [];
      this._lastEngineLines = [];
      this._lastContext = null;
      this._retryCount = 0;
      this._retryFen = null;
      this._nextRetryAt = 0;
      this.cancelActive();
    }

    updatePersona(elo, styleOverride = null) {
      const cfgStyle = styleOverride !== null ? styleOverride : (this._settings.get().personality !== 'AUTO' ? this._settings.get().personality : null);
      this._persona = createPersona(elo, cfgStyle);
      this._decisionMemory.clear();
    }

    setPersonality(style) {
      const valid = ['AUTO', 'positional', 'tactical', 'aggressive', 'balanced'];
      if (!valid.includes(style)) return false;
      this._settings.update({ personality: style });
      this.updatePersona(this._settings.get().elo, style === 'AUTO' ? null : style);
      return true;
    }

    canRetry(fen) { return this._retryFen !== fen || Date.now() >= this._nextRetryAt; }

    _scheduleRetry(fen) {
      this._retryCount++;
      this._retryFen = fen;
      const delay = Math.min(1200, 250 * Math.pow(1.45, Math.min(4, this._retryCount - 1)));
      this._nextRetryAt = Date.now() + delay;
      return delay;
    }

    _cacheGet(fen) {
      if (!this._cache.has(fen)) return null;
      const entry = this._cache.get(fen);
      this._cache.delete(fen);
      this._cache.set(fen, entry);
      return entry;
    }

    _cacheSet(fen, entry) {
      if (this._cache.has(fen)) this._cache.delete(fen);
      else if (this._cache.size >= this._cacheMax) {
        this._cache.delete(this._cache.keys().next().value);
      }
      this._cache.set(fen, entry);
    }

    _rememberDecision(fen, uci, ordered, depth, cp, source) {
      if (this._decisionMemory.has(fen)) this._decisionMemory.delete(fen);
      else if (this._decisionMemory.size >= this._decisionMax) {
        this._decisionMemory.delete(this._decisionMemory.keys().next().value);
      }
      this._decisionMemory.set(fen, { uci, ordered, depth, cp, source, ts: Date.now() });
    }

    /**
     * Deterministic move selection based on evaluation, king safety, threats,
     * piece exchanges, phase principles, and cross-provider consistency.
     */
    _pickMove(lines, map, context = null, fen = null, sourceDepth = 0, sourceName = '') {
      if (!Array.isArray(lines) || !lines.length) return null;
      const cloned = lines.map(l => ({ ...l, win: typeof l.win === 'number' ? l.win : winProb(l.cp || 0) }));
      if (cloned.length === 1) return cloned[0];

      const ctx = context || this._contextAnalyzer.analyzePosition(fen, map, null, cloned);
      const enriched = this._contextAnalyzer.enrichCandidates(cloned, ctx, map);
      const best = enriched[0];
      const persona = this._persona || createPersona(this._settings.get().elo);
      const w = persona.weights || PERSONA_PROFILES.balanced.weights;
      const maxTieCp = Number.isFinite(persona.maxTieCp) ? persona.maxTieCp : 28;

      // 1) Forced single legal move
      if (ctx.isForced) return best.line;

      // 2) Mate threats: always take the fastest/strongest legal forcing line
      if (best.line.cp >= 9000) return best.line;

      // 3) Decision consistency (hysteresis across providers & re-evaluations):
      //    Keep previously stabilized move unless new search is meaningfully deeper
      //    OR the evaluation gap clearly justifies switching.
      if (fen && this._decisionMemory.has(fen)) {
        const prev = this._decisionMemory.get(fen);
        const match = enriched.find(c => c.uci === prev.uci);
        if (match) {
          const depthImproved = sourceDepth >= (prev.depth || 0) + 3;
          const cpDiff = (Number(best.line.cp) || 0) - (Number(match.line.cp) || 0);
          const sameTierSwitchThreshold = prev.source && sourceName && prev.source !== sourceName ? 38 : 28;
          if (!depthImproved && cpDiff < sameTierSwitchThreshold && match.drop <= 2.2) {
            return match.line;
          }
        }
      }

      // 4) In check or critical danger: pick highest-evaluated safe legal move strictly
      if (ctx.inCheck || ctx.hasMateThreat || ctx.positionType === 'critical' || best.line.cp <= -300) {
        return best.line;
      }

      // 5) Clear best move: follow best evaluation without sacrificing accuracy for style
      if (enriched[1] && enriched[1].cpLoss > maxTieCp) {
        return best.line;
      }

      // 6) Near-equal candidates (within <= maxTieCp): apply deterministic personality weights
      //    over king safety, tactics (fork/discovered/check), structure, activity & safe exchanges.
      const tieBand = enriched.filter(c => c.cpLoss <= maxTieCp && c.drop <= 2.5);
      if (tieBand.length <= 1) return best.line;

      let chosen = tieBand[0];
      let bestScore = -Infinity;
      const isShallow = sourceDepth > 0 && sourceDepth <= 6;

      for (let i = 0; i < tieBand.length; i++) {
        const c = tieBand[i];
        let bonus = 0;
        if (c.isCastling && ctx.kingSafety && !ctx.kingSafety.castled) bonus += 0.90 * w.kingSafety;
        if (c.isKingWalkEarly) bonus -= 0.70 * w.kingSafety;
        if (c.isRecapture && c.cpLoss <= 25) bonus += 0.60 * w.recapture;
        if (c.isSafeExchange && c.captureGain > 0) bonus += 0.55 * w.safeExchange;
        if (c.isFork) bonus += 0.65 * w.tactical;
        if (c.isDiscovered) bonus += 0.60 * w.tactical;
        if (c.isCheck && c.cpLoss <= 25) bonus += 0.35 * w.check;
        if (c.isKingPressure) bonus += 0.35 * w.kingPressure;
        if (c.isPromotion) bonus += 0.80 * w.promotion;
        if (c.isDeveloping) bonus += 0.50 * w.development;
        if (c.isCenterControl) bonus += 0.30 * w.center;
        if (ctx.pawnStructure && ctx.pawnStructure.passed > 0 && c.isPromotion) bonus += 0.25 * w.structure;

        // Multi-step safety check only when engine search is shallow
        if (isShallow && fen) {
          const fu = this._contextAnalyzer.evaluateFollowUp(fen, c.uci);
          if (!fu.safe) bonus -= 2.0;
        }

        const rankPenalty = c.idx * 0.08;
        const evalPenalty = c.cpLoss * 0.015;
        const composite = c.win + bonus - rankPenalty - evalPenalty;
        if (composite > bestScore) {
          bestScore = composite;
          chosen = c;
        }
      }
      return chosen.line;
    }

    async analyze(fen, map, onStatus, clockSeconds = null, lastMove = null) {
      if (!this._core.isReady()) return { ok: false, reason: 'CHESSJS_NOT_READY', moves: [] };
      const check = this._core.validateFen(fen);
      if (!check.valid) return { ok: false, reason: 'INVALID_FEN', error: check.error, moves: [] };
      const status = this._core.getGameStatus(fen);
      if (status.gameOver) { this.cancelActive(); return { ok: true, gameOver: true, status, moves: [] }; }

      // Prevent duplicate concurrent analysis on the exact same FEN
      if (this._inFlight && this._inFlightFen === fen) {
        return { ok: false, stale: true, duplicate: true, moves: [] };
      }

      this.cancelActive();
      const myToken = this._token;
      const controller = this._cleanup.createAbortController();
      this._activeController = controller;
      this._inFlight = true;
      this._inFlightFen = fen;
      const cfg = this._settings.get();
      const t0 = Date.now();

      try {
        const preCtx = this._contextAnalyzer.analyzePosition(fen, map, lastMove, null);
        this._lastContext = preCtx;
        const budget = this._timeManager.getEngineBudget(clockSeconds, preCtx, cfg);

        let rawMoves = null;
        let sourceDepth = 0;
        let sourceName = '';

        // 1) Forced single legal move: instant legal response without burning API/time
        if (preCtx.isForced) {
          const only = this._core.getLegalMovesVerbose(fen)[0];
          if (only) {
            const uci = (only.from + only.to + (only.promotion || '')).toLowerCase();
            rawMoves = [{ move: uci, cp: 0 }];
            sourceDepth = 1;
            sourceName = 'Forced';
            this._engine.connectionState = 'online';
            this._engine.lastSource = 'Forced (1 legal)';
            this._engine.lastDepth = 1;
            this._engine.lastLatency = 0;
          }
        }

        // 2) Check LRU cache (re-validated against current FEN legality)
        if (!rawMoves) {
          const cached = this._cacheGet(fen);
          if (cached) {
            const stillValid = this._core.filterLegalMoves(fen, cached.moves);
            if (stillValid.length) {
              this._engine.connectionState = 'online';
              this._engine.lastSource = cached.source + ' (cache)';
              this._engine.lastDepth = cached.depth;
              this._engine.lastLatency = 0;
              rawMoves = stillValid;
              sourceDepth = cached.depth || 10;
              sourceName = cached.source;
            } else this._cache.delete(fen);
          }
        }

        // 3) Query EngineManager with adaptive MultiPV/depth/movetime/timeout
        if (!rawMoves) {
          if (onStatus) {
            const msg = budget.fastMode ? 'Analisis cepat…' : (preCtx.level === 'critical' ? 'Evaluasi kritis…' : 'Menganalisis…');
            onStatus(msg);
          }
          const res = await this._engine.query(fen, controller.signal, {
            fastMode: budget.fastMode,
            turbo: budget.turbo || !cfg.humanTiming,
            multiPv: budget.multiPv,
            movetime: budget.movetime,
            depth: budget.depth,
            timeoutMs: budget.timeoutMs,
            elo: cfg.elo
          });
          if (myToken !== this._token || this._cleanup.stopped) return { ok: false, stale: true, moves: [] };
          const legal = this._core.filterLegalMoves(fen, res.moves);
          if (!legal.length) {
            this._errors.capture('ILLEGAL_ENGINE_MOVES', 'All engine moves rejected by chess.js', { fen, raw: res.moves });
            return { ok: false, reason: 'NO_LEGAL_MOVES', retryMs: this._scheduleRetry(fen), moves: [] };
          }
          rawMoves = legal;
          sourceDepth = res.depth || budget.depth;
          sourceName = res.source;
          if (!res.isLocal) {
            this._cacheSet(fen, { moves: legal, source: res.source, depth: sourceDepth, ts: Date.now() });
          }
        }

        // Re-evaluate context with real engine evaluations
        const postCtx = this._contextAnalyzer.analyzePosition(fen, map, lastMove, rawMoves);
        this._lastContext = postCtx;

        this._lastEngineLines = rawMoves.map(m => ({ ...m }));
        this._retryCount = 0;
        this._retryFen = null;
        this._nextRetryAt = 0;

        const picked = this._pickMove(rawMoves.map(m => ({ ...m })), map, postCtx, fen, sourceDepth, sourceName);
        const ordered = [picked, ...rawMoves.filter(l => l.move !== picked.move).map(m => ({ ...m }))].slice(0, 3);
        ordered.forEach(l => {
          l.win = winProb(l.cp || 0);
          l.pct = Math.round(l.win);
          l.cpLabel = formatCp(l.cp || 0);
        });

        // Final strict legality validation before returning recommendations
        const verifiedOrdered = this._core.filterLegalMoves(fen, ordered);
        if (!verifiedOrdered.length) {
          return { ok: false, reason: 'NO_LEGAL_MOVES', retryMs: this._scheduleRetry(fen), moves: [] };
        }

        this._rememberDecision(fen, verifiedOrdered[0].move, verifiedOrdered, sourceDepth, verifiedOrdered[0].cp || 0, sourceName);

        // Pacing is now handled in a single place (AutoMoveController._computePreMoveDelay)
        // so engine latency + analysis wait never stack into a flat 2-3s cadence.

        if (myToken !== this._token || this._cleanup.stopped) return { ok: false, stale: true, moves: [] };
        return {
          ok: true,
          status,
          moves: verifiedOrdered,
          context: postCtx,
          timeMode: this._timeManager.getMode(),
          incrementSec: this._timeManager.getIncrement()
        };
      } catch (e) {
        if (e.name === 'AbortError' || myToken !== this._token) return { ok: false, stale: true, moves: [] };
        this._errors.capture('ANALYSIS_FAILED', e, { fen });
        return { ok: false, reason: e.code || 'API_FAILED', error: e.message, retryMs: this._scheduleRetry(fen), moves: [] };
      } finally {
        if (myToken === this._token) {
          this._inFlight = false;
          this._inFlightFen = null;
        }
        this._cleanup.releaseAbortController(controller);
        if (this._activeController === controller) this._activeController = null;
      }
    }
  }

  // =========================================================================
  // 9b. AutoMoveController — Improved drag + click fallback (v2.8.4)
  // =========================================================================
  class AutoMoveController {
    constructor(boardDetector, chessCore, settingsManager, cleanupManager, errorHandler, callbacks = {}) {
      this._board = boardDetector;
      this._core = chessCore;
      this._settings = settingsManager;
      this._cleanup = cleanupManager;
      this._errors = errorHandler;
      this._onAutoDisabled = typeof callbacks.onAutoDisabled === 'function' ? callbacks.onAutoDisabled : null;
      this._isMyClockRunning = typeof callbacks.isMyClockRunning === 'function' ? callbacks.isMyClockRunning : null;
      this._getLiveAccuracy = typeof callbacks.getLiveAccuracy === 'function' ? callbacks.getLiveAccuracy : null;
      this._getOpponentLastMoveMs = typeof callbacks.getOpponentLastMoveMs === 'function' ? callbacks.getOpponentLastMoveMs : null;
      this._gameAccDrift = (Math.random() - 0.5) * 6; // ±3% natural per-game variance
      this._gameMood = ['calm', 'sharp', 'flow', 'balanced'][Math.floor(Math.random() * 4)];
      this._postErrorPausePending = false;
      this._lastPlayStyle = 'drag';
      this._enabled = false;
      this._busy = false;
      this._busyToken = 0;
      this._busyTimer = 0;
      this._activeToken = 0;
      this._lastFen = null;
      this._lastAt = 0;
      this._lastMoveUci = null;
      this._lastCompletedPlacement = null;
      this._inFlightFen = null;
      this._failCount = 0;
      this._errorStats = { inaccuracy: 0, mistake: 0, blunder: 0 };
      this._movesSinceError = 3;
    }

    resetGameErrorBudget() {
      this._errorStats = { inaccuracy: 0, mistake: 0, blunder: 0 };
      this._movesSinceError = 3;
      this._deepThinksThisGame = 0;
      this._gameAccDrift = (Math.random() - 0.5) * 6; // ±3% natural per-game variance
      this._gameMood = ['calm', 'sharp', 'flow', 'balanced'][Math.floor(Math.random() * 4)];
      this._postErrorPausePending = false;
    }

    isEnabled() { return this._enabled; }
    isBusy() { return this._busy; }

    setEnabled(v) {
      const next = Boolean(v);
      this._enabled = next;
      if (!next) {
        this._activeToken++;
        this.reset();
      }
    }

    cancelPending() {
      this._activeToken++;
      this._inFlightFen = null;
      if (this._busyTimer) { this._cleanup.clearTimeout(this._busyTimer); this._busyTimer = 0; }
      this._busy = false;
      this._busyToken = 0;
    }

    reset() {
      if (this._busyTimer) { this._cleanup.clearTimeout(this._busyTimer); this._busyTimer = 0; }
      this._busy = false;
      this._busyToken = 0;
      this._lastFen = null;
      this._lastAt = 0;
      this._lastMoveUci = null;
      this._lastCompletedPlacement = null;
      this._inFlightFen = null;
      this._failCount = 0;
    }

    _sleep(ms) {
      if (ms <= 0) return Promise.resolve();
      return new Promise((resolve) => {
        if (this._cleanup.stopped) return resolve();
        this._cleanup.setTimeout(() => resolve(), ms);
      });
    }

    _isStale(token, expectedPlacement) {
      if (!this._enabled || this._cleanup.stopped || token !== this._activeToken) return true;
      if (this._isMyClockRunning && !this._isMyClockRunning()) return true;
      if (expectedPlacement) {
        const rd = this._board.readPieces();
        if (!rd.ok) return true;
        if (this._board.mapToPlacement(rd.map) !== expectedPlacement) return true;
      }
      return false;
    }

    _rand(min, max) {
      return min + Math.random() * (max - min);
    }

    _preferredPointerType() {
      try {
        if ((typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0) ||
            (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches)) {
          return 'touch';
        }
      } catch (_) {}
      return 'mouse';
    }

    _jitterPoint(coords, spreadRatio = 0.14) {
      const r = (coords.cell || 48) * spreadRatio;
      return {
        x: coords.x + this._rand(-r, r),
        y: coords.y + this._rand(-r, r)
      };
    }

    _dispatch(target, type, props) {
      if (!target || typeof target.dispatchEvent !== 'function') return;
      const pageWin = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
      const PtrCtor = pageWin.PointerEvent || (typeof PointerEvent === 'function' ? PointerEvent : null);
      const MouseCtor = pageWin.MouseEvent || MouseEvent;
      const pType = (props && props.pointerType) || this._preferredPointerType();
      try {
        const base = { bubbles: true, cancelable: true, composed: true, view: pageWin, ...props };
        if (type.startsWith('pointer') && PtrCtor) {
          target.dispatchEvent(new PtrCtor(type, {
            pointerId: 1,
            pointerType: pType,
            isPrimary: true,
            pressure: (props && props.buttons) ? this._rand(0.35, 0.72) : 0,
            ...base
          }));
        } else {
          target.dispatchEvent(new MouseCtor(type, base));
        }
      } catch (e) {
        // Fallback without view property in case browser sandbox rejects view
        try {
          const fallback = { bubbles: true, cancelable: true, composed: true, ...props };
          if (type.startsWith('pointer') && typeof PointerEvent === 'function') {
            target.dispatchEvent(new PointerEvent(type, {
              pointerId: 1, pointerType: pType, isPrimary: true, ...fallback
            }));
          } else {
            target.dispatchEvent(new MouseEvent(type, fallback));
          }
        } catch (e2) {
          this._errors.capture('AUTO_MOVE_DISPATCH', e2, { type });
        }
      }
    }

    // ---------- Coordinate helpers ----------
    _getSquareCoords(sq) {
      const rect = this._board.getBoardRect();
      if (!rect || !sq || sq.length < 2) return null;
      const flip = this._board.isFlipped();
      const file = sq.charCodeAt(0) - 97;
      const rank = sq.charCodeAt(1) - 49;
      if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
      const df = flip ? 7 - file : file;
      const dr = flip ? 7 - rank : rank;
      const cellX = rect.width / 8;
      const cellY = rect.height / 8;
      return {
        x: rect.left + (df + 0.5) * cellX,
        y: rect.top + (7 - dr + 0.5) * cellY,
        cell: cellX
      };
    }

    _elementAtPoint(x, y) {
      const panel = document.getElementById('cv-panel');
      const popup = document.getElementById('cv-popup');
      const pill = document.getElementById('cv-pill');
      const saved = [];
      const hidePE = (el) => {
        if (!el) return;
        saved.push([el, el.style.pointerEvents, el.style.visibility]);
        el.style.pointerEvents = 'none';
      };
      hidePE(panel);
      hidePE(popup);
      hidePE(pill);
      try {
        let el = document.elementFromPoint(x, y);
        // Extra safety: if an overlay child still intercepts the point, temporarily ignore it
        let guard = 0;
        while (el && el.closest && el.closest('#cv-panel') && guard < 4) {
          guard++;
          const hit = el;
          saved.push([hit, hit.style.pointerEvents, hit.style.visibility]);
          hit.style.pointerEvents = 'none';
          el = document.elementFromPoint(x, y);
        }
        return el;
      } catch (_) {
        return null;
      } finally {
        for (let i = saved.length - 1; i >= 0; i--) {
          const [el, pe] = saved[i];
          el.style.pointerEvents = pe;
        }
      }
    }

    _sqToIndex(sq) {
      const file = sq.charCodeAt(0) - 97;
      const rank = sq.charCodeAt(1) - 49;
      if (file < 0 || file > 7 || rank < 0 || rank > 7) return -1;
      return rank * 8 + file;
    }

    _getPieceAt(sq) {
      const idx = this._sqToIndex(sq);
      if (idx < 0) return null;
      const { map } = this._board.readPieces();
      return (map && map[idx]) ? map[idx] : null;
    }

    _findPieceElement(sq) {
      const coords = this._getSquareCoords(sq);
      if (!coords) {
        this._errors.capture('AUTO_MOVE_NO_COORDS', `Cannot compute coords for ${sq}`);
        return null;
      }

      const el = this._elementAtPoint(coords.x, coords.y);
      if (el) {
        if (el.classList && el.classList.contains('piece')) return el;
        const inner = el.querySelector && el.querySelector('.piece');
        if (inner) return inner;
        return el;
      }

      const board = this._board.getBoard();
      if (board) {
        const file = sq.charCodeAt(0) - 97;
        const rank = sq.charCodeAt(1) - 49;
        const cls = `square-${file + 1}${rank + 1}`;
        const pieces = board.querySelectorAll('.piece');
        for (let i = 0; i < pieces.length; i++) {
          const p = pieces[i];
          const c = typeof p.className === 'string' ? p.className : '';
          if (c.includes(cls) && !(p.style && p.style.display === 'none')) return p;
        }
      }

      this._errors.capture('AUTO_MOVE_NO_PIECE', `Cannot find piece at ${sq}`, {
        coords,
        boardRect: this._board.getBoardRect(),
        flip: this._board.isFlipped()
      });
      return null;
    }

    _findTargetElement(sq) {
      const coords = this._getSquareCoords(sq);
      if (!coords) return null;
      return this._elementAtPoint(coords.x, coords.y) || this._board.getBoard();
    }

    // Verify move actually landed: source square is now empty AND destination holds the moved piece (or promotion)
    _didMoveSucceed(fromSq, toSq, expectedPiece, promotionChar) {
      const fromIdx = this._sqToIndex(fromSq);
      const toIdx = this._sqToIndex(toSq);
      if (fromIdx < 0 || toIdx < 0) return false;
      const { map } = this._board.readPieces();
      if (!map) return false;
      if (map[fromIdx]) return false;
      const landed = map[toIdx];
      if (!landed) return false;
      if (promotionChar) {
        const isWhite = expectedPiece === expectedPiece.toUpperCase();
        const want = isWhite ? promotionChar.toUpperCase() : promotionChar.toLowerCase();
        return landed === want || landed === expectedPiece;
      }
      return landed === expectedPiece;
    }

    // ---------- Log-normal helper for realistic heavy-tailed human pacing ----------
    _logNormal(medianMs, sigma) {
      let u1 = 0, u2 = 0;
      while (u1 === 0) u1 = Math.random();
      while (u2 === 0) u2 = Math.random();
      const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      return medianMs * Math.exp(sigma * z);
    }

    // ---------- Heavy-tailed, phase- & complexity-aware human pacing ----------
    _computePreMoveDelay(clockSeconds, context = null, errorType = 'best') {
      if (!this._settings.get().humanTiming) return 0;
      const hasClock = clockSeconds !== null && Number.isFinite(clockSeconds);
      const clk = hasClock ? clockSeconds : 180;
      const ctx = context || {};
      const level = ctx.level || 'moderate';
      const phase = ctx.phase || 'middlegame';
      const isForced = Boolean(ctx.isForced);
      const isRecapture = Boolean(ctx.hasRecapture);
      const isBookTrap = errorType === 'trap';
      const isCritical = level === 'critical' || Boolean(ctx.inCheck) || Boolean(ctx.hasMateThreat) || Boolean(ctx.isSharpEval);
      const isComplex = level === 'complex';
      const isSimple = level === 'simple';

      // 1) Emergency / time-trouble: fast AND irregular (never robotic flat)
      if (clk <= 10) {
        return Math.round(this._rand(0, Math.random() < 0.18 ? 190 : 70));
      }
      if (clk <= 25) {
        const med = isCritical ? 240 : (isForced || isRecapture ? 75 : 140);
        return Math.round(Math.max(10, Math.min(650, this._logNormal(med, 0.65))));
      }
      if (clk <= 45) {
        // Bullet / late blitz scramble: fast, jagged rhythm
        if (isForced || isRecapture) return Math.round(Math.max(25, Math.min(340, this._logNormal(110, 0.55))));
        if (isCritical && Math.random() < 0.22) return Math.round(this._rand(650, Math.min(2200, clk * 55)));
        const med = isComplex ? 380 : (isSimple ? 170 : 260);
        return Math.round(Math.max(40, Math.min(1200, this._logNormal(med, 0.72))));
      }

      // 2) Normal clock: sharply differentiated human regimes
      // A) Book / gambit / trap opening moves: very snappy (< 1s mostly)
      if (isBookTrap) {
        return Math.round(Math.max(120, Math.min(1400, this._logNormal(clk > 90 ? 420 : 240, 0.58))));
      }

      // B) Forced single legal move: premove-like (< 0.8s almost always)
      if (isForced) {
        return Math.round(Math.max(70, Math.min(1100, this._logNormal(clk > 90 ? 290 : 160, 0.55))));
      }

      // C) Obvious recapture: quick (< 1s mostly, occasional brief check)
      if (isRecapture && !isCritical) {
        return Math.round(Math.max(110, Math.min(1800, this._logNormal(clk > 90 ? 460 : 260, 0.62))));
      }

      // D) Standard opening moves: mostly sub-1s with occasional short pause
      if (phase === 'opening' && !isCritical && !isComplex) {
        const med = clk > 120 ? 580 : (clk > 70 ? 420 : 290);
        return Math.round(Math.max(140, Math.min(3800, this._logNormal(med, 0.75))));
      }

      // E) Critical & complex middlegame positions: true long-tail deep thinks (10–28s in Blitz when clock allows!)
      const deepUsed = this._deepThinksThisGame || 0;
      const canDeepThink = clk > 58 && deepUsed < 6;
      if (canDeepThink && (isCritical || isComplex)) {
        const r = Math.random();
        if (isCritical && r < 0.16) {
          this._deepThinksThisGame = deepUsed + 1;
          const capMs = Math.min(28000, clk * 210); // max ~21% of remaining clock
          const lo = Math.min(capMs * 0.5, 9500);
          return Math.round(this._rand(lo, Math.max(lo + 400, capMs)));
        }
        if ((isCritical && r < 0.44) || (isComplex && r < 0.24)) {
          this._deepThinksThisGame = deepUsed + 1;
          const capMs = Math.min(14500, clk * 130);
          const lo = Math.min(capMs * 0.45, 3800);
          return Math.round(this._rand(lo, Math.max(lo + 300, capMs)));
        }
      }

      // F) General log-normal thinking curve (wide natural spread: 0.35s to several seconds)
      let baseMedian = 1150;
      let sigma = 0.78;
      if (clk <= 70) { baseMedian = 480; sigma = 0.72; }
      else if (clk <= 120) { baseMedian = 820; sigma = 0.78; }
      else { baseMedian = 1350; sigma = 0.85; }

      if (isSimple || phase === 'endgame') { baseMedian *= 0.55; sigma = 0.68; }
      else if (isComplex) { baseMedian *= 1.45; sigma = 0.88; }
      else if (isCritical) { baseMedian *= 1.75; sigma = 0.90; }

      let delay = this._logNormal(baseMedian, sigma);

      // Subtle mirroring of opponent's last move pace on ordinary moves (18%–28%, never 100%)
      if (!isCritical && !isComplex) {
        const oppMs = this._getOpponentLastMoveMs ? this._getOpponentLastMoveMs() : null;
        if (oppMs !== null && Number.isFinite(oppMs) && oppMs > 180) {
          const clampedOpp = Math.min(baseMedian * 2.2, Math.max(220, oppMs));
          const w = this._rand(0.18, 0.28);
          delay = delay * (1 - w) + clampedOpp * w;
        }
      }

      // Per-game mood rhythm (keeps every game from feeling cloned)
      const moodMult = this._gameMood === 'flow' ? 0.86
        : (this._gameMood === 'calm' ? 1.14
        : (this._gameMood === 'sharp' ? 0.94 : 1.0));
      delay *= moodMult;

      // After making a slip, a real player pauses slightly longer on the next move ("wait, did I mess up?")
      if (this._postErrorPausePending && clk > 30 && !isForced) {
        this._postErrorPausePending = false;
        delay += this._rand(380, Math.min(2600, clk * 45));
      }

      // Slight extra hesitation on intentional imperfect moves
      if (errorType === 'inaccuracy') delay *= this._rand(1.05, 1.32);
      else if (errorType === 'mistake' || errorType === 'blunder') delay *= this._rand(1.15, 1.55);

      const hardCap = hasClock
        ? Math.max(800, Math.min(26000, clk * 180))
        : 18000;
      return Math.round(Math.max(120, Math.min(hardCap, delay)));
    }

    async _turboClickMove(fromSq, toSq) {
      const fromEl = this._findPieceElement(fromSq);
      const toEl = this._findTargetElement(toSq);
      if (!fromEl || !toEl) return false;
      const fc = this._getSquareCoords(fromSq);
      const tc = this._getSquareCoords(toSq);
      if (!fc || !tc) return false;
      const tap = (el, x, y) => {
        const p = { clientX: x, clientY: y, button: 0 };
        this._dispatch(el, 'pointerdown', { ...p, buttons: 1, which: 1 });
        this._dispatch(el, 'mousedown',   { ...p, buttons: 1, which: 1 });
        this._dispatch(el, 'pointerup',   { ...p, buttons: 0, which: 1 });
        this._dispatch(el, 'mouseup',     { ...p, buttons: 0, which: 1 });
        this._dispatch(el, 'click', p);
      };
      tap(fromEl, fc.x, fc.y);
      tap(toEl, tc.x, tc.y);
      return true;
    }

    // ---------- Drag execution (natural touch + Bezier arc + hesitation) ----------
    async _dragMove(fromSq, toSq, token, expectedPlacement, clockSeconds) {
      const pieceEl = this._findPieceElement(fromSq);
      const targetEl = this._findTargetElement(toSq);
      if (!pieceEl || !targetEl) {
        this._errors.capture('AUTO_MOVE_NO_EL', `No element for ${fromSq}->${toSq}`);
        return false;
      }

      const fromCoords = this._getSquareCoords(fromSq);
      const toCoords = this._getSquareCoords(toSq);
      if (!fromCoords || !toCoords) return false;

      const humanOn = Boolean(this._settings.get().humanTiming);
      const fast = clockSeconds !== null && clockSeconds <= 35;
      const comfyClock = clockSeconds === null || clockSeconds > 45;

      // Slight random landing offset inside the square (like a real finger/mouse)
      const fPt = humanOn ? this._jitterPoint(fromCoords, fast ? 0.08 : 0.14) : fromCoords;
      const tPt = humanOn ? this._jitterPoint(toCoords, fast ? 0.08 : 0.14) : toCoords;
      const fx = fPt.x, fy = fPt.y;
      const tx = tPt.x, ty = tPt.y;

      const pageWin = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
      const pageDoc = pageWin.document || document;

      // Hover / touch approach
      await this._sleep(fast ? this._rand(10, 22) : this._rand(25, 95));
      if (this._isStale(token, expectedPlacement)) return false;

      // Occasional safe hover-only glance on another friendly piece (~14% when clock > 65s)
      // (NO pointerdown/mousedown, so zero risk of accidentally moving the wrong piece)
      if (humanOn && !fast && clockSeconds !== null && clockSeconds > 65 && Math.random() < 0.14) {
        try {
          const rd = this._board.readPieces();
          const myColor = this._board.isFlipped() ? 'b' : 'w';
          const fromIdx = this._sqToIndex(fromSq);
          const others = [];
          if (rd && rd.map) {
            for (const k of Object.keys(rd.map)) {
              const idx = Number(k);
              if (idx === fromIdx) continue;
              const pc = rd.map[idx];
              if (pc && ((pc === pc.toUpperCase() ? 'w' : 'b') === myColor)) {
                others.push(idx);
              }
            }
          }
          if (others.length) {
            const pickIdx = others[Math.floor(Math.random() * others.length)];
            const decoySq = String.fromCharCode(97 + (pickIdx % 8)) + String(Math.floor(pickIdx / 8) + 1);
            const dCoords = this._getSquareCoords(decoySq);
            if (dCoords) {
              const dPt = this._jitterPoint(dCoords, 0.18);
              this._dispatch(pageDoc, 'pointermove', { clientX: dPt.x, clientY: dPt.y, buttons: 0 });
              this._dispatch(pageDoc, 'mousemove',   { clientX: dPt.x, clientY: dPt.y, buttons: 0 });
              await this._sleep(this._rand(140, 340));
              if (this._isStale(token, expectedPlacement)) return false;
            }
          }
        } catch (_) {}
      }
      this._dispatch(pieceEl, 'pointerover',  { clientX: fx, clientY: fy, buttons: 0 });
      this._dispatch(pieceEl, 'pointerenter', { clientX: fx, clientY: fy, buttons: 0 });
      this._dispatch(pieceEl, 'mouseover',    { clientX: fx, clientY: fy, buttons: 0 });
      this._dispatch(pieceEl, 'mouseenter',   { clientX: fx, clientY: fy, buttons: 0 });
      this._dispatch(pieceEl, 'pointermove',  { clientX: fx, clientY: fy, buttons: 0 });

      // Occasional brief hesitation before grabbing the piece
      const hoverWait = (humanOn && comfyClock && Math.random() < 0.22)
        ? this._rand(90, 260)
        : (fast ? this._rand(8, 20) : this._rand(20, 65));
      await this._sleep(hoverWait);
      if (this._isStale(token, expectedPlacement)) return false;

      // Press down
      this._dispatch(pieceEl, 'pointerdown', { clientX: fx, clientY: fy, button: 0, buttons: 1, which: 1 });
      this._dispatch(pieceEl, 'mousedown',   { clientX: fx, clientY: fy, button: 0, buttons: 1, which: 1 });
      await this._sleep(fast ? this._rand(16, 30) : this._rand(28, 70));

      // Quadratic Bezier curve control point with slight perpendicular arc
      const dx = tx - fx, dy = ty - fy;
      const dist = Math.hypot(dx, dy) || 1;
      const perpX = -dy / dist, perpY = dx / dist;
      const arc = humanOn ? this._rand(-1, 1) * Math.min(28, dist * 0.16) : 0;
      const cx = (fx + tx) / 2 + perpX * arc;
      const cy = (fy + ty) / 2 + perpY * arc;

      const steps = fast ? Math.round(this._rand(3, 5)) : Math.round(this._rand(6, 10));
      const willHesitateMid = humanOn && comfyClock && Math.random() < 0.18;
      const hesitateAt = willHesitateMid ? Math.max(2, Math.floor(steps * this._rand(0.55, 0.8))) : -1;

      for (let i = 1; i <= steps; i++) {
        if (this._isStale(token, expectedPlacement)) return false;
        const t = i / steps;
        // Smooth ease-in-out
        const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const inv = 1 - e;
        const jitter = humanOn && i < steps ? 1.2 : 0;
        const x = inv * inv * fx + 2 * inv * e * cx + e * e * tx + (jitter ? this._rand(-jitter, jitter) : 0);
        const y = inv * inv * fy + 2 * inv * e * cy + e * e * ty + (jitter ? this._rand(-jitter, jitter) : 0);
        const mp = { clientX: x, clientY: y, buttons: 1, which: 1 };
        this._dispatch(pageDoc, 'pointermove', mp);
        this._dispatch(pageWin, 'pointermove', mp);
        this._dispatch(pageDoc, 'mousemove',   mp);
        this._dispatch(pageWin, 'mousemove',   mp);

        if (i === hesitateAt) {
          // Slight "ragu-ragu" pause mid-drag before dropping piece
          await this._sleep(this._rand(140, 360));
          if (this._isStale(token, expectedPlacement)) return false;
        } else {
          await this._sleep(fast ? this._rand(6, 14) : this._rand(10, 26));
        }
      }

      if (this._isStale(token, expectedPlacement)) return false;
      if (humanOn && !fast && Math.random() < 0.28) {
        const ox = tx + this._rand(-3.2, 3.2);
        const oy = ty + this._rand(-3.2, 3.2);
        this._dispatch(pageDoc, 'pointermove', { clientX: ox, clientY: oy, buttons: 1, which: 1 });
        this._dispatch(pageDoc, 'mousemove',   { clientX: ox, clientY: oy, buttons: 1, which: 1 });
        await this._sleep(this._rand(18, 42));
        if (this._isStale(token, expectedPlacement)) return false;
        this._dispatch(pageDoc, 'pointermove', { clientX: tx, clientY: ty, buttons: 1, which: 1 });
        this._dispatch(pageDoc, 'mousemove',   { clientX: tx, clientY: ty, buttons: 1, which: 1 });
      }
      await this._sleep(fast ? this._rand(12, 26) : this._rand(22, 65));

      if (this._isStale(token, expectedPlacement)) return false;
      // Release on target element + document + window
      const releaseEl = this._findTargetElement(toSq) || targetEl;
      const fp = { clientX: tx, clientY: ty, buttons: 0, button: 0, which: 1 };
      this._dispatch(releaseEl, 'pointerup', fp);
      this._dispatch(pageDoc,   'pointerup', fp);
      this._dispatch(pageWin,   'pointerup', fp);
      this._dispatch(releaseEl, 'mouseup',   fp);
      this._dispatch(pageDoc,   'mouseup',   fp);
      this._dispatch(pageWin,   'mouseup',   fp);
      this._dispatch(releaseEl, 'click', { clientX: tx, clientY: ty, button: 0 });
      await this._sleep(fast ? this._rand(20, 36) : this._rand(32, 60));

      return true;
    }

    // ---------- Click-to-move fallback ----------
    async _clickMove(fromSq, toSq, token, expectedPlacement, clockSeconds) {
      const fromEl = this._findPieceElement(fromSq);
      const toEl = this._findTargetElement(toSq);
      if (!fromEl || !toEl) return false;

      const fromCoords = this._getSquareCoords(fromSq);
      const toCoords = this._getSquareCoords(toSq);
      if (!fromCoords || !toCoords) return false;

      const fast = clockSeconds !== null && clockSeconds <= 35;

      const humanOn = Boolean(this._settings.get().humanTiming);
      const fPt = humanOn ? this._jitterPoint(fromCoords, fast ? 0.08 : 0.14) : fromCoords;
      const tPt = humanOn ? this._jitterPoint(toCoords, fast ? 0.08 : 0.14) : toCoords;

      const clickOn = async (el, x, y) => {
        const p = { clientX: x, clientY: y, button: 0 };
        this._dispatch(el, 'pointerdown', { ...p, buttons: 1, which: 1 });
        this._dispatch(el, 'mousedown',   { ...p, buttons: 1, which: 1 });
        await this._sleep(fast ? this._rand(22, 42) : this._rand(38, 82));
        this._dispatch(el, 'pointerup', { ...p, buttons: 0, which: 1 });
        this._dispatch(el, 'mouseup',   { ...p, buttons: 0, which: 1 });
        this._dispatch(el, 'click', p);
      };

      if (this._isStale(token, expectedPlacement)) return false;
      await clickOn(fromEl, fPt.x, fPt.y);
      // Natural pause between first tap and second tap (slightly longer if hesitating)
      const betweenWait = (humanOn && !fast && Math.random() < 0.22)
        ? this._rand(190, 440)
        : (fast ? this._rand(65, 130) : this._rand(110, 260));
      await this._sleep(betweenWait);
      if (this._isStale(token, expectedPlacement)) return false;
      await clickOn(toEl, tPt.x, tPt.y);
      await this._sleep(fast ? this._rand(30, 55) : this._rand(45, 85));
      return true;
    }

    // ---------- Promotion helpers ----------
    _getPromotionWindow() {
      const win = document.querySelector(
        '.promotion-window, [class*="promotion-window"], [class*="promotion-menu"], [data-cy*="promotion"]'
      );
      if (!win) return null;
      const r = win.getBoundingClientRect();
      return (r.width > 0 && r.height > 0) ? win : null;
    }

    hasPromotionDialog() {
      if (this._getPromotionWindow()) return true;
      const piece = document.querySelector('.promotion-piece');
      if (!piece) return false;
      const r = piece.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    _clickPromoElement(el) {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      this._dispatch(el, 'pointerover',  { clientX: x, clientY: y, buttons: 0 });
      this._dispatch(el, 'mouseover',    { clientX: x, clientY: y, buttons: 0 });
      this._dispatch(el, 'pointerdown',  { clientX: x, clientY: y, button: 0, buttons: 1, which: 1 });
      this._dispatch(el, 'mousedown',    { clientX: x, clientY: y, button: 0, buttons: 1, which: 1 });
      this._dispatch(el, 'pointerup',    { clientX: x, clientY: y, button: 0, buttons: 0, which: 1 });
      this._dispatch(el, 'mouseup',      { clientX: x, clientY: y, button: 0, buttons: 0, which: 1 });
      this._dispatch(el, 'click',        { clientX: x, clientY: y, button: 0 });
      try { if (typeof el.click === 'function') el.click(); } catch (_) {}
      return true;
    }

    async _selectPromotion(piece, color = null) {
      const pLower = (piece || 'q').toLowerCase();
      const myColor = color || (this._board.isFlipped() ? 'b' : 'w');
      const cp = `${myColor}${pLower}`; // e.g. "wq", "bn"
      const map = { q: 'queen', r: 'rook', b: 'bishop', n: 'knight' };
      const orderIdx = { q: 0, n: 1, r: 2, b: 3 };
      const name = map[pLower] || 'queen';

      const selectors = [
        `.promotion-piece.${cp}`,
        `.promotion-window .${cp}`,
        `[class*="promotion"] .${cp}`,
        `[data-piece="${cp}"]`,
        `[data-piece="${pLower}"]`,
        `.promotion-window img[src*="/${cp}"]`,
        `[class*="promotion"] img[src*="${cp}"]`,
        `[class*="promotion"] [class*="${name}"]`,
        `.promotion-${name}`,
        `[class*="promotion"] .piece.${pLower}`,
        `[class*="promotion"] .${pLower}`
      ];

      for (let attempt = 0; attempt < 12; attempt++) {
        const root = this._getPromotionWindow() || document;
        let clicked = false;

        for (const sel of selectors) {
          const el = root.querySelector(sel) || (root !== document ? document.querySelector(sel) : null);
          if (el) {
            const parentBtn = el.closest && el.closest('.promotion-piece, button, [role="button"]');
            if (this._clickPromoElement(el)) {
              if (parentBtn && parentBtn !== el) this._clickPromoElement(parentBtn);
              clicked = true;
              break;
            }
          }
        }

        // Fallback: pick by index inside .promotion-window (Chess.com order: Q, N, R, B)
        if (!clicked && root !== document) {
          const items = Array.from(root.querySelectorAll('.promotion-piece, [class*="piece"], button, img'))
            .filter(el => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
          const idx = orderIdx[pLower] !== undefined ? orderIdx[pLower] : 0;
          if (items[idx]) {
            clicked = this._clickPromoElement(items[idx]);
          }
        }

        if (clicked) {
          await this._sleep(90);
          if (!this.hasPromotionDialog()) return true;
        } else {
          await this._sleep(80);
        }
      }
      return !this.hasPromotionDialog();
    }

    /**
     * Choose which recommended arrow AutoMove executes.
     * Usually plays rank #1 (blue arrow), and occasionally picks rank #2/#3
     * when within maxWinDrop% (default <= 10%) below the blue arrow.
     * Always stays on rank #1 for forced moves, in check, or mate threats.
     */
    _getEloErrorProfile(elo) {
      const e = Number.isFinite(Number(elo)) ? Number(elo) : 1300;
      if (e <= 800) {
        return {
          tier: 'pemula', accMin: 58, accMax: 70, altChance: 0.34, maxWinDrop: 14,
          inacc: { chance: 0.28, minBestCp: 40,  minLoss: 35, maxLoss: 110, floorCp: -100, floorWin: 42, maxPerGame: 14 },
          mist:  { chance: 0.16, minBestCp: 100, minLoss: 95, maxLoss: 240, floorCp: -80,  floorWin: 45, maxPerGame: 7 },
          blnd:  { chance: 0.08, minBestCp: 220, minLoss: 185, maxLoss: 420, floorCp: -50, floorWin: 47, maxPerGame: 4 }
        };
      }
      if (e <= 1150) {
        return {
          tier: 'casual', accMin: 66, accMax: 77, altChance: 0.28, maxWinDrop: 10,
          inacc: { chance: 0.22, minBestCp: 60,  minLoss: 30, maxLoss: 95,  floorCp: -40, floorWin: 48, maxPerGame: 11 },
          mist:  { chance: 0.11, minBestCp: 150, minLoss: 85, maxLoss: 210, floorCp: -10, floorWin: 50, maxPerGame: 5 },
          blnd:  { chance: 0.045, minBestCp: 280, minLoss: 165, maxLoss: 350, floorCp: 20, floorWin: 53, maxPerGame: 3 }
        };
      }
      if (e <= 1500) {
        return {
          tier: 'club', accMin: 73, accMax: 83, altChance: 0.22, maxWinDrop: 7.5,
          inacc: { chance: 0.16, minBestCp: 85,  minLoss: 28, maxLoss: 80,  floorCp: 20,  floorWin: 54, maxPerGame: 9 },
          mist:  { chance: 0.07, minBestCp: 200, minLoss: 75, maxLoss: 180, floorCp: 55,  floorWin: 58, maxPerGame: 4 },
          blnd:  { chance: 0.025, minBestCp: 320, minLoss: 145, maxLoss: 290, floorCp: 80, floorWin: 61, maxPerGame: 2 }
        };
      }
      if (e <= 1850) {
        return {
          tier: 'strong', accMin: 79, accMax: 87, altChance: 0.18, maxWinDrop: 5.5,
          inacc: { chance: 0.12, minBestCp: 110, minLoss: 25, maxLoss: 70,  floorCp: 70,  floorWin: 61, maxPerGame: 7 },
          mist:  { chance: 0.045, minBestCp: 260, minLoss: 70, maxLoss: 155, floorCp: 120, floorWin: 66, maxPerGame: 3 },
          blnd:  { chance: 0.015, minBestCp: 420, minLoss: 135, maxLoss: 240, floorCp: 160, floorWin: 70, maxPerGame: 1 }
        };
      }
      if (e <= 2250) {
        return {
          tier: 'expert', accMin: 84, accMax: 91, altChance: 0.14, maxWinDrop: 4.0,
          inacc: { chance: 0.08, minBestCp: 150, minLoss: 20, maxLoss: 55,  floorCp: 110, floorWin: 66, maxPerGame: 5 },
          mist:  { chance: 0.025, minBestCp: 350, minLoss: 65, maxLoss: 130, floorCp: 200, floorWin: 73, maxPerGame: 2 },
          blnd:  { chance: 0.008, minBestCp: 520, minLoss: 120, maxLoss: 210, floorCp: 260, floorWin: 78, maxPerGame: 1 }
        };
      }
      return {
        tier: 'master', accMin: 88, accMax: 95, altChance: 0.10, maxWinDrop: 3.0,
        inacc: { chance: 0.05, minBestCp: 180, minLoss: 18, maxLoss: 45,  floorCp: 160, floorWin: 72, maxPerGame: 3 },
        mist:  { chance: 0.012, minBestCp: 420, minLoss: 55, maxLoss: 105, floorCp: 290, floorWin: 80, maxPerGame: 1 },
        blnd:  { chance: 0.003, minBestCp: 650, minLoss: 100, maxLoss: 170, floorCp: 380, floorWin: 85, maxPerGame: 1 }
      };
    }

    selectCandidate(moves, status = null, context = null, rng = Math.random, clockSeconds = null) {
      if (!Array.isArray(moves) || !moves.length) return null;
      const best = moves[0];
      const bestCp = Number(best.cp) || 0;
      const bestWin = typeof best.win === 'number' ? best.win : winProb(bestCp);
      const wrap = (mv, rank, errorType = 'best') => {
        const cp = Number(mv.cp) || 0;
        const w = typeof mv.win === 'number' ? mv.win : winProb(cp);
        return {
          move: mv,
          rank,
          winDrop: Math.max(0, Number((bestWin - w).toFixed(1))),
          cpLoss: Math.max(0, Math.round(bestCp - cp)),
          isAlt: rank > 0,
          errorType
        };
      };

      const rand = typeof rng === 'function' ? rng : Math.random;
      this._movesSinceError = (this._movesSinceError || 0) + 1;

      if (moves.length === 1) return wrap(best, 0, 'best');

      const cfg = this._settings.get();
      if (context && (context.isForced || context.hasMateThreat)) return wrap(best, 0, 'best');
      if (status && (status.inCheck || status.gameOver)) return wrap(best, 0, 'best');
      if (bestCp >= 9000 || bestCp <= -350) return wrap(best, 0, 'best');

      // Elo-scaled natural error profile (adapts automatically to detected or manual Elo)
      const scaleByElo = cfg.autoMoveScaleByElo !== false;
      const ep = scaleByElo ? this._getEloErrorProfile(cfg.elo) : null;

      const baseAccMin = ep ? ep.accMin : (Number.isFinite(cfg.autoMoveTargetAccMin) ? cfg.autoMoveTargetAccMin : 73);
      const baseAccMax = ep ? ep.accMax : (Number.isFinite(cfg.autoMoveTargetAccMax) ? cfg.autoMoveTargetAccMax : 83);
      const accMin = baseAccMin + (this._gameAccDrift || 0);
      const accMax = Math.max(accMin + 4, baseAccMax + (this._gameAccDrift || 0));

      const liveAcc = this._getLiveAccuracy ? this._getLiveAccuracy() : null;
      const hasAcc = liveAcc && liveAcc.score !== null && Number.isFinite(liveAcc.score);
      // Multiplier scales error frequency up when running accuracy > accMax, down when < accMin
      let errScale = 1.0;
      let altScale = 1.0;
      if (hasAcc) {
        if (liveAcc.score > accMax + 6) {
          errScale = 2.15;
          altScale = 1.7;
        } else if (liveAcc.score > accMax) {
          errScale = 1.5;
          altScale = 1.35;
        } else if (liveAcc.score < accMin - 5) {
          // Dropped below Elo target: play solidly until accuracy recovers
          errScale = 0.0;
          altScale = 0.3;
        } else if (liveAcc.score < accMin) {
          errScale = 0.35;
          altScale = 0.6;
        }
      }

      // Human context modifiers:
      // - Slip more in complex positions & moderate time trouble (humans miss things under pressure)
      // - Slip much less on obvious recaptures (humans rarely blunder a free recapture)
      const isComplexCtx = Boolean(context && (context.level === 'complex' || context.level === 'critical'));
      const isRecapCtx = Boolean(context && context.hasRecapture && !isComplexCtx);
      const inTimePressure = clockSeconds !== null && Number.isFinite(clockSeconds) && clockSeconds > 8 && clockSeconds <= 45;
      const veryLowClock = clockSeconds !== null && Number.isFinite(clockSeconds) && clockSeconds <= 8;

      let ctxMult = 1.0;
      if (isComplexCtx) ctxMult *= 1.28;
      if (inTimePressure) ctxMult *= 1.25;
      if (isRecapCtx) ctxMult *= 0.35;

      const minCooldown = (errScale >= 1.8 || inTimePressure) ? 1 : 2;
      if (cfg.autoMoveImperfect && !veryLowClock && errScale > 0 && this._movesSinceError >= minCooldown) {
        const stats = this._errorStats || { inaccuracy: 0, mistake: 0, blunder: 0 };
        const minSafeWin = Number.isFinite(cfg.autoMoveMinSafeWinPct) ? cfg.autoMoveMinSafeWinPct : 58;
        const minSafeCp = Number.isFinite(cfg.autoMoveMinSafeCp) ? cfg.autoMoveMinSafeCp : 80;

        const tiers = ep ? [
          { type: 'blunder',    ...ep.blnd,  chance: Math.min(0.18, ep.blnd.chance  * errScale * ctxMult) },
          { type: 'mistake',    ...ep.mist,  chance: Math.min(0.32, ep.mist.chance  * errScale * ctxMult) },
          { type: 'inaccuracy', ...ep.inacc, chance: Math.min(0.55, ep.inacc.chance * errScale * ctxMult) }
        ] : [
          {
            type: 'blunder',
            chance: Math.min(0.18, (Number.isFinite(cfg.autoMoveBlunderChance) ? cfg.autoMoveBlunderChance : 0.025) * errScale * ctxMult),
            minBestCp: 320, minLoss: 145, maxLoss: 290, floorCp: minSafeCp, floorWin: Math.max(minSafeWin, 61), maxPerGame: 2
          },
          {
            type: 'mistake',
            chance: Math.min(0.32, (Number.isFinite(cfg.autoMoveMistakeChance) ? cfg.autoMoveMistakeChance : 0.07) * errScale * ctxMult),
            minBestCp: 200, minLoss: 75, maxLoss: 180, floorCp: Math.max(minSafeCp - 25, 40), floorWin: Math.max(minSafeWin, 58), maxPerGame: 4
          },
          {
            type: 'inaccuracy',
            chance: Math.min(0.55, (Number.isFinite(cfg.autoMoveInaccuracyChance) ? cfg.autoMoveInaccuracyChance : 0.16) * errScale * ctxMult),
            minBestCp: 85, minLoss: 28, maxLoss: 80, floorCp: Math.max(minSafeCp - 60, 15), floorWin: Math.min(minSafeWin, 54), maxPerGame: 9
          }
        ];

        for (let t = 0; t < tiers.length; t++) {
          const tier = tiers[t];
          if (tier.chance <= 0 || bestCp < tier.minBestCp) continue;
          if ((stats[tier.type] || 0) >= tier.maxPerGame) continue;
          const pool = [];
          for (let i = 1; i < moves.length; i++) {
            const cand = moves[i];
            if (!cand || !cand.move) continue;
            const cCp = Number(cand.cp) || 0;
            // Never pick an immediate mate blunder intentionally
            if (cCp <= -8000) continue;
            const cWin = typeof cand.win === 'number' ? cand.win : winProb(cCp);
            const loss = bestCp - cCp;
            if (loss >= tier.minLoss && loss <= tier.maxLoss && cCp >= tier.floorCp && cWin >= tier.floorWin) {
              pool.push({ mv: cand, rank: i });
            }
          }
          if (pool.length && rand() < tier.chance) {
            const picked = pool[Math.floor(rand() * pool.length) % pool.length];
            stats[tier.type] = (stats[tier.type] || 0) + 1;
            this._errorStats = stats;
            this._movesSinceError = 0;
            this._postErrorPausePending = true;
            return wrap(picked.mv, picked.rank, tier.type);
          }
        }
      }

      // Standard variety fallback (rank #2/#3 within Elo-scaled maxWinDrop%)
      const enabled = Boolean(cfg.autoMoveVariety);
      const baseAltChance = ep ? ep.altChance : (Number.isFinite(cfg.autoMoveAltChance) ? cfg.autoMoveAltChance : 0.22);
      const altChance = Math.min(0.68, baseAltChance * altScale * (inTimePressure ? 1.15 : 1.0));
      const maxDrop = ep ? ep.maxWinDrop : (Number.isFinite(cfg.autoMoveMaxWinDrop) ? cfg.autoMoveMaxWinDrop : 7.5);

      if (!enabled || altChance <= 0 || maxDrop <= 0) return wrap(best, 0, 'best');

      // Prefer sharp/trappy/forcing alternatives (checks, captures, promotions) inside safe cp window
      const gambitOn = Boolean(cfg.autoMoveGambit);
      const sharpCandidates = [];
      if (gambitOn && context && context.verboseByUci) {
        for (let i = 0; i < moves.length; i++) {
          const cand = moves[i];
          if (!cand || !cand.move) continue;
          const lossCp = bestCp - (Number(cand.cp) || 0);
          if (lossCp > 28) continue;
          const mvInfo = context.verboseByUci.get(cand.move.toLowerCase());
          if (!mvInfo) continue;
          const isCheck = Boolean(mvInfo.san && mvInfo.san.includes('+'));
          const isCap = Boolean(mvInfo.captured);
          const isPromo = Boolean(mvInfo.promotion);
          if (isCheck || isPromo || isCap) {
            sharpCandidates.push({ mv: cand, rank: i, score: (isPromo ? 3 : 0) + (isCheck ? 2 : 0) + (isCap ? 1 : 0) - lossCp * 0.04 });
          }
        }
        if (sharpCandidates.length && rand() < 0.65) {
          sharpCandidates.sort((a, b) => b.score - a.score);
          return wrap(sharpCandidates[0].mv, sharpCandidates[0].rank, 'trap');
        }
      }

      const alts = [];
      for (let i = 1; i < moves.length; i++) {
        const cand = moves[i];
        if (!cand || !cand.move) continue;
        const candWin = typeof cand.win === 'number' ? cand.win : winProb(cand.cp || 0);
        const drop = bestWin - candWin;
        if (drop >= 0 && drop <= maxDrop) {
          const weight = 1 / (1 + drop * 0.25);
          alts.push({ mv: cand, rank: i, drop, weight });
        }
      }
      if (!alts.length) return wrap(best, 0, 'best');

      if (rand() >= altChance) return wrap(best, 0, 'best');

      const totalW = alts.reduce((sum, a) => sum + a.weight, 0);
      let pick = rand() * totalW;
      for (let i = 0; i < alts.length; i++) {
        pick -= alts[i].weight;
        if (pick <= 0) return wrap(alts[i].mv, alts[i].rank, 'alt');
      }
      const last = alts[alts.length - 1];
      return wrap(last.mv, last.rank, 'alt');
    }

    // ---------- Public execute ----------
    async execute(uciMove, fen, clockSeconds = null, context = null, errorType = 'best') {
      if (!this._enabled || this._busy || this._cleanup.stopped) return false;
      if (this._isMyClockRunning && !this._isMyClockRunning()) return false;
      const myColor = this._board.isFlipped() ? 'b' : 'w';

      // If a promotion popup is already open and stuck, resolve it immediately
      if (this.hasPromotionDialog()) {
        const fallbackPromo = (uciMove && uciMove.length > 4) ? uciMove[4] : (this._lastMoveUci && this._lastMoveUci.length > 4 ? this._lastMoveUci[4] : 'q');
        this._busy = true;
        try {
          return await this._selectPromotion(fallbackPromo, myColor);
        } finally {
          this._cleanup.setTimeout(() => { this._busy = false; }, 180);
        }
      }

      if (!uciMove || !/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(uciMove)) return false;
      const expectedPlacementCheck = fen ? fen.split(' ')[0] : null;
      if (expectedPlacementCheck && expectedPlacementCheck === this._lastCompletedPlacement) return false;
      if (fen && fen === this._inFlightFen) return false;
      if (fen && fen === this._lastFen && Date.now() - this._lastAt < 650) return false;

      const uci = uciMove.toLowerCase();
      const from = uci.slice(0, 2);
      const to = uci.slice(2, 4);
      const promo = uci.length > 4 ? uci[4] : null;
      const expectedPlacement = fen ? fen.split(' ')[0] : null;

      // Verify piece exists and belongs to the side to move
      const movingPiece = this._getPieceAt(from);
      if (!movingPiece) return false;
      const pieceColor = movingPiece === movingPiece.toUpperCase() ? 'w' : 'b';
      if (pieceColor !== myColor) return false;

      this._busy = true;
      const token = ++this._activeToken;
      this._busyToken = token;
      this._inFlightFen = fen || null;
      this._lastFen = fen;
      this._lastAt = Date.now();
      this._lastMoveUci = uci;

      const turbo = !this._settings.get().humanTiming;

      try {
        const preDelay = this._computePreMoveDelay(clockSeconds, context, errorType);
        if (preDelay > 0) await this._sleep(preDelay);
        if (this._isStale(token, expectedPlacement)) return false;

        // === Mode darurat: jam <= 15 detik → langsung turbo click walau humanTiming ON ===
        const emergencyTurbo = clockSeconds !== null && clockSeconds <= 15
          && this._settings.get().humanTiming;

        if (emergencyTurbo) {
          await this._turboClickMove(from, to);
          await this._sleep(20);
          if (this.hasPromotionDialog() || (promo && !this._getPieceAt(from))) {
            await this._selectPromotion(promo || 'q', myColor);
          }
          if (this._didMoveSucceed(from, to, movingPiece, promo)) {
            this._failCount = 0;
            this._lastCompletedPlacement = expectedPlacement;
            return true;
          }
          // Kalau turbo gagal, lanjut ke drag biasa di bawah
        }

        if (turbo) {
          // Turbo path: instant 2-click move (minimal latency)
          await this._turboClickMove(from, to);
          await this._sleep(28);
          if (this.hasPromotionDialog() || (promo && !this._getPieceAt(from))) {
            await this._selectPromotion(promo || 'q', myColor);
            await this._sleep(25);
          }
          if (this._didMoveSucceed(from, to, movingPiece, promo)) {
            this._failCount = 0;
            this._lastCompletedPlacement = expectedPlacement;
            return true;
          }
          if (this._isStale(token, expectedPlacement)) return false;
        }

        // Strategy 1: human sticky preference (tends to repeat drag or tap for a few moves in a row)
        const staySame = this._lastPlayStyle === 'tap' ? 0.65 : 0.20;
        const preferTap = !turbo && clockSeconds !== null && clockSeconds > 25 && Math.random() < staySame;
        this._lastPlayStyle = preferTap ? 'tap' : 'drag';
        if (preferTap) {
          await this._clickMove(from, to, token, expectedPlacement, clockSeconds);
        } else {
          await this._dragMove(from, to, token, expectedPlacement, turbo ? 1 : clockSeconds);
        }
        await this._sleep(turbo ? 35 : 140);

        if (this.hasPromotionDialog() || (promo && !this._getPieceAt(from))) {
          await this._selectPromotion(promo || 'q', myColor);
          await this._sleep(turbo ? 30 : 100);
        }

        if (this._didMoveSucceed(from, to, movingPiece, promo)) {
          this._failCount = 0;
          this._lastCompletedPlacement = expectedPlacement;
          return true;
        }

        // If board changed because user moved manually or game ended, do not retry
        if (this._isStale(token, expectedPlacement)) return false;

        // Strategy 2: click-to-move fallback
        await this._sleep(turbo ? 20 : 75);
        await this._clickMove(from, to, token, expectedPlacement, turbo ? 1 : clockSeconds);
        await this._sleep(turbo ? 35 : 140);

        if (this.hasPromotionDialog() || (promo && !this._getPieceAt(from))) {
          await this._selectPromotion(promo || 'q', myColor);
          await this._sleep(120);
        }

        if (this._didMoveSucceed(from, to, movingPiece, promo)) {
          this._failCount = 0;
          this._lastCompletedPlacement = expectedPlacement;
          return true;
        }

        // Both failed — log detailed info
        this._failCount++;
        this._errors.capture('AUTO_MOVE_FAILED', `Drag + click both failed for ${uci}`, {
          fen,
          failCount: this._failCount,
          fromCoords: this._getSquareCoords(from),
          toCoords: this._getSquareCoords(to),
          boardRect: this._board.getBoardRect(),
          flipped: this._board.isFlipped()
        });
        // Allow quick automatic retry on the next tick
        this._lastFen = null;
        if (this._failCount >= 10) {
          this._enabled = false;
          this._errors.capture('AUTO_MOVE_DISABLED', 'Too many consecutive failures (10)');
          if (this._onAutoDisabled) this._onAutoDisabled();
        }
        return false;
      } catch (e) {
        this._errors.capture('AUTO_MOVE_EXEC', e, { uciMove: uci });
        return false;
      } finally {
        if (this._inFlightFen === fen) {
          this._inFlightFen = null;
        }
        if (this._busyToken === token) {
          const releaseToken = token;
          if (this._busyTimer) this._cleanup.clearTimeout(this._busyTimer);
          this._busyTimer = this._cleanup.setTimeout(() => {
            this._busyTimer = 0;
            if (this._busyToken === releaseToken) {
              this._busy = false;
              this._busyToken = 0;
            }
          }, turbo ? 35 : 160);
        }
      }
    }
  }

  // =========================================================================
  // 10. OverlayUI — Profile Pill -> Morphing Popup (Main Stats + Settings Tab)
  // =========================================================================
  class OverlayUI {
    constructor(boardDetector, settingsManager, engineManager, cleanupManager, errorHandler, callbacks) {
      this._board = boardDetector;
      this._settings = settingsManager;
      this._engine = engineManager;
      this._cleanup = cleanupManager;
      this._errors = errorHandler;
      this._cb = callbacks;

      this._svg = null;
      this._svgW = 0;
      this._svgH = 0;
      this._lastArrowKey = '';
      this._lastPreviewKey = '';
      this._lastHistoryKey = '';
      this._lastTopMovesKey = '';
      this._clearArrowsTimer = 0;
      this._moves = [];
      this._popupOpen = false;
      this._activeTab = 'stats'; // 'stats' | 'settings'
      this._injectedBadgeEl = null;
      this._dragState = null;

      this._buildStyleNode();
      this._buildPanel();
      this._bindDragAndTap();
      this._bindBoardSync();
    }

    _buildStyleNode() {
      const style = document.createElement('style');
      style.id = 'cv-v22-styles';
      style.textContent = [
        '@keyframes cvdraw{to{stroke-dashoffset:0}}',
        '@keyframes cvfade{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:translateY(0)}}',
        '@keyframes cvpop{from{opacity:0;transform:scale(.55)}to{opacity:1;transform:scale(1)}}',
        '@keyframes cvpulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.82)}}',
        '.cvchip{animation:cvfade .26s ease-out both;}',
        '.cvhead{animation:cvpop .24s cubic-bezier(.34,1.56,.64,1) both;transform-box:fill-box;transform-origin:center;}',
        '.cv-btn{transition:transform .12s ease,background .18s ease,box-shadow .18s ease,border-color .18s ease;}',
        '.cv-btn:hover{filter:brightness(1.12);}',
        '.cv-btn:active{transform:scale(.96);}',
        '.cv-dot-pulse{animation:cvpulse 1.8s ease-in-out infinite;}',
        '#cv-panel{transform-origin:top center;will-change:transform;}',
        '#cv-pill{transition:opacity .2s ease,transform .24s cubic-bezier(.22,1,.36,1),border-color .22s ease,box-shadow .22s ease;}',
        '#cv-popup{transform-origin:top center;transition:opacity .24s cubic-bezier(.22,1,.36,1),transform .28s cubic-bezier(.22,1,.36,1);}',
        '#cv-popup.cv-open{opacity:1;transform:scale(1) translateY(0);pointer-events:auto;}',
        '#cv-popup.cv-closed{opacity:0;transform:scale(.88) translateY(-10px);pointer-events:none;}',
        '#cv-history-list::-webkit-scrollbar{width:4px;}',
        '#cv-history-list::-webkit-scrollbar-thumb{background:rgba(168,85,247,.38);border-radius:999px;}',
        '#cv-panel input[type=range]{height:5px;border-radius:999px;cursor:pointer;}',
        '#cv-panel *{box-sizing:border-box;}'
      ].join('\n');
      document.head.appendChild(style);
      this._cleanup.trackNode(style);
    }

    _buildPanel() {
      const panel = document.createElement('div');
      panel.id = 'cv-panel';
      panel.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:100000;display:flex;flex-direction:column;align-items:center;max-width:calc(100vw - 16px);touch-action:none;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;';

      // Single profile pill (drag OR click to morph into popup!)
      const pill = document.createElement('div');
      pill.id = 'cv-pill';
      pill.style.cssText = 'cursor:grab;display:flex;align-items:center;gap:9px;padding:6px 12px 6px 7px;border-radius:999px;background:linear-gradient(135deg,rgba(12,14,22,.92),rgba(28,32,48,.90));border:1.5px solid rgba(168,85,247,.55);box-shadow:0 10px 28px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.12),0 0 16px rgba(168,85,247,.25);backdrop-filter:blur(14px);color:#e2e8f0;user-select:none;max-width:100%;';
      pill.innerHTML =
        '<span id="cv-dot" class="cv-dot-pulse" style="width:7px;height:7px;border-radius:50%;background:#4ade80;box-shadow:0 0 8px #4ade80;flex-shrink:0;margin-left:3px;"></span>'
        + '<div id="cv-avatar" style="width:28px;height:28px;border-radius:50%;overflow:hidden;background:#262d40;border:1.5px solid #a855f7;display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>'
        + '<div style="display:flex;align-items:center;gap:6px;min-width:0;">'
        + '<span id="cv-badge" style="display:none;padding:2px 5px;border-radius:4px;font:800 9.5px system-ui;letter-spacing:.4px;"></span>'
        + '<span id="cv-username" style="font:700 12.5px system-ui;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:118px;">Player</span>'
        + '<span id="cv-elo" style="font:700 11px system-ui;color:#d8b4fe;background:rgba(168,85,247,.18);padding:2px 7px;border-radius:999px;border:1px solid rgba(168,85,247,.38);">—</span>'
        + '</div>'
        + '<span id="cv-pill-clock" style="font:700 10.5px ui-monospace,monospace;color:#e2e8f0;background:rgba(255,255,255,.08);padding:2px 6px;border-radius:999px;border:1px solid rgba(255,255,255,.14);">—</span>'
        + '<span id="cv-pill-result" style="display:none;font:800 9px system-ui;padding:2px 6px;border-radius:999px;letter-spacing:.4px;"></span>'
        + '<span id="cv-lvl-tag" style="font:700 9px system-ui;color:#e9d5ff;background:rgba(255,255,255,.08);padding:2px 7px;border-radius:999px;border:1px solid rgba(255,255,255,.12);letter-spacing:.5px;">AUTO</span>';

      // Popup card (hidden initially, morphs smoothly when pill is clicked)
      const popup = document.createElement('div');
      popup.id = 'cv-popup';
      popup.className = 'cv-closed';
      popup.style.cssText = 'display:none;background:linear-gradient(165deg,rgba(11,13,20,.96),rgba(20,24,38,.96));border:1px solid rgba(168,85,247,.48);border-radius:18px;width:392px;max-width:calc(100vw - 16px);box-shadow:0 24px 60px rgba(0,0,0,.74),inset 0 1px 0 rgba(255,255,255,.09),0 0 28px rgba(168,85,247,.2);backdrop-filter:blur(18px);overflow:hidden;font:500 12px system-ui;color:#cfd6e3;user-select:none;';
      popup.innerHTML =
        // Header (draggable!) with Profile Mini + Gear Settings icon + Close
        '<div id="cv-header" style="cursor:grab;display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:linear-gradient(90deg,rgba(168,85,247,.20),rgba(56,189,248,.06));border-bottom:1px solid rgba(255,255,255,.08);">'
        + '<div style="display:flex;align-items:center;gap:8px;min-width:0;">'
        + '<div id="cv-hdr-avatar" style="width:24px;height:24px;border-radius:50%;overflow:hidden;background:#262d40;border:1.5px solid #a855f7;display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>'
        + '<span id="cv-hdr-name" style="font:700 12px system-ui;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;">Player</span>'
        + '<span id="cv-hdr-elo" style="font:700 10px system-ui;color:#d8b4fe;background:rgba(168,85,247,.16);padding:1px 6px;border-radius:999px;">—</span>'
        + '<span id="cv-conn-pill" style="font:700 9px system-ui;color:#4ade80;background:rgba(74,222,128,.14);border:1px solid rgba(74,222,128,.35);padding:1px 6px;border-radius:999px;">API</span>'
        + '</div>'
        + '<div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">'
        + '<button id="cv-settings-toggle" class="cv-btn" type="button" title="Pengaturan" style="cursor:pointer;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);color:#e2e8f0;width:26px;height:26px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:13px;">⚙</button>'
        + '<button id="cv-close" class="cv-btn" type="button" title="Tutup" style="cursor:pointer;border:1px solid rgba(255,255,255,.10);background:rgba(255,255,255,.06);color:#cbd5e1;font-size:16px;line-height:1;width:26px;height:26px;border-radius:8px;display:flex;align-items:center;justify-content:center;">×</button>'
        + '</div></div>'

        // ===== VIEW 1: MAIN STATS (Mini Board, Move History, Human Check 1-100, Top Moves) =====
        + '<div id="cv-view-stats" style="display:flex;flex-direction:column;gap:11px;padding:13px;">'
        + '<div style="display:flex;gap:12px;align-items:stretch;flex-wrap:wrap;justify-content:center;">'
        + '<div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0;">'
        + '<div id="cv-preview"></div>'
        + '<div id="cv-persona-pill" style="text-align:center;font:700 9.5px system-ui;color:#c4b5fd;background:rgba(168,85,247,.12);border:1px solid rgba(168,85,247,.26);border-radius:7px;padding:3px 6px;">Gaya: Seimbang</div>'
        + '</div>'
        + '<div style="flex:1;min-width:170px;display:flex;flex-direction:column;gap:8px;">'
        // Status box
        + '<div style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:7px 10px;">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;">'
        + '<span style="font-size:8.5px;color:#94a3b8;letter-spacing:.6px;font-weight:700;">STATUS</span>'
        + '<span id="cv-engine-info" style="font-size:8.5px;color:#94a3b8;">ChessDB + SF</span>'
        + '</div>'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">'
        + '<div id="cv-popup-status" style="font-weight:700;color:#4ade80;font-size:12.5px;">Aktif</div>'
        + '<span id="cv-popup-clock" style="font:700 11px ui-monospace,monospace;color:#e2e8f0;background:rgba(255,255,255,.08);padding:1px 6px;border-radius:6px;">—</span>'
        + '</div>'
        + '<div id="cv-wld-row" style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font:700 9px system-ui;color:#94a3b8;">'
        + '<span id="cv-outcome-badge" style="padding:1px 6px;border-radius:999px;background:rgba(255,255,255,.06);color:#94a3b8;">LIVE</span>'
        + '<span id="cv-wld-stats">W:0  L:0  D:0</span>'
        + '</div>'
        + '</div>'
        // Top 3 engine moves
        + '<div id="cv-top-moves" style="display:flex;flex-direction:column;gap:4px;"></div>'
        // Move History box
        + '<div style="flex:1;display:flex;flex-direction:column;background:rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:7px 9px;min-height:76px;max-height:112px;">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">'
        + '<span style="font-size:8.5px;color:#94a3b8;font-weight:700;letter-spacing:.6px;">HISTORY GERAKAN</span>'
        + '<span id="cv-history-count" style="font-size:8.5px;color:#64748b;">0 ply</span>'
        + '</div>'
        + '<div id="cv-history-list" style="overflow-y:auto;font:600 10.5px ui-monospace,monospace;color:#cbd5e1;display:flex;flex-direction:column;gap:2px;">'
        + '<span style="color:#64748b;font-family:system-ui;font-size:10px;">Belum ada langkah tercatat</span>'
        + '</div></div>'
        + '</div></div>'

        // Human Check Card (1–100)
        + '<div style="background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.08);border-radius:11px;padding:9px 11px;">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">'
        + '<div>'
        + '<div style="font:800 9.5px system-ui;color:#e2e8f0;letter-spacing:.6px;">HUMAN CHECK <span style="color:#64748b;font-weight:600;">(estimasi lokal)</span></div>'
        + '<div id="cv-hc-label" style="font:600 10px system-ui;color:#94a3b8;margin-top:1px;">Belum ada data</div>'
        + '</div>'
        + '<div style="display:flex;align-items:baseline;gap:2px;">'
        + '<span id="cv-hc-score" style="font:800 22px system-ui;color:#94a3b8;line-height:1;">—</span>'
        + '<span style="font:700 10px system-ui;color:#64748b;">/100</span>'
        + '</div></div>'
        + '<div style="width:100%;height:6px;background:rgba(255,255,255,.08);border-radius:999px;overflow:hidden;margin-bottom:6px;">'
        + '<div id="cv-hc-bar" style="width:0%;height:100%;background:#4ade80;border-radius:999px;transition:width .35s ease,background .25s ease;"></div>'
        + '</div>'
        + '<div id="cv-hc-metrics" style="display:flex;justify-content:space-between;font:600 9.5px system-ui;color:#94a3b8;">'
        + '<span>Top-1: —</span><span>ACPL: —</span><span>Ritme: —</span>'
        + '</div>'
        + '</div>'

        // Status Musuh Card (observasional lokal)
        + '<div style="background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:11px;padding:8px 11px;">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">'
        + '<div style="font:800 9.5px system-ui;color:#e2e8f0;letter-spacing:.6px;">STATUS MUSUH <span style="color:#64748b;font-weight:600;">(estimasi lokal)</span></div>'
        + '<span id="cv-opp-label" style="font:700 10px system-ui;color:#94a3b8;">Menunggu data</span>'
        + '</div>'
        + '<div id="cv-opp-metrics" style="display:flex;justify-content:space-between;font:600 9.5px system-ui;color:#94a3b8;">'
        + '<span>Avg: —</span><span>Last: —</span><span>CV: —</span><span>n: 0</span>'
        + '</div>'
        + '</div>'
        + '</div>'

        // ===== VIEW 2: SETTINGS (Elo, Title Badge, Opacity, Thickness, Arrow Colors, Human Timing) =====
        + '<div id="cv-view-settings" style="display:none;flex-direction:column;gap:11px;padding:13px;">'
        + '<div>'
        + '<div style="font-size:9px;color:#94a3b8;margin-bottom:5px;letter-spacing:.6px;font-weight:700;">STRENGTH / ELO</div>'
        + '<button class="cv-auto-elo cv-btn" type="button" style="width:100%;margin-bottom:5px;cursor:pointer;border:none;border-radius:8px;padding:7px 10px;font:700 11px system-ui;text-align:left;display:flex;justify-content:space-between;align-items:center;">'
        + '<span>Auto (Detected)</span><span id="cv-auto-elo-val" style="font-size:10px;opacity:.85;">—</span></button>'
        + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">'
        + LEVELS.map((l, i) =>
            `<button class="cv-level cv-btn" type="button" data-i="${i}" title="${l.desc}" style="cursor:pointer;border:none;border-radius:8px;padding:6px 10px;font:700 11px system-ui;text-align:left;display:flex;justify-content:space-between;align-items:center;">`
            + `<span>${l.name}</span><span style="font-size:9px;opacity:.68;">${l.elo}</span></button>`
          ).join('')
        + '</div></div>'

        + '<div>'
        + '<div style="font-size:9px;color:#94a3b8;margin-bottom:5px;letter-spacing:.6px;font-weight:700;">TITLE BADGE</div>'
        + '<div style="display:flex;flex-wrap:wrap;gap:4px;">'
        + BADGES.map(b => `<button class="cv-badge-btn cv-btn" type="button" data-badge="${b}" style="cursor:pointer;border:none;border-radius:6px;padding:4px 7px;font:700 10px system-ui;">${b}</button>`).join('')
        + '</div></div>'

        + '<div style="background:rgba(0,0,0,.2);border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:10px;display:flex;flex-direction:column;gap:8px;">'
        + '<div style="display:flex;align-items:center;gap:8px;"><span style="font-size:10px;color:#94a3b8;width:72px;">Opacity</span><input id="cv-opacity" type="range" min="0.25" max="1" step="0.05" value="0.92" style="flex:1;accent-color:#a855f7;"><span id="cv-opacity-val" style="font-size:10px;color:#cbd5e1;width:32px;text-align:right;">92%</span></div>'
        + '<div style="display:flex;align-items:center;gap:8px;"><span style="font-size:10px;color:#94a3b8;width:72px;">Ketebalan</span><input id="cv-thick" type="range" min="0.5" max="2" step="0.1" value="1" style="flex:1;accent-color:#a855f7;"><span id="cv-thick-val" style="font-size:10px;color:#cbd5e1;width:32px;text-align:right;">1.0×</span></div>'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">'
        + '<div style="display:flex;gap:6px;align-items:center;">'
        + '<span style="font-size:10px;color:#94a3b8;width:72px;">Warna panah</span>'
        + '<input id="cv-c1" type="color" value="#38bdf8" style="width:26px;height:22px;border:1px solid rgba(255,255,255,.18);border-radius:5px;background:transparent;cursor:pointer;padding:1px;">'
        + '<input id="cv-c2" type="color" value="#fbbf24" style="width:26px;height:22px;border:1px solid rgba(255,255,255,.18);border-radius:5px;background:transparent;cursor:pointer;padding:1px;">'
        + '<input id="cv-c3" type="color" value="#f87171" style="width:26px;height:22px;border:1px solid rgba(255,255,255,.18);border-radius:5px;background:transparent;cursor:pointer;padding:1px;">'
        + '</div>'
        + '<div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">'
        + '<button id="cv-human-btn" class="cv-btn" type="button" style="cursor:pointer;border:none;border-radius:999px;padding:4px 9px;font:700 9.5px system-ui;">Human: ON</button>'
        + '<button id="cv-automove-btn" class="cv-btn" type="button" style="cursor:pointer;border:none;border-radius:999px;padding:4px 9px;font:700 9.5px system-ui;">Auto: OFF</button>'
        + '<button id="cv-autoplay-btn" class="cv-btn" type="button" style="cursor:pointer;border:none;border-radius:999px;padding:4px 9px;font:700 9.5px system-ui;">Play: OFF</button>'
        + '<button id="cv-imperfect-btn" class="cv-btn" type="button" title="Inaccuracy / mistake / blunder aman saat unggul" style="cursor:pointer;border:none;border-radius:999px;padding:4px 9px;font:700 9.5px system-ui;">Salah: ON</button>'
        + '<button id="cv-gambit-btn" class="cv-btn" type="button" title="Prioritas opening trap & gambit (Alien Gambit, Stafford, Fried Liver, dll.)" style="cursor:pointer;border:none;border-radius:999px;padding:4px 9px;font:700 9.5px system-ui;">Gambit: ON</button>'
        + '</div>'
        + '</div></div>'
        + '</div>'

        // Shared Action Footer
        + '<div style="padding:9px 13px;border-top:1px solid rgba(255,255,255,.07);display:flex;background:rgba(0,0,0,.28);">'
        + '<button id="cv-exit" class="cv-btn" type="button" style="width:100%;cursor:pointer;border:none;border-radius:9px;padding:8px 10px;font:700 11px system-ui;letter-spacing:.6px;background:linear-gradient(135deg,#ef4444,#991b1b);color:#fff;box-shadow:0 4px 12px rgba(239,68,68,.28);">KELUAR</button>'
        + '</div>';

      panel.appendChild(pill);
      panel.appendChild(popup);
      document.body.appendChild(panel);
      this._cleanup.trackNode(panel);

      this._panel = panel;
      this._pill = pill;
      this._popup = popup;
      this._header = popup.querySelector('#cv-header');

      this._bindControls();
    }

    _bindControls() {
      const add = (el, ev, fn) => this._cleanup.addListener(el, ev, fn);

      add(this._popup, 'click', (e) => e.stopPropagation());
      add(this._popup.querySelector('#cv-close'), 'click', () => this.closePopup());
      add(this._popup.querySelector('#cv-exit'), 'click', () => this._cb.onExit());
      add(this._popup.querySelector('#cv-settings-toggle'), 'click', () => {
        this._setTab(this._activeTab === 'stats' ? 'settings' : 'stats');
      });

      add(this._popup.querySelector('#cv-human-btn'), 'click', () => {
        this._settings.update({ humanTiming: !this._settings.get().humanTiming });
        this.updateHumanButton();
      });

      add(this._popup.querySelector('#cv-automove-btn'), 'click', () => {
        const next = !this._settings.get().autoMove;
        this._settings.update({ autoMove: next });
        this.updateAutoMoveButton();
        if (this._cb.onAutoMoveToggle) this._cb.onAutoMoveToggle(next);
      });

      add(this._popup.querySelector('#cv-autoplay-btn'), 'click', () => {
        const next = !this._settings.get().autoPlay;
        this._settings.update({ autoPlay: next });
        this.updateAutoPlayButton();
        if (this._cb.onAutoPlayToggle) this._cb.onAutoPlayToggle(next);
      });

      add(this._popup.querySelector('#cv-imperfect-btn'), 'click', () => {
        const next = !this._settings.get().autoMoveImperfect;
        this._settings.update({ autoMoveImperfect: next });
        this.updateImperfectButton();
      });

      add(this._popup.querySelector('#cv-gambit-btn'), 'click', () => {
        const next = !this._settings.get().autoMoveGambit;
        this._settings.update({ autoMoveGambit: next });
        this.updateGambitButton();
      });

      add(this._popup.querySelector('#cv-opacity'), 'input', (e) => {
        this._settings.update({ overlayOpacity: parseFloat(e.target.value) });
        const lbl = this._popup.querySelector('#cv-opacity-val');
        if (lbl) lbl.textContent = Math.round(this._settings.get().overlayOpacity * 100) + '%';
        this._lastArrowKey = '';
        this.drawArrows(false);
      });

      add(this._popup.querySelector('#cv-thick'), 'input', (e) => {
        this._settings.update({ arrowThickness: parseFloat(e.target.value) });
        const lbl = this._popup.querySelector('#cv-thick-val');
        if (lbl) lbl.textContent = this._settings.get().arrowThickness.toFixed(1) + '×';
        this._lastArrowKey = '';
        this.drawArrows(false);
      });

      ['#cv-c1', '#cv-c2', '#cv-c3'].forEach((sel, idx) => {
        add(this._popup.querySelector(sel), 'input', (e) => {
          const colors = this._settings.get().arrowColors;
          colors[idx] = e.target.value;
          this._settings.update({ arrowColors: colors });
          this._lastArrowKey = '';
          this.drawArrows(false);
        });
      });

      this._popup.querySelectorAll('.cv-level').forEach(btn => {
        add(btn, 'click', () => {
          const i = parseInt(btn.dataset.i, 10);
          this._settings.update({ levelIdx: i, elo: LEVELS[i].elo, autoElo: false });
          this.updateLevelButtons();
          this._cb.onLevelChange(LEVELS[i].elo);
        });
      });

      add(this._popup.querySelector('.cv-auto-elo'), 'click', () => {
        const detected = this._board.detectProfile().elo;
        const patch = { autoElo: true };
        if (detected) patch.elo = detected;
        this._settings.update(patch);
        this.updateLevelButtons();
        this._cb.onLevelChange(this._settings.get().elo);
      });

      this._popup.querySelectorAll('.cv-badge-btn').forEach(btn => {
        add(btn, 'click', () => {
          this._settings.update({ badgeChoice: btn.dataset.badge });
          this.updateBadgeButtons();
          this.updateProfile(this._board.detectProfile());
        });
      });

      add(document, 'click', (e) => {
        if (this._popupOpen && !this._panel.contains(e.target)) this.closePopup();
      });
    }

    _setTab(tab) {
      this._activeTab = tab;
      const vStats = this._popup.querySelector('#cv-view-stats');
      const vSet = this._popup.querySelector('#cv-view-settings');
      const btn = this._popup.querySelector('#cv-settings-toggle');
      if (vStats) vStats.style.display = tab === 'stats' ? 'flex' : 'none';
      if (vSet) vSet.style.display = tab === 'settings' ? 'flex' : 'none';
      if (btn) {
        btn.style.background = tab === 'settings' ? 'rgba(168,85,247,.28)' : 'rgba(255,255,255,.06)';
        btn.style.borderColor = tab === 'settings' ? 'rgba(168,85,247,.6)' : 'rgba(255,255,255,.12)';
        btn.style.color = tab === 'settings' ? '#e9d5ff' : '#e2e8f0';
      }
    }

    _bindDragAndTap() {
      let dragRaf = 0;
      let targetX = 0;
      let targetY = 0;

      const applyTransform = () => {
        dragRaf = 0;
        this._panel.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;
      };

      const attachHandle = (handle, isPill) => {
        const onDown = (e) => {
          if (e.target.closest('button,input')) return;
          e.preventDefault();
          const pr = this._panel.getBoundingClientRect();
          // Anchor top-left once on first drag so subsequent moves use GPU translate3d only
          if (this._panel.style.left !== '0px' || this._panel.style.top !== '0px') {
            this._panel.style.left = '0px';
            this._panel.style.top = '0px';
            this._panel.style.transform = `translate3d(${pr.left}px, ${pr.top}px, 0)`;
          }
          targetX = pr.left;
          targetY = pr.top;
          this._dragState = {
            handle,
            isPill,
            startX: e.clientX,
            startY: e.clientY,
            baseX: pr.left,
            baseY: pr.top,
            w: pr.width,
            moved: false
          };
          handle.style.cursor = 'grabbing';
          // Temporarily disable blur during drag for silky-smooth 60fps mobile rendering
          if (this._popupOpen) this._popup.style.backdropFilter = 'none';
          try { handle.setPointerCapture(e.pointerId); } catch (_) {}
        };

        const onMove = (e) => {
          if (!this._dragState || this._dragState.handle !== handle) return;
          const dx = e.clientX - this._dragState.startX;
          const dy = e.clientY - this._dragState.startY;
          if (Math.hypot(dx, dy) > 6) this._dragState.moved = true;
          targetX = Math.max(4, Math.min(window.innerWidth - this._dragState.w - 4, this._dragState.baseX + dx));
          targetY = Math.max(4, Math.min(window.innerHeight - 48, this._dragState.baseY + dy));
          if (!dragRaf) dragRaf = this._cleanup.requestAnimationFrame(applyTransform);
        };

        const finishDrag = (allowTap) => {
          if (!this._dragState || this._dragState.handle !== handle) return;
          const wasTap = allowTap && isPill && !this._dragState.moved;
          this._dragState = null;
          handle.style.cursor = 'grab';
          if (this._popupOpen) this._popup.style.backdropFilter = 'blur(18px)';
          if (wasTap) this.openPopup();
        };

        this._cleanup.addListener(handle, 'pointerdown', onDown);
        this._cleanup.addListener(handle, 'pointermove', onMove, { passive: true });
        this._cleanup.addListener(handle, 'pointerup', () => finishDrag(true));
        this._cleanup.addListener(handle, 'pointercancel', () => finishDrag(false));
      };

      attachHandle(this._pill, true);
      attachHandle(this._header, false);
    }

    _bindBoardSync() {
      let pending = false;
      const scheduleSync = () => {
        if (pending || this._cleanup.stopped) return;
        pending = true;
        this._cleanup.requestAnimationFrame(() => { pending = false; this.syncSvgRect(); });
      };
      this._cleanup.addListener(window, 'scroll', scheduleSync, { capture: true, passive: true });
      this._cleanup.addListener(window, 'resize', scheduleSync, { passive: true });
      this._cleanup.addListener(window, 'touchmove', scheduleSync, { passive: true });
      if (window.visualViewport) {
        this._cleanup.addListener(window.visualViewport, 'resize', scheduleSync);
        this._cleanup.addListener(window.visualViewport, 'scroll', scheduleSync);
      }
      const bd = this._board.getBoard();
      if (bd && typeof window.ResizeObserver === 'function') {
        try {
          const ro = new window.ResizeObserver(scheduleSync);
          ro.observe(bd);
          this._cleanup.trackObserver(ro);
        } catch (e) { this._errors.capture('RESIZE_OBSERVER', e); }
      }
    }

    syncSvgRect() {
      const rect = this._board.getBoardRect();
      if (!rect || !this._svg) return;
      this._svg.style.left = rect.left + 'px';
      this._svg.style.top = rect.top + 'px';
      if (Math.abs(rect.width - this._svgW) > 1 || Math.abs(rect.height - this._svgH) > 1) {
        this._svgW = rect.width;
        this._svgH = rect.height;
        this._svg.setAttribute('width', rect.width);
        this._svg.setAttribute('height', rect.height);
        this._svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
        this._lastArrowKey = '';
        this.drawArrows(false);
      }
    }

    setMoves(moves, animate = true) {
      this._moves = Array.isArray(moves) ? moves.slice(0, 3) : [];
      this.drawArrows(animate);
      this.updateTopMovesList();
    }

    clearArrows() {
      if (this._clearArrowsTimer) {
        this._cleanup.clearTimeout(this._clearArrowsTimer);
        this._clearArrowsTimer = 0;
      }
      this._moves = [];
      this._lastArrowKey = '';
      this.updateTopMovesList();
      if (this._svg) {
        this._svg.style.opacity = '0';
        this._clearArrowsTimer = this._cleanup.setTimeout(() => {
          this._clearArrowsTimer = 0;
          if (!this._moves.length && this._svg) this._svg.innerHTML = '';
        }, 220);
      }
    }

    updateMoveHistory(history) {
      const listEl = this._popup.querySelector('#cv-history-list');
      const countEl = this._popup.querySelector('#cv-history-count');
      if (countEl) countEl.textContent = `${history.length} ply`;
      if (!listEl) return;
      const last = history.length ? (history[history.length - 1].uci || history[history.length - 1].san || '') : '';
      const hKey = `${history.length}|${last}`;
      if (hKey === this._lastHistoryKey) return;
      this._lastHistoryKey = hKey;
      if (!history.length) {
        listEl.innerHTML = '<span style="color:#64748b;font-family:system-ui;font-size:10px;">Belum ada langkah tercatat</span>';
        return;
      }
      const rows = [];
      for (let i = 0; i < history.length; i += 2) {
        const num = Math.floor(i / 2) + 1;
        const w = history[i];
        const b = history[i + 1];
        rows.push(
          `<div style="display:grid;grid-template-columns:22px 1fr 1fr;gap:4px;padding:1px 3px;border-radius:4px;background:${i + 2 >= history.length ? 'rgba(168,85,247,.12)' : 'transparent'};">`
          + `<span style="color:#64748b;">${num}.</span>`
          + `<span style="color:#f8fafc;">${w ? (w.san || w.uci) : ''}</span>`
          + `<span style="color:#cbd5e1;">${b ? (b.san || b.uci) : ''}</span>`
          + '</div>'
        );
      }
      listEl.innerHTML = rows.join('');
      listEl.scrollTop = listEl.scrollHeight;
    }

    updateHumanCheck(summary) {
      const scoreEl = this._popup.querySelector('#cv-hc-score');
      const labelEl = this._popup.querySelector('#cv-hc-label');
      const barEl = this._popup.querySelector('#cv-hc-bar');
      const metricsEl = this._popup.querySelector('#cv-hc-metrics');
      if (!summary) return;
      if (scoreEl) {
        scoreEl.textContent = summary.score !== null ? String(summary.score) : '—';
        scoreEl.style.color = summary.color;
      }
      if (labelEl) {
        const sampleCount = summary.evalSamples !== undefined ? summary.evalSamples : summary.samples;
        labelEl.textContent = `${summary.label}${summary.samples ? ` • ${sampleCount}/${summary.samples} (${summary.confidence})` : ''}`;
        labelEl.style.color = summary.color;
      }
      if (barEl) {
        barEl.style.width = summary.score !== null ? `${summary.score}%` : '0%';
        barEl.style.background = summary.color;
      }
      if (metricsEl) {
        const t1 = summary.top1Pct !== null ? `${summary.top1Pct}%` : '—';
        const acpl = summary.acpl !== null ? `${summary.acpl}cp` : '—';
        const bld = summary.blunderRatePct !== null ? `${summary.blunderRatePct}%` : '—';
        const cv = summary.timeCv !== null ? `${Math.round(summary.timeCv * 100)}%` : '—';
        metricsEl.innerHTML = `<span>T1: ${t1}</span><span>ACPL: ${acpl}</span><span>Bld: ${bld}</span><span>CV: ${cv}</span>`;
      }
    }

    updateOpponentCheck(summary) {
      const labelEl = this._popup.querySelector('#cv-opp-label');
      const metricsEl = this._popup.querySelector('#cv-opp-metrics');
      if (!summary) return;
      if (labelEl) {
        labelEl.textContent = summary.label;
        labelEl.style.color = summary.color;
      }
      if (metricsEl) {
        const fmtSec = (ms) => ms !== null ? `${(ms / 1000).toFixed(1)}s` : '—';
        const avg = fmtSec(summary.avgMs);
        const last = fmtSec(summary.lastMs);
        const cv = summary.cv !== null ? `${Math.round(summary.cv * 100)}%` : '—';
        metricsEl.innerHTML = `<span>Avg: ${avg}</span><span>Last: ${last}</span><span>CV: ${cv}</span><span>n: ${summary.samples}</span>`;
      }
    }

    updateTopMovesList() {
      const container = this._popup.querySelector('#cv-top-moves');
      if (!container) return;
      const colors = this._settings.get().arrowColors;
      if (!this._moves.length) {
        if (this._lastTopMovesKey !== '') { container.innerHTML = ''; this._lastTopMovesKey = ''; }
        return;
      }
      const key = `${this._moves.map(m => `${m.move}:${m.pct}:${m.cpLabel}`).join('|')}|${colors.join(',')}`;
      if (key === this._lastTopMovesKey) return;
      this._lastTopMovesKey = key;
      container.innerHTML = this._moves.map((m, i) => {
        const col = colors[i] || '#38bdf8';
        const pct = typeof m.pct === 'number' ? m.pct : Math.round(winProb(m.cp || 0));
        const cpLabel = m.cpLabel || formatCp(m.cp || 0);
        return `<div style="display:flex;align-items:center;justify-content:space-between;padding:4px 8px;border-radius:7px;background:rgba(255,255,255,.04);border-left:3px solid ${col};">`
          + `<span style="font:800 11px ui-monospace,monospace;color:#f1f5f9;">${m.move.toUpperCase()}</span>`
          + `<span style="font:700 10px system-ui;color:${col};">${pct}% <span style="color:#94a3b8;font-weight:600;">(${cpLabel})</span></span>`
          + '</div>';
      }).join('');
    }

    updatePersona(persona) {
      const el = this._popup.querySelector('#cv-persona-pill');
      if (!el || !persona) return;
      el.textContent = `Gaya: ${PERSONA_LABELS[persona.style] || persona.style}`;
    }

    updateHumanButton() {
      const btn = this._popup.querySelector('#cv-human-btn');
      if (!btn) return;
      const on = this._settings.get().humanTiming;
      btn.textContent = on ? 'Human: ON' : 'Human: OFF';
      btn.style.background = on ? 'rgba(74,222,128,.16)' : 'rgba(255,255,255,.08)';
      btn.style.color = on ? '#4ade80' : '#94a3b8';
      btn.style.border = on ? '1px solid rgba(74,222,128,.38)' : '1px solid rgba(255,255,255,.15)';
    }

    updateAutoMoveButton(statusOverride = null) {
      const btn = this._popup.querySelector('#cv-automove-btn');
      if (!btn) return;
      const on = this._settings.get().autoMove;
      const label = statusOverride || (on ? 'Auto: ON' : 'Auto: OFF');
      const isErr = statusOverride === 'Auto: ERR';
      btn.textContent = label;
      btn.style.background = isErr ? 'rgba(248,113,113,.18)' : (on ? 'rgba(74,222,128,.16)' : 'rgba(255,255,255,.08)');
      btn.style.color = isErr ? '#f87171' : (on ? '#4ade80' : '#94a3b8');
      btn.style.border = isErr ? '1px solid rgba(248,113,113,.40)' : (on ? '1px solid rgba(74,222,128,.38)' : '1px solid rgba(255,255,255,.15)');
    }

    updateAutoPlayButton() {
      const btn = this._popup.querySelector('#cv-autoplay-btn');
      if (!btn) return;
      const on = this._settings.get().autoPlay;
      btn.textContent = on ? 'Play: ON' : 'Play: OFF';
      btn.style.background = on ? 'rgba(74,222,128,.16)' : 'rgba(255,255,255,.08)';
      btn.style.color = on ? '#4ade80' : '#94a3b8';
      btn.style.border = on ? '1px solid rgba(74,222,128,.38)' : '1px solid rgba(255,255,255,.15)';
    }

    updateImperfectButton() {
      const btn = this._popup.querySelector('#cv-imperfect-btn');
      if (!btn) return;
      const on = this._settings.get().autoMoveImperfect;
      btn.textContent = on ? 'Salah: ON' : 'Salah: OFF';
      btn.style.background = on ? 'rgba(251,191,36,.16)' : 'rgba(255,255,255,.08)';
      btn.style.color = on ? '#fbbf24' : '#94a3b8';
      btn.style.border = on ? '1px solid rgba(251,191,36,.38)' : '1px solid rgba(255,255,255,.15)';
    }

    updateGambitButton() {
      const btn = this._popup.querySelector('#cv-gambit-btn');
      if (!btn) return;
      const on = this._settings.get().autoMoveGambit;
      btn.textContent = on ? 'Gambit: ON' : 'Gambit: OFF';
      btn.style.background = on ? 'rgba(244,114,182,.16)' : 'rgba(255,255,255,.08)';
      btn.style.color = on ? '#f472b6' : '#94a3b8';
      btn.style.border = on ? '1px solid rgba(244,114,182,.40)' : '1px solid rgba(255,255,255,.15)';
    }

    drawArrows(animate) {
      const rect = this._board.getBoardRect();
      if (!rect) return;
      if (!this._moves.length) { this.clearArrows(); return; }
      const cfg = this._settings.get();
      const flip = this._board.isFlipped();
      if (this._clearArrowsTimer) {
        this._cleanup.clearTimeout(this._clearArrowsTimer);
        this._clearArrowsTimer = 0;
      }
      const key = `${this._moves.map(m => m.move).join(',')}|${flip ? 1 : 0}|${Math.round(rect.width)}|${cfg.overlayOpacity}|${cfg.arrowThickness}|${cfg.arrowColors.join(',')}`;
      // Skip rebuilding SVG if exact same arrows are already rendered (prevents flicker)
      if (key === this._lastArrowKey && this._svg && this._svg.innerHTML) {
        this._svg.style.opacity = '1';
        return;
      }
      this._lastArrowKey = key;

      if (!this._svg) {
        this._svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        this._svg.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;transition:opacity .22s ease;overflow:visible';
        document.body.appendChild(this._svg);
        this._cleanup.trackNode(this._svg);
      }
      const svg = this._svg;
      this._svgW = rect.width;
      this._svgH = rect.height;
      svg.setAttribute('width', rect.width);
      svg.setAttribute('height', rect.height);
      svg.style.left = rect.left + 'px';
      svg.style.top = rect.top + 'px';
      svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);

      const cell = rect.width / 8;
      const xy = (sq) => {
        let f = sq.charCodeAt(0) - 97, r = sq.charCodeAt(1) - 49;
        if (flip) { f = 7 - f; r = 7 - r; }
        return [(f + 0.5) * cell, (7 - r + 0.5) * cell];
      };
      const pieceMap = this._board.readPieces().map;
      const lighten = (hex, amt) => {
        const h = hex.replace('#', '');
        return `rgb(${Math.min(255, parseInt(h.slice(0, 2), 16) + amt)},${Math.min(255, parseInt(h.slice(2, 4), 16) + amt)},${Math.min(255, parseInt(h.slice(4, 6), 16) + amt)})`;
      };
      const moves = this._moves.map((l, i) => {
        const mv = l.move;
        if (!mv || mv.length < 4) return null;
        const a = xy(mv.slice(0, 2)), b = xy(mv.slice(2, 4));
        const df = Math.abs(mv.charCodeAt(2) - mv.charCodeAt(0));
        const dr = Math.abs(mv.charCodeAt(3) - mv.charCodeAt(1));
        const knight = (df === 1 && dr === 2) || (df === 2 && dr === 1);
        const toSq = (mv.charCodeAt(3) - 49) * 8 + (mv.charCodeAt(2) - 97);
        return { i, mv, a, b, knight, isCapture: Boolean(pieceMap[toSq]), col: cfg.arrowColors[i] || '#38bdf8', data: l, df, dr };
      }).filter(Boolean);

      let defs = '';
      moves.forEach(m => {
        defs += `<linearGradient id="cvg${m.i}" gradientUnits="userSpaceOnUse" x1="${m.a[0]}" y1="${m.a[1]}" x2="${m.b[0]}" y2="${m.b[1]}">`
          + `<stop offset="0%" stop-color="${lighten(m.col, 48)}" stop-opacity="0.56"/>`
          + `<stop offset="55%" stop-color="${m.col}" stop-opacity="0.88"/>`
          + `<stop offset="100%" stop-color="${m.col}" stop-opacity="0.97"/></linearGradient>`;
      });

      let html = `<defs>${defs}</defs><g opacity="${cfg.overlayOpacity}">`;
      moves.forEach(m => {
        const isBest = m.i === 0;
        const sw = (isBest ? cell * 0.175 : cell * 0.135) * cfg.arrowThickness;
        const headLen = cell * (isBest ? 0.40 : 0.34) * Math.sqrt(cfg.arrowThickness);
        const headHalfW = cell * (isBest ? 0.22 : 0.19) * Math.sqrt(cfg.arrowThickness);
        const delay = (m.i * 0.10).toFixed(2);
        if (m.isCapture) {
          const cCls = animate ? ` class="cvchip" style="animation-delay:${(m.i * 0.10 + 0.38).toFixed(2)}s"` : '';
          html += `<circle cx="${m.b[0]}" cy="${m.b[1]}" r="${cell * 0.43}" fill="none" stroke="${m.col}" stroke-width="${cell * 0.075 * cfg.arrowThickness}" stroke-opacity="0.72"${cCls}/>`;
        }
        const pts = m.knight ? [m.a, (m.df === 1 ? [m.a[0], m.b[1]] : [m.b[0], m.a[1]]), m.b] : [m.a, m.b];
        const pPrev = pts[pts.length - 2], pEnd = pts[pts.length - 1];
        const dx = pEnd[0] - pPrev[0], dy = pEnd[1] - pPrev[1];
        const lastLen = Math.hypot(dx, dy) || 1;
        const ux = dx / lastLen, uy = dy / lastLen, px = -uy, py = ux;
        const shaftEnd = [pEnd[0] - ux * headLen * 0.68, pEnd[1] - uy * headLen * 0.68];
        let d;
        if (m.knight) {
          const r = Math.min(cell * 0.22, lastLen * 0.4), corner = pts[1], prev = pts[0];
          const d1x = corner[0] - prev[0], d1y = corner[1] - prev[1], l1 = Math.hypot(d1x, d1y) || 1;
          d = `M ${prev[0].toFixed(2)} ${prev[1].toFixed(2)} L ${(corner[0] - (d1x / l1) * r).toFixed(2)} ${(corner[1] - (d1y / l1) * r).toFixed(2)} Q ${corner[0].toFixed(2)} ${corner[1].toFixed(2)} ${(corner[0] + ux * r).toFixed(2)} ${(corner[1] + uy * r).toFixed(2)} L ${shaftEnd[0].toFixed(2)} ${shaftEnd[1].toFixed(2)}`;
        } else {
          d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)} L ${shaftEnd[0].toFixed(2)} ${shaftEnd[1].toFixed(2)}`;
        }
        let pathLen = 0;
        for (let k = 1; k < pts.length; k++) pathLen += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
        pathLen = Math.max(20, pathLen - headLen * 0.6);
        const animStyle = animate ? `stroke-dasharray:${pathLen};stroke-dashoffset:${pathLen};animation:cvdraw .42s cubic-bezier(.22,1,.36,1) forwards;animation-delay:${delay}s;` : '';
        html += `<path d="${d}" fill="none" stroke="url(#cvg${m.i})" stroke-width="${sw.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" style="${animStyle}"/>`;

        const baseCenter = [pEnd[0] - ux * headLen, pEnd[1] - uy * headLen];
        const notch = [pEnd[0] - ux * headLen * 0.72, pEnd[1] - uy * headLen * 0.72];
        const headD = `M ${pEnd[0].toFixed(2)} ${pEnd[1].toFixed(2)} L ${(baseCenter[0] + px * headHalfW).toFixed(2)} ${(baseCenter[1] + py * headHalfW).toFixed(2)} L ${notch[0].toFixed(2)} ${notch[1].toFixed(2)} L ${(baseCenter[0] - px * headHalfW).toFixed(2)} ${(baseCenter[1] - py * headHalfW).toFixed(2)} Z`;
        const headCls = animate ? ` class="cvhead" style="animation-delay:${(m.i * 0.10 + 0.3).toFixed(2)}s"` : '';
        html += `<path d="${headD}" fill="${m.col}" stroke="${m.col}" stroke-width="${(cell * 0.025).toFixed(2)}" stroke-linejoin="round"${headCls}/>`;

        let bx = m.knight ? (m.a[0] + (pts[1][0] - m.a[0]) * 0.55) : (m.a[0] + (m.b[0] - m.a[0]) * 0.42);
        let by = m.knight ? (m.a[1] + (pts[1][1] - m.a[1]) * 0.55) : (m.a[1] + (m.b[1] - m.a[1]) * 0.42);
        const side = m.i % 2 === 0 ? 1 : -1;
        bx = Math.max(cell * 0.42, Math.min(rect.width - cell * 0.42, bx - uy * side * cell * 0.46));
        by = Math.max(cell * 0.42, Math.min(rect.height - cell * 0.42, by + ux * side * cell * 0.46));
        const pct = typeof m.data.pct === 'number' ? m.data.pct : Math.round(winProb(m.data.cp || 0));
        const chipW = cell * (isBest ? 0.62 : 0.52), chipH = cell * 0.31;
        const chipCls = animate ? ` class="cvchip" style="animation-delay:${(m.i * 0.10 + 0.4).toFixed(2)}s"` : '';
        html += `<g${chipCls}><rect x="${(bx - chipW / 2).toFixed(2)}" y="${(by - chipH / 2).toFixed(2)}" width="${chipW.toFixed(2)}" height="${chipH.toFixed(2)}" rx="${(chipH * 0.32).toFixed(2)}" fill="rgba(14,17,26,0.9)" stroke="${m.col}" stroke-width="1.1" stroke-opacity="0.88"/>`
          + `<text x="${bx.toFixed(2)}" y="${by.toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,-apple-system,sans-serif" font-weight="800" font-size="${(cell * 0.185).toFixed(2)}" fill="${lighten(m.col, 35)}">${pct}%</text></g>`;
      });
      html += '</g>';
      svg.innerHTML = html;
      svg.style.opacity = animate ? '0' : '1';
      if (animate) this._cleanup.requestAnimationFrame(() => { if (this._svg) this._svg.style.opacity = '1'; });
    }

    updatePreview(placement, map, force = false) {
      if (!this._popupOpen && !force) return;
      const flip = this._board.isFlipped();
      const key = `${placement}|${flip ? 1 : 0}`;
      if (!force && key === this._lastPreviewKey) return;
      this._lastPreviewKey = key;
      const pv = this._popup.querySelector('#cv-preview');
      if (!pv) return;
      const colors = this._board.sampleBoardColors();
      const size = 142, cell = size / 8;
      const sym = { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟', k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
      let h = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="border-radius:10px;overflow:hidden;display:block;box-shadow:0 4px 14px rgba(0,0,0,.45),inset 0 0 0 1px rgba(255,255,255,.08)">`;
      for (let vr = 0; vr < 8; vr++) for (let vf = 0; vf < 8; vf++) {
        h += `<rect x="${vf * cell}" y="${(7 - vr) * cell}" width="${cell}" height="${cell}" fill="${(vf + vr) % 2 === 1 ? colors.light : colors.dark}"/>`;
      }
      for (let sq = 0; sq < 64; sq++) {
        const p = map[sq]; if (!p) continue;
        const af = sq % 8, ar = Math.floor(sq / 8);
        const vf = flip ? 7 - af : af, vr = flip ? 7 - ar : ar;
        const isWhite = p === p.toUpperCase();
        h += `<text x="${(vf + 0.5) * cell}" y="${(7 - vr + 0.5) * cell}" text-anchor="middle" dominant-baseline="central" font-size="${cell * 0.88}" fill="${isWhite ? '#fafafa' : '#1a1a1a'}" stroke="${isWhite ? '#111' : '#eaeaea'}" stroke-width="1.3" style="font-family:'Segoe UI Symbol','Apple Symbols','Noto Sans Symbols',sans-serif;paint-order:stroke fill">${sym[p]}</text>`;
      }
      h += '</svg>';
      pv.innerHTML = h;
    }

    setStatus(text) {
      let color = '#a855f7';
      if (text.startsWith('Giliranmu')) color = '#4ade80';
      else if (text.startsWith('Menunggu')) color = '#94a3b8';
      else if (text === 'Paused') color = '#fbbf24';
      else if (/Retry|Error|Gagal|Checkmate|Stalemate|ilegal|koneksi/i.test(text)) color = '#ef4444';
      this._pill.style.borderColor = color + 'aa';
      this._pill.style.boxShadow = `0 10px 28px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.12),0 0 18px ${color}44`;
      const dot = this._pill.querySelector('#cv-dot');
      if (dot) { dot.style.background = color; dot.style.boxShadow = `0 0 8px ${color}`; }
      const ps = this._popup.querySelector('#cv-popup-status');
      if (ps) { ps.textContent = text; ps.style.color = color; }
    }

    updateClock(sec) {
      const text = this._board.formatClock(sec);
      let color = '#e2e8f0';
      if (sec !== null && Number.isFinite(sec)) {
        if (sec <= 15) color = '#f87171';
        else if (sec <= 35) color = '#fbbf24';
      }
      const pClk = this._pill.querySelector('#cv-pill-clock');
      const popClk = this._popup.querySelector('#cv-popup-clock');
      if (pClk) { pClk.textContent = text; pClk.style.color = color; }
      if (popClk) { popClk.textContent = text; popClk.style.color = color; }
    }

    updateOutcome(outcome, wld) {
      const pillRes = this._pill.querySelector('#cv-pill-result');
      const badge = this._popup.querySelector('#cv-outcome-badge');
      const stats = this._popup.querySelector('#cv-wld-stats');
      if (stats && wld) stats.textContent = `W:${wld.win}  L:${wld.lose}  D:${wld.draw}`;

      const styles = {
        win:  { text: 'WIN',  bg: 'rgba(74,222,128,.20)', fg: '#4ade80', bd: 'rgba(74,222,128,.45)' },
        lose: { text: 'LOSE', bg: 'rgba(248,113,113,.20)', fg: '#f87171', bd: 'rgba(248,113,113,.45)' },
        draw: { text: 'DRAW', bg: 'rgba(251,191,36,.20)', fg: '#fbbf24', bd: 'rgba(251,191,36,.45)' }
      };
      const st = styles[outcome];
      if (pillRes) {
        if (!st) {
          pillRes.style.display = 'none';
        } else {
          pillRes.style.display = 'inline-block';
          pillRes.textContent = st.text;
          pillRes.style.background = st.bg;
          pillRes.style.color = st.fg;
          pillRes.style.border = `1px solid ${st.bd}`;
        }
      }
      if (badge) {
        if (!st) {
          badge.textContent = 'LIVE';
          badge.style.background = 'rgba(255,255,255,.06)';
          badge.style.color = '#94a3b8';
        } else {
          badge.textContent = st.text;
          badge.style.background = st.bg;
          badge.style.color = st.fg;
        }
      }
    }

    updateEngineInfo() {
      const ei = this._popup.querySelector('#cv-engine-info');
      if (ei) ei.textContent = this._engine.getStatusSummary();
      const pill = this._popup.querySelector('#cv-conn-pill');
      if (pill) {
        const isErr = this._engine.connectionState === 'error';
        pill.textContent = this._engine.getStateLabel();
        pill.style.color = isErr ? '#f87171' : '#4ade80';
        pill.style.background = isErr ? 'rgba(248,113,113,.15)' : 'rgba(74,222,128,.14)';
        pill.style.borderColor = isErr ? 'rgba(248,113,113,.4)' : 'rgba(74,222,128,.35)';
      }
    }

    updatePauseButton(paused) {
      const btn = this._popup.querySelector('#cv-pause');
      if (!btn) return;
      btn.textContent = paused ? 'RESUME' : 'PAUSE';
      btn.style.background = paused ? 'rgba(74,222,128,.18)' : 'rgba(251,191,36,.16)';
      btn.style.color = paused ? '#4ade80' : '#fbbf24';
      btn.style.borderColor = paused ? 'rgba(74,222,128,.4)' : 'rgba(251,191,36,.35)';
    }

    _fillAvatar(el, avatarUrl, size) {
      if (!el) return;
      el.textContent = '';
      if (avatarUrl && /^https?:\/\//i.test(avatarUrl)) {
        const img = document.createElement('img');
        img.src = avatarUrl;
        img.referrerPolicy = 'no-referrer';
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
        el.appendChild(img);
      } else {
        el.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="#c4b5fd"><path d="M12 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0 10c4.42 0 8 2.24 8 5v2H4v-2c0-2.76 3.58-5 8-5z"/></svg>`;
      }
    }

    updateProfile(profile) {
      const name = profile.username || 'Player';
      const elo = profile.elo || '—';
      const elName = this._pill.querySelector('#cv-username');
      const elElo = this._pill.querySelector('#cv-elo');
      const hdrName = this._popup.querySelector('#cv-hdr-name');
      const hdrElo = this._popup.querySelector('#cv-hdr-elo');
      if (elName) { elName.textContent = name; elName.title = name; }
      if (elElo) elElo.textContent = elo;
      if (hdrName) hdrName.textContent = name;
      if (hdrElo) hdrElo.textContent = elo;
      this._fillAvatar(this._pill.querySelector('#cv-avatar'), profile.avatar, 16);
      this._fillAvatar(this._popup.querySelector('#cv-hdr-avatar'), profile.avatar, 14);
      this._applyBadge(profile.title, profile.username);
    }

    _applyBadge(detectedTitle, detectedName) {
      const choice = this._settings.get().badgeChoice;
      const badge = choice === 'NONE' ? null : (choice === 'AUTO' ? (detectedTitle || null) : choice);
      const el = this._pill.querySelector('#cv-badge');
      if (el) {
        if (!badge) el.style.display = 'none';
        else {
          const st = BADGE_STYLES[badge] || BADGE_STYLES.GM;
          el.style.display = 'inline-block';
          el.textContent = badge;
          el.style.background = st.bg;
          el.style.color = st.fg;
        }
      }
      if (this._injectedBadgeEl && this._injectedBadgeEl.parentNode) {
        this._injectedBadgeEl.parentNode.removeChild(this._injectedBadgeEl);
        this._injectedBadgeEl = null;
      }
      if (!badge) return;
      try {
        const bottom = document.querySelector('.player-bottom,[class*="player-bottom"],[class*="bottom-player"]');
        let userEl = bottom ? bottom.querySelector('.user-tagline-username,[class*="username"],[data-username]') : null;
        if (!userEl && detectedName) {
          const bRect = this._board.getBoardRect();
          const all = document.querySelectorAll('div,span,a');
          for (let i = 0; i < all.length; i++) {
            const node = all[i], r = node.getBoundingClientRect();
            if (bRect && r.top < bRect.bottom - 10) continue;
            if ((node.textContent || '').trim().startsWith(detectedName)) { userEl = node; break; }
          }
        }
        if (userEl && userEl.parentNode) {
          const st = BADGE_STYLES[badge] || BADGE_STYLES.GM;
          const span = document.createElement('span');
          span.textContent = badge;
          span.style.cssText = `display:inline-block;margin-right:4px;padding:1px 4px;border-radius:3px;font:800 10px/1.1 system-ui;letter-spacing:.3px;background:${st.bg};color:${st.fg};vertical-align:middle;`;
          userEl.parentNode.insertBefore(span, userEl);
          this._injectedBadgeEl = span;
        }
      } catch (e) { this._errors.capture('INJECT_BADGE', e); }
    }

    updateLevelButtons() {
      const cfg = this._settings.get();
      this._popup.querySelectorAll('.cv-level').forEach(btn => {
        const i = parseInt(btn.dataset.i, 10), on = !cfg.autoElo && i === cfg.levelIdx;
        btn.style.background = on ? 'linear-gradient(135deg,#a855f7,#7c3aed)' : 'rgba(255,255,255,.06)';
        btn.style.color = on ? '#fff' : '#c4b5fd';
      });
      const autoBtn = this._popup.querySelector('.cv-auto-elo');
      if (autoBtn) {
        autoBtn.style.background = cfg.autoElo ? 'linear-gradient(135deg,#a855f7,#7c3aed)' : 'rgba(168,85,247,.14)';
        autoBtn.style.color = cfg.autoElo ? '#fff' : '#c4b5fd';
        const v = autoBtn.querySelector('#cv-auto-elo-val');
        if (v) v.textContent = this._board.detectProfile().elo || '—';
      }
      const tag = this._pill.querySelector('#cv-lvl-tag');
      if (tag) tag.textContent = cfg.autoElo ? 'AUTO' : LEVELS[cfg.levelIdx].name.toUpperCase();
    }

    updateBadgeButtons() {
      const choice = this._settings.get().badgeChoice;
      this._popup.querySelectorAll('.cv-badge-btn').forEach(btn => {
        const b = btn.dataset.badge, on = b === choice;
        if (on) {
          const st = BADGE_STYLES[b];
          btn.style.background = st ? st.bg : 'linear-gradient(135deg,#a855f7,#7c3aed)';
          btn.style.color = st ? st.fg : '#fff';
        } else {
          btn.style.background = 'rgba(255,255,255,.06)';
          btn.style.color = '#c4b5fd';
        }
      });
    }

    openPopup() {
      if (this._popupOpen) return;
      this._popupOpen = true;
      this._setTab('stats');

      const cfg = this._settings.get();
      this._popup.querySelector('#cv-opacity').value = cfg.overlayOpacity;
      this._popup.querySelector('#cv-opacity-val').textContent = Math.round(cfg.overlayOpacity * 100) + '%';
      this._popup.querySelector('#cv-thick').value = cfg.arrowThickness;
      this._popup.querySelector('#cv-thick-val').textContent = cfg.arrowThickness.toFixed(1) + '×';
      this._popup.querySelector('#cv-c1').value = cfg.arrowColors[0];
      this._popup.querySelector('#cv-c2').value = cfg.arrowColors[1];
      this._popup.querySelector('#cv-c3').value = cfg.arrowColors[2];
      this.updateProfile(this._board.detectProfile());
      this.updateLevelButtons();
      this.updateBadgeButtons();
      this.updateHumanButton();
      this.updateAutoMoveButton();
      this.updateAutoPlayButton();
      this.updateImperfectButton();
      this.updateGambitButton();
      this.updateEngineInfo();
      this.updateTopMovesList();
      if (this._cb.onRefreshStats) this._cb.onRefreshStats();
      const rd = this._board.readPieces();
      if (rd.ok) this.updatePreview(this._board.mapToPlacement(rd.map), rd.map, true);

      // Smooth morph animation: pill fades/shrinks -> popup scales in
      this._pill.style.display = 'none';
      this._popup.style.display = 'block';
      this._popup.className = 'cv-closed';
      this._cleanup.requestAnimationFrame(() => {
        this._cleanup.requestAnimationFrame(() => {
          if (this._popupOpen) this._popup.className = 'cv-open';
        });
      });
    }

    closePopup() {
      if (!this._popupOpen) return;
      this._popupOpen = false;
      this._popup.className = 'cv-closed';
      this._cleanup.setTimeout(() => {
        if (!this._popupOpen) {
          this._popup.style.display = 'none';
          this._pill.style.display = 'flex';
        }
      }, 220);
    }

    isPopupOpen() { return Boolean(this._popupOpen); }
    isDragging() { return Boolean(this._dragState); }

    dispose() {
      if (this._injectedBadgeEl && this._injectedBadgeEl.parentNode) {
        this._injectedBadgeEl.parentNode.removeChild(this._injectedBadgeEl);
        this._injectedBadgeEl = null;
      }
    }
  }

  // =========================================================================
  // BOOTSTRAP & MAIN COORDINATOR
  // =========================================================================
  const cleanup = new CleanupManager();
  const errors = new ErrorHandler();
  const settings = new SettingsManager(errors);
  const chessCore = new ChessCore(null, errors);
  const boardDetector = new BoardDetector(errors);
  const fenManager = new FenManager(chessCore, errors);
  const humanCheck = new HumanCheckAnalyzer();
  const opponentCheck = new OpponentCheckAnalyzer();
  const engineManager = new EngineManager();
  engineManager.setChessCore(chessCore);
  const analysisManager = new AnalysisManager(chessCore, engineManager, settings, cleanup, errors);
  const autoMove = new AutoMoveController(boardDetector, chessCore, settings, cleanup, errors, {
    isMyClockRunning: () => boardDetector.isMyClockRunning(),
    getLiveAccuracy: () => humanCheck.getSummary(),
    getOpponentLastMoveMs: () => opponentCheck.getLastMoveMs(),
    onAutoDisabled: () => {
      settings.update({ autoMove: false });
      ui.updateAutoMoveButton('Auto: ERR');
      ui.setStatus('Auto Move off (gagal 10×)');
    }
  });

  let paused = false;
  let loadingChessJs = false;
  let seenPlacement = null;
  let lastAnalyzedPlacement = null;
  let lastSilentPlacement = null;
  let stableCount = 0;
  let debounceTimer = 0;
  let loopTimer = 0;
  let retryTimer = 0;
  let myTurnStartedAt = null;
  let oppTurnStartedAt = null;
  let pendingAutoMove = null;
  let lastAutoPlayAt = 0;
  let autoPlayTimer = 0;
  let lastOutcomeKey = null;
  let sessionWld = { win: 0, lose: 0, draw: 0 };
  const STABLE_FRAMES = 2;

  const ui = new OverlayUI(boardDetector, settings, engineManager, cleanup, errors, {
    onExit: () => stop(),
    onRefreshStats: () => {
      ui.updateMoveHistory(fenManager.getMoveHistory());
      ui.updateHumanCheck(humanCheck.getSummary());
      ui.updateOpponentCheck(opponentCheck.getSummary());
      ui.updatePersona(analysisManager.getPersona());
      ui.updateClock(boardDetector.readMyClockSeconds());
      ui.updateOutcome(lastOutcomeKey ? lastOutcomeKey.split(':')[0] : null, sessionWld);
    },
    onReset: () => {
      fenManager.reset();
      boardDetector.resetClockTracking();
      humanCheck.reset();
      opponentCheck.reset();
      analysisManager.resetCache();
      autoMove.reset();
      autoMove.resetGameErrorBudget();
      pendingAutoMove = null;
      cleanup.clearTimeout(autoPlayTimer);
      autoPlayTimer = 0;
      lastAutoPlayAt = 0;
      seenPlacement = null;
      lastAnalyzedPlacement = null;
      lastSilentPlacement = null;
      stableCount = 0;
      myTurnStartedAt = null;
      oppTurnStartedAt = null;
      ui.clearArrows();
      ui.updateMoveHistory([]);
      ui.updateHumanCheck(humanCheck.getSummary());
      ui.updateOpponentCheck(opponentCheck.getSummary());
      ui.setStatus('Reset');
      if (!chessCore.isReady()) ensureChessJs().then(() => processBoard(true));
      else cleanup.setTimeout(() => processBoard(true), 120);
    },
    onTogglePause: () => {
      paused = !paused;
      ui.updatePauseButton(paused);
      if (paused) {
        analysisManager.cancelActive();
        autoMove.cancelPending();
        pendingAutoMove = null;
        ui.clearArrows();
        ui.setStatus('Paused');
      } else {
        lastAnalyzedPlacement = null;
        stableCount = STABLE_FRAMES;
        processBoard(true);
      }
    },
    onLevelChange: (elo) => {
      analysisManager.updatePersona(elo);
      ui.updatePersona(analysisManager.getPersona());
      lastAnalyzedPlacement = null;
      stableCount = STABLE_FRAMES;
      processBoard(true);
    },
    onAutoMoveToggle: (on) => {
      autoMove.setEnabled(on);
      if (on) {
        lastAnalyzedPlacement = null;
        stableCount = STABLE_FRAMES;
        processBoard(true);
      }
    },
    onAutoPlayToggle: (on) => {
      if (!on) {
        cleanup.clearTimeout(autoPlayTimer);
        autoPlayTimer = 0;
      } else {
        lastAutoPlayAt = 0;
        processBoard(false);
      }
    }
  });

  function scheduleAutoPlayClick() {
    if (!settings.get().autoPlay || paused || cleanup.stopped) return;
    const now = Date.now();
    if (autoPlayTimer || now - lastAutoPlayAt < 3500) return;
    const delay = 900;
    autoPlayTimer = cleanup.setTimeout(() => {
      autoPlayTimer = 0;
      if (!settings.get().autoPlay || paused || cleanup.stopped) return;
      if (boardDetector.clickNewGameButton()) {
        lastAutoPlayAt = Date.now();
        pendingAutoMove = null;
        lastAnalyzedPlacement = null;
        seenPlacement = null;
        stableCount = 0;
        boardDetector.resetClockTracking();
        autoMove.resetGameErrorBudget();
        opponentCheck.reset();
        oppTurnStartedAt = null;
        ui.setStatus('Auto Play: cari game baru…');
      } else {
        // Button might still be rendering — retry shortly
        lastAutoPlayAt = Date.now() - 2900;
      }
    }, delay);
  }

  cleanup.onDispose(() => {
    cleanup.clearTimeout(autoPlayTimer);
    autoPlayTimer = 0;
    autoMove.setEnabled(false);
    analysisManager.cancelActive();
    ui.dispose();
  });

  async function processBoard(force = false) {
    if (cleanup.stopped || paused) return;
    if (!chessCore.isReady()) {
      ui.setStatus(loadingChessJs ? 'Memuat chess.js…' : 'chess.js gagal dimuat (RESET)');
      return;
    }

    const liveClockSec = boardDetector.readMyClockSeconds();
    ui.updateClock(liveClockSec);

    const gameRes = boardDetector.detectGameResult();
    if (gameRes && gameRes.over) {
      autoMove.cancelPending();
      analysisManager.cancelActive();
      ui.clearArrows();
      if (gameRes.outcome) {
        const outKey = `${gameRes.outcome}:${fenManager.getCurrentFen() || 'dom'}`;
        if (outKey !== lastOutcomeKey) {
          lastOutcomeKey = outKey;
          if (sessionWld[gameRes.outcome] !== undefined) sessionWld[gameRes.outcome]++;
        }
        ui.updateOutcome(gameRes.outcome, sessionWld);
      }
      boardDetector.resetClockTracking();
      ui.setStatus(gameRes.label);
      scheduleAutoPlayClick();
      return;
    }

    if (autoMove.isEnabled() && autoMove.hasPromotionDialog()) {
      autoMove.execute(null, fenManager.getCurrentFen(), liveClockSec);
      return;
    }

    const rd = boardDetector.readPieces();
    if (!rd.ok) {
      ui.setStatus(rd.reason === 'BOARD_NOT_FOUND' ? 'Papan tidak terdeteksi' : 'Menunggu papan…');
      return;
    }

    const placement = boardDetector.mapToPlacement(rd.map);
    ui.updatePreview(placement, rd.map);

    if (placement === seenPlacement) stableCount++;
    else {
      seenPlacement = placement;
      stableCount = 0;
      pendingAutoMove = null;
      autoMove.cancelPending();
      analysisManager.cancelActive();
    }

    const currentClock = liveClockSec;
    const oppClockSec = boardDetector.readOpponentClockSeconds();
    const domInc = boardDetector.detectTimeControlIncrement();
    analysisManager.observeClocks(liveClockSec, oppClockSec, domInc);

    const turboMode = !settings.get().humanTiming;
    const isFastClock = currentClock !== null && currentClock <= 65;
    const neededStable = turboMode ? 0 : (isFastClock ? 1 : STABLE_FRAMES);
    if (!force && stableCount < neededStable) return;

    const myColor = boardDetector.isFlipped() ? 'b' : 'w';
    const clockTurn = boardDetector.isMyTurnByClock();
    const myClockRunning = boardDetector.isMyClockRunning(liveClockSec, oppClockSec);

    // Strict gate: never analyze or auto-move unless MY own clock is actively running
    if (!myClockRunning) {
      pendingAutoMove = null;
      autoMove.cancelPending();
      analysisManager.cancelActive();
      ui.clearArrows();
      ui.setStatus(clockTurn === false ? 'Menunggu lawan…' : 'Menunggu timer jalan…');
      // Still allow FEN sync to keep move history up to date without marking position as analyzed
      if (placement !== lastSilentPlacement) {
        const silentSync = fenManager.syncPlacement(placement, rd.map, myColor);
        if (silentSync && silentSync.moveApplied) {
          ui.updateMoveHistory(fenManager.getMoveHistory());
          const moverColor = silentSync.moveApplied.color || (silentSync.turn === 'w' ? 'b' : 'w');
          if (moverColor === myColor) {
            const moveTimeMs = myTurnStartedAt ? (Date.now() - myTurnStartedAt) : null;
            humanCheck.recordPlayedMove({
              uci: silentSync.uci,
              lastEngineLines: analysisManager.getLastEngineLines(),
              timeMs: moveTimeMs
            });
            ui.updateHumanCheck(humanCheck.getSummary());
            myTurnStartedAt = null;
            if (!oppTurnStartedAt) oppTurnStartedAt = Date.now();
          } else {
            if (oppTurnStartedAt) {
              opponentCheck.recordOpponentMove(Date.now() - oppTurnStartedAt);
              ui.updateOpponentCheck(opponentCheck.getSummary());
            }
            oppTurnStartedAt = null;
          }
        }
        lastSilentPlacement = placement;
      }
      lastAnalyzedPlacement = null;
      return;
    }

    if (!force && placement === lastAnalyzedPlacement) {
      // Recover automatically if clock clearly highlights our turn while FEN turn got desynced
      const curFen = fenManager.getCurrentFen();
      if (clockTurn === true && curFen && curFen.split(' ')[1] !== myColor) {
        fenManager.forceTurn(myColor);
        lastAnalyzedPlacement = null;
      } else {
        // Retry queued auto-move automatically once popup is closed / unblocked
        if (autoMove.isEnabled() && pendingAutoMove && pendingAutoMove.placement === placement && !autoMove.isBusy()) {
          if (!ui.isDragging() && boardDetector.isMyClockRunning()) {
            autoMove.execute(pendingAutoMove.uci, pendingAutoMove.fen, currentClock, pendingAutoMove.context || null, pendingAutoMove.errorType || 'best').then(ok => {
              if (ok && pendingAutoMove && pendingAutoMove.placement === placement) {
                pendingAutoMove = null;
              }
            });
          }
        }
        return;
      }
    }

    const sync = fenManager.syncPlacement(placement, rd.map, myColor);
    if (sync.error || !sync.fen) { ui.setStatus('Posisi tidak valid'); return; }

    // If clock explicitly says it's our turn but FEN guessed opponent's turn, realign it
    if (clockTurn === true && sync.turn !== myColor) {
      const fixedFen = fenManager.forceTurn(myColor);
      if (fixedFen) {
        sync.fen = fixedFen;
        sync.turn = myColor;
        sync.status = chessCore.getGameStatus(fixedFen);
      }
    }

    // Record move history & Human Check metric whenever WE just played a move
    if (sync.moveApplied) {
      ui.updateMoveHistory(fenManager.getMoveHistory());
      const moverColor = sync.moveApplied.color || (sync.turn === 'w' ? 'b' : 'w');
      if (moverColor === myColor) {
        const moveTimeMs = myTurnStartedAt ? (Date.now() - myTurnStartedAt) : null;
        humanCheck.recordPlayedMove({
          uci: sync.uci,
          lastEngineLines: analysisManager.getLastEngineLines(),
          timeMs: moveTimeMs
        });
        ui.updateHumanCheck(humanCheck.getSummary());
        myTurnStartedAt = null;
        if (!oppTurnStartedAt) oppTurnStartedAt = Date.now();
      } else {
        if (oppTurnStartedAt) {
          opponentCheck.recordOpponentMove(Date.now() - oppTurnStartedAt);
          ui.updateOpponentCheck(opponentCheck.getSummary());
        }
        oppTurnStartedAt = null;
      }
    }

    if (sync.status && sync.status.checkmate) {
      lastAnalyzedPlacement = placement;
      analysisManager.cancelActive();
      ui.clearArrows();
      const out = sync.turn === myColor ? 'lose' : 'win';
      const outKey = `${out}:${sync.fen}`;
      if (outKey !== lastOutcomeKey) { lastOutcomeKey = outKey; sessionWld[out]++; }
      ui.updateOutcome(out, sessionWld);
      ui.setStatus(out === 'win' ? 'WIN • Checkmate' : 'LOSE • Checkmate');
      scheduleAutoPlayClick();
      return;
    }
    if (sync.status && sync.status.stalemate) {
      lastAnalyzedPlacement = placement;
      analysisManager.cancelActive();
      ui.clearArrows();
      const outKey = `draw:${sync.fen}`;
      if (outKey !== lastOutcomeKey) { lastOutcomeKey = outKey; sessionWld.draw++; }
      ui.updateOutcome('draw', sessionWld);
      ui.setStatus('DRAW • Stalemate');
      scheduleAutoPlayClick();
      return;
    }
    if (lastOutcomeKey) {
      // New active position started -> reset LIVE indicator while keeping W/L/D totals
      lastOutcomeKey = null;
      ui.updateOutcome(null, sessionWld);
    }

    // My clock is already confirmed running by the strict gate above.

    if (sync.turn !== myColor) {
      lastAnalyzedPlacement = placement;
      pendingAutoMove = null;
      autoMove.cancelPending();
      analysisManager.cancelActive();
      ui.clearArrows();
      ui.setStatus('Menunggu lawan…');
      return;
    }

    if (!myTurnStartedAt) myTurnStartedAt = Date.now();
    if (!force && !analysisManager.canRetry(sync.fen)) return;

    // Fast-path: check curated Gambit & Trap opening book (Alien Gambit, Stafford, Fried Liver, etc.)
    if (settings.get().autoMoveGambit) {
      const gambitHit = findGambitBookMove(fenManager.getMoveHistory(), chessCore, sync.fen);
      // Always play payoff trap moves ("!"), vary setup moves ~85% so openings aren't 100% cloned
      const isPayoffTrap = Boolean(gambitHit && gambitHit.name && gambitHit.name.includes('!'));
      if (gambitHit && (isPayoffTrap || Math.random() < 0.85)) {
        lastAnalyzedPlacement = placement;
        const bookMoves = [{ move: gambitHit.move, cp: 80, win: winProb(80), pct: Math.round(winProb(80)), cpLabel: 'TRAP' }];
        ui.setMoves(bookMoves, true);
        const gClk = liveClockSec !== null ? ` • ${Math.floor(liveClockSec / 60)}:${String(Math.floor(liveClockSec % 60)).padStart(2, '0')}` : '';
        ui.setStatus(`Giliranmu • ${gambitHit.name}${gClk}`);
        if (autoMove.isEnabled() && boardDetector.isMyClockRunning(liveClockSec, oppClockSec)) {
          pendingAutoMove = { uci: gambitHit.move, fen: sync.fen, placement, rank: 0, winDrop: 0, errorType: 'trap', context: null };
          if (!ui.isDragging()) {
            autoMove.execute(gambitHit.move, sync.fen, liveClockSec, null, 'trap').then(ok => {
              if (ok && pendingAutoMove && pendingAutoMove.placement === placement) {
                pendingAutoMove = null;
              }
            });
          }
        }
        return;
      }
    }

    lastAnalyzedPlacement = placement;
    ui.updateEngineInfo();

    const myClockSec = liveClockSec;
    const result = await analysisManager.analyze(sync.fen, rd.map, (msg) => {
      if (!cleanup.stopped && !paused) ui.setStatus(msg);
    }, myClockSec, fenManager.getLastMove());
    if (cleanup.stopped || paused || result.stale) return;

    ui.updateEngineInfo();

    if (!result.ok) {
      const retryMs = Math.max(150, result.retryMs || 250);
      const retrySec = ` (${(retryMs / 1000).toFixed(1)}s)`;
      if (result.reason === 'OFFLINE') ui.setStatus('Tidak ada koneksi internet');
      else if (result.reason === 'NO_LEGAL_MOVES') ui.setStatus('Respons engine ilegal');
      else ui.setStatus(`Retry${retrySec}`);
      lastAnalyzedPlacement = null;
      if (result.reason !== 'OFFLINE' && !cleanup.stopped && !paused) {
        cleanup.clearTimeout(retryTimer);
        retryTimer = cleanup.setTimeout(() => {
          retryTimer = 0;
          if (!cleanup.stopped && !paused) processBoard(false);
        }, retryMs + 15);
      }
      return;
    }

    const postCheck = boardDetector.readPieces();
    if (!postCheck.ok || boardDetector.mapToPlacement(postCheck.map) !== placement) {
      lastAnalyzedPlacement = null;
      return;
    }

    // Re-check game state & MY clock after async analysis so stale AutoMove never fires
    const postGameRes = boardDetector.detectGameResult();
    if (postGameRes && postGameRes.over) {
      autoMove.cancelPending();
      ui.clearArrows();
      ui.setStatus(postGameRes.label);
      return;
    }
    const postMyClock = boardDetector.readMyClockSeconds();
    const postOppClock = boardDetector.readOpponentClockSeconds();
    if (!boardDetector.isMyClockRunning(postMyClock, postOppClock)) {
      pendingAutoMove = null;
      autoMove.cancelPending();
      ui.clearArrows();
      lastAnalyzedPlacement = null;
      ui.setStatus(boardDetector.isMyTurnByClock() === false ? 'Menunggu lawan…' : 'Menunggu timer jalan…');
      return;
    }

    // Re-validate recommended moves against the current live FEN before rendering arrows
    const liveFen = fenManager.getCurrentFen();
    if (liveFen && chessCore.getGameStatus(liveFen).gameOver) {
      autoMove.cancelPending();
      ui.clearArrows();
      return;
    }
    const finalMoves = liveFen ? chessCore.filterLegalMoves(liveFen, result.moves) : result.moves;
    if (!finalMoves.length) {
      lastAnalyzedPlacement = null;
      return;
    }

    ui.setMoves(finalMoves, true);
    const clkStr = myClockSec !== null ? ` • ${Math.floor(myClockSec / 60)}:${String(Math.floor(myClockSec % 60)).padStart(2, '0')}` : '';
    ui.setStatus((sync.status && sync.status.inCheck ? 'Giliranmu (Skak!)' : 'Giliranmu') + clkStr);

    if (autoMove.isEnabled() && finalMoves && finalMoves[0] && finalMoves[0].move && boardDetector.isMyClockRunning(postMyClock, postOppClock)) {
      const choice = autoMove.selectCandidate(finalMoves, sync.status, result.context, Math.random, postMyClock);
      const chosenMove = (choice && choice.move && choice.move.move) ? choice.move.move : finalMoves[0].move;
      const errType = choice && choice.errorType ? choice.errorType : 'best';
      if (errType === 'inaccuracy' || errType === 'mistake' || errType === 'blunder') {
        const tagMap = { inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder aman' };
        ui.setStatus(`Giliranmu • ${tagMap[errType]}${clkStr}`);
      }
      pendingAutoMove = { uci: chosenMove, fen: sync.fen, placement, rank: choice ? choice.rank : 0, winDrop: choice ? choice.winDrop : 0, errorType: errType, context: result.context };
      if (!ui.isDragging()) {
        autoMove.execute(pendingAutoMove.uci, pendingAutoMove.fen, postMyClock, pendingAutoMove.context, pendingAutoMove.errorType).then(ok => {
          if (ok && pendingAutoMove && pendingAutoMove.placement === placement) {
            pendingAutoMove = null;
          }
        });
      }
    }
  }

  function scheduleDebouncedCheck() {
    cleanup.clearTimeout(debounceTimer);
    const turboMode = !settings.get().humanTiming;
    const clk = boardDetector.readMyClockSeconds();
    const wait = turboMode ? 10 : ((clk !== null && clk <= 65) ? 40 : 100);
    debounceTimer = cleanup.setTimeout(() => processBoard(false), wait);
  }

  let _observedBoardEl = null;
  let _boardObserver = null;

  function attachBoardObserver() {
    const bd = boardDetector.getBoard();
    if (!bd || bd === _observedBoardEl || typeof window.MutationObserver !== 'function') return;
    if (_boardObserver) {
      cleanup.unregisterObserver(_boardObserver);
      _boardObserver = null;
    }
    try {
      const mo = new window.MutationObserver(scheduleDebouncedCheck);
      mo.observe(bd, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
      cleanup.trackObserver(mo);
      _boardObserver = mo;
      _observedBoardEl = bd;
    } catch (e) { errors.capture('MUTATION_OBSERVER', e); }
  }

  function startHeartbeat() {
    let tickNum = 0;
    const step = () => {
      if (cleanup.stopped) return;
      tickNum++;
      if (tickNum % 3 === 0) {
        ui.updateProfile(boardDetector.detectProfile());
        attachBoardObserver();
      }
      processBoard(false);
      const turboMode = !settings.get().humanTiming;
      const clk = boardDetector.readMyClockSeconds();
      const interval = turboMode ? 80 : ((clk !== null && clk <= 65) ? 200 : 420);
      loopTimer = cleanup.setTimeout(step, interval);
    };
    loopTimer = cleanup.setTimeout(step, 400);
  }

  async function ensureChessJs() {
    if (chessCore.isReady() || loadingChessJs || cleanup.stopped) return chessCore.isReady();
    loadingChessJs = true;
    ui.setStatus('Memuat chess.js…');
    const ok = await chessCore.autoLoad((msg) => { if (!cleanup.stopped) ui.setStatus(msg); });
    loadingChessJs = false;
    if (ok && !cleanup.stopped) { ui.setStatus('Siap'); processBoard(true); }
    else if (!cleanup.stopped) ui.setStatus('chess.js gagal dimuat (CSP/offline)');
    return ok;
  }

  function stop() {
    if (cleanup.stopped) return;
    cleanup.clearTimeout(debounceTimer);
    cleanup.clearTimeout(loopTimer);
    cleanup.clearTimeout(retryTimer);
    cleanup.clearTimeout(autoPlayTimer);
    debounceTimer = 0;
    loopTimer = 0;
    retryTimer = 0;
    autoPlayTimer = 0;
    pendingAutoMove = null;
    cleanup.cleanup();
    window.__cv = null;
  }

  ui.updateProfile(boardDetector.detectProfile(true));
  ui.updateLevelButtons();
  ui.updateBadgeButtons();
  ui.updateHumanButton();
  ui.updateAutoMoveButton();
  ui.updateAutoPlayButton();
  ui.updateImperfectButton();
  ui.updateGambitButton();
  if (settings.get().autoMove) autoMove.setEnabled(true);
  ui.updatePersona(analysisManager.getPersona());
  ui.updateHumanCheck(humanCheck.getSummary());
  ui.updateOpponentCheck(opponentCheck.getSummary());
  ui.updateEngineInfo();
  attachBoardObserver();
  startHeartbeat();
  ensureChessJs();

  window.__cv = {
    version: '3.1.1',
    stop,
    setPersonality: (style) => {
      const ok = analysisManager.setPersonality(style);
      if (ok) ui.updatePersona(analysisManager.getPersona());
      return ok;
    },
    setAutoMoveVariety: ({ enabled, altChance, maxWinDrop } = {}) => {
      const patch = {};
      if (enabled !== undefined) patch.autoMoveVariety = Boolean(enabled);
      if (altChance !== undefined) patch.autoMoveAltChance = Number(altChance);
      if (maxWinDrop !== undefined) patch.autoMoveMaxWinDrop = Number(maxWinDrop);
      return settings.update(patch);
    },
    setGambitMode: (enabled) => {
      const res = settings.update({ autoMoveGambit: Boolean(enabled) });
      ui.updateGambitButton();
      return res;
    },
    setAccuracyTarget: ({ min, max, scaleByElo } = {}) => {
      const patch = {};
      if (min !== undefined) patch.autoMoveTargetAccMin = Number(min);
      if (max !== undefined) patch.autoMoveTargetAccMax = Number(max);
      if (scaleByElo !== undefined) patch.autoMoveScaleByElo = Boolean(scaleByElo);
      return settings.update(patch);
    },
    setImperfectPlay: ({ enabled, inaccuracyChance, mistakeChance, blunderChance, minSafeWinPct, minSafeCp } = {}) => {
      const patch = {};
      if (enabled !== undefined) patch.autoMoveImperfect = Boolean(enabled);
      if (inaccuracyChance !== undefined) patch.autoMoveInaccuracyChance = Number(inaccuracyChance);
      if (mistakeChance !== undefined) patch.autoMoveMistakeChance = Number(mistakeChance);
      if (blunderChance !== undefined) patch.autoMoveBlunderChance = Number(blunderChance);
      if (minSafeWinPct !== undefined) patch.autoMoveMinSafeWinPct = Number(minSafeWinPct);
      if (minSafeCp !== undefined) patch.autoMoveMinSafeCp = Number(minSafeCp);
      const res = settings.update(patch);
      ui.updateImperfectButton();
      return res;
    },
    getState: () => ({
      paused,
      fen: fenManager.getCurrentFen(),
      moveHistory: fenManager.getMoveHistory(),
      humanCheck: humanCheck.getSummary(),
      opponentCheck: opponentCheck.getSummary(),
      persona: analysisManager.getPersona(),
      wld: { ...sessionWld },
      engineState: engineManager.connectionState,
      engineSource: engineManager.lastSource,
      resources: cleanup.stats(),
      errors: errors.getHistory()
    }),
    modules: {
      CleanupManager,
      ErrorHandler,
      SettingsManager,
      ChessCore,
      BoardDetector,
      FenManager,
      HumanCheckAnalyzer,
      EngineManager,
      PositionContextAnalyzer,
      AdaptiveTimeManager,
      AnalysisManager,
      AutoMoveController,
      OverlayUI,
      computeThinkTime
    }
  };
})();
