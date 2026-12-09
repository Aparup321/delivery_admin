import type { Delivery } from './model'
import { localDateKey } from '../utils/date.ts'

export type ActivityRange = 'week' | 'month' | 'year'

export interface ActivityWindow {
  /** First local calendar day included in the range (YYYY-MM-DD). */
  start: string
  /** Last local calendar day included in the range (YYYY-MM-DD). */
  end: string
}

export interface ActivityBucket {
  /** First local calendar day included in the bucket (YYYY-MM-DD). */
  start: string
  /** Last local calendar day included in the bucket (YYYY-MM-DD). */
  end: string
  /** Compact axis label for the bucket. */
  label: string
  /** Compact period label used by the quick-filter chips. */
  chipLabel: string
  /** Full period label used in tooltips and accessible names. */
  fullLabel: string
  created: number
  completed: number
}

const MONTH_DAYS = 30
const MONTH_BUCKET_DAYS = 6
const WEEK_DAYS = 7
const YEAR_MONTHS = 12

const weekdayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const shortDateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const dayLabel = new Intl.DateTimeFormat(undefined, { day: 'numeric' })
const longDateLabel = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
const shortMonthLabel = new Intl.DateTimeFormat(undefined, { month: 'short' })
const shortMonthYearLabel = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })
const longMonthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })

function startOfDay(value: Date) {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date
}

function addDays(value: Date, days: number) {
  const date = new Date(value)
  date.setDate(date.getDate() + days)
  return date
}

/** Inclusive local-day window for a trailing activity range. */
export function activityWindow(range: ActivityRange, now = new Date()): ActivityWindow {
  const today = startOfDay(now)
  if (range === 'week') {
    return { start: localDateKey(addDays(today, -(WEEK_DAYS - 1))), end: localDateKey(today) }
  }
  if (range === 'month') {
    return { start: localDateKey(addDays(today, -(MONTH_DAYS - 1))), end: localDateKey(today) }
  }
  return { start: localDateKey(new Date(today.getFullYear(), today.getMonth() - (YEAR_MONTHS - 1), 1)), end: localDateKey(today) }
}

function isWithin(value: string | null | undefined, from: number, toExclusive: number) {
  if (!value) return false
  const time = new Date(value).getTime()
  return !Number.isNaN(time) && time >= from && time < toExclusive
}

function makeBucket(deliveries: Delivery[], start: Date, end: Date, label: string, chipLabel: string, fullLabel: string): ActivityBucket {
  const from = start.getTime()
  const toExclusive = addDays(end, 1).getTime()
  return {
    start: localDateKey(start),
    end: localDateKey(end),
    label,
    chipLabel,
    fullLabel,
    created: deliveries.filter((delivery) => isWithin(delivery.createdAt, from, toExclusive)).length,
    completed: deliveries.filter((delivery) => delivery.status === 'Completed' && isWithin(delivery.milestones[5]?.completedAt, from, toExclusive)).length,
  }
}

/** Last 7 local calendar days, one bucket per day. */
function weekBuckets(deliveries: Delivery[], now: Date) {
  const today = startOfDay(now)
  return Array.from({ length: WEEK_DAYS }, (_, index) => {
    const day = addDays(today, index - (WEEK_DAYS - 1))
    const label = weekdayLabel.format(day)
    return makeBucket(deliveries, day, day, label, label, longDateLabel.format(day))
  })
}

/** Last 30 local calendar days, split into five equal six-day buckets so the chart stays readable. */
function monthBuckets(deliveries: Delivery[], now: Date) {
  const today = startOfDay(now)
  const first = addDays(today, -(MONTH_DAYS - 1))
  return Array.from({ length: MONTH_DAYS / MONTH_BUCKET_DAYS }, (_, index) => {
    const start = addDays(first, index * MONTH_BUCKET_DAYS)
    const end = addDays(start, MONTH_BUCKET_DAYS - 1)
    const startLabel = shortDateLabel.format(start)
    const endLabel = start.getMonth() === end.getMonth() ? dayLabel.format(end) : shortDateLabel.format(end)
    return makeBucket(deliveries, start, end, startLabel, `${startLabel}–${endLabel}`, `${longDateLabel.format(start)} – ${longDateLabel.format(end)}`)
  })
}

/** Last 12 calendar months, one bucket per month. */
function yearBuckets(deliveries: Delivery[], now: Date) {
  const currentMonth = new Date(now.getFullYear(), now.getMonth(), 1)
  return Array.from({ length: YEAR_MONTHS }, (_, index) => {
    const start = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - (YEAR_MONTHS - 1) + index, 1)
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0)
    return makeBucket(deliveries, start, end, shortMonthLabel.format(start), shortMonthYearLabel.format(start), longMonthLabel.format(start))
  })
}

/**
 * Build the Delivery activity chart buckets for the selected range.
 * Buckets use local calendar days so chart counts and the deliveries date
 * filter agree at midnight and across DST changes.
 */
export function buildActivityBuckets(deliveries: Delivery[], range: ActivityRange, now = new Date()): ActivityBucket[] {
  if (range === 'week') return weekBuckets(deliveries, now)
  if (range === 'month') return monthBuckets(deliveries, now)
  return yearBuckets(deliveries, now)
}
