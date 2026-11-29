import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ProjectState, Question } from '@tdd/shared';
import { post } from '../api.ts';

export function Transcript({ state }: { state: ProjectState }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [state.transcript.length]);
  return (
    <section className="panel transcript" aria-label="Conversation">
      <h2>Conversation</h2>
      <ol className="messages" aria-label="Messages">
        {state.transcript.length === 0 && <li className="empty">No messages yet. Say what the software should do.</li>}
        {state.transcript.map(m => (
          <li key={m.seq} className={`msg msg-${m.who}`}>
            <span className="who">
              {m.who === 'you' ? 'You' : m.who === 'builder' ? 'Builder' : 'Host'}
              {m.via === 'voice' && <span className="via" title="Spoken, not typed">🎤 spoken</span>}
            </span>
            <span className="text">{m.text}</span>
          </li>
        ))}
      </ol>
      <div ref={end} />
    </section>
  );
}

export function Questions({ project, questions }: { project: string; questions: Question[] }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const complete = questions.every(q => answers[q.id]?.trim());

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await post(`/api/projects/${project}/answers`, { answers: questions.map(q => ({ questionId: q.id, text: answers[q.id] ?? '' })) });
      setAnswers({});
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <form className="questions" aria-label="Builder questions" onSubmit={submit}>
      <h3>The builder needs to know</h3>
      {questions.map(q => (
        <fieldset key={q.id}>
          <legend>{q.text}</legend>
          {q.options?.map(o => (
            <label key={o} className="option">
              <input type="radio" name={q.id} value={o} checked={answers[q.id] === o} onChange={() => setAnswers(a => ({ ...a, [q.id]: o }))} />
              {o}
            </label>
          ))}
          <input
            type="text"
            aria-label={`Answer: ${q.text}`}
            placeholder={q.options?.length ? 'Or type your own answer' : 'Your answer'}
            value={q.options?.includes(answers[q.id] ?? '') ? '' : answers[q.id] ?? ''}
            onChange={e => setAnswers(a => ({ ...a, [q.id]: e.target.value }))}
          />
        </fieldset>
      ))}
      {error && <p role="alert" className="error-text">{error}</p>}
      <button type="submit" className="primary" disabled={!complete}>Send answers</button>
    </form>
  );
}
