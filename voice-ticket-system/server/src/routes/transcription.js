import express from 'express';
import multer from 'multer';
import { transcribe } from '../sarvam.js';
import { wrap } from '../http.js';

const AUDIO_TYPES = ['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg'];
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

// Audio stays in memory for the Sarvam call and is never written to disk or logged.
const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, AUDIO_TYPES.includes(file.mimetype)),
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
      res.json(
        await transcribe(
          req.file.buffer,
          req.file.mimetype,
          req.body.languageCode || 'unknown',
          config.sarvam,
        ),
      );
    }),
  );
  return router;
}
