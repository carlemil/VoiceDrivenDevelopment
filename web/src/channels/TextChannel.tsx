import { useRef, useState, type KeyboardEvent } from 'react';
import type { InputChannel, SubmitUtterance } from './InputChannel.ts';
import { useDictation, voiceChannel } from './VoiceChannel.ts';

export const textChannel: InputChannel = { id: 'text', label: 'Text', available: () => true };

function MicIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
    </svg>
  );
}

/** The message box: type, or press the microphone and speak. Either way the text is yours to edit before Send. */
export function TextChannel({ onSubmit, onInterview, disabled, hint }: {
  onSubmit: SubmitUtterance;
  /** Starts an interview about the text instead of building it; left out while one is in progress. */
  onInterview?: SubmitUtterance;
  disabled?: boolean; hint?: string;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Logged as a voice message when any of it was dictated.
  const spoken = useRef(false);
  const voice = useDictation(t => { setText(t); spoken.current = true; });

  async function send(submit: SubmitUtterance) {
    if (!text.trim() || busy) return;
    voice.cancel();
    setBusy(true);
    try {
      await submit(text, spoken.current ? voiceChannel.id : textChannel.id);
      setText('');
      spoken.current = false;
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send(onSubmit);
  };

  const toggleMic = () => (voice.listening ? voice.stop() : voice.start(text));

  return (
    <form className="composer" onSubmit={e => { e.preventDefault(); void send(onSubmit); }}>
      {hint && <p className="hint">{hint}</p>}
      <div className="entry">
      <textarea
        aria-label="Message input"
        placeholder={voice.listening ? 'Listening… speak now.' : 'Describe what the software should do, or what to change…  (Ctrl+Enter sends)'}
        value={text}
        rows={3}
        disabled={disabled}
        readOnly={voice.listening}
        className={voice.listening ? 'listening' : undefined}
        onChange={e => { setText(e.target.value); if (!e.target.value) spoken.current = false; }}
        onKeyDown={onKey}
      />
      <div className="actions">
        <button
          type="button"
          className={`mic${voice.listening ? ' mic-on' : ''}`}
          aria-label={voice.listening ? 'Stop voice input' : 'Start voice input'}
          aria-pressed={voice.listening}
          title={!voice.available ? 'Voice input needs a browser with speech recognition, such as Chrome or Edge.'
            : voice.listening ? 'Stop listening. You can edit the text before sending.'
            : 'Speak your message. The words appear in the box; edit them if needed, then press Send.'}
          disabled={disabled || busy || !voice.available}
          onClick={toggleMic}
        >
          <MicIcon />
        </button>
        <button
          type="button"
          disabled={disabled || busy || !text.trim() || !onInterview}
          title={onInterview ? 'Asks you about this first, one question at a time, and builds only after you approve the brief.' : 'An interview is already in progress.'}
          onClick={() => { if (onInterview) void send(onInterview); }}
        >
          Interview me
        </button>
        <button type="submit" className="primary" disabled={disabled || busy || !text.trim()}>Send</button>
      </div>
      </div>
      {(voice.listening || error || voice.error) && (
        <div className="row">
          {voice.listening && <span className="listening-note" role="status">Listening — press the microphone again to stop.</span>}
          {(error || voice.error) && <span role="alert" className="error-text">{error || voice.error}</span>}
        </div>
      )}
    </form>
  );
}
