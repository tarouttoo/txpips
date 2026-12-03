import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  type ImportSummary,
  type JournalFilters,
  type Note,
  type Position,
  type SetupListItem as Setup,
  type Tag,
  type TagRef,
} from '../api';

const EMPTY_FILTERS: JournalFilters = { from: '', to: '', symbol: '', tag: '', side: '', profitable: '' };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fmtMoney(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)} $`;
}

function fmtNum(value: number | null): string {
  return value === null ? '—' : String(value);
}

function fmtPercent(value: number | null): string {
  return value === null ? '—' : `${value} %`;
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtDuration(sec: number | null): string {
  if (sec === null) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h} ч`);
  if (m > 0) parts.push(`${m} мин`);
  if (s > 0 || parts.length === 0) parts.push(`${s} с`);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Панель фильтров: период / символ / тег / сторона / прибыльность.
// ---------------------------------------------------------------------------

function FilterPanel(props: {
  filters: JournalFilters;
  onChange: (filters: JournalFilters) => void;
  tags: Tag[];
  tickers: string[];
  count: number | null;
}) {
  const { filters, onChange, tags, tickers, count } = props;
  function set(patch: Partial<JournalFilters>) {
    onChange({ ...filters, ...patch });
  }
  const active = Object.values(filters).some((value) => value !== '');

  return (
    <div className="card filter-panel">
      <div className="filter-fields">
        <label>
          Период от
          <input type="date" value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <label>
          до
          <input type="date" value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value })} />
        </label>
        <label>
          Символ
          <input
            list="journal-tickers"
            value={filters.symbol ?? ''}
            placeholder="любой"
            onChange={(e) => set({ symbol: e.target.value })}
          />
          <datalist id="journal-tickers">
            {tickers.map((ticker) => (
              <option key={ticker} value={ticker} />
            ))}
          </datalist>
        </label>
        <label>
          Тег
          <select value={filters.tag ?? ''} onChange={(e) => set({ tag: e.target.value })}>
            <option value="">любой</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.name}>
                {tag.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Сторона
          <select value={filters.side ?? ''} onChange={(e) => set({ side: e.target.value })}>
            <option value="">все</option>
            <option value="Long">Long</option>
            <option value="Short">Short</option>
          </select>
        </label>
        <label>
          Прибыльность
          <select value={filters.profitable ?? ''} onChange={(e) => set({ profitable: e.target.value })}>
            <option value="">все</option>
            <option value="true">прибыльные</option>
            <option value="false">убыточные</option>
          </select>
        </label>
        {active && (
          <button className="secondary" onClick={() => onChange({ ...EMPTY_FILTERS })}>
            Сбросить
          </button>
        )}
      </div>
      <p className="muted filter-count">Позиций: {count ?? '…'}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Вешание тегов: чипы с крестиком + выбор из словаря + создание свободного.
// ---------------------------------------------------------------------------

function TagEditor(props: {
  title: string;
  allTags: Tag[];
  attached: Tag[];
  onAttach: (ref: TagRef) => Promise<unknown>;
  onDetach: (tagId: number) => Promise<unknown>;
  onSuccess?: () => void;
}) {
  const { title, allTags, attached, onAttach, onDetach, onSuccess } = props;
  const [selected, setSelected] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attachedIds = new Set(attached.map((tag) => tag.id));
  const remaining = allTags.filter((tag) => !attachedIds.has(tag.id));

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSuccess?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    const name = newName.trim();
    if (name !== '') {
      void run(async () => {
        await onAttach({ name });
        setNewName('');
      });
    } else if (selected !== '') {
      void run(async () => {
        await onAttach({ tagId: Number(selected) });
        setSelected('');
      });
    }
  }

  return (
    <div className="tag-editor">
      <h3>{title}</h3>
      <div className="chips">
        {attached.map((tag) => (
          <span key={tag.id} className={`chip${tag.isPreset ? ' preset' : ''}`}>
            {tag.name}
            <button
              type="button"
              className="chip-x"
              title={`Снять тег «${tag.name}»`}
              disabled={busy}
              onClick={() => void run(() => onDetach(tag.id))}
            >
              ×
            </button>
          </span>
        ))}
        {attached.length === 0 && <span className="muted">Тегов нет</span>}
      </div>
      <div className="editor-row">
        <select value={selected} onChange={(e) => setSelected(e.target.value)} disabled={busy}>
          <option value="">Выбрать тег…</option>
          {remaining.map((tag) => (
            <option key={tag.id} value={tag.id}>
              {tag.name}
              {tag.isPreset ? ' · пресет' : ''}
            </option>
          ))}
        </select>
        <input
          value={newName}
          placeholder="новый тег"
          disabled={busy}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="button" disabled={busy || (newName.trim() === '' && selected === '')} onClick={submit}>
          Повесить
        </button>
      </div>
      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Заметки: список с правкой по месту + добавление.
// ---------------------------------------------------------------------------

function NotesEditor(props: {
  notes: Note[];
  onAdd: (body: string) => Promise<unknown>;
  onUpdate: (noteId: number, body: string) => Promise<unknown>;
  onDelete: (noteId: number) => Promise<unknown>;
  onSuccess?: () => void;
}) {
  const { notes, onAdd, onUpdate, onDelete, onSuccess } = props;
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onSuccess?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="notes-editor">
      <h3>Заметки</h3>
      {notes.length === 0 && <p className="muted">Заметок нет</p>}
      <ul className="notes-list">
        {notes.map((note) =>
          editingId === note.id ? (
            <li key={note.id}>
              <textarea
                value={editDraft}
                disabled={busy}
                onChange={(e) => setEditDraft(e.target.value)}
              />
              <div className="note-meta">
                <button
                  type="button"
                  disabled={busy || editDraft.trim() === ''}
                  onClick={() =>
                    void run(async () => {
                      await onUpdate(note.id, editDraft.trim());
                      setEditingId(null);
                    })
                  }
                >
                  Сохранить
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setEditingId(null)}>
                  Отмена
                </button>
              </div>
            </li>
          ) : (
            <li key={note.id}>
              <p>{note.body}</p>
              <div className="note-meta">
                <span>{fmtDateTime(note.createdAt)}</span>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditingId(note.id);
                    setEditDraft(note.body);
                  }}
                >
                  Изменить
                </button>
                <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => onDelete(note.id))}>
                  Удалить
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
      <textarea
        className="note-draft"
        placeholder="Новая заметка…"
        value={draft}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="editor-row">
        <button
          type="button"
          disabled={busy || draft.trim() === ''}
          onClick={() =>
            void run(async () => {
              await onAdd(draft.trim());
              setDraft('');
            })
          }
        >
          Добавить заметку
        </button>
      </div>
      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Карточка позиции: все поля Tiger + разметка позиции и её сетапа.
// ---------------------------------------------------------------------------

/** R позиции с пометкой базы: «плановый» или «по МПУ$» (аппроксимация). */
function describeR(rUsd: number | null, rBasis: 'planned' | 'mae' | null): string {
  if (rUsd === null || rBasis === null) return '—';
  const value = `${rUsd > 0 ? '+' : ''}${rUsd.toFixed(2)}`;
  return rBasis === 'planned' ? `${value} (плановый)` : `≈ ${value} (по МПУ$)`;
}

// Плановый риск $ — база «планового» R (ADR 0004); без него R считается
// по МПУ$-аппроксимации. null — риск убран.
function PlannedRiskEditor(props: { position: Position; onChanged: () => void }) {
  const { position, onChanged } = props;
  // Черновик ввода инициализируется значением позиции; пересброс при смене
  // значения — через key у компонента (шаблон React вместо эффекта).
  const [value, setValue] = useState(
    position.plannedRiskUsd === null ? '' : String(position.plannedRiskUsd),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(risk: number | null) {
    setBusy(true);
    setError(null);
    try {
      await api.updatePosition(position.id, { plannedRiskUsd: risk });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    const trimmed = value.trim();
    if (trimmed === '') return;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) {
      setError('Плановый риск — положительное число долларов');
      return;
    }
    void save(num);
  }

  return (
    <div className="planned-risk-editor">
      <h3>Плановый риск, $</h3>
      <p className="muted">
        База «планового» R (ADR 0004); без него R считается по МПУ$ — аппроксимации.
      </p>
      <div className="editor-row">
        <input
          type="number"
          min="0"
          step="0.01"
          placeholder="например 25"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button type="button" disabled={busy || value.trim() === ''} onClick={submit}>
          Задать
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || position.plannedRiskUsd === null}
          onClick={() => {
            setValue('');
            void save(null);
          }}
        >
          Убрать
        </button>
      </div>
      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}

function PositionDetails(props: {
  position: Position;
  setup: Setup | null;
  allTags: Tag[];
  onChanged: () => void;
}) {
  const { position, setup, allTags, onChanged } = props;
  const fields: Array<[string, string]> = [
    ['Тег рынка', position.marketTag],
    ['Вход', `${fmtDateTime(position.entryTime)} · ${fmtNum(position.avgEntryPrice)}`],
    [
      'Выход',
      position.isOpen
        ? 'открытая'
        : `${fmtDateTime(position.exitTime ?? '')} · ${fmtNum(position.exitPrice)}`,
    ],
    ['Длительность', fmtDuration(position.durationSec)],
    ['Объём (QTY)', fmtNum(position.qty)],
    ['Оборот', fmtMoney(position.turnover)],
    ['Плечо', fmtNum(position.leverage)],
    ['PNL (грязный)', fmtMoney(position.pnlGross)],
    ['Чистый PnL', fmtMoney(position.pnlNet)],
    ['Комиссии', fmtMoney(position.fees)],
    ['Фандинг', fmtMoney(position.funding)],
    ['Percent (к объёму)', fmtPercent(position.percent)],
    ['Net profit % (к марже)', fmtPercent(position.netProfitPercent)],
    ['МПУ %', fmtPercent(position.maePercent)],
    ['МПП %', fmtPercent(position.mfePercent)],
  ];
  const tigerSlots: Array<[string, string | null]> = [
    ['Category', position.category],
    ['Entry reasons', position.entryReasons],
    ['Exit reasons', position.exitReasons],
    ['Description', position.description],
    ['Conclusion', position.conclusion],
  ];
  const hasSlots = tigerSlots.some(([, value]) => value !== null && value !== '');

  return (
    <div className="position-details">
      <dl className="details-grid">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        <div>
          <dt>Объём позиции (notional)</dt>
          <dd>{fmtMoney(position.notional)}</dd>
        </div>
        <div>
          <dt>МПУ$ ≈</dt>
          <dd>
            {fmtMoney(position.maeUsd)} <span className="muted">(аппроксимация — сверьте с Tiger UI)</span>
          </dd>
        </div>
        <div>
          <dt>МПП$ ≈</dt>
          <dd>
            {fmtMoney(position.mfeUsd)} <span className="muted">(аппроксимация — сверьте с Tiger UI)</span>
          </dd>
        </div>
        <div>
          <dt>R</dt>
          <dd>{describeR(position.rUsd, position.rBasis)}</dd>
        </div>
      </dl>

      <PlannedRiskEditor
        key={`${position.id}-${position.plannedRiskUsd ?? 'none'}`}
        position={position}
        onChanged={onChanged}
      />

      {hasSlots && (
        <div>
          <h3>Слоты Tiger (как в выгрузке)</h3>
          <dl className="details-grid">
            {tigerSlots
              .filter(([, value]) => value !== null && value !== '')
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
        </div>
      )}

      <div className="editors-grid">
        <TagEditor
          title="Теги позиции"
          allTags={allTags}
          attached={position.tags}
          onAttach={(ref) => api.attachPositionTag(position.id, ref)}
          onDetach={(tagId) => api.detachPositionTag(position.id, tagId)}
          onSuccess={onChanged}
        />
        <NotesEditor
          notes={position.notes}
          onAdd={(body) => api.addPositionNote(position.id, body)}
          onUpdate={api.updateNote}
          onDelete={api.deleteNote}
          onSuccess={onChanged}
        />
      </div>

      {setup !== null && (
        <div className="setup-block">
          <p className="setup-title">
            Сетап #{setup.id} · {setup.ticker} {setup.side} ·{' '}
            {setup.origin === 'auto' ? 'авто-склейка' : 'ручная склейка'} — теги и заметки сетапа
            видны на всех его попытках
          </p>
          <div className="editors-grid">
            <TagEditor
              title="Теги сетапа"
              allTags={allTags}
              attached={setup.tags}
              onAttach={(ref) => api.attachSetupTag(setup.id, ref)}
              onDetach={(tagId) => api.detachSetupTag(setup.id, tagId)}
              onSuccess={onChanged}
            />
            <NotesEditor
              notes={setup.notes}
              onAdd={(body) => api.addSetupNote(setup.id, body)}
              onUpdate={api.updateNote}
              onDelete={api.deleteNote}
              onSuccess={onChanged}
            />
          </div>
        </div>
      )}
      <p className="muted">Каждое действие сразу сохраняется на сервере.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Импорт: drag-and-drop выгрузки Tiger (или выбор файла) + итог импорта.
// Повторный импорт безопасен — дубликаты отсеиваются по отпечатку сделки
// (GLOSSARY: «Импорт»); итог показывает добавленные и пропущенные позиции.
// ---------------------------------------------------------------------------

function ImportCard(props: { onImported: () => void }) {
  const { onImported } = props;
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  function importFile(file: File) {
    setBusy(true);
    setError(null);
    file
      .text()
      .then((text) => api.importCsv(text, file.name))
      .then((result) => {
        setSummary(result);
        onImported();
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  }

  return (
    <div
      className={`card dropzone${dragOver ? ' drag' : ''}${busy ? ' busy' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        if (busy) return;
        const file = event.dataTransfer.files[0];
        if (file) importFile(file);
      }}
    >
      <p className="dropzone-title">Перетащите CSV-выгрузку «Дневник трейдера» Tiger.com</p>
      <p className="muted">
        или выберите файл — повторный импорт безопасен, дубликаты отсеются по отпечатку сделки
      </p>
      <label className="dropzone-file">
        Выбрать файл…
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) importFile(file);
            event.target.value = '';
          }}
        />
      </label>
      {busy && <p className="muted import-status">Импорт…</p>}
      {summary !== null && (
        <p className="import-summary">
          Импорт{summary.fileName !== null ? ` «${summary.fileName}»` : ''}: добавлено{' '}
          {summary.added}, пропущено как дубликаты {summary.skipped}, всего строк {summary.total}.
        </p>
      )}
      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Журнал: панель фильтров + таблица позиций + карточка.
// ---------------------------------------------------------------------------

interface JournalData {
  positions: Position[];
  setups: Setup[];
  tags: Tag[];
  tickers: string[];
}

export function JournalPage() {
  const [filters, setFilters] = useState<JournalFilters>(EMPTY_FILTERS);
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [setups, setSetups] = useState<Setup[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [tickers, setTickers] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);

  const fetchJournal = useCallback(async (): Promise<JournalData> => {
    const [positionList, setupList, tagList] = await Promise.all([
      api.positions(filters),
      api.setups(),
      api.tags(),
    ]);
    // Подсказка «Символ» — по всем позициям без фильтров; запрос лёгкий:
    // локальная SQLite (ADR 0005).
    const all = await api.positions();
    return {
      positions: positionList,
      setups: setupList,
      tags: tagList,
      tickers: [...new Set(all.map((position) => position.ticker))].sort(),
    };
  }, [filters]);

  useEffect(() => {
    let cancelled = false;
    fetchJournal()
      .then((data) => {
        if (cancelled) return;
        setPositions(data.positions);
        setSetups(data.setups);
        setTags(data.tags);
        setTickers(data.tickers);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [fetchJournal]);

  // Перечитать после мутаций в карточке (обработчики событий, не эффект).
  const reload = useCallback(() => {
    void fetchJournal().then((data) => {
      setPositions(data.positions);
      setSetups(data.setups);
      setTags(data.tags);
      setTickers(data.tickers);
      setError(null);
    });
  }, [fetchJournal]);

  const setupById = useMemo(() => new Map(setups.map((setup) => [setup.id, setup])), [setups]);

  return (
    <section>
      <h1>Журнал</h1>
      {error !== null && <p className="error">Сервер недоступен: {error}</p>}

      <ImportCard onImported={reload} />

      <FilterPanel
        filters={filters}
        onChange={setFilters}
        tags={tags}
        tickers={tickers}
        count={positions?.length ?? null}
      />

      {positions !== null && positions.length === 0 ? (
        <div className="card journal-empty">
          <p>
            Позиций по этим фильтрам нет. Импортируйте CSV-выгрузку «Дневника трейдера» Tiger.com —
            повторный импорт безопасен.
          </p>
        </div>
      ) : (
        <div className="card">
          <div className="table-scroll">
            <table className="journal-table">
              <thead>
                <tr>
                  <th>Время входа</th>
                  <th>Символ</th>
                  <th>Сторона</th>
                  <th>Чистый PnL</th>
                  <th>Теги</th>
                  <th>Заметки</th>
                  <th aria-label="Детали" />
                </tr>
              </thead>
              <tbody>
                {positions?.map((position) => {
                  const open = openId === position.id;
                  return (
                    <Fragment key={position.id}>
                      <tr className={position.isOpen ? 'open-row' : undefined}>
                        <td className="mono">{fmtDateTime(position.entryTime)}</td>
                        <td className="mono">{position.ticker}</td>
                        <td>
                          <span className={`side-badge ${position.side.toLowerCase()}`}>
                            {position.side}
                          </span>
                        </td>
                        <td className={`mono ${position.pnlNet === null ? '' : position.pnlNet >= 0 ? 'pnl-plus' : 'pnl-minus'}`}>
                          {position.isOpen ? 'открыта' : fmtMoney(position.pnlNet)}
                        </td>
                        <td>
                          <div className="chips">
                            {position.tags.map((tag) => (
                              <span key={tag.id} className={`chip${tag.isPreset ? ' preset' : ''}`}>
                                {tag.name}
                              </span>
                            ))}
                            {position.setupTags.map((tag) => (
                              <span key={`s${tag.id}`} className="chip setup" title="Тег сетапа">
                                {tag.name} · сетап
                              </span>
                            ))}
                            {position.tags.length === 0 && position.setupTags.length === 0 && (
                              <span className="muted">—</span>
                            )}
                          </div>
                        </td>
                        <td className="mono">{position.notes.length > 0 ? `✎ ${position.notes.length}` : '—'}</td>
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setOpenId(open ? null : position.id)}
                          >
                            {open ? 'Свернуть' : 'Детали'}
                          </button>
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={7} className="details-cell">
                            <PositionDetails
                              position={position}
                              setup={position.setupId === null ? null : setupById.get(position.setupId) ?? null}
                              allTags={tags}
                              onChanged={reload}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
