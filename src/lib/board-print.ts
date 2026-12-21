import type { CardGroup, FertilizationCard, FertilizationColumn } from './persistence-types';
import { buildColumnItems } from './board-groups';
import { isCardAnonymous } from './board-cards';
import { isCommentAnonymous } from './card-comments';

export interface BoardPrintOptions {
  includeComments: boolean;
  includeAuthors: boolean;
}

export interface BoardPrintInput extends BoardPrintOptions {
  boardType: 'dream' | 'fertilization';
  title: string;
  columns: FertilizationColumn[];
  cards: FertilizationCard[];
  groups?: CardGroup[];
  usersById?: Record<string, string>;
  isTimelineExpanded?: boolean;
  generatedAt?: Date;
}

const DREAM_TIMEFRAME_TO_COLUMN: Record<string, string> = {
  '3mo': 'dreams',
  '6mo': 'strengths',
  '1y': 'threats',
  '2y': 'levers',
  '4y': 'priorities',
};

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

function authorLabel(
  authorId: string | null,
  anonymous: boolean,
  usersById: Record<string, string>,
  includeAuthors: boolean,
): string {
  if (!includeAuthors) return '';
  if (anonymous) return 'Anonymous';
  return usersById[authorId ?? ''] || 'Unknown';
}

function voteCount(card: FertilizationCard): number {
  const online = Object.values(card.votes || {}).filter(v => v > 0).length;
  const offline = Object.values(card.offlineVotes || {}).filter(v => v > 0).length;
  return online + offline;
}

function renderCard(card: FertilizationCard, input: BoardPrintInput): string {
  const users = input.usersById ?? {};
  const anonymous = isCardAnonymous(card);
  const author = authorLabel(card.authorId, anonymous, users, input.includeAuthors);
  const tags: string[] = [];
  if (card.factTag) tags.push(escapeHtml(card.factTag));
  if ((card as { timeFrame?: string }).timeFrame) tags.push(escapeHtml(String((card as { timeFrame?: string }).timeFrame)));

  const comments =
    input.includeComments && card.comments?.length
      ? `<ul class="comments">${card.comments
          .map(comment => {
            const commentAnon = isCommentAnonymous(comment);
            const commentAuthor = authorLabel(comment.authorId, commentAnon, users, input.includeAuthors);
            return `<li>${commentAuthor ? `<strong>${escapeHtml(commentAuthor)}:</strong> ` : ''}${escapeHtml(comment.content)}</li>`;
          })
          .join('')}</ul>`
      : '';

  return `<article class="card">
    <div class="card-content">${escapeHtml(card.content)}</div>
    <div class="meta">
      ${author ? `<span>${escapeHtml(author)}</span>` : ''}
      ${tags.map(tag => `<span class="tag">${tag}</span>`).join('')}
      <span>${voteCount(card)} votes</span>
    </div>
    ${comments}
  </article>`;
}

export function buildBoardPrintHtml(input: BoardPrintInput): string {
  const generatedAt = input.generatedAt ?? new Date();
  const groupByCardId = new Map<string, CardGroup>();
  for (const group of input.groups ?? []) {
    for (const id of group.cardIds) groupByCardId.set(id, group);
  }
  const effectiveColumnId = (card: FertilizationCard): string => {
    const group = groupByCardId.get(card.id);
    if (group) return group.columnId;
    if (input.boardType === 'dream' && input.isTimelineExpanded) {
      const timeFrame = (card as { timeFrame?: string }).timeFrame ?? '';
      return DREAM_TIMEFRAME_TO_COLUMN[timeFrame] ?? card.columnId;
    }
    return card.columnId;
  };

  const columnsHtml = input.columns
    .map(column => {
      const cardsForColumn = input.cards.filter(card => effectiveColumnId(card) === column.id);
      const items = buildColumnItems(
        input.cards,
        cardsForColumn,
        input.groups ?? [],
        column.id,
      );
      const body =
        items.length === 0
          ? '<p class="empty">No cards</p>'
          : items
              .map(item => {
                if (item.kind === 'group') {
                  return `<section class="group"><h3>Group (${item.cards.length} cards)</h3>${item.cards
                    .map(card => renderCard(card, input))
                    .join('')}</section>`;
                }
                return renderCard(item.card, input);
              })
              .join('');
      return `<section class="column">
        <h2 style="border-top: 4px solid ${escapeHtml(column.color)}">${escapeHtml(column.title)} <span class="count">${items.length}</span></h2>
        ${body}
      </section>`;
    })
    .join('');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(input.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; color: #111; margin: 24px; }
  header { margin-bottom: 18px; }
  header h1 { margin: 0 0 4px; font-size: 22px; }
  header .subtitle { color: #666; font-size: 12px; }
  .columns { display: grid; grid-template-columns: repeat(${Math.max(1, input.columns.length)}, minmax(0, 1fr)); gap: 12px; }
  .column { border: 1px solid #ddd; border-radius: 8px; padding: 8px; break-inside: avoid; }
  .column h2 { font-size: 13px; margin: 0 0 8px; padding-top: 6px; display: flex; justify-content: space-between; }
  .count { color: #777; font-weight: 400; }
  .card { border: 1px solid #e5e5e5; border-radius: 6px; padding: 8px; margin-bottom: 8px; break-inside: avoid; }
  .card-content { white-space: pre-wrap; font-size: 12px; }
  .meta { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 6px; color: #666; font-size: 10px; }
  .tag { background: #eee; border-radius: 4px; padding: 0 4px; }
  .group { border: 1px dashed #bbb; border-radius: 6px; padding: 6px; margin-bottom: 8px; }
  .group h3 { margin: 0 0 6px; font-size: 11px; color: #555; }
  .comments { margin: 6px 0 0; padding-left: 16px; font-size: 11px; color: #333; }
  .comments li { margin-bottom: 2px; white-space: pre-wrap; }
  .empty { color: #999; font-size: 11px; font-style: italic; }
  @media print { body { margin: 12mm; } }
</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(input.title)}</h1>
    <div class="subtitle">${escapeHtml(generatedAt.toLocaleString())}</div>
  </header>
  <div class="columns">${columnsHtml}</div>
</body>
</html>`;
}

/** Open the browser print dialog for the rendered board HTML without popups. */
export function printBoardHtml(html: string, title: string): void {
  const existing = document.getElementById('p3fo-print-frame');
  if (existing) existing.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'p3fo-print-frame';
  iframe.setAttribute('title', title);
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(html);
  doc.close();
  const win = iframe.contentWindow;
  if (!win) return;
  setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      setTimeout(() => iframe.remove(), 1000);
    }
  }, 100);
}
