import React from 'react';
import { pdf } from '@react-pdf/renderer';
import type { DocumentProps } from '@react-pdf/renderer';
import { TimetablePdfDocument } from './TimetablePdfDocument';
import type { TimetablePdfPayload } from './types';

const sanitizeFilenamePart = (value: string): string => value
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

const isoDate = (timestamp: number, timezone: string): string => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(timestamp));
    const values: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') values[part.type] = part.value;
    }
    return `${values.year}-${values.month}-${values.day}`;
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10);
  }
};

export const getTimetablePdfFilename = (payload: TimetablePdfPayload): string => {
  const base = sanitizeFilenamePart(payload.filenameBase || 'p3fo-timetable') || 'p3fo-timetable';
  const suffix = isoDate(payload.generatedAt, payload.timezone);
  const fullName = `${base}-${suffix}.pdf`;
  return fullName.length > 120 ? `${fullName.slice(0, 116)}.pdf` : fullName;
};

export const createTimetablePdfBlob = async (payload: TimetablePdfPayload): Promise<Blob> => {
  const pdfDocument = React.createElement(
    TimetablePdfDocument,
    { payload },
  ) as React.ReactElement<DocumentProps>;
  return pdf(pdfDocument).toBlob();
};

export const downloadTimetablePdf = async (payload: TimetablePdfPayload): Promise<string> => {
  const blob = await createTimetablePdfBlob(payload);
  const filename = getTimetablePdfFilename(payload);
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
};
