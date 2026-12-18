import { describe, expect, it } from 'vitest';
import { addDays, cleanDay, cleanNextStep, dayLabel, dayString, parkChanges, reviewDue, reviewText, workMark, workStatusLabel } from '../src/park.ts';

const TODAY = '2026-12-18';

describe('work status', () => {
  it('names each status', () => {
    expect(['active', 'parked', 'done'].map(s => workStatusLabel(s as 'active'))).toEqual(['Active', 'Parked', 'Done']);
  });
});

describe('the parking note', () => {
  it('takes a next step of 1 to 500 characters, trimmed', () => {
    expect(cleanNextStep('  Send the quote ')).toBe('Send the quote');
    expect(cleanNextStep('x'.repeat(500))).toHaveLength(500);
    expect(cleanNextStep('   ')).toBeNull();
    expect(cleanNextStep('x'.repeat(501))).toBeNull();
  });

  it('takes only a day that exists', () => {
    expect(cleanDay('2028-02-29')).toBe('2028-02-29');
    for (const bad of ['', '2027-02-29', '2027-13-01', '2027-1-5', '12/01/2027', '2027-01-12T00:00']) expect(cleanDay(bad), bad).toBeNull();
  });

  it('gives the user\'s own calendar day, not the UTC one', () => {
    // Local midnight is a different UTC day in most zones; the day must be the local one either way.
    expect(dayString(new Date(2026, 11, 18, 0, 5))).toBe('2026-12-18');
    expect(dayString(new Date(2026, 11, 18, 23, 55))).toBe('2026-12-18');
    expect(dayString(new Date(2027, 0, 1, 0, 0).getTime())).toBe('2027-01-01');
  });

  it('moves a day across months and years', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays(TODAY, 7)).toBe('2026-12-25');
  });

  it('names a day by how near it is', () => {
    expect(dayLabel(TODAY, TODAY)).toBe('today');
    expect(dayLabel('2026-12-19', TODAY)).toBe('tomorrow');
    expect(dayLabel('2026-12-17', TODAY)).toBe('yesterday');
    expect(dayLabel('2026-12-25', TODAY)).toBe('25 Dec');
    expect(dayLabel('2027-01-12', TODAY)).toBe('12 Jan 2027');
  });

  it('says when to look again, and when that day has come', () => {
    expect(reviewText(null, TODAY)).toBeNull();
    expect(reviewText('2026-12-19', TODAY)).toBe('Look again tomorrow');
    expect(reviewText('2026-12-25', TODAY)).toBe('Look again 25 Dec');
    expect(reviewText(TODAY, TODAY)).toBe('Due today');
    expect(reviewText('2026-12-01', TODAY)).toBe('Was due 1 Dec');

    expect(reviewDue({ workStatus: 'parked', reviewOn: TODAY }, TODAY)).toBe(true);
    expect(reviewDue({ workStatus: 'parked', reviewOn: '2026-12-01' }, TODAY)).toBe(true);
    expect(reviewDue({ workStatus: 'parked', reviewOn: '2026-12-19' }, TODAY)).toBe(false);
    expect(reviewDue({ workStatus: 'parked', reviewOn: null }, TODAY)).toBe(false);
    expect(reviewDue({ workStatus: 'active', reviewOn: TODAY }, TODAY)).toBe(false);
  });

  it('builds what parking sends, or nothing while the form is not ready', () => {
    expect(parkChanges(' Send the quote ', '')).toEqual({ workStatus: 'parked', nextStep: 'Send the quote', reviewOn: null });
    expect(parkChanges('Send the quote', '2027-01-12')).toEqual({ workStatus: 'parked', nextStep: 'Send the quote', reviewOn: '2027-01-12' });
    expect(parkChanges('  ', '2027-01-12')).toBeNull();
    expect(parkChanges('Send the quote', '2027-02-30')).toBeNull();
  });
});

describe('the tree mark', () => {
  const t = (workStatus: 'active' | 'parked' | 'done', nextStep: string | null = null, reviewOn: string | null = null) => ({ workStatus, nextStep, reviewOn });

  it('marks nothing on an active thread', () => {
    expect(workMark(t('active'), TODAY)).toBeNull();
  });

  it('marks a parked thread with its next step, and as due once its day has come', () => {
    expect(workMark(t('parked', 'Send the quote'), TODAY)).toEqual({ label: 'Parked', tone: 'parked', detail: 'Parked. Next step: Send the quote' });
    expect(workMark(t('parked', 'Send the quote', '2026-12-25'), TODAY))
      .toEqual({ label: 'Parked', tone: 'parked', detail: 'Parked. Look again 25 Dec. Next step: Send the quote' });
    expect(workMark(t('parked', 'Send the quote', TODAY), TODAY))
      .toEqual({ label: 'Due', tone: 'due', detail: 'Parked. Due today. Next step: Send the quote' });
    expect(workMark(t('parked', 'Send the quote', '2026-12-01'), TODAY)).toMatchObject({ label: 'Due', tone: 'due' });
  });

  it('marks a done thread', () => {
    expect(workMark(t('done'), TODAY)).toEqual({ label: 'Done', tone: 'done', detail: 'Marked done' });
  });
});
