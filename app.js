const HOLD_SECONDS = 10;
const TARGET_REPS = 10;
const VOICE_DUPLICATE_WINDOW_MS = 1500;
const GO_TRIGGER_DEBOUNCE_MS = 750;

const VOICE_UNAVAILABLE_MESSAGE =
  'Voice input unavailable in this browser. Use the on-screen controls.';
const WAKE_LOCK_UNAVAILABLE_MESSAGE =
  'Screen wake lock unavailable. Keep this tab visible during sessions.';
const MICROPHONE_STOP_FAILED_MESSAGE =
  'Could not stop the microphone. Close this tab to release it.';

const STATES = Object.freeze({
  SETUP: 'SETUP',
  CONFIRM: 'CONFIRM',
  WAITING: 'WAITING',
  HOLDING: 'HOLDING',
  COMPLETE: 'COMPLETE'
});

const MODES = Object.freeze({
  UNILATERAL: 'UNILATERAL',
  BILATERAL: 'BILATERAL'
});

const VISUAL_STATES = {
  [STATES.SETUP]: 'setup',
  [STATES.CONFIRM]: 'waiting-confirmation',
  [STATES.WAITING]: 'waiting-go',
  [STATES.HOLDING]: 'active',
  [STATES.COMPLETE]: 'complete'
};

const STATE_LABELS = {
  [STATES.SETUP]: 'SETUP',
  [STATES.CONFIRM]: 'CONFIRM',
  [STATES.WAITING]: 'WAITING FOR GO',
  [STATES.HOLDING]: 'HOLDING',
  [STATES.COMPLETE]: 'EXERCISE COMPLETE'
};

const session = {
  state: STATES.SETUP,
  mode: null,
  nextStepIndex: 0,
  countdown: null,
  transitionId: 0,
  voiceFeedback: null,
  microphoneStatus: 'Muted',
  lastPhrase: 'No phrase heard yet'
};

const dashboard = document.querySelector('#dashboard');
const phaseLabel = document.querySelector('#phase-label');
const legName = document.querySelector('#leg-name');
const repProgress = document.querySelector('#rep-progress');
const countdown = document.querySelector('#countdown');
const dashboardPrompt = document.querySelector('#dashboard-prompt');
const microphoneStatus = document.querySelector('#microphone-status');
const microphoneStatusContainer = document.querySelector('.microphone-status');
const lastPhrase = document.querySelector('#last-phrase');
const welcomeOverlay = document.querySelector('#welcome-overlay');
const startButton = document.querySelector('#start-button');
const welcomeUnilateralButton = document.querySelector('#welcome-unilateral-button');
const welcomeBilateralButton = document.querySelector('#welcome-bilateral-button');
const voiceToggle = document.querySelector('#voice-toggle');
const resetButton = document.querySelector('#reset-button');
const helpButton = document.querySelector('#help-button');
const commandHelp = document.querySelector('#command-help');
const exerciseControls = document.querySelector('#exercise-controls');
const unilateralModeButton = document.querySelector('#unilateral-mode-button');
const bilateralModeButton = document.querySelector('#bilateral-mode-button');
const confirmButton = document.querySelector('#confirm-button');
const cancelButton = document.querySelector('#cancel-button');
const holdButton = document.querySelector('#hold-button');
const redoButton = document.querySelector('#redo-button');
const nextButton = document.querySelector('#next-button');
const compatibilityBanner = document.querySelector('#compatibility-banner');
const sessionTime = document.querySelector('#session-time');

let holdTimerId = null;
let sessionClockIntervalId = null;
let sessionStartedAt = null;
let voiceFeedbackId = 0;
let voiceToggleId = 0;
let sessionStarted = false;
let wakeLockSentinel = null;
let wakeLockRequestPending = false;
let wakeLockUnavailable = false;
let microphoneStopFailed = false;
let lastVoicePhrase = '';
let lastVoicePhraseAt = Number.NEGATIVE_INFINITY;
const lastAcceptedTriggerAt = {
  manual: Number.NEGATIVE_INFINITY,
  manualConfirm: Number.NEGATIVE_INFINITY,
  manualHold: Number.NEGATIVE_INFINITY,
  voice: Number.NEGATIVE_INFINITY
};

