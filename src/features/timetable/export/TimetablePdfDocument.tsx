import React from 'react';
import { Document, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import type {
  TimetablePdfEntry,
  TimetablePdfPayload,
  TimetablePdfRow,
} from './types';

const COLORS = {
  ink: '#0f172a',
  muted: '#64748b',
  soft: '#94a3b8',
  line: '#e2e8f0',
  header: '#1e293b',
  headerText: '#f8fafc',
  accent: '#dc2626',
  group: '#e2e8f0',
  sub: '#f1f5f9',
  zebra: '#fafafa',
  white: '#ffffff',
};

const COL = {
  task: 173,
  category: 80,
  user: 88,
  start: 72,
  end: 72,
  duration: 50,
};

const styles = StyleSheet.create({
  page: {
    paddingTop: 32,
    paddingBottom: 42,
    paddingHorizontal: 30,
    fontSize: 7.5,
    color: COLORS.ink,
    fontFamily: 'Helvetica',
  },
  accentBar: {
    height: 4,
    backgroundColor: COLORS.accent,
    marginBottom: 14,
  },
  reportHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  reportHeaderLeft: {
    width: '64%',
  },
  reportHeaderRight: {
    width: '34%',
    alignItems: 'flex-end',
  },
  brand: {
    fontSize: 8,
    fontWeight: 'bold',
    letterSpacing: 1.8,
    color: COLORS.accent,
    marginBottom: 3,
  },
  reportTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 3,
  },
  reportSubtitle: {
    fontSize: 8,
    color: COLORS.muted,
  },
  metaLabel: {
    fontSize: 6,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: COLORS.soft,
    marginBottom: 2,
  },
  metaValue: {
    fontSize: 7.5,
    color: COLORS.ink,
    textAlign: 'right',
  },
  metaTimezone: {
    fontSize: 7,
    color: COLORS.muted,
    marginTop: 1,
    textAlign: 'right',
  },
  filtersBox: {
    borderWidth: 0.6,
    borderColor: COLORS.line,
    borderRadius: 3,
    backgroundColor: '#f8fafc',
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 2,
    marginBottom: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  filterItem: {
    width: '50%',
    paddingRight: 10,
    marginBottom: 7,
  },
  filterLabel: {
    fontSize: 5.8,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    color: COLORS.soft,
    marginBottom: 2,
  },
  filterValue: {
    fontSize: 7.5,
    color: COLORS.ink,
  },
  sectionTitle: {
    fontSize: 10,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  summaryTable: {
    borderWidth: 0.6,
    borderColor: COLORS.line,
    borderRadius: 3,
    marginBottom: 14,
  },
  summaryHeader: {
    flexDirection: 'row',
    backgroundColor: COLORS.header,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  summaryHeaderText: {
    fontSize: 6.2,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    fontWeight: 'bold',
    color: COLORS.headerText,
  },
  summaryRow: {
    flexDirection: 'row',
    paddingVertical: 3,
    paddingHorizontal: 6,
    borderTopWidth: 0.4,
    borderTopColor: COLORS.line,
  },
  summaryRowAlt: {
    backgroundColor: COLORS.zebra,
  },
  summaryCategory: {
    width: 405,
    fontSize: 7.5,
  },
  summaryDuration: {
    width: 130,
    fontSize: 7.5,
    textAlign: 'right',
  },
  summaryTotalRow: {
    flexDirection: 'row',
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderTopWidth: 0.8,
    borderTopColor: COLORS.header,
    backgroundColor: '#f1f5f9',
  },
  summaryTotalText: {
    fontSize: 8,
    fontWeight: 'bold',
  },
  detailTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginBottom: 4,
  },
  detailMeta: {
    fontSize: 7,
    color: COLORS.muted,
  },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: COLORS.header,
    paddingVertical: 5,
    paddingHorizontal: 0,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  headerCell: {
    fontSize: 6.1,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    fontWeight: 'bold',
    color: COLORS.headerText,
    paddingHorizontal: 4,
  },
  groupRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.group,
    paddingVertical: 4,
    paddingHorizontal: 0,
    borderTopWidth: 0.6,
    borderTopColor: '#cbd5e1',
  },
  groupTitle: {
    fontSize: 8.4,
    fontWeight: 'bold',
    paddingHorizontal: 4,
  },
  groupTotal: {
    fontSize: 8.4,
    fontWeight: 'bold',
    textAlign: 'right',
    paddingHorizontal: 4,
  },
  subRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.sub,
    paddingVertical: 3,
    paddingHorizontal: 0,
    borderTopWidth: 0.4,
    borderTopColor: COLORS.line,
  },
  subTitleParent: {
    fontSize: 7.6,
    fontWeight: 'bold',
    color: '#334155',
  },
  subTitleSub: {
    fontSize: 7.4,
    color: COLORS.muted,
  },
  subTotal: {
    fontSize: 7.6,
    fontWeight: 'bold',
    textAlign: 'right',
    paddingHorizontal: 4,
  },
  entryRow: {
    flexDirection: 'row',
    borderTopWidth: 0.4,
    borderTopColor: COLORS.line,
    paddingVertical: 3.2,
  },
  entryRowAlt: {
    backgroundColor: COLORS.zebra,
  },
  cell: {
    paddingHorizontal: 4,
    fontSize: 7,
    lineHeight: 1.25,
  },
  titleText: {
    fontSize: 7,
    lineHeight: 1.25,
  },
  dateLine: {
    fontSize: 6.4,
    color: COLORS.ink,
  },
  timeLine: {
    fontSize: 6.4,
    color: COLORS.muted,
  },
  durationText: {
    fontSize: 7,
    textAlign: 'right',
  },
  emptyState: {
    fontSize: 8,
    color: COLORS.muted,
    paddingVertical: 12,
    textAlign: 'center',
  },
  footer: {
    position: 'absolute',
    bottom: 18,
    left: 30,
    right: 30,
    fontSize: 6.5,
    color: COLORS.soft,
    textAlign: 'center',
  },
});

