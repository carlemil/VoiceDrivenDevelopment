import { useEffect, useState, type FormEvent } from 'react';
import { AddTodoCard, TodoListCard, type Todo } from './TodoCard';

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
    <div style={{ fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 480 }}>
      <header><h1>Todos</h1></header>
      <main>
        <AddTodoCard label="Add a todo" text={text} onText={setText} onAdd={add} />
        {error && <p role="alert">{error}</p>}
        <TodoListCard todos={todos} />
      </main>
    </div>
  );
}