const audioVoice = new window.AudioVoiceController({
  onStatus(status) {
    session.microphoneStatus = status;
    renderTranscript();
  },
  onTranscript(transcript) {
    session.lastPhrase = transcript;
    renderTranscript();
  },
  onIntent(intents, transcript) {
    handleVoiceIntents(intents, transcript);
  },
  onUnrecognized(transcript) {
    handleUnrecognizedVoice(transcript);
  },
  onError(error) {
    handleAudioError(error);
  }
});

const voiceInputAvailable = audioVoice.isSpeechRecognitionSupported();
let voiceEnabled = true;

function voiceCommandsAvailable() {
  return voiceEnabled && voiceInputAvailable;
}

function renderDashboard() {
  const workItem = getCurrentWorkItem();
  const visualState = VISUAL_STATES[session.state];
  const currentLeg = getCurrentLegLabel(workItem);
  const currentProgress = getCurrentProgress(workItem);
  const prompt = getDashboardPrompt(workItem);
  const showCountdown =
    session.state === STATES.HOLDING && Number.isInteger(session.countdown);

  document.body.dataset.state = visualState;
  phaseLabel.textContent = STATE_LABELS[session.state];
  legName.textContent = currentLeg;
  repProgress.textContent = currentProgress;
  dashboardPrompt.textContent = prompt;
  countdown.hidden = !showCountdown;
  countdown.textContent = showCountdown ? String(session.countdown) : '';
  renderExerciseControls();
  dashboard.setAttribute(
    'aria-label',
    `${STATE_LABELS[session.state]}. ${currentLeg}. ${currentProgress}. ${prompt}`
  );
}

function renderExerciseControls() {
  const isSetup = session.state === STATES.SETUP;
  const isConfirm = session.state === STATES.CONFIRM;
  const isWaiting = session.state === STATES.WAITING;

  exerciseControls.hidden = !sessionStarted;
  unilateralModeButton.hidden = !isSetup;
  bilateralModeButton.hidden = !isSetup;
  confirmButton.hidden = !isConfirm;
  cancelButton.hidden = !isConfirm;
  holdButton.hidden = !isWaiting;
  redoButton.hidden = !isWaiting;
  redoButton.disabled = session.nextStepIndex === 0;
  nextButton.hidden = isSetup || isConfirm;
}

function renderTranscript() {
  let status = session.microphoneStatus;

  if (!voiceEnabled) {
    status = microphoneStopFailed ? 'Stop failed' : 'Off';
  } else if (!voiceInputAvailable) {
    status = 'Unavailable';
  }

  microphoneStatus.textContent = status;
  microphoneStatusContainer.dataset.status = status.toLowerCase();
  lastPhrase.textContent = session.lastPhrase;
  voiceToggle.textContent = voiceEnabled ? 'Voice: On' : 'Voice: Off';
  voiceToggle.setAttribute('aria-pressed', String(voiceEnabled));
}

function render() {
  renderDashboard();
  renderTranscript();
  renderSessionClock();
}

function renderSessionClock() {
  const elapsedSeconds = getSessionElapsedSeconds();
  const hours = Math.floor(elapsedSeconds / 3600);
  const minutes = Math.floor((elapsedSeconds % 3600) / 60);
  const seconds = elapsedSeconds % 60;

  sessionTime.textContent =
    hours > 0
      ? `${formatTimePart(hours)}:${formatTimePart(minutes)}:${formatTimePart(seconds)}`
      : `${formatTimePart(Math.floor(elapsedSeconds / 60))}:${formatTimePart(seconds)}`;
  sessionTime.dateTime = `PT${elapsedSeconds}S`;
}

function getSessionElapsedSeconds() {
  if (sessionStartedAt === null) {
    return 0;
  }

  return Math.floor((getMonotonicTime() - sessionStartedAt) / 1000);
}

function formatTimePart(value) {
  return String(value).padStart(2, '0');
}

