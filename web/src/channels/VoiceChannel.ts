// Voice input: the browser's own speech recognition (Web Speech API) turns speech into text in the
// message box. You see the words as you speak, can correct them, and send them like typed text.
// In Chrome and Edge the audio is recognised by the browser vendor's online service.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InputChannel } from './InputChannel.ts';

// The Web Speech API is not in TypeScript's DOM types; this is the part we use.
interface RecognitionResult { isFinal: boolean; 0: { transcript: string } }
interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export const voiceChannel: InputChannel = { id: 'voice', label: 'Voice', available: () => !!recognitionCtor() };

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it for this page in the browser’s site settings.',
  'service-not-allowed': 'Speech recognition is not allowed in this browser.',
  'audio-capture': 'No microphone was found.',
  'network': 'Speech recognition needs an internet connection in this browser.',
  'no-speech': 'Didn’t hear anything. Press the microphone and try again.',
  'language-not-supported': 'Speech recognition does not support this language here.',
};

/**
 * Dictation into a text value. `start(base)` begins listening and reports `base + what you said`
 * through `onText` as you speak; `stop()` ends it and keeps the final words.
 */
export function useDictation(onText: (text: string) => void, lang = 'en-US') {
  const rec = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const textRef = useRef(onText);
  textRef.current = onText;

  useEffect(() => () => rec.current?.abort(), []);

  const start = useCallback((base: string) => {
    const Ctor = recognitionCtor();
    if (!Ctor || rec.current) return;
    const r = new Ctor();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    const prefix = base && !/\s$/.test(base) ? `${base} ` : base;
    let finals = '';
    r.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finals += res[0].transcript;
        else interim += res[0].transcript;
      }
      textRef.current((prefix + finals + interim).replace(/\s+/g, ' ').replace(/^\s+/, ''));
    };
    r.onerror = e => { if (e.error !== 'aborted') setError(ERRORS[e.error] ?? `Speech recognition failed (${e.error}).`); };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      // Drop words that were never confirmed, keep the final ones.
      textRef.current((prefix + finals).replace(/\s+/g, ' ').trim());
    };
    rec.current = r;
    setError('');
    try {
      r.start();
      setListening(true);
    } catch (err) {
      rec.current = null;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [lang]);

  const stop = useCallback(() => rec.current?.stop(), []);
  /** Stops listening without touching the text again (used when the message is sent mid-dictation). */
  const cancel = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    r.onresult = null;
    r.onend = () => { rec.current = null; setListening(false); };
    r.abort();
  }, []);

  return { available: voiceChannel.available(), listening, error, clearError: () => setError(''), start, stop, cancel };
}
