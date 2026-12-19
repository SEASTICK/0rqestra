// The microphone button in the chat's message box. Tap to record, tap again to stop; or hold it and let go to
// stop (push to talk); or Ctrl+Shift+M (Cmd on a Mac). While recording it shows the time and a level meter, with
// a button to cancel (Esc also cancels). The text then goes into the message box at the cursor, to be edited
// before sending. Hidden while the app offers no transcriber (voice-input.mjs).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_RECORDING_MS, createRecorder, formatElapsed, releaseStops, speechReady, systemAccessError, transcribeRecording, transcriberFrom } from './voice-input.mjs';
import { isDictateShortcut, shortcutLabel } from './shortcuts.mjs';

const BARS = 12;
const svg = (children) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const MIC = svg(<><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></>);
const CHECK = svg(<path d="m5 12.5 4.5 4.5L19 7.5"/>);
const CLOSE = svg(<path d="m6 6 12 12M6 18 18 6"/>);

// Shown only while Orqestra AI turns speech into text; asked again when the window comes back into focus.
export function VoiceInput(props) {
  const api = typeof window === 'undefined' ? null : window.orqestra;
  const [transcribe] = useState(() => transcriberFrom(api));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!transcribe) return undefined;
    let live = true;
    const check = () => { void speechReady(api).then((ok) => { if (live) setReady(ok); }); };
    check();
    window.addEventListener('focus', check);
    return () => { live = false; window.removeEventListener('focus', check); };
  }, [api, transcribe]);
  return transcribe && ready ? <VoiceRecorder {...props} transcribe={transcribe}/> : null;
}