function startSessionClock() {
  sessionStartedAt = getMonotonicTime();
  renderSessionClock();

  if (sessionClockIntervalId === null) {
    sessionClockIntervalId = window.setInterval(renderSessionClock, 1000);
  }
}

function getCurrentWorkItem() {
  if (!session.mode) {
    return null;
  }

  if (session.mode === MODES.BILATERAL) {
    return {
      leg: 'BOTH LEGS',
      spokenLeg: 'Both legs',
      rep: session.nextStepIndex + 1
    };
  }

  const isLeftLeg = session.nextStepIndex % 2 === 0;

  return {
    leg: isLeftLeg ? 'LEFT LEG' : 'RIGHT LEG',
    spokenLeg: isLeftLeg ? 'Left leg' : 'Right leg',
    rep: Math.floor(session.nextStepIndex / 2) + 1
  };
}

function getCurrentLegLabel(workItem) {
  if (session.state === STATES.SETUP) {
    return 'CHOOSE MODE';
  }

  if (session.state === STATES.CONFIRM) {
    return session.mode === MODES.UNILATERAL ? 'UNILATERAL' : 'BOTH LEGS';
  }

  if (session.state === STATES.COMPLETE) {
    return 'BOTH LEGS';
  }

  return workItem ? workItem.leg : 'EXERCISE';
}

function getCurrentProgress(workItem) {
  if (session.state === STATES.SETUP) {
    return `${HOLD_SECONDS}-second holds | ${TARGET_REPS} target reps`;
  }

  if (session.state === STATES.CONFIRM) {
    const repDescription =
      session.mode === MODES.UNILATERAL ? 'reps each leg' : 'reps';
    return `${HOLD_SECONDS} seconds | ${TARGET_REPS} ${repDescription}`;
  }

  if (session.state === STATES.COMPLETE) {
    const repDescription =
      session.mode === MODES.UNILATERAL ? 'reps each leg complete' : 'reps complete';
    return `${TARGET_REPS} of ${TARGET_REPS} ${repDescription}`;
  }

  return workItem ? `Rep ${workItem.rep} of ${TARGET_REPS}` : '';
}

function getDashboardPrompt(workItem) {
  if (session.voiceFeedback) {
    return session.voiceFeedback;
  }

  if (session.state === STATES.SETUP) {
    return voiceCommandsAvailable()
      ? 'Say “unilateral” or “bilateral”, or choose a button.'
      : 'Choose unilateral or bilateral to begin.';
  }

  if (session.state === STATES.CONFIRM) {
    return voiceCommandsAvailable()
      ? 'Say “yes” to confirm or “no” to cancel, or use the buttons.'
      : 'Confirm or cancel using the buttons.';
  }

  if (session.state === STATES.WAITING) {
    return `${getWaitingPrompt(workItem)} Tap the screen or use Start Hold.`;
  }

  if (session.state === STATES.HOLDING) {
    return Number.isInteger(session.countdown) ? 'Hold steady.' : 'Preparing your hold.';
  }

  return voiceCommandsAvailable()
    ? 'Say “next” or use Next Exercise to start again.'
    : 'Use Next Exercise to start again.';
}

function getWaitingPrompt(workItem) {
  if (!workItem) {
    return 'Choose an exercise mode.';
  }

  if (session.mode === MODES.BILATERAL) {
    return `${workItem.spokenLeg}, rep ${workItem.rep}.${voiceCommandsAvailable() ? ' Say go when ready.' : ''}`;
  }

  const previousWorkItem = getWorkItemAt(session.nextStepIndex - 1);
  const legPrompt =
    previousWorkItem && previousWorkItem.leg !== workItem.leg
      ? `Switch to ${workItem.spokenLeg.toLowerCase()}`
      : workItem.spokenLeg;

  return `${legPrompt}, rep ${workItem.rep}.${voiceCommandsAvailable() ? ' Say go when ready.' : ''}`;
}