const pad2 = (value: number): string => String(value).padStart(2, '0');

const UNSUPPORTED_GLYPHS = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

const sanitizePdfText = (value?: string): string => (
  value ? value.replace(UNSUPPORTED_GLYPHS, '\u2022').replace(/\s{2,}/g, ' ').trim() : ''
);

const splitLongWords = (word: string): string[] => {
  const maxLength = 24;
  if (word.length <= maxLength) return [word];

  const parts: string[] = [];
  for (let index = 0; index < word.length; index += maxLength) {
    parts.push(word.slice(index, index + maxLength));
  }
  return parts;
};

const formatDuration = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
};

const formatDecimalHours = (ms: number): string => `${(Math.max(0, ms) / 3_600_000).toFixed(2)} h`;

const durationFor = (entry: TimetablePdfEntry, now: number): number =>
  entry.endTime > 0 ? entry.endTime - entry.startTime : now - entry.startTime;

interface DateTimeParts {
  date: string;
  time: string;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

const getFormatter = (timezone: string): Intl.DateTimeFormat => {
  const cached = formatterCache.get(timezone);
  if (cached) return cached;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  }

  formatterCache.set(timezone, formatter);
  return formatter;
};

const getDateTimeParts = (ms: number, timezone: string): DateTimeParts => {
  const parts = getFormatter(timezone).formatToParts(new Date(ms));
  const values: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }

  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}:${values.second}`,
  };
};

const getTaskDepth = (taskId: string, taskMap: TimetablePdfPayload['taskMap']): number => {
  let depth = 0;
  let task = taskMap[taskId];
  const visited = new Set<string>();

  while (task?.parentId && !visited.has(task.id) && depth < 20) {
    visited.add(task.id);
    depth += 1;
    task = taskMap[task.parentId];
  }

  return depth;
};

const EntryRow: React.FC<{
  entry: TimetablePdfEntry;
  payload: TimetablePdfPayload;
  alt: boolean;
}> = ({ entry, payload, alt }) => {
  const start = getDateTimeParts(entry.startTime, payload.timezone);
  const end = entry.endTime > 0 ? getDateTimeParts(entry.endTime, payload.timezone) : null;
  const depth = getTaskDepth(entry.taskId, payload.taskMap);

  return (
    <View style={alt ? [styles.entryRow, styles.entryRowAlt] : styles.entryRow} wrap={false}>
      <View style={[styles.cell, { width: COL.task }]}>
        <Text
          style={[styles.titleText, { paddingLeft: Math.min(depth * 6, 30) }]}
          hyphenationCallback={splitLongWords}
        >
          {sanitizePdfText(entry.taskTitle)}
        </Text>
      </View>
      <Text
        style={[styles.cell, { width: COL.category }]}
        hyphenationCallback={splitLongWords}
      >
        {sanitizePdfText(entry.taskCategory) || payload.labels.uncategorized}
      </Text>
      <Text
        style={[styles.cell, { width: COL.user }]}
        hyphenationCallback={splitLongWords}
      >
        {sanitizePdfText(entry.userLabel)}
      </Text>
      <View style={[styles.cell, { width: COL.start }]}>
        <Text style={styles.dateLine}>{start.date}</Text>
        <Text style={styles.timeLine}>{start.time}</Text>
      </View>
      <View style={[styles.cell, { width: COL.end }]}>
        <Text style={styles.dateLine}>{end ? end.date : payload.labels.running}</Text>
        {end && <Text style={styles.timeLine}>{end.time}</Text>}
      </View>
      <Text style={[styles.cell, styles.durationText, { width: COL.duration }]}>
        {formatDuration(durationFor(entry, payload.generatedAt))}
      </Text>
    </View>
  );
};

const CategoricalRow: React.FC<{
  row: TimetablePdfRow;
  payload: TimetablePdfPayload;
  index: number;
}> = ({ row, payload, index }) => {
  if (row.type === 'group-header') {
    return (
      <View style={styles.groupRow} wrap={false} minPresenceAhead={70}>
        <Text
          style={[styles.groupTitle, { width: COL.task + COL.category + COL.user + COL.start + COL.end }]}
          hyphenationCallback={splitLongWords}
        >
          {sanitizePdfText(row.topParentTask?.title) || payload.labels.unknownTask}
        </Text>
        <Text style={[styles.groupTotal, { width: COL.duration }]}>
          {formatDuration(row.groupTotal)}
        </Text>
      </View>
    );
  }

  if (row.type === 'subtask-header') {
    const isSubparent = row.kind === 'subparent';
    return (
      <View style={styles.subRow} wrap={false} minPresenceAhead={34}>
        <Text
          style={[
            isSubparent ? styles.subTitleSub : styles.subTitleParent,
            { width: COL.task + COL.category + COL.user + COL.start + COL.end, paddingLeft: 8 + Math.min(row.depth * 8, 36), paddingRight: 4 },
          ]}
          hyphenationCallback={splitLongWords}
        >
          {sanitizePdfText(row.parentTask?.title) || payload.labels.unknownTask}
        </Text>
        <Text style={[styles.subTotal, { width: COL.duration }]}>
          {formatDuration(row.subtotal)}
        </Text>
      </View>
    );
  }

  return <EntryRow entry={row.entry} payload={payload} alt={index % 2 === 1} />;
};

export const TimetablePdfDocument: React.FC<{ payload: TimetablePdfPayload }> = ({ payload }) => {
  const generated = getDateTimeParts(payload.generatedAt, payload.timezone);
  const labels = payload.labels;
  const totalEntries = payload.view === 'categorical'
    ? payload.rows.filter((row) => row.type === 'entry').length
    : payload.chronologicalEntries.length;

  return (
    <Document
      title={payload.title}
      author="P3Fo"
      subject={`${labels.period}: ${payload.rangeLabel} - ${labels.view}: ${payload.viewLabel}`}
      creator="P3Fo"
      producer="P3Fo"
    >
      <Page size="A4" style={styles.page} wrap>
        <View style={styles.accentBar} />
        <View style={styles.reportHeader}>
          <View style={styles.reportHeaderLeft}>
            <Text style={styles.brand}>P3FO</Text>
            <Text style={styles.reportTitle}>{payload.title}</Text>
            <Text style={styles.reportSubtitle}>
              {labels.period}: {payload.rangeLabel}  |  {labels.view}: {payload.viewLabel}
            </Text>
          </View>
          <View style={styles.reportHeaderRight}>
            <Text style={styles.metaLabel}>{labels.generatedAt}</Text>
            <Text style={styles.metaValue}>{generated.date} {generated.time}</Text>
            <Text style={styles.metaTimezone}>{payload.timezone}</Text>
          </View>
        </View>

        <View style={styles.filtersBox}>
          {payload.filters.map((filter, index) => (
            <View key={`${filter.label}-${index}`} style={styles.filterItem}>
              <Text style={styles.filterLabel}>{filter.label}</Text>
              <Text style={styles.filterValue} hyphenationCallback={splitLongWords}>
                {sanitizePdfText(filter.value)}
              </Text>
            </View>
          ))}
        </View>

        <Text style={styles.sectionTitle}>{labels.summaryByCategory}</Text>
        <View style={styles.summaryTable}>
          <View style={styles.summaryHeader}>
            <Text style={[styles.summaryHeaderText, { width: 405 }]}>{labels.category}</Text>
            <Text style={[styles.summaryHeaderText, { width: 130, textAlign: 'right' }]}>{labels.totalTime}</Text>
          </View>
          {payload.categoryTotals.map((row, index) => (
            <View
              key={row.category}
              style={index % 2 === 1 ? [styles.summaryRow, styles.summaryRowAlt] : styles.summaryRow}
              wrap={false}
            >
              <Text style={styles.summaryCategory} hyphenationCallback={splitLongWords}>
                {sanitizePdfText(row.category)}
              </Text>
              <Text style={styles.summaryDuration}>{formatDuration(row.totalTime)}</Text>
            </View>
          ))}
          <View style={styles.summaryTotalRow} wrap={false}>
            <Text style={[styles.summaryTotalText, { width: 405 }]}>{labels.total}</Text>
            <Text style={[styles.summaryTotalText, styles.summaryDuration]}>
              {formatDuration(payload.totalTime)}  ({formatDecimalHours(payload.totalTime)})
            </Text>
          </View>
        </View>

        <View style={styles.detailTitleRow}>
          <Text style={styles.sectionTitle}>{labels.detailedTimetable}</Text>
          <Text style={styles.detailMeta}>{labels.entryCount.replace('{count}', String(totalEntries))}</Text>
        </View>

        <View style={styles.tableHeader} fixed>
          <Text style={[styles.headerCell, { width: COL.task }]}>{labels.task}</Text>
          <Text style={[styles.headerCell, { width: COL.category }]}>{labels.category}</Text>
          <Text style={[styles.headerCell, { width: COL.user }]}>{labels.user}</Text>
          <Text style={[styles.headerCell, { width: COL.start }]}>{labels.startTime}</Text>
          <Text style={[styles.headerCell, { width: COL.end }]}>{labels.endTime}</Text>
          <Text style={[styles.headerCell, { width: COL.duration, textAlign: 'right' }]}>{labels.duration}</Text>
        </View>

        {totalEntries === 0 && <Text style={styles.emptyState}>{labels.noEntries}</Text>}

        {payload.view === 'categorical'
          ? payload.rows.map((row, index) => (
            <CategoricalRow
              key={row.type === 'entry' ? `entry-${row.entry.taskId}-${row.entry.index}` : `${row.type}-${index}`}
              row={row}
              payload={payload}
              index={index}
            />
          ))
          : payload.chronologicalEntries.map((entry, index) => (
            <EntryRow
              key={`entry-${entry.taskId}-${entry.index}`}
              entry={entry}
              payload={payload}
              alt={index % 2 === 1}
            />
          ))}

        <Text
          style={styles.footer}
          fixed
          render={({ pageNumber, totalPages }) => labels.pageOf
            .replace('{page}', String(pageNumber))
            .replace('{total}', String(totalPages))}
        />
      </Page>
    </Document>
  );
};
