import type { FormEvent, ReactNode } from 'react';

export interface Todo { id: string; text: string; done: boolean }

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ border: '1px solid #ccc', borderRadius: 8, padding: 16, marginTop: 16 }}>
      <div style={{ fontSize: 12, textTransform: 'uppercase', color: '#666' }}>{title}</div>
      <div>{children}</div>
    </section>
  );
}

export function AddTodoCard(props: { text: string; label: string; onText: (t: string) => void; onAdd: (e: FormEvent) => void }) {
  return (
    <Card title="Add">
      <form onSubmit={props.onAdd}>
        <div style={{ display: 'grid', gap: 4 }}>
          <label htmlFor="new-todo">{props.label}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input id="new-todo" value={props.text} onChange={e => props.onText(e.target.value)} />
            <button type="submit">Add</button>
          </div>
        </div>
      </form>
    </Card>
  );
}

export function TodoListCard({ todos }: { todos: Todo[] }) {
  return (
    <Card title="List">
      <div>
        <ul aria-label="Todos" style={{ paddingLeft: 20 }}>
          {todos.map(t => (
            <li key={t.id}><span>{t.text}</span></li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