function getWorkItemAt(stepIndex) {
  if (stepIndex < 0 || !session.mode) {
    return null;
  }

  if (session.mode === MODES.BILATERAL) {
    return { leg: 'BOTH LEGS' };
  }

  return {
    leg: stepIndex % 2 === 0 ? 'LEFT LEG' : 'RIGHT LEG'
  };
}

function getTotalSteps() {
  return session.mode === MODES.UNILATERAL ? TARGET_REPS * 2 : TARGET_REPS;
}

function getSetupPrompt() {
  return voiceInputAvailable
    ? 'Ready. Say unilateral or bilateral to begin.'
    : 'Ready. Choose unilateral or bilateral to begin.';
}

function getConfirmationPrompt() {
  if (session.mode === MODES.UNILATERAL) {
    return `Got it, unilateral. ${HOLD_SECONDS} seconds, ${TARGET_REPS} reps each leg. Confirm?`;
  }

  return `Got it, bilateral. ${HOLD_SECONDS} seconds, ${TARGET_REPS} reps. Confirm?`;
}

function getCompletionPrompt() {
  return voiceInputAvailable
    ? 'Exercise complete! Say next to start another.'
    : 'Exercise complete! Use Next Exercise to start another.';
}

function isCurrentTransition(transitionId) {
  return session.transitionId === transitionId;
}

function transitionTo(nextState) {
  clearHoldTimer();
  session.transitionId += 1;
  session.state = nextState;
  session.countdown = null;
  session.voiceFeedback = null;
  voiceFeedbackId += 1;
  const transitionId = session.transitionId;

  renderDashboard();
  audioVoice.cancelSpeech();
  void enterState(nextState, transitionId).catch((error) => {
    if (isCurrentTransition(transitionId)) {
      handleAudioError(error);
    }
  });
}

async function enterState(state, transitionId) {
  if (state === STATES.SETUP) {
    await audioVoice.stopListening();

    if (isCurrentTransition(transitionId)) {
      await speakAndListen(getSetupPrompt(), transitionId);
    }

    return;
  }

  if (state === STATES.CONFIRM) {
    await speakAndListen(getConfirmationPrompt(), transitionId);
    return;
  }

  if (state === STATES.WAITING) {
    await speakAndListen(getWaitingPrompt(getCurrentWorkItem()), transitionId);
    return;
  }

  if (state === STATES.HOLDING) {
    await enterHold(transitionId);
    return;
  }

  await speakAndListen(getCompletionPrompt(), transitionId);
}

async function speakAndListen(text, transitionId) {
  try {
    await audioVoice.speak(text);
  } catch (error) {
    if (isCurrentTransition(transitionId)) {
      handleAudioError(error);
    }
  }

  if (isCurrentTransition(transitionId) && voiceInputAvailable) {
    audioVoice.startListening();
  }
}

async function enterHold(transitionId) {
  try {
    const holdStarted = await audioVoice.startHold();

    if (!holdStarted || !isCurrentTransition(transitionId)) {
      return;
    }
  } catch (error) {
    if (!isCurrentTransition(transitionId)) {
      return;
    }

    handleAudioError(error);

    try {
      await audioVoice.stopListening();
    } catch (stopError) {
      if (isCurrentTransition(transitionId)) {
        handleAudioError(stopError);
      }

      return;
    }

    if (isCurrentTransition(transitionId)) {
      transitionTo(STATES.WAITING);
    }

    return;
  }

  session.countdown = HOLD_SECONDS;
  renderDashboard();
  updateHoldCountdown(transitionId, getMonotonicTime());
}

function updateHoldCountdown(transitionId, holdStartedAt) {
  if (!isCurrentTransition(transitionId)) {
    return;
  }

  const currentTime = getMonotonicTime();
  const elapsedSeconds = Math.floor((currentTime - holdStartedAt) / 1000);
  const secondsRemaining = Math.max(0, HOLD_SECONDS - elapsedSeconds);

  if (secondsRemaining !== session.countdown) {
    session.countdown = secondsRemaining;
    renderDashboard();

    if (secondsRemaining >= 1 && secondsRemaining <= 3) {
      void audioVoice.speak(String(secondsRemaining)).catch(handleAudioError);
    }
  }

  if (secondsRemaining === 0) {
    holdTimerId = null;
    void completeHold(transitionId);
    return;
  }

  const elapsedWholeSeconds = HOLD_SECONDS - secondsRemaining;
  const nextTickAt = holdStartedAt + (elapsedWholeSeconds + 1) * 1000;
  holdTimerId = window.setTimeout(
    () => updateHoldCountdown(transitionId, holdStartedAt),
    Math.max(1, nextTickAt - getMonotonicTime())
  );
}

