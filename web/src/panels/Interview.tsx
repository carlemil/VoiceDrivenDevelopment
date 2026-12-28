import { useState, type FormEvent, type ReactNode } from 'react';
import type { Brief, Interview as InterviewState, Question } from '@tdd/shared';
import { post } from '../api.ts';

/** Posts one interview action at a time and keeps what went wrong. */
function useAction(project: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function act(what: string, body?: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await post(`/api/projects/${project}/interview/${what}`, body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, act, error: error && <p role="alert" className="error-text">{error}</p> };
}

/** The interview before a build: one question at a time, then a brief to approve. */
export function Interview({ project, interview: iv, failed }: { project: string; interview: InterviewState; failed: boolean }) {
  const stop = useAction(project);
  let body: ReactNode;
  if (iv.waitingFor === 'answer' && iv.question) {
    body = <NextQuestion key={iv.question.id} project={project} question={iv.question} canStopAsking={iv.answers.length > 0} />;
  } else if (iv.waitingFor === 'approval' && iv.brief) {
    body = <BriefReview project={project} brief={iv.brief} />;
  } else if (failed) {
    body = <p>Something went wrong. Press Retry at the top to go on; your answers are kept.</p>;
  } else {
    body = (
      <p className="thinking" role="status">
        <span className="spinner" aria-hidden="true" />
        {iv.feedback ? 'Changing the brief…' : iv.enough ? 'Writing the brief…' : iv.answers.length ? 'Thinking about your answer…' : 'Thinking of the first question…'}
      </p>
    );
  }
  return (
    <section className="questions interview" aria-label="Interview">
      <header>
        <h3>{iv.waitingFor === 'approval' ? 'The brief' : `Interview: question ${iv.answers.length + 1}`}</h3>
        <button type="button" className="link" disabled={stop.busy} title="Ends the interview without building anything" onClick={() => stop.act('cancel')}>Stop interview</button>
      </header>
      {body}
      {stop.error}
    </section>
  );
}

function NextQuestion({ project, question: q, canStopAsking }: { project: string; question: Question; canStopAsking: boolean }) {
  const [text, setText] = useState('');
  const { busy, act, error } = useAction(project);
  const options = q.options ?? [];
  function submit(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) void act('answer', { questionId: q.id, text });
  }
  return (
    <form aria-label="Interview question" onSubmit={submit}>
      <fieldset>
        <legend>{q.text}</legend>
        {options.map(o => (
          <label key={o} className="option">
            <input type="radio" name={q.id} value={o} checked={text === o} onChange={() => setText(o)} />
            {o}
          </label>
        ))}
        <input
          type="text"
          autoFocus
          aria-label="Your answer"
          placeholder={options.length ? 'Or type your own answer' : 'Your answer'}
          value={options.includes(text) ? '' : text}
          onChange={e => setText(e.target.value)}
        />
      </fieldset>
      {error}
      <div className="interview-buttons">
        <button type="submit" className="primary" disabled={busy || !text.trim()}>Answer</button>
        <button type="button" disabled={busy} title="Let the interviewer pick a sensible default" onClick={() => act('answer', { questionId: q.id, delegate: true })}>You decide</button>
        {canStopAsking && <button type="button" disabled={busy} title="Skip the remaining questions and write the brief" onClick={() => act('enough')}>That’s enough</button>}
      </div>
    </form>
  );
}

function BriefReview({ project, brief }: { project: string; brief: Brief }) {
  const [change, setChange] = useState('');
  const { busy, act, error } = useAction(project);
  const list = (title: string, items: string[]) => items.length > 0 && (
    <>
      <h5>{title}</h5>
      <ul aria-label={title}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </>
  );
  return (
    <>
      <article className="brief" aria-label="Brief">
        <h4>{brief.title}</h4>
        <p>{brief.purpose}</p>
        <p><strong>Who uses it:</strong> {brief.users}</p>
        {list('What you can do', brief.features)}
        {list('Left out', brief.leftOut)}
        {list('Assumed', brief.assumptions)}
      </article>
      <form aria-label="Change the brief" onSubmit={e => { e.preventDefault(); if (change.trim()) void act('revise', { text: change }); }}>
        <textarea aria-label="What to change in the brief" rows={2} placeholder="Something to change? Describe it here." value={change} onChange={e => setChange(e.target.value)} />
        {error}
        <div className="interview-buttons">
          <button type="button" className="primary" disabled={busy || !!change.trim()} title={change.trim() ? 'Change the brief first, or clear the box' : 'Nothing is built until you press this'} onClick={() => act('approve')}>Build this</button>
          <button type="submit" disabled={busy || !change.trim()}>Change the brief</button>
        </div>
      </form>
    </>
  );
}