function VoiceRecorder({ transcribe, onText, disabled }) {
  const [phase, setPhase] = useState('idle'); // idle | starting | recording | transcribing
  const [error, setError] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState(() => Array(BARS).fill(0));
  const recorder = useRef(null);
  const lastRecording = useRef(null);
  const attempt = useRef(0);
  const press = useRef(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  // The latest onText, so text that arrives after the person typed more is added to what is there now.
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const send = useCallback(async (recording) => {
    const mine = ++attempt.current;
    setPhase('transcribing');
    try {
      const text = await transcribeRecording(transcribe, recording);
      if (mine !== attempt.current) return;
      lastRecording.current = null;
      setPhase('idle');
      onTextRef.current(text);
    } catch (e) {
      if (mine !== attempt.current) return;
      lastRecording.current = e.retry ? recording : null;
      setPhase('idle');
      setError({ message: e.message, retry: Boolean(e.retry) });
    }
  }, [transcribe]);

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return false;
    setError(null);
    lastRecording.current = null;
    setPhase('starting');
    const rec = createRecorder({
      mediaDevices: navigator.mediaDevices,
      MediaRecorderImpl: window.MediaRecorder,
      AudioContextImpl: window.AudioContext,
      checkAccess: () => systemAccessError(window.orqestra, navigator.platform || navigator.userAgent),
    });
    try {
      await rec.start();
    } catch (e) {
      setPhase('idle');
      setError({ message: e.message, retry: false });
      return false;
    }
    // Cancelled while the microphone was being opened.
    if (phaseRef.current !== 'starting') { rec.cancel(); return false; }
    recorder.current = rec;
    setElapsed(0);
    setLevels(Array(BARS).fill(0));
    setPhase('recording');
    return true;
  }, []);

  const stop = useCallback(async () => {
    const rec = recorder.current;
    if (!rec) return;
    recorder.current = null;
    try {
      await send(await rec.stop());
    } catch (e) {
      setPhase('idle');
      setError({ message: e.message, retry: false });
    }
  }, [send]);

  const cancel = useCallback(() => {
    attempt.current += 1;
    recorder.current?.cancel();
    recorder.current = null;
    press.current = null;
    setPhase('idle');
  }, []);

  // The timer and the level meter, and the stop at the length limit.
  useEffect(() => {
    if (phase !== 'recording') return undefined;
    const timer = setInterval(() => {
      const rec = recorder.current;
      if (!rec) return;
      const ms = rec.elapsed();
      setElapsed(ms);
      setLevels((old) => [...old.slice(1), rec.level()]);
      if (ms >= MAX_RECORDING_MS) void stop();
    }, 90);
    return () => clearInterval(timer);
  }, [phase, stop]);

  // Ctrl+Shift+M starts and stops; Esc cancels a recording.
  useEffect(() => {
    const onKey = (e) => {
      if (isDictateShortcut(e)) {
        e.preventDefault();
        if (disabled && phaseRef.current === 'idle') return;
        if (phaseRef.current === 'idle') void start();
        else if (phaseRef.current === 'recording') void stop();
      } else if (e.key === 'Escape' && ['starting', 'recording', 'transcribing'].includes(phaseRef.current)) {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [start, stop, cancel, disabled]);

  // Leaving the chat stops the microphone.
  useEffect(() => () => { attempt.current += 1; recorder.current?.cancel(); }, []);

  // A press that starts recording and is held stops on release (push to talk); a tap keeps recording until the
  // stop button. The button is replaced by the recording controls as soon as recording starts, so the release is
  // heard on the window.
  const onPointerDown = (e) => {
    if (e.button !== 0 || phaseRef.current !== 'idle') return;
    const p = {};
    press.current = p;
    const onRelease = () => {
      window.removeEventListener('pointerup', onRelease);
      window.removeEventListener('pointercancel', onRelease);
      if (press.current !== p) return;
      press.current = null;
      // Held while recording: push to talk. Let go at once, or before recording began (the system was still
      // asking for the microphone): a tap, and recording goes on until the stop button.
      if (recorder.current && releaseStops(recorder.current.elapsed())) void stop();
    };
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
    void start();
  };
  // Pointer presses are handled above; a click with detail 0 is the keyboard (Enter or Space on the button).
  const onClick = (e) => {
    if (e.detail === 0 && phaseRef.current === 'idle') void start();
  };

  const retry = () => {
    const recording = lastRecording.current;
    setError(null);
    if (recording) void send(recording);
  };

  const label = `Voice input (${shortcutLabel('dictate')})`;
  return (
    <span className="voice-input">
      {error && (
        <span className="voice-error" role="alert">
          <span>{error.message}</span>
          {error.retry && lastRecording.current && <button type="button" className="voice-error-action" onClick={retry}>Retry</button>}
          <button type="button" className="voice-error-close" onClick={() => { setError(null); lastRecording.current = null; }} aria-label="Dismiss">{CLOSE}</button>
        </span>
      )}
      {phase === 'recording' || phase === 'transcribing' ? (
        <span className="voice-live" role="group" aria-label={phase === 'recording' ? 'Recording' : 'Turning speech into text'}>
          <button type="button" className="voice-button" onClick={cancel} title="Cancel (Esc)" aria-label="Cancel voice input">{CLOSE}</button>
          {phase === 'recording' ? (
            <>
              <span className="voice-meter" aria-hidden="true">{levels.map((l, i) => <i key={i} style={{ height: `${Math.round(3 + l * 15)}px` }}/>)}</span>
              <span className="voice-time" role="timer" aria-label={`Recording, ${formatElapsed(elapsed)}`}>{formatElapsed(elapsed)}</span>
              <button type="button" className="voice-button voice-stop" onClick={() => void stop()} title="Stop and turn into text" aria-label="Stop and turn into text">{CHECK}</button>
            </>
          ) : (
            <span className="voice-busy" aria-live="polite"><span className="voice-spinner" aria-hidden="true"/>Transcribing…</span>
          )}
        </span>
      ) : (
        <button
          type="button"
          className={`voice-button${phase === 'starting' ? ' voice-starting' : ''}`}
          disabled={disabled && phase === 'idle'}
          aria-busy={phase === 'starting'}
          onPointerDown={onPointerDown}
          onClick={onClick}
          title={label}
          aria-label={label}
        >{MIC}</button>
      )}
    </span>
  );
}