async function completeHold(transitionId) {
  try {
    await audioVoice.finishHold({
      speechText: 'Relax.',
      resumeListening: false
    });
  } catch (error) {
    if (isCurrentTransition(transitionId)) {
      handleAudioError(error);
    }
  }

  if (!isCurrentTransition(transitionId)) {
    return;
  }

  session.nextStepIndex += 1;
  const nextState =
    session.nextStepIndex >= getTotalSteps() ? STATES.COMPLETE : STATES.WAITING;
  transitionTo(nextState);
}

function getMonotonicTime() {
  return window.performance && typeof window.performance.now === 'function'
    ? window.performance.now()
    : Date.now();
}

function clearHoldTimer() {
  if (holdTimerId === null) {
    return;
  }

  window.clearTimeout(holdTimerId);
  holdTimerId = null;
}

function beginSession() {
  welcomeOverlay.hidden = true;
  sessionStarted = true;
  document.body.dataset.sessionStarted = 'true';
  startSessionClock();
  session.mode = null;
  session.nextStepIndex = 0;
  void requestScreenWakeLock();
  audioVoice.unlockAudio().catch(handleAudioError);
  transitionTo(STATES.SETUP);
  dashboard.focus();
}

function startNewExercise() {
  session.mode = null;
  session.nextStepIndex = 0;
  session.countdown = null;
  transitionTo(STATES.SETUP);
}

function selectMode(mode) {
  session.mode = mode;
  session.nextStepIndex = 0;
  transitionTo(STATES.CONFIRM);
}

function startWithMode(mode) {
  beginSession();
  selectMode(mode);
}

function redoRep() {
  if (session.state !== STATES.WAITING) {
    return;
  }

  session.nextStepIndex = Math.max(0, session.nextStepIndex - 1);
  transitionTo(STATES.WAITING);
}

function beginHold(source = 'voice') {
  if (session.state !== STATES.WAITING) {
    return;
  }

  if (!acceptTrigger(source)) {
    return;
  }

  transitionTo(STATES.HOLDING);
}

function acceptTrigger(source) {
  const now = getMonotonicTime();

  if (now - lastAcceptedTriggerAt[source] < GO_TRIGGER_DEBOUNCE_MS) {
    return false;
  }

  lastAcceptedTriggerAt[source] = now;
  return true;
}

function confirmMode(source = 'voice') {
  if (session.state !== STATES.CONFIRM) {
    return;
  }

  if (!acceptTrigger(source)) {
    return;
  }

  session.nextStepIndex = 0;
  transitionTo(STATES.WAITING);
}

function handleVoiceIntents(intents, transcript = '') {
  if (!voiceEnabled) {
    return;
  }

  if (isDuplicateVoiceEvent(intents, transcript)) {
    return;
  }

  if (session.state === STATES.SETUP) {
    const mode = getRequestedMode(intents);

    if (mode) {
      selectMode(mode);
    } else {
      announceVoiceFeedback();
    }

    return;
  }

  if (session.state === STATES.CONFIRM) {
    if (intents.includes('CANCEL_OR_NO')) {
      session.mode = null;
      session.nextStepIndex = 0;
      transitionTo(STATES.SETUP);
      return;
    }

    if (intents.includes('CONFIRM_OR_GO')) {
      confirmMode('voice');
    } else {
      announceVoiceFeedback();
    }

    return;
  }

  if (session.state === STATES.WAITING) {
    if (intents.includes('NEXT_EXERCISE')) {
      startNewExercise();
      return;
    }

    if (intents.includes('REDO')) {
      redoRep();
      return;
    }

    if (intents.includes('CONFIRM_OR_GO')) {
      beginHold('voice');
    } else {
      announceVoiceFeedback();
    }

    return;
  }

  if (session.state === STATES.COMPLETE) {
    if (intents.includes('NEXT_EXERCISE')) {
      startNewExercise();
      return;
    }

    const mode = getRequestedMode(intents);

    if (mode) {
      selectMode(mode);
    } else {
      announceVoiceFeedback();
    }
  }
}

