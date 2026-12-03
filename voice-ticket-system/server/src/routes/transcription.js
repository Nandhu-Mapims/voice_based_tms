import express from 'express';
import multer from 'multer';
import { transcribe } from '../sarvam.js';
import { HttpError, wrap } from '../http.js';

const AUDIO_TYPES = ['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg'];
// Browsers send e.g. "audio/webm;codecs=opus"; only the media type matters here.
const mediaType = (mimetype) => String(mimetype).split(';')[0].trim().toLowerCase();
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

// Audio stays in memory for the Sarvam call and is never written to disk or logged.
const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, AUDIO_TYPES.includes(mediaType(file.mimetype))),
});

export function transcriptionRoutes({ config, requireAuth }) {
  const router = express.Router();
  router.post(
    '/transcribe',
    requireAuth,
    audioUpload.single('audio'),
    wrap(async (req, res) => {
      if (!req.file)
        return res.status(400).json({ error: 'Supported audio file required (10 MB maximum)' });
      const languageCode = ['ta-IN', 'en-IN'].includes(req.body.languageCode)
        ? req.body.languageCode
        : 'unknown';
      try {
        res.json(
          await transcribe(
            req.file.buffer,
            mediaType(req.file.mimetype),
            languageCode,
            config.sarvam,
          ),
        );
      } catch (err) {
        // The employee can always type instead, so the reply says so. Only the message is
        // logged: never the audio.
        req.log.warn({ reason: err.message }, 'transcription failed');
        if (err.message === 'No speech detected')
          throw new HttpError(422, 'No speech was heard. Record again or type the issue.');
        throw new HttpError(503, 'Voice input is not available right now. Please type the issue.');
      }
    }),
  );
  return router;
}
