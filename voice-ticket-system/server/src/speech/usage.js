// Figures for the admin Voice page: volume, audio minutes, estimated cost, failures, latency,
// detected languages and how much employees edited transcripts. Metadata only.
import { Ticket, TranscriptionLog } from '../models.js';

// Sarvam answered and billed the audio (an empty transcript is still processed audio).
const BILLED = ['OK', 'NO_SPEECH'];
// Outcomes caused by the service or configuration rather than by the recording itself.
const NOT_FAILURES = ['OK', 'NO_SPEECH', 'AUDIO_REJECTED'];
const TIMEZONE = 'Asia/Kolkata';

const round = (value, places = 2) =>
  value == null ? null : Math.round(value * 10 ** places) / 10 ** places;

export async function speechUsage({ days, costPerMinute, now = new Date() }) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const inRange = { $match: { at: { $gte: since } } };
  const billedSeconds = {
    $sum: { $cond: [{ $in: ['$outcome', BILLED] }, { $ifNull: ['$durationSeconds', 0] }, 0] },
  };

  const [outcomes, daily, languages, latency, failures, edits] = await Promise.all([
    TranscriptionLog.aggregate([inRange, { $group: { _id: '$outcome', count: { $sum: 1 } } }]),
    TranscriptionLog.aggregate([
      inRange,
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: TIMEZONE } },
          requests: { $sum: 1 },
          billedSeconds,
          failures: { $sum: { $cond: [{ $in: ['$outcome', NOT_FAILURES] }, 0, 1] } },
        },
      },
      { $sort: { _id: -1 } },
    ]),
    TranscriptionLog.aggregate([
      inRange,
      { $match: { outcome: 'OK' } },
      {
        $group: {
          _id: { requested: '$languageRequested', mode: '$mode', detected: '$languageDetected' },
          count: { $sum: 1 },
          probability: { $avg: '$languageProbability' },
          seconds: { $avg: '$durationSeconds' },
        },
      },
      { $sort: { count: -1 } },
    ]),
    TranscriptionLog.aggregate([
      inRange,
      { $match: { outcome: 'OK' } },
      {
        $group: {
          _id: null,
          average: { $avg: '$latencyMs' },
          percentiles: {
            $percentile: { input: '$latencyMs', p: [0.5, 0.95], method: 'approximate' },
          },
          retried: { $sum: { $cond: [{ $gt: ['$attempts', 1] }, 1, 0] } },
        },
      },
    ]),
    TranscriptionLog.find({ at: { $gte: since }, outcome: { $nin: NOT_FAILURES } })
      .sort({ at: -1 })
      .limit(20)
      .select('at outcome vendorStatus vendorCode attempts durationSeconds latencyMs')
      .lean(),
    Ticket.aggregate([
      { $match: { createdAt: { $gte: since }, 'voice.transcriptions.0': { $exists: true } } },
      {
        $group: {
          _id: '$languageCode',
          tickets: { $sum: 1 },
          editedPercent: { $avg: '$voice.editedPercent' },
        },
      },
      { $sort: { tickets: -1 } },
    ]),
  ]);

  const byOutcome = Object.fromEntries(outcomes.map((o) => [o._id, o.count]));
  const requests = outcomes.reduce((sum, o) => sum + o.count, 0);
  const seconds = daily.reduce((sum, d) => sum + d.billedSeconds, 0);
  const failed = outcomes
    .filter((o) => !NOT_FAILURES.includes(o._id))
    .reduce((sum, o) => sum + o.count, 0);
  return {
    days,
    since,
    costPerMinute,
    totals: {
      requests,
      succeeded: byOutcome.OK ?? 0,
      noSpeech: byOutcome.NO_SPEECH ?? 0,
      rejectedAudio: byOutcome.AUDIO_REJECTED ?? 0,
      failed,
      audioMinutes: round(seconds / 60),
      estimatedCost: round((seconds / 60) * costPerMinute),
      averageLatencyMs: round(latency[0]?.average, 0),
      medianLatencyMs: round(latency[0]?.percentiles?.[0], 0),
      p95LatencyMs: round(latency[0]?.percentiles?.[1], 0),
      retried: latency[0]?.retried ?? 0,
    },
    byOutcome,
    daily: daily.map((d) => ({
      date: d._id,
      requests: d.requests,
      audioMinutes: round(d.billedSeconds / 60),
      failures: d.failures,
    })),
    languages: languages.map((l) => ({
      requested: l._id.requested ?? null,
      mode: l._id.mode ?? null,
      detected: l._id.detected ?? null,
      count: l.count,
      averageProbability: round(l.probability),
      averageSeconds: round(l.seconds, 1),
    })),
    edits: edits.map((e) => ({
      languageCode: e._id ?? null,
      tickets: e.tickets,
      averageEditedPercent: round(e.editedPercent, 1),
    })),
    recentFailures: failures,
  };
}