function handleUnrecognizedVoice(transcript) {
  if (!voiceEnabled || isDuplicateVoiceEvent([], transcript)) {
    return;
  }

  announceVoiceFeedback();
}

function announceVoiceFeedback() {
  const feedback = getVoiceFeedback();

  if (!feedback) {
    return;
  }

  session.voiceFeedback = feedback;
  const feedbackId = ++voiceFeedbackId;
  const transitionId = session.transitionId;
  renderDashboard();

  void audioVoice.speak(feedback)
    .catch(handleAudioError)
    .finally(() => {
      if (
        isCurrentTransition(transitionId) &&
        voiceFeedbackId === feedbackId
      ) {
        session.voiceFeedback = null;
        renderDashboard();
      }
    });
}

function getVoiceFeedback() {
  if (session.state === STATES.SETUP) {
    return "I didn't catch that. Say unilateral or bilateral to begin.";
  }

  if (session.state === STATES.CONFIRM) {
    return "I didn't catch that. Say yes to confirm or no to cancel.";
  }

  if (session.state === STATES.WAITING) {
    return "I didn't catch that. Say go when ready, or say redo or next.";
  }

  if (session.state === STATES.COMPLETE) {
    return "I didn't catch that. Say next, unilateral, or bilateral to start again.";
  }

  return null;
}

function getRequestedMode(intents) {
  const requestsUnilateral = intents.includes(MODES.UNILATERAL);
  const requestsBilateral = intents.includes(MODES.BILATERAL);

  if (requestsUnilateral === requestsBilateral) {
    return null;
  }

  return requestsUnilateral ? MODES.UNILATERAL : MODES.BILATERAL;
}

function isDuplicateVoiceEvent(intents, transcript) {
  const normalizedPhrase = (transcript || intents.join(' '))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const now = getMonotonicTime();

  if (
    normalizedPhrase === lastVoicePhrase &&
    now - lastVoicePhraseAt < VOICE_DUPLICATE_WINDOW_MS
  ) {
    return true;
  }

  lastVoicePhrase = normalizedPhrase;
  lastVoicePhraseAt = now;
  return false;
}

function handleAudioError(error) {
  if (error.name === 'AbortError') {
    return;
  }

  session.microphoneStatus = 'Muted';
  session.lastPhrase = error.message;
  renderTranscript();
}

function renderCompatibilityBanner() {
  const messages = [];

  if (!voiceInputAvailable) {
    messages.push(VOICE_UNAVAILABLE_MESSAGE);
  }

  if (wakeLockUnavailable) {
    messages.push(WAKE_LOCK_UNAVAILABLE_MESSAGE);
  }

  if (microphoneStopFailed) {
    messages.push(MICROPHONE_STOP_FAILED_MESSAGE);
  }

  compatibilityBanner.textContent = messages.join(' ');
  compatibilityBanner.hidden = messages.length === 0;
}

async function requestScreenWakeLock() {
  if (
    !sessionStarted ||
    document.visibilityState === 'hidden' ||
    wakeLockRequestPending
  ) {
    return;
  }

  if (wakeLockSentinel && !wakeLockSentinel.released) {
    return;
  }

  const wakeLock = window.navigator && window.navigator.wakeLock;

  if (!wakeLock || typeof wakeLock.request !== 'function') {
    wakeLockUnavailable = true;
    renderCompatibilityBanner();
    return;
  }

  wakeLockRequestPending = true;

  try {
    const sentinel = await wakeLock.request('screen');

    if (document.visibilityState === 'hidden') {
      await sentinel.release();
      return;
    }

    wakeLockSentinel = sentinel;
    wakeLockUnavailable = false;
    sentinel.addEventListener('release', () => {
      if (wakeLockSentinel === sentinel) {
        wakeLockSentinel = null;
      }
    }, { once: true });
  } catch {
    wakeLockUnavailable = true;
  } finally {
    wakeLockRequestPending = false;
    renderCompatibilityBanner();
  }
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;

    if (sentinel && !sentinel.released) {
      sentinel.release().catch(() => {
        wakeLockUnavailable = true;
        renderCompatibilityBanner();
      });
    }

    return;
  }

  renderSessionClock();

  if (sessionStarted) {
    void requestScreenWakeLock();
  }
}

