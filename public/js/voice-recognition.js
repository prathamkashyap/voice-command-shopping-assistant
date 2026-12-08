export function detectRestrictedContinuousVoice(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent || '');
  const maxTouch = Number(nav?.maxTouchPoints || 0);
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouch > 1);
  const isSafariOnly = /Safari/i.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Android/i.test(ua);
  return isIOS || isSafariOnly;
}

export class VoiceRecognition {
  constructor({
    onStart,
    onEnd,
    onError,
    onResult,
    onInterimResult,
    onNoSupport,
    silenceTimeoutMs = 6500,
    SpeechRecognitionCtor = null,
  }) {
    this.onStart = onStart;
    this.onEnd = onEnd;
    this.onError = onError;
    this.onResult = onResult;
    this.onInterimResult = onInterimResult;
    this.onNoSupport = onNoSupport;
    this.silenceTimeoutMs = silenceTimeoutMs;
    this.SpeechRecognitionCtor = SpeechRecognitionCtor;

    this.recognition = null;
    this.state = 'idle';
    this.isListening = false;
    this.continuousMode = false;
    this.isContinuousRestricted = detectRestrictedContinuousVoice();
    this.manualStop = false;
    this.destroyed = false;
    this.pausedForSpeech = false;
    this._silenceTimer = null;
    this._restartTimer = null;

    this.initRecognition();
  }

  initRecognition() {
    const SpeechRecognition = this.SpeechRecognitionCtor ||
      (typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null);

    if (!SpeechRecognition) {
      this.state = 'unsupported';
      this.onNoSupport?.();
      return;
    }

    this.recognition = new SpeechRecognition();
    this.recognition.continuous = this.continuousMode;
    this.recognition.interimResults = true;
    this.recognition.lang = 'en-US';
    this.recognition.maxAlternatives = 1;

    this.recognition.onstart = () => {
      if (this.destroyed) {
        try {
          this.recognition.stop();
        } catch {
          // Ignore stop after destroy
        }
        return;
      }
      this.state = 'listening';
      this.isListening = true;
      this.resetSilenceTimer();
      this.onStart?.();
    };

    this.recognition.onend = () => {
      this.clearSilenceTimer();
      const wasStopping = this.manualStop || this.state === 'stopping' || this.destroyed;
      this.isListening = false;
      this.state = 'idle';
      this.onEnd?.();

      if (!wasStopping && this.continuousMode && !this.pausedForSpeech && !this.destroyed) {
        clearTimeout(this._restartTimer);
        this._restartTimer = setTimeout(() => {
          this._restartTimer = null;
          if (this.continuousMode && !this.manualStop && !this.pausedForSpeech && !this.destroyed) {
            this.start();
          }
        }, 250);
      }
    };

    this.recognition.onerror = (event) => {
      if (this.destroyed) return;
      this.clearSilenceTimer();
      let message = 'Voice input error';
      let fatal = false;

      switch (event.error) {
        case 'no-speech':
          if (this.continuousMode && !this.manualStop) {
            return;
          }
          message = 'No speech detected. Please try again.';
          break;
        case 'audio-capture':
          message = 'Microphone not accessible';
          fatal = true;
          break;
        case 'not-allowed':
        case 'service-not-allowed':
          message = 'Microphone permission denied';
          fatal = true;
          break;
        case 'network':
          message = 'Network error occurred';
          break;
        case 'aborted':
          if (this.manualStop || this.pausedForSpeech) return;
          break;
      }

      if (fatal) {
        this.continuousMode = false;
      }
      this.state = 'error';
      this.onError?.(message);
    };

    this.recognition.onresult = (event) => {
      if (this.destroyed || this.state === 'stopping') return;
      this.resetSilenceTimer();

      let interimTranscript = '';
      let finalTranscript = '';

      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        } else {
          interimTranscript += event.results[i][0].transcript;
        }
      }

      if (interimTranscript) {
        this.onInterimResult?.(interimTranscript);
      }

      if (finalTranscript) {
        this.onResult?.(finalTranscript.trim());
      }
    };
  }

  resetSilenceTimer() {
    this.clearSilenceTimer();
    if (!this.continuousMode || !this.silenceTimeoutMs) return;
    this._silenceTimer = setTimeout(() => {
      if (this.isListening && this.continuousMode && !this.destroyed) {
        this.stop();
      }
    }, this.silenceTimeoutMs);
  }

  clearSilenceTimer() {
    if (this._silenceTimer) {
      clearTimeout(this._silenceTimer);
      this._silenceTimer = null;
    }
  }

  setContinuous(enabled) {
    this.continuousMode = Boolean(enabled);
    if (this.recognition) {
      this.recognition.continuous = this.continuousMode && !this.isContinuousRestricted;
    }
    if (!this.continuousMode) {
      this.clearSilenceTimer();
    }
  }

  getCapabilityNote() {
    if (this.continuousMode && this.isContinuousRestricted) {
      return 'Tap to speak — continuous mode limited on this browser (using auto-restart)';
    }
    return null;
  }

  pauseForSpeech() {
    if (!this.isListening) return false;
    this.pausedForSpeech = true;
    this.manualStop = true;
    try {
      this.recognition?.stop();
    } catch {
      // Ignore invalid state during pause
    }
    return true;
  }

  resumeAfterSpeech() {
    if (!this.pausedForSpeech || this.destroyed) return;
    this.pausedForSpeech = false;
    if (this.continuousMode) {
      this.manualStop = false;
      this.start();
    }
  }

  start() {
    if (!this.recognition || this.destroyed) return;
    if (this.state === 'starting' || this.state === 'listening') return;

    clearTimeout(this._restartTimer);
    this._restartTimer = null;
    this.manualStop = false;
    this.pausedForSpeech = false;
    this.state = 'starting';
    this.recognition.continuous = this.continuousMode && !this.isContinuousRestricted;

    try {
      this.recognition.start();
    } catch (e) {
      if (e.name === 'InvalidStateError') {
        this.state = 'idle';
        try {
          this.recognition.stop();
        } catch {
          // Ignore stop failure
        }
        this._restartTimer = setTimeout(() => {
          this._restartTimer = null;
          if (!this.manualStop && !this.destroyed) {
            this.start();
          }
        }, 120);
      } else {
        this.state = 'error';
      }
    }
  }

  stop() {
    this.manualStop = true;
    this.pausedForSpeech = false;
    this.clearSilenceTimer();
    clearTimeout(this._restartTimer);
    this._restartTimer = null;
    if (!this.recognition) return;
    if (this.state === 'starting' || this.state === 'listening' || this.isListening) {
      this.state = 'stopping';
      try {
        this.recognition.stop();
      } catch {
        this.isListening = false;
        this.state = 'idle';
      }
    }
  }

  destroy() {
    this.destroyed = true;
    this.continuousMode = false;
    this.stop();
    this.recognition = null;
  }

  setLanguage(lang) {
    if (this.recognition) {
      this.recognition.lang = lang;
    }
  }
}
