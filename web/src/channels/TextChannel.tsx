import { useState, type FormEvent, type KeyboardEvent } from 'react';
import type { InputChannel, SubmitUtterance } from './InputChannel.ts';

export const textChannel: InputChannel = { id: 'text', label: 'Text', available: () => true };

export function TextChannel({ onSubmit, disabled, hint }: { onSubmit: SubmitUtterance; disabled?: boolean; hint?: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await onSubmit(text, textChannel.id);
      setText('');
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
  };

  return (
    <form className="composer" onSubmit={send}>
      {hint && <p className="hint">{hint}</p>}
      <textarea
        aria-label="Message input"
        placeholder="Describe what the software should do, or what to change…  (Ctrl+Enter sends)"
        value={text}
        rows={3}
        disabled={disabled}
        onChange={e => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="row">
        {error && <span role="alert" className="error-text">{error}</span>}
        <button type="submit" className="primary" disabled={disabled || busy || !text.trim()}>Send</button>
      </div>
    </form>
  );
}