function handleManualDashboardActivation() {
  if (session.state === STATES.WAITING) {
    beginHold('manual');
    return;
  }

  if (!voiceCommandsAvailable() && session.state === STATES.CONFIRM) {
    confirmMode('manual');
    return;
  }

  if (!voiceCommandsAvailable() && session.state === STATES.COMPLETE) {
    startNewExercise();
  }
}

function toggleVoice() {
  voiceEnabled = !voiceEnabled;
  const toggleId = ++voiceToggleId;
  microphoneStopFailed = false;
  session.voiceFeedback = null;
  voiceFeedbackId += 1;
  void audioVoice.setVoiceEnabled(voiceEnabled).catch((error) => {
    if (toggleId !== voiceToggleId) {
      return;
    }

    microphoneStopFailed = !voiceEnabled;
    handleAudioError(error);
    renderCompatibilityBanner();
    renderTranscript();
  });

  if (voiceCommandsAvailable() && sessionStarted && session.state !== STATES.HOLDING) {
    audioVoice.startListening();
  }

  renderDashboard();
  renderTranscript();
  renderCompatibilityBanner();
}

function toggleHelp() {
  commandHelp.hidden = !commandHelp.hidden;
  helpButton.setAttribute('aria-expanded', String(!commandHelp.hidden));
}

function isInteractiveTarget(target) {
  return target instanceof Element &&
    target.closest('button, a, input, select, textarea, [contenteditable="true"]') !== null;
}

function handleKeyboardInput(event) {
  if (event.code === 'Escape' && !commandHelp.hidden) {
    commandHelp.hidden = true;
    helpButton.setAttribute('aria-expanded', 'false');
    helpButton.focus();
    return;
  }

  if (
    (event.code !== 'Space' && event.code !== 'Enter') ||
    isInteractiveTarget(event.target)
  ) {
    return;
  }

  if (
    session.state !== STATES.WAITING &&
    (voiceCommandsAvailable() ||
      (session.state !== STATES.CONFIRM && session.state !== STATES.COMPLETE))
  ) {
    return;
  }

  event.preventDefault();
  handleManualDashboardActivation();
}

startButton.addEventListener('click', beginSession);
welcomeUnilateralButton.addEventListener('click', () => startWithMode(MODES.UNILATERAL));
welcomeBilateralButton.addEventListener('click', () => startWithMode(MODES.BILATERAL));
voiceToggle.addEventListener('click', toggleVoice);
resetButton.addEventListener('click', startNewExercise);
helpButton.addEventListener('click', toggleHelp);
unilateralModeButton.addEventListener('click', () => selectMode(MODES.UNILATERAL));
bilateralModeButton.addEventListener('click', () => selectMode(MODES.BILATERAL));
confirmButton.addEventListener('click', () => confirmMode('manualConfirm'));
cancelButton.addEventListener('click', startNewExercise);
holdButton.addEventListener('click', () => beginHold('manualHold'));
redoButton.addEventListener('click', redoRep);
nextButton.addEventListener('click', startNewExercise);
dashboard.addEventListener('click', handleManualDashboardActivation);
document.addEventListener('keydown', handleKeyboardInput);
document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('pagehide', () => {
  session.transitionId += 1;
  clearHoldTimer();
  audioVoice.cancelSpeech();
  audioVoice.stopListening().catch(handleAudioError);
});

render();
renderCompatibilityBanner();
