(function exposeAudioVoiceController(scope) {
  const INTENT_KEYWORDS = [
    {
      intent: 'UNILATERAL',
      keywords: ['unilateral', 'single', 'one leg']
    },
    {
      intent: 'BILATERAL',
      keywords: ['bilateral', 'both', 'together']
    },
    {
      intent: 'CONFIRM_OR_GO',
      keywords: ['yes', 'yeah', 'go', 'start', 'ready']
    },
    {
      intent: 'CANCEL_OR_NO',
      keywords: ['no', 'cancel', 'stop']
    },
    {
      intent: 'REDO',
      keywords: ['redo', 'again']
    },
    {
      intent: 'NEXT_EXERCISE',
      keywords: ['next', 'reset']
    }
  ];

  const PREFERRED_VOICE_NAMES = [
    'ava',
    'allison',
    'samantha',
    'victoria',
    'karen',
    'jenny',
    'zira',
    'aria',
    'joanna',
    'moira',
    'salli',
    'tessa',
    'fiona',
    'google us english'
  ];

  const RECOGNITION_RESTART_DELAY_MS = 250;
  const RECOGNITION_STOP_TIMEOUT_MS = 2000;
  const SPEECH_TIMEOUT_BASE_MS = 8000;
  const SPEECH_TIMEOUT_PER_CHARACTER_MS = 120;

  class AudioVoiceController {
    constructor(callbacks = {}) {
      this.scope = scope;
      this.onStatus = callbacks.onStatus || (() => {});
      this.onTranscript = callbacks.onTranscript || (() => {});
      this.onIntent = callbacks.onIntent || (() => {});
      this.onUnrecognized = callbacks.onUnrecognized || (() => {});
      this.onError = callbacks.onError || (() => {});

      this.audioContext = null;
      this.synthesis = scope.speechSynthesis || null;
      this.currentSpeech = null;
      this.recognition = null;
      this.recognitionError = null;
      this.voiceEnabled = true;
      this.voiceGeneration = 0;
      this.listeningEnabled = false;
      this.recognitionStarting = false;
      this.recognitionRunning = false;
      this.stopWaiters = new Set();
      this.pauseReasons = new Set();
      this.restartTimer = null;
      this.holdToken = null;
      this.holdStartPromise = null;
      this.holdBeepPlayed = false;

      this.createRecognition();
    }

    createRecognition() {
      const Recognition = this.scope.SpeechRecognition || this.scope.webkitSpeechRecognition;

      if (!Recognition) {
        return;
      }

      try {
        this.recognition = new Recognition();
      } catch (error) {
        this.recognitionError = error;
        return;
      }

      this.recognition.continuous = true;
      this.recognition.interimResults = true;
      this.recognition.lang = 'en-US';
      this.recognition.onstart = () => this.handleRecognitionStart();
      this.recognition.onresult = (event) => this.handleRecognitionResult(event);
      this.recognition.onerror = (event) => this.handleRecognitionError(event);
      this.recognition.onend = () => this.handleRecognitionEnd();
    }

    isSpeechRecognitionSupported() {
      return this.recognition !== null;
    }

    async unlockAudio() {
      const audioContext = this.getAudioContext();

      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }

      if (audioContext.state !== 'running') {
        throw new Error('Web Audio could not be started in this browser.');
      }
    }

    async playStartBeep(holdToken = null) {
      await this.unlockAudio();

      if (holdToken && this.holdToken !== holdToken) {
        return;
      }

      const audioContext = this.audioContext;
      const tone = this.scheduleTone(audioContext, 880, 0, 0.14, 0.18, 'triangle');
      tone.catch((error) => this.reportError(error));
    }

    async playRelaxChime() {
      await this.unlockAudio();
      const audioContext = this.audioContext;

      await Promise.all([
        this.scheduleTone(audioContext, 523.25, 0, 0.2, 0.09, 'sine'),
        this.scheduleTone(audioContext, 392, 0.22, 0.24, 0.09, 'sine')
      ]);
    }

    async speak(text) {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new TypeError('Speech text must be a non-empty string.');
      }

      if (!this.voiceEnabled) {
        return;
      }

      if (!this.synthesis || typeof this.scope.SpeechSynthesisUtterance !== 'function') {
        throw new Error('Speech synthesis is not supported in this browser.');
      }

      const voiceGeneration = this.voiceGeneration;
      const pauseReason = Symbol('speech');
      let microphoneStopped = false;

      try {
        await this.pauseListening(pauseReason);
        microphoneStopped = true;
        if (!this.voiceEnabled || voiceGeneration !== this.voiceGeneration) {
          return;
        }

        this.cancelSpeech();
        await this.speakUtterance(text.trim());
      } finally {
        if (microphoneStopped) {
          this.resumeListening(pauseReason);
        }
      }
    }

    startListening() {
      if (!this.voiceEnabled) {
        return false;
      }

      this.listeningEnabled = true;

      if (!this.recognition) {
        this.listeningEnabled = false;
        this.notifyStatus('Muted');
        this.reportError(
          this.recognitionError ||
            new Error('Speech recognition is not supported in this browser.')
        );
        return false;
      }

      this.startRecognition();
      return true;
    }

    setVoiceEnabled(enabled) {
      if (this.voiceEnabled === enabled) {
        return Promise.resolve();
      }

      this.voiceEnabled = enabled;
      this.voiceGeneration += 1;

      if (enabled) {
        return Promise.resolve();
      }

      this.listeningEnabled = false;
      this.clearRestartTimer();
      this.cancelSpeech();
      return this.stopRecognition();
    }

    pauseListening(reason = 'user') {
      this.pauseReasons.add(reason);
      this.clearRestartTimer();
      return this.stopRecognition();
    }

    resumeListening(reason = 'user') {
      this.pauseReasons.delete(reason);

      if (this.shouldListen()) {
        this.startRecognition();
      }
    }

    stopListening() {
      this.listeningEnabled = false;
      this.holdToken = null;
      this.holdBeepPlayed = false;
      this.pauseReasons.clear();
      this.clearRestartTimer();
      return this.stopRecognition();
    }

    cancelSpeech() {
      const currentSpeech = this.currentSpeech;
      this.currentSpeech = null;

      if (currentSpeech) {
        currentSpeech.suppressEvents = true;
        this.scope.clearTimeout(currentSpeech.timeoutId);
        currentSpeech.finish(this.createAbortError());
      }

      if (this.synthesis) {
        this.synthesis.cancel();
      }
    }

    startHold() {
      if (this.holdBeepPlayed && this.holdToken) {
        return Promise.resolve(true);
      }

      if (this.holdStartPromise) {
        return this.holdStartPromise;
      }

      const holdToken = this.holdToken || Symbol('hold');
      this.holdToken = holdToken;
      this.pauseReasons.add('hold');
      this.clearRestartTimer();
      this.cancelSpeech();

      this.holdStartPromise = this.prepareHold(holdToken).finally(() => {
        this.holdStartPromise = null;
      });

      return this.holdStartPromise;
    }

    async prepareHold(holdToken) {
      await this.stopRecognition();

      if (this.holdToken !== holdToken) {
        return false;
      }

      await this.playStartBeep(holdToken);

      if (this.holdToken !== holdToken) {
        return false;
      }

      this.holdBeepPlayed = true;
      return true;
    }

    async finishHold({ speechText = '', resumeListening = true } = {}) {
      const holdToken = this.holdToken;

      if (!holdToken || !this.holdBeepPlayed) {
        return;
      }

      this.cancelSpeech();
      let finishError = null;

      try {
        await this.playRelaxChime();
      } catch (error) {
        finishError = error;
      }

      if (this.holdToken === holdToken && speechText) {
        try {
          await this.speak(speechText);
        } catch (error) {
          finishError = finishError || error;
        }
      }

      if (this.holdToken === holdToken) {
        this.holdToken = null;
        this.holdBeepPlayed = false;
        this.pauseReasons.delete('hold');

        if (resumeListening && this.shouldListen()) {
          this.startRecognition();
        }
      }

      if (finishError) {
        throw finishError;
      }
    }

    parseIntents(transcript) {
      const normalizedTranscript = String(transcript).toLowerCase();

      return INTENT_KEYWORDS
        .filter(({ keywords }) =>
          keywords.some((keyword) => normalizedTranscript.includes(keyword))
        )
        .map(({ intent }) => intent);
    }

    getAudioContext() {
      if (this.audioContext) {
        return this.audioContext;
      }

      const AudioContext = this.scope.AudioContext || this.scope.webkitAudioContext;

      if (!AudioContext) {
        throw new Error('The Web Audio API is not supported in this browser.');
      }

      this.audioContext = new AudioContext();
      return this.audioContext;
    }

    scheduleTone(audioContext, frequency, offset, duration, volume, waveform) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const startTime = audioContext.currentTime + offset;
      const endTime = startTime + duration;

      oscillator.type = waveform;
      oscillator.frequency.setValueAtTime(frequency, startTime);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(volume, startTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, endTime);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);

      const toneEnded = new Promise((resolve) => {
        oscillator.onended = resolve;
      });

      oscillator.start(startTime);
      oscillator.stop(endTime + 0.02);
      return toneEnded;
    }

    speakUtterance(text) {
      return new Promise((resolve, reject) => {
        const utterance = new this.scope.SpeechSynthesisUtterance(text);
        const voice = this.getPreferredVoice();
        let settled = false;
        let pendingSpeech;

        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        } else {
          utterance.lang = 'en-US';
        }

        utterance.rate = 0.94;
        utterance.pitch = 1.08;

        const finish = (error) => {
          if (settled) {
            return;
          }

          settled = true;
          this.scope.clearTimeout(pendingSpeech.timeoutId);

          if (this.currentSpeech === pendingSpeech) {
            this.currentSpeech = null;
          }

          if (error) {
            reject(error);
            return;
          }

          resolve();
        };

        const timeoutId = this.scope.setTimeout(() => {
          if (this.currentSpeech !== pendingSpeech) {
            return;
          }

          pendingSpeech.suppressEvents = true;
          this.currentSpeech = null;
          this.synthesis.cancel();
          finish();
        }, this.getSpeechSafetyTimeout(text));

        pendingSpeech = {
          utterance,
          timeoutId,
          suppressEvents: false,
          finish
        };
        this.currentSpeech = pendingSpeech;

        utterance.onend = () => {
          if (!pendingSpeech.suppressEvents) {
            finish();
          }
        };
        utterance.onerror = (event) => {
          if (!pendingSpeech.suppressEvents) {
            finish(new Error(`Speech synthesis failed: ${event.error || 'unknown error'}`));
          }
        };

        try {
          this.synthesis.speak(utterance);
        } catch (error) {
          finish(error);
        }
      });
    }

    getPreferredVoice() {
      if (!this.synthesis || typeof this.synthesis.getVoices !== 'function') {
        return null;
      }

      const voices = this.synthesis.getVoices();
      const englishVoices = voices.filter((voice) =>
        voice.lang.toLowerCase().startsWith('en')
      );
      const usEnglishVoices = englishVoices.filter((voice) =>
        voice.lang.toLowerCase().startsWith('en-us')
      );
      let availableVoices = voices;

      if (englishVoices.length > 0) {
        availableVoices = englishVoices;
      }

      if (usEnglishVoices.length > 0) {
        availableVoices = usEnglishVoices;
      }

      for (const preferredName of PREFERRED_VOICE_NAMES) {
        const preferredVoice = availableVoices.find((voice) => {
          const voiceName = voice.name.toLowerCase();
          const nameParts = voiceName.split(/[^a-z0-9]+/);

          return preferredName.includes(' ')
            ? voiceName.includes(preferredName)
            : nameParts.includes(preferredName);
        });

        if (preferredVoice) {
          return preferredVoice;
        }
      }

      return (
        availableVoices.find((voice) => voice.default) ||
        availableVoices[0] ||
        null
      );
    }

    getSpeechSafetyTimeout(text) {
      return Math.max(
        SPEECH_TIMEOUT_BASE_MS,
        text.length * SPEECH_TIMEOUT_PER_CHARACTER_MS + SPEECH_TIMEOUT_BASE_MS
      );
    }

    createAbortError() {
      const error = new Error('Speech was cancelled before it finished.');
      error.name = 'AbortError';
      return error;
    }

    startRecognition() {
      if (
        !this.recognition ||
        !this.shouldListen() ||
        this.recognitionStarting ||
        this.recognitionRunning
      ) {
        return;
      }

      this.recognitionStarting = true;

      try {
        this.recognition.start();
      } catch (error) {
        this.recognitionStarting = false;
        this.listeningEnabled = false;
        this.reportError(error);

        try {
          this.recognition.abort();
        } catch (abortError) {
          if (abortError.name !== 'InvalidStateError') {
            this.reportError(abortError);
          }
        }
      }
    }

    stopRecognition() {
      if (
        !this.recognition ||
        (!this.recognitionStarting && !this.recognitionRunning)
      ) {
        this.notifyStatus('Muted');
        return Promise.resolve();
      }

      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timeoutId: this.scope.setTimeout(() => {
            this.stopWaiters.delete(waiter);
            reject(new Error('Timed out waiting for the microphone to stop.'));
          }, RECOGNITION_STOP_TIMEOUT_MS)
        };

        this.stopWaiters.add(waiter);
        this.requestRecognitionAbort();
      });
    }

    requestRecognitionAbort() {
      try {
        this.recognition.abort();
      } catch (error) {
        if (
          error.name === 'InvalidStateError' &&
          !this.recognitionStarting &&
          !this.recognitionRunning
        ) {
          this.resolveStopWaiters();
          return;
        }

        if (error.name !== 'InvalidStateError' || this.recognitionRunning) {
          this.rejectStopWaiters(error);
          this.reportError(error);
        }
      }
    }

    handleRecognitionStart() {
      this.recognitionStarting = false;
      this.recognitionRunning = true;

      if (!this.shouldListen()) {
        this.requestRecognitionAbort();
        return;
      }

      this.notifyStatus('Listening');
    }

    handleRecognitionResult(event) {
      if (!this.shouldListen()) {
        return;
      }

      const firstChangedIndex = Number.isInteger(event.resultIndex) ? event.resultIndex : 0;

      for (let index = firstChangedIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result && result[0] ? result[0].transcript.trim() : '';

        if (!transcript) {
          continue;
        }

        this.onTranscript(transcript);

        if (result.isFinal) {
          const intents = this.parseIntents(transcript);

          if (intents.length > 0) {
            this.onIntent(intents, transcript);
          } else {
            this.onUnrecognized(transcript);
          }

          return;
        }
      }
    }

    handleRecognitionError(event) {
      if (!this.shouldListen()) {
        return;
      }

      const errorCode = event.error || 'unknown error';
      const fatalErrors = ['not-allowed', 'service-not-allowed', 'audio-capture'];

      if (fatalErrors.includes(errorCode)) {
        this.listeningEnabled = false;
        this.clearRestartTimer();
      }

      if (errorCode !== 'no-speech') {
        this.reportError(new Error(`Speech recognition failed: ${errorCode}`));
      }
    }

    handleRecognitionEnd() {
      this.recognitionStarting = false;
      this.recognitionRunning = false;
      this.notifyStatus('Muted');
      this.resolveStopWaiters();

      if (this.shouldListen()) {
        this.scheduleRecognitionRestart();
      }
    }

    scheduleRecognitionRestart() {
      if (this.restartTimer || !this.shouldListen()) {
        return;
      }

      this.restartTimer = this.scope.setTimeout(() => {
        this.restartTimer = null;
        this.startRecognition();
      }, RECOGNITION_RESTART_DELAY_MS);
    }

    clearRestartTimer() {
      if (!this.restartTimer) {
        return;
      }

      this.scope.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    resolveStopWaiters() {
      for (const waiter of this.stopWaiters) {
        this.scope.clearTimeout(waiter.timeoutId);
        waiter.resolve();
      }

      this.stopWaiters.clear();
    }

    rejectStopWaiters(error) {
      for (const waiter of this.stopWaiters) {
        this.scope.clearTimeout(waiter.timeoutId);
        waiter.reject(error);
      }

      this.stopWaiters.clear();
    }

    shouldListen() {
      return (
        this.voiceEnabled &&
        this.listeningEnabled &&
        this.pauseReasons.size === 0 &&
        this.holdToken === null &&
        this.currentSpeech === null
      );
    }

    notifyStatus(status) {
      this.onStatus(status);
    }

    reportError(error) {
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  scope.AudioVoiceController = AudioVoiceController;
})(window);
