(() => {
  'use strict';

  const STORAGE_KEY = 'lotr_focus_timer_v1';
  const RING_CIRCUMFERENCE = 2 * Math.PI * 98; // Matches r="98" in index.html

  const MODES = {
    focus: { defaultMinutes: 25 },
    shortBreak: { defaultMinutes: 5 },
    longBreak: { defaultMinutes: 15 },
  };

  const THEME_ORDER = ['parchment', 'rivendell', 'mordor'];
  const THEMES = {
    parchment: {
      label: 'Shire Parchment',
      themeColor: '#ede1c7',
      modes: {
        focus: 'Tending the Shire',
        shortBreak: 'Second Breakfast',
        longBreak: 'Green Dragon Rest',
      },
    },
    rivendell: {
      label: 'Rivendell Night',
      themeColor: '#0e1612',
      modes: {
        focus: 'Council of Elrond',
        shortBreak: 'Lembas Break',
        longBreak: 'Rest in Imladris',
      },
    },
    mordor: {
      label: 'Mordor Ash',
      themeColor: '#0d0807',
      modes: {
        focus: "Sauron's Forge",
        shortBreak: 'Maggoty Bread',
        longBreak: 'Camp in Gorgoroth',
      },
    },
  };

  const DEFAULT_STATE = {
    durations: { focus: 25, shortBreak: 5, longBreak: 15 },
    soundEnabled: true,
    theme: 'parchment',
    history: [],
  };

  // DOM references
  const rootEl = document.documentElement;
  const themeColorMeta = document.getElementById('theme-color-meta');
  const installBtn = document.getElementById('install-btn');
  const themeToggleBtn = document.getElementById('theme-toggle');
  const modeTabs = Array.from(document.querySelectorAll('.mode-tab'));
  const settingsModeLabels = Array.from(document.querySelectorAll('[data-mode-label]'));
  const dialContainer = document.getElementById('dial-container');
  const ringProgress = document.getElementById('ring-progress');
  const modeCaption = document.getElementById('mode-caption');
  const timeDisplay = document.getElementById('time-display');
  const statusBadge = document.getElementById('status-badge');
  const startPauseBtn = document.getElementById('start-pause-btn');
  const resetBtn = document.getElementById('reset-btn');
  const skipBtn = document.getElementById('skip-btn');

  const settingsForm = document.getElementById('settings-form');
  const inputFocus = document.getElementById('input-focus');
  const inputShortBreak = document.getElementById('input-short-break');
  const inputLongBreak = document.getElementById('input-long-break');
  const inputSound = document.getElementById('input-sound');
  const settingsFeedback = document.getElementById('settings-feedback');

  const logSummary = document.getElementById('log-summary');
  const questLogList = document.getElementById('quest-log-list');
  const clearLogBtn = document.getElementById('clear-log-btn');

  // Persisted + runtime state
  let saved = loadSavedState();
  let currentMode = 'focus';
  let completedFocusCount = 0;
  let totalDurationMs = saved.durations[currentMode] * 60 * 1000;
  let remainingMs = totalDurationMs;
  let isRunning = false;
  let endTimeMs = null;
  let tickIntervalId = null;
  let deferredInstallPrompt = null;
  let wakeLock = null;
  let sharedAudioCtx = null;

  function loadSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        durations: {
          focus: clampInt(parsed?.durations?.focus, 1, 180, DEFAULT_STATE.durations.focus),
          shortBreak: clampInt(parsed?.durations?.shortBreak, 1, 60, DEFAULT_STATE.durations.shortBreak),
          longBreak: clampInt(parsed?.durations?.longBreak, 1, 90, DEFAULT_STATE.durations.longBreak),
        },
        soundEnabled: typeof parsed?.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
        theme: Object.hasOwn(THEMES, parsed?.theme) ? parsed.theme : DEFAULT_STATE.theme,
        history: Array.isArray(parsed?.history) ? parsed.history.slice(0, 50) : [],
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function persistState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // Ignore storage quota errors in restricted browsing contexts.
    }
  }

  function clampInt(value, min, max, fallback) {
    const num = Number.parseInt(value, 10);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  }

  function formatTime(ms) {
    const totalSeconds = Math.ceil(Math.max(0, ms) / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function getModeLabel(mode, theme = saved.theme) {
    const activeTheme = Object.hasOwn(THEMES, theme) ? theme : DEFAULT_STATE.theme;
    return THEMES[activeTheme].modes[mode] ?? '';
  }

  function getNextTheme(theme) {
    const idx = THEME_ORDER.indexOf(theme);
    return THEME_ORDER[(idx + 1) % THEME_ORDER.length];
  }

  function renderModeLabels() {
    for (const tab of modeTabs) {
      tab.textContent = getModeLabel(tab.dataset.mode);
    }
    for (const labelEl of settingsModeLabels) {
      labelEl.textContent = getModeLabel(labelEl.dataset.modeLabel);
    }
  }

  function applyTheme(theme) {
    saved.theme = Object.hasOwn(THEMES, theme) ? theme : DEFAULT_STATE.theme;
    rootEl.setAttribute('data-theme', saved.theme);
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', THEMES[saved.theme].themeColor);
    }
    const nextTheme = getNextTheme(saved.theme);
    themeToggleBtn.textContent = THEMES[nextTheme].label;
    themeToggleBtn.setAttribute('aria-label', `Switch to ${THEMES[nextTheme].label} theme`);
    renderModeLabels();
    persistState();
    renderTimer();
  }

  function syncSettingsInputs() {
    inputFocus.value = saved.durations.focus;
    inputShortBreak.value = saved.durations.shortBreak;
    inputLongBreak.value = saved.durations.longBreak;
    inputSound.checked = saved.soundEnabled;
  }

  function renderTimer() {
    const formatted = formatTime(remainingMs);
    const modeLabel = getModeLabel(currentMode);
    timeDisplay.textContent = formatted;
    modeCaption.textContent = modeLabel;
    document.title = `${formatted} — ${modeLabel} | Chronicle of the Ring`;

    const progress = totalDurationMs > 0 ? 1 - remainingMs / totalDurationMs : 1;
    const offset = RING_CIRCUMFERENCE * Math.min(1, Math.max(0, progress));
    ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    ringProgress.style.strokeDashoffset = String(offset);

    dialContainer.classList.toggle('is-running', isRunning);
    if (isRunning) {
      statusBadge.textContent = 'Underway';
      startPauseBtn.textContent = 'Pause Quest';
    } else if (remainingMs === 0) {
      statusBadge.textContent = 'Complete';
      startPauseBtn.textContent = 'Begin Quest';
    } else if (remainingMs < totalDurationMs) {
      statusBadge.textContent = 'Paused';
      startPauseBtn.textContent = 'Resume Quest';
    } else {
      statusBadge.textContent = 'Ready';
      startPauseBtn.textContent = currentMode === 'focus' ? 'Begin Quest' : 'Begin Rest';
    }
  }

  function renderHistory() {
    const count = saved.history.length;
    logSummary.textContent = `${count} completed ${count === 1 ? 'session' : 'sessions'}`;
    questLogList.textContent = '';

    if (count === 0) {
      const empty = document.createElement('li');
      empty.className = 'quest-log-empty';
      empty.textContent = 'No quests recorded yet. Begin your first journey!';
      questLogList.appendChild(empty);
      return;
    }

    for (const entry of saved.history) {
      const item = document.createElement('li');
      item.className = 'quest-log-item';

      const modeEl = document.createElement('span');
      modeEl.className = 'quest-log-mode';
      modeEl.textContent = entry.label;

      const metaEl = document.createElement('span');
      metaEl.className = 'quest-log-meta';
      metaEl.textContent = `${entry.minutes}m · ${entry.time}`;

      item.append(modeEl, metaEl);
      questLogList.appendChild(item);
    }
  }

  function stopInterval() {
    if (tickIntervalId !== null) {
      clearInterval(tickIntervalId);
      tickIntervalId = null;
    }
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch {
      // Ignore wake lock errors when battery saver or browser policy blocks it.
    }
  }

  async function releaseWakeLock() {
    if (!wakeLock) return;
    try {
      await wakeLock.release();
    } catch {
      // Ignore release errors.
    } finally {
      wakeLock = null;
    }
  }

  function unlockAudio() {
    if (!saved.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx) {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === 'suspended') {
        sharedAudioCtx.resume().catch(() => {});
      }
    } catch {
      // Ignore audio errors.
    }
  }

  function switchMode(mode) {
    if (!MODES[mode]) return;
    stopInterval();
    releaseWakeLock();
    isRunning = false;
    endTimeMs = null;
    currentMode = mode;
    totalDurationMs = saved.durations[mode] * 60 * 1000;
    remainingMs = totalDurationMs;

    for (const tab of modeTabs) {
      const active = tab.dataset.mode === mode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }

    renderTimer();
  }

  function startTimer() {
    if (isRunning) return;
    if (remainingMs <= 0) {
      remainingMs = totalDurationMs;
    }
    unlockAudio();
    requestWakeLock();
    isRunning = true;
    endTimeMs = Date.now() + remainingMs;
    stopInterval();
    tickIntervalId = setInterval(tick, 200);
    renderTimer();
  }

  function pauseTimer() {
    if (!isRunning) return;
    remainingMs = Math.max(0, endTimeMs - Date.now());
    isRunning = false;
    endTimeMs = null;
    stopInterval();
    releaseWakeLock();
    renderTimer();
  }

  function resetTimer() {
    stopInterval();
    releaseWakeLock();
    isRunning = false;
    endTimeMs = null;
    totalDurationMs = saved.durations[currentMode] * 60 * 1000;
    remainingMs = totalDurationMs;
    renderTimer();
  }

  function getNextMode(completedMode) {
    if (completedMode === 'focus') {
      return completedFocusCount % 4 === 0 ? 'longBreak' : 'shortBreak';
    }
    return 'focus';
  }

  function playElvenChime() {
    if (!saved.soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx) {
        sharedAudioCtx = new AudioCtx();
      }
      if (sharedAudioCtx.state === 'suspended') {
        sharedAudioCtx.resume().catch(() => {});
      }
      const ctx = sharedAudioCtx;
      const notes = [523.25, 659.25, 783.99]; // Warm C5-E5-G5 harmonic bell
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const startAt = ctx.currentTime + idx * 0.14;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.9);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startAt);
        osc.stop(startAt + 0.95);
      });
    } catch {
      // Ignore audio errors if blocked by browser autoplay policy.
    }
  }

  function completeSession({ recordHistory }) {
    stopInterval();
    releaseWakeLock();
    isRunning = false;
    endTimeMs = null;
    remainingMs = 0;

    if (recordHistory) {
      if (currentMode === 'focus') {
        completedFocusCount += 1;
      }
      const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      saved.history.unshift({
        mode: currentMode,
        label: getModeLabel(currentMode),
        minutes: saved.durations[currentMode],
        time: nowLabel,
      });
      saved.history = saved.history.slice(0, 50);
      persistState();
      renderHistory();
      playElvenChime();
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate([180, 90, 260]);
      }
    }

    switchMode(getNextMode(currentMode));
  }

  function tick() {
    if (!isRunning || endTimeMs === null) return;
    remainingMs = Math.max(0, endTimeMs - Date.now());
    if (remainingMs <= 0) {
      completeSession({ recordHistory: true });
      return;
    }
    renderTimer();
  }

  // Event listeners
  if (installBtn) {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      installBtn.hidden = false;
    });

    installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      installBtn.hidden = true;
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      installBtn.hidden = true;
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isRunning) {
      tick();
      requestWakeLock();
    }
  });

  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  themeToggleBtn.addEventListener('click', () => {
    applyTheme(getNextTheme(saved.theme));
  });

  modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode));
  });

  startPauseBtn.addEventListener('click', () => {
    if (isRunning) pauseTimer();
    else startTimer();
  });

  resetBtn.addEventListener('click', resetTimer);

  skipBtn.addEventListener('click', () => {
    completeSession({ recordHistory: false });
  });

  settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saved.durations = {
      focus: clampInt(inputFocus.value, 1, 180, 25),
      shortBreak: clampInt(inputShortBreak.value, 1, 60, 5),
      longBreak: clampInt(inputLongBreak.value, 1, 90, 15),
    };
    saved.soundEnabled = Boolean(inputSound.checked);
    syncSettingsInputs();
    persistState();

    if (!isRunning) {
      totalDurationMs = saved.durations[currentMode] * 60 * 1000;
      remainingMs = totalDurationMs;
      renderTimer();
    }

    settingsFeedback.textContent = 'Saved to the Council scrolls.';
    setTimeout(() => {
      settingsFeedback.textContent = '';
    }, 2500);
  });

  clearLogBtn.addEventListener('click', () => {
    saved.history = [];
    persistState();
    renderHistory();
  });

  document.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (event.code === 'Space' && tag !== 'BUTTON') {
      event.preventDefault();
      if (isRunning) pauseTimer();
      else startTimer();
    } else if (event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      resetTimer();
    }
  });

  // Initial render
  applyTheme(saved.theme);
  syncSettingsInputs();
  renderHistory();
  renderTimer();
})();
