import { useEffect, useState, type FormEvent } from 'react';

interface Todo { id: string; text: string; done: boolean }

export default function App() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/todos').then(r => r.json()).then(setTodos).catch(e => setError(String(e)));
  }, []);

  async function add(e: FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/todos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const body = await res.json();
    if (!res.ok) { setError(body.error ?? 'Could not add the todo'); return; }
    setTodos(t => [...t, body]);
    setText('');
    setError('');
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 480 }}>
      <h1>Todos</h1>
      <form onSubmit={add} style={{ display: 'flex', gap: 8 }}>
        <label htmlFor="new-todo">New todo</label>
        <input id="new-todo" value={text} onChange={e => setText(e.target.value)} />
        <button type="submit">Add</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <ul aria-label="Todos">
        {todos.map(t => <li key={t.id}>{t.text}</li>)}
      </ul>
    </main>
  );
}
